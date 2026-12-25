// 架构演化：工具与运行环境问题的独立分类、连续计数与修复记录。
// 认知演化只吸收 logic. / rule.；工具缺陷、平台限制、权限、超时等运行层问题在这里成线，
// 同一具体问题连续出现三次触发修复待办（由 Agent 用 create_agent_tool 处理），
// 修复记录再作为背景交给认知演化审查，帮助它理解自己的边界。

import { appendJsonLine, readJsonFile, readJsonLines, writeJsonFile } from '../../memory/paths.js';
import { emitMemory } from '../../memory/bus.js';
import { flat } from '../text.js';
import { withLock } from './state.js';
import { architectureRepairPath, architectureStatePath } from './paths.js';

export const ARCHITECTURE_TRIGGER_DEFAULT = 3;
const MAX_ISSUES = 60;
const MAX_TASK_IDS = 5;
const RECENT_REPAIRS = 40;

/** 标签 → 架构分类。运行层标签只在原分类内部排障，不跨类合并。 */
const TAG_CATEGORY = {
	'tool.reason_missing': 'tool.defect',
	'tool.not_loaded': 'tool.defect',
	'tool.schema_mismatch': 'tool.schema',
	'tool.timeout': 'env.timeout',
	'tool.permission': 'env.permission',
	'path.not_found': 'env.path',
	'edit.anchor_mismatch': 'env.edit',
	'mcp.connect': 'env.mcp',
	'task.no_end': 'task.lifecycle',
	'context.overflow': 'env.context',
	'env.platform': 'env.platform',
};

export const CATEGORY_LABELS = {
	'tool.missing': '缺少工具',
	'tool.defect': '工具缺陷',
	'tool.schema': '工具参数',
	'env.platform': '环境限制',
	'env.permission': '权限拦截',
	'env.path': '路径问题',
	'env.edit': '编辑锚点',
	'env.mcp': 'MCP 连接',
	'env.timeout': '超时',
	'env.context': '上下文超限',
	'env.issue': '运行环境',
	'task.lifecycle': '任务收尾',
};

export const REPAIR_LABELS = {
	triggered: '已触发修复',
	installed: '已安装工具',
	repaired: '已标记修复',
	'rolled-back': '连续失败已回滚',
};

function emptyState() {
	return { version: 1, seq: 0, issues: {}, updatedAt: '' };
}

function normalizeIssue(raw) {
	if (!raw || typeof raw !== 'object') return null;
	const category = String(raw.category ?? '').trim();
	const target = flat(String(raw.target ?? '').trim(), 80);
	if (!category || !target) return null;
	const label = flat(String(raw.label ?? raw.target ?? ''), 100) || target;
	return {
		category,
		target,
		label,
		streak: Math.max(0, Number(raw.streak) || 0),
		lastSeq: Math.max(0, Number(raw.lastSeq) || 0),
		status: ['observing', 'triggered', 'repaired', 'rolled-back'].includes(raw.status)
			? raw.status
			: 'observing',
		taskIds: (Array.isArray(raw.taskIds) ? raw.taskIds : []).map(String).filter(Boolean).slice(-MAX_TASK_IDS),
		firstAt: String(raw.firstAt ?? ''),
		lastAt: String(raw.lastAt ?? ''),
		lastRepairId: String(raw.lastRepairId ?? ''),
		...(raw.detail ? { detail: flat(String(raw.detail), 200) } : {}),
	};
}

export async function readArchitectureState(app) {
	const value = await readJsonFile(app, architectureStatePath(app), null);
	if (!value || typeof value !== 'object') return emptyState();
	const issues = {};
	for (const [key, raw] of Object.entries(value.issues ?? {})) {
		const issue = normalizeIssue(raw);
		if (issue) issues[String(key)] = issue;
	}
	return {
		version: Math.max(1, Number(value.version) || 1),
		seq: Math.max(0, Number(value.seq) || 0),
		issues,
		updatedAt: String(value.updatedAt ?? ''),
	};
}

async function writeArchitectureState(app, state) {
	// 只保留最近活跃的若干条，避免状态文件无限膨胀。
	const entries = Object.entries(state.issues ?? {}).sort(
		(a, b) => String(b[1]?.lastAt ?? '').localeCompare(String(a[1]?.lastAt ?? '')),
	);
	const issues = Object.fromEntries(entries.slice(0, MAX_ISSUES));
	const value = { ...state, issues, updatedAt: new Date().toISOString() };
	await writeJsonFile(app, architectureStatePath(app), value);
	return value;
}

function issueKey(category, target) {
	return `${category}|${target}`;
}

