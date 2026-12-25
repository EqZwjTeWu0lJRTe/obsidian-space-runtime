// 副角色的专用只读工具：只给认知审查子 Agent 用，主 Agent 的工具目录里不出现。
// 两个工具都只读：核对任务卷宗是否真实、按关键词定位认知节点，避免审查者凭提示词里的
// 摘要臆断证据。执行时按运行信号找 childRun，subagent !== true 一律拒绝。

import { readTrack } from '../memory/facts.js';
import { cap, normalizeErrorEntries } from './text.js';
import { readGraph } from './evolve/graph.js';
import { getActiveRun } from './events.js';

export const READ_TASK_RECORD = 'read_task_record';
export const SEARCH_COGNITION_NODES = 'search_cognition_nodes';
export const CRITIC_TOOL_NAMES = [READ_TASK_RECORD, SEARCH_COGNITION_NODES];
export const ROLE_TOOL_NAMES = [...CRITIC_TOOL_NAMES];

const ROLE_TOOLS = new Set(ROLE_TOOL_NAMES);
const MAX_TASKS = 8;
const MAX_RECENT = 20;
const TRACK_CHARS = 4000000;

/** 主 Agent 目录过滤用：这些名字只属于副角色，不能出现在 load_tools 清单里。 */
export function isRoleTool(name) {
	return ROLE_TOOLS.has(String(name ?? '').trim());
}

function roleGuard(ctx) {
	const run = getActiveRun(ctx);
	if (run?.subagent === true) return null;
	return { error: '这是认知审查子 Agent 的专用只读工具，主 Agent 不可调用。' };
}

function taskIdOf(row) {
	return String(row?.taskId ?? '').trim();
}

function compactTask(row) {
	const errors = normalizeErrorEntries(row?.errors, { max: 8 });
	return {
		taskId: taskIdOf(row),
		exists: true,
		status: String(row?.status ?? ''),
		magnitude: String(row?.magnitude ?? ''),
		goal: cap(String(row?.goal ?? ''), 300),
		plan: cap(String(row?.plan ?? ''), 500),
		summary: cap(String(row?.summary ?? ''), 400),
		reflection: cap(String(row?.reflection ?? ''), 500),
		errors,
		errorTags: (Array.isArray(row?.errorTags) ? row.errorTags : []).map((tag) => String(tag)).slice(0, 8),
		toolsUsed: (Array.isArray(row?.toolsUsed) ? row.toolsUsed : []).map((name) => String(name)).slice(0, 12),
		at: String(row?.at ?? ''),
	};
}

/** task_start 与 task_end 合成一份卷宗；task_end 覆盖开始记录里的同名字段。 */
function mergeTasks(rows) {
	const byId = new Map();
	for (const row of Array.isArray(rows) ? rows : []) {
		const id = taskIdOf(row);
		if (!id) continue;
		if (row.type !== 'task_start' && row.type !== 'task_end') continue;
		const merged = { ...(byId.get(id) ?? {}), ...row };
		byId.set(id, merged);
	}
	return byId;
}

async function runReadTaskRecord(app, args, ctx) {
	const blocked = roleGuard(ctx);
	if (blocked) return blocked;
	const raw = Array.isArray(args?.task_ids) ? args.task_ids : [];
	const wanted = [...new Set(raw.map((id) => String(id ?? '').trim()).filter(Boolean))].slice(0, MAX_TASKS);
	const limit = Math.max(1, Math.min(MAX_RECENT, Number(args?.limit) || 5));
	const byId = mergeTasks(await readTrack(app, 'agent', TRACK_CHARS));
	const records = [];
	if (wanted.length) {
		for (const id of wanted) {
			const row = byId.get(id);
			records.push(row ? compactTask(row) : { taskId: id, exists: false });
		}
	} else {
		const recent = [...byId.values()]
			.filter((row) => row.type === 'task_end')
			.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
			.slice(0, limit);
		for (const row of recent) records.push(compactTask(row));
	}
	return { count: records.length, tasks: records };
}