/**
 * 从一次 task_end 里抽取架构问题。
 * 反馈（feedback）只取结构化的工具/环境建议；excluded 只认运行层标签。
 */
export function extractArchitectureIssues(record, excluded = []) {
	const taskId = String(record?.taskId ?? '');
	const issues = new Map();
	const push = (category, target, label, detail = '') => {
		const name = flat(String(target ?? '').trim(), 80);
		if (!name) return;
		const key = issueKey(category, name);
		if (issues.has(key)) return;
		issues.set(key, {
			key,
			category,
			target: name,
			label: flat(String(label ?? name), 100) || name,
			detail: flat(String(detail ?? ''), 200),
			taskId,
		});
	};
	const feedback = Array.isArray(record?.evolutionFeedback) ? record.evolutionFeedback : [];
	for (const item of feedback) {
		if (!item || typeof item !== 'object') continue;
		const type = String(item.type ?? '');
		if (type === 'suggested_tool') {
			const name = flat(String(item.name || item.tool || '').trim(), 80);
			push('tool.missing', name, name, item.purpose || item.detail || '');
		} else if (type === 'tool_issue') {
			const name = flat(String(item.tool || item.name || '工具').trim(), 80) || '工具';
			push('tool.defect', name, name, item.detail || item.purpose || '');
		} else if (type === 'environment') {
			const name = flat(String(item.tool || item.detail || item.purpose || '运行环境').trim(), 80) || '运行环境';
			push('env.issue', name, name, item.detail || '');
		}
	}
	for (const item of Array.isArray(excluded) ? excluded : []) {
		const tag = String(item?.tag ?? '').trim();
		const category = TAG_CATEGORY[tag];
		if (!category) continue;
		push(category, tag, tag, item?.raw ?? '');
	}
	return [...issues.values()];
}

/**
 * 记录一次任务的架构问题；同一具体问题连续出现在相邻任务里才累计。
 * 达到阈值时产出修复记录并进入 triggered 状态，等待 Agent 用 create_agent_tool 处理。
 */
export async function observeArchitecture(app, { record, excluded = [], triggerCount } = {}) {
	if (!app) return { triggered: [], observed: [] };
	return withLock('evolve:architecture', async () => {
		const threshold = Math.max(1, Number(triggerCount) || ARCHITECTURE_TRIGGER_DEFAULT);
		const state = await readArchitectureState(app);
		state.seq += 1;
		const seq = state.seq;
		const observed = extractArchitectureIssues(record, excluded);
		const now = new Date().toISOString();
		const taskId = String(record?.taskId ?? '');
		const triggered = [];
		const touched = new Set();

		for (const event of observed) {
			const existing = state.issues[event.key];
			const issue = existing ?? normalizeIssue({
				category: event.category,
				target: event.target,
				label: event.label,
				streak: 0,
				lastSeq: 0,
				status: 'observing',
				taskIds: [],
				firstAt: now,
				lastAt: now,
			});
			if (!issue) continue;
			// 连续：上一次出现必须就是上一个任务；中间隔过一次就重新计数。
			issue.streak = issue.lastSeq === seq - 1 ? issue.streak + 1 : 1;
			issue.lastSeq = seq;
			issue.lastAt = now;
			issue.label = event.label || issue.label;
			if (event.detail) issue.detail = event.detail;
			if (taskId && !issue.taskIds.includes(taskId)) issue.taskIds = [...issue.taskIds, taskId].slice(-MAX_TASK_IDS);
			if (issue.streak >= threshold && issue.status !== 'triggered') {
				issue.status = 'triggered';
				const repairId = event.key;
				issue.lastRepairId = repairId;
				triggered.push({ ...issue, key: event.key, repairId });
				await appendJsonLine(app, architectureRepairPath(app), {
					at: now,
					type: 'triggered',
					repairId,
					category: issue.category,
					target: issue.target,
					label: issue.label,
					streak: issue.streak,
					taskIds: issue.taskIds,
					detail: issue.detail ?? '',
				});
			}
			state.issues[event.key] = issue;
			touched.add(event.key);
		}

		await writeArchitectureState(app, state);
		return { triggered, observed: observed.map((item) => item.key), touched: [...touched] };
	});
}

/** 最近修复记录；读最近两个月的 JSONL，按时间倒序。 */
export async function recentArchitectureRepairs(app, limit = 12) {
	if (!app) return [];
	const now = new Date();
	const months = [now, new Date(now.getFullYear(), now.getMonth() - 1, 1)];
	const rows = [];
	for (const date of months) {
		const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
		const items = await readJsonLines(app, architectureRepairPath(app, month)).catch(() => []);
		rows.push(...items);
	}
	return rows
		.filter((item) => item && typeof item === 'object')
		.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
		.slice(0, Math.max(1, limit));
}

function issueLine(issue) {
	const category = CATEGORY_LABELS[issue.category] ?? issue.category;
	const detail = issue.detail ? `：${flat(issue.detail, 100)}` : '';
	return `- [${category}] ${issue.label || issue.target}（连续 ${issue.streak} 次，最近任务 ${issue.taskIds?.slice(-1)[0] ?? '—'}）${detail} repair_id="${issue.key ?? issue.lastRepairId}"`;
}

/** 运行开始时注入给 Agent 的修复待办；没有触发项时返回空串。 */
export async function buildArchitecturePrompt(app) {
	const state = await readArchitectureState(app);
	const pending = Object.entries(state.issues)
		.filter(([, issue]) => issue.status === 'triggered')
		.sort((a, b) => String(b[1]?.lastAt ?? '').localeCompare(String(a[1]?.lastAt ?? '')))
		.slice(0, 3)
		.map(([key, issue]) => ({ ...issue, key }));
	if (!pending.length) return '';
	return [
		'<architecture_repairs>',
		`以下工具 / 环境问题连续出现 ${ARCHITECTURE_TRIGGER_DEFAULT} 次，已触发架构修复。它们不进入认知标签状态机，修复记录会后置交给认知演化参考。`,
		...pending.map(issueLine),
		'修复方式：先 load_tools 载入 create_agent_tool，再调用它创建或修正工具，参数里带上对应 repair_id；不要用 writeFile 直接改 home/lib/agent-tools。',
		'</architecture_repairs>',
	].join('\n');
}

/** 交给认知审查的背景：只给摘要，不给运行层错误细节。 */
export async function buildArchitectureContext(app, limit = 6) {
	const repairs = await recentArchitectureRepairs(app, limit);
	if (!repairs.length) return '';
	const lines = repairs.map((item) => {
		const when = String(item.at ?? '').slice(0, 16).replace('T', ' ');
		const category = CATEGORY_LABELS[item.category] ?? item.category ?? '架构';
		const status = REPAIR_LABELS[item.type] ?? item.type ?? '';
		const tool = item.toolName ? ` → ${item.toolName}` : '';
		return `- ${when} [${category}] ${item.label || item.target || '—'}${tool}：${status}${item.note ? `（${flat(item.note, 120)}）` : ''}`;
	});
	return lines.join('\n');
}

/** Agent 安装工具后回填修复记录，并让对应问题退出待办。 */
export async function markArchitectureRepaired(app, { repairId, toolName, note = '' } = {}) {
	const key = String(repairId ?? '').trim();
	if (!app || !key) return false;
	return withLock('evolve:architecture', async () => {
		const state = await readArchitectureState(app);
		const issue = state.issues[key];
		if (!issue) return false;
		issue.status = 'repaired';
		issue.streak = 0;
		issue.lastRepairId = key;
		issue.lastAt = new Date().toISOString();
		await writeArchitectureState(app, state);
		await appendJsonLine(app, architectureRepairPath(app), {
			at: issue.lastAt,
			// 经 create_agent_tool 装了工具才算「已安装工具」，否则只记「已标记修复」。
			type: String(toolName ?? '').trim() ? 'installed' : 'repaired',
			repairId: key,
			category: issue.category,
			target: issue.target,
			label: issue.label,
			toolName: String(toolName ?? ''),
			note: flat(String(note ?? ''), 200),
		});
		emitMemory({
			type: 'architecture-repaired',
			repairId: key,
			category: issue.category,
			target: issue.target,
			label: issue.label,
			toolName: String(toolName ?? ''),
		});
		return true;
	});
}

/** 新工具连续崩溃被回滚时写入记录，供排查与认知演化参考。 */
export async function recordArchitectureRollback(app, { toolName, error = '', repairId = '' } = {}) {
	if (!app) return false;
	const name = String(toolName ?? '').trim();
	if (!name) return false;
	const now = new Date().toISOString();
	await appendJsonLine(app, architectureRepairPath(app), {
		at: now,
		type: 'rolled-back',
		repairId: String(repairId ?? ''),
		category: 'tool.defect',
		target: name,
		label: name,
		toolName: name,
		note: flat(String(error ?? ''), 200),
	});
	emitMemory({
		type: 'architecture-rolled-back',
		repairId: String(repairId ?? ''),
		category: 'tool.defect',
		target: name,
		label: name,
		error: flat(String(error ?? ''), 200),
	});
	return true;
}

export { RECENT_REPAIRS };