function queryTokens(text) {
	const raw = String(text ?? '').toLowerCase();
	const tokens = new Set();
	for (const word of raw.split(/[\s，。；、：！？,.;:!?()[\]{}"'“”‘’/\\|+*~=<>`]+/)) {
		const value = word.trim();
		if (value.length >= 2) tokens.add(value);
	}
	const compact = raw.replace(/[^一-鿿]/g, '');
	for (let i = 0; i + 2 <= compact.length && i < 40; i += 1) tokens.add(compact.slice(i, i + 2));
	return [...tokens];
}

function scoreNode(node, tokens) {
	const haystack = `${node.id}\n${node.title}\n${(node.tags ?? []).join(' ')}\n${node.body}`.toLowerCase();
	let score = 0;
	for (const token of tokens) {
		if (token.length < 2) continue;
		if (haystack.includes(token)) score += Math.min(6, token.length);
	}
	return score;
}

async function runSearchNodes(app, args, ctx) {
	const blocked = roleGuard(ctx);
	if (blocked) return blocked;
	const query = String(args?.query ?? '').trim();
	if (!query) return { error: 'search_cognition_nodes 需要 query' };
	const limit = Math.max(1, Math.min(8, Number(args?.limit) || 5));
	const tokens = queryTokens(query);
	const graph = await readGraph(app);
	const hits = graph
		.map((node) => ({ node, score: scoreNode(node, tokens) }))
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, limit);
	return {
		query,
		count: hits.length,
		nodes: hits.map(({ node, score }) => ({
			id: node.id,
			level: node.level,
			title: node.title,
			path: node.path,
			tags: (node.tags ?? []).filter((tag) => !/^(core_cognition|category_rule|basic_rule)$/.test(tag)),
			parent: node.parent,
			body: cap(String(node.body ?? ''), 600),
			evidenceTasks: (node.evidence ?? []).map((item) => String(item.task ?? '')).filter(Boolean).slice(0, 8),
			score,
		})),
	};
}

export const ROLE_TOOL_DEFS = [
	{
		name: READ_TASK_RECORD,
		description:
			'只读：按 taskId 读取任务卷宗（目标、计划、摘要、自评错误、反思、用过的工具）。审查草案时用它核对 evidence 里的 taskId 是否真实、错误描述是否与记录一致；省略 task_ids 时返回最近任务。',
		group: 'role',
		parameters: {
			type: 'object',
			properties: {
				reason: { type: 'string', description: '调用意图：为什么核对这些任务记录。必填。' },
				task_ids: {
					type: 'array',
					items: { type: 'string' },
					description: '要核对的任务 id（最多 8 个）；省略时按 limit 返回最近任务',
				},
				limit: { type: 'number', description: `省略 task_ids 时返回最近几条（1–${MAX_RECENT}，默认 5）` },
			},
			required: ['reason'],
			additionalProperties: false,
		},
		async run(app, args, ctx) {
			return runReadTaskRecord(app, args, ctx);
		},
	},
	{
		name: SEARCH_COGNITION_NODES,
		description:
			'只读：按关键词搜索认知图谱节点（Core / Category / Basic），返回标题、层级、正文摘要、父节点与 evidence 任务 id。用于核对草案是否与现有节点重复、父级与横向关联是否成立。',
		group: 'role',
		parameters: {
			type: 'object',
			properties: {
				reason: { type: 'string', description: '调用意图：为什么搜索这些节点。必填。' },
				query: { type: 'string', description: '关键词或一句话描述' },
				limit: { type: 'number', description: '返回条数（1–8，默认 5）' },
			},
			required: ['reason', 'query'],
			additionalProperties: false,
		},
		async run(app, args, ctx) {
			return runSearchNodes(app, args, ctx);
		},
	},
];

/** 在 agent 注册期调用：工具要真实注册进运行时，子 Agent 才能按名字调用。 */
export function registerRoleTools(runtime) {
	if (!runtime || typeof runtime.registerTool !== 'function') return;
	for (const def of ROLE_TOOL_DEFS) runtime.registerTool(def);
}
