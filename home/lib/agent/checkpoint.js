// 断点续传与长任务分治：
// - 每次工具成功后在 home/system/checkpoints/<task_id>.json 落一份轻量存档；
// - 启动时扫描残留存档，由灵动岛提示恢复；
// - 计划超过 5 步时写 <task_id>_plan.md，按勾选进度把上下文收窄到当前步骤。
//
// 注意内核顺序：onToolResult 在「assistant tool_calls 已入列、tool 结果尚未入列」时触发，
// 所以存档里的 messages 必须先补齐工具结果，再按完整 assistant + tool 组截断。

import { ensureFolder, normalizeVaultPath, readText } from './vault-io.js';
import { homeDir } from '../memory/paths.js';
import { INTERNAL_TOOLS } from './tool-registry.js';
import { flat } from './text.js';
import {
	applyProgress,
	graphFromItems,
	normalizePlan,
	planNodeView,
	planProgressLine,
	readyIds,
	toPlanItems,
} from './plan-graph.js';

const ID_RE = /^[A-Za-z0-9._-]+$/;
const MAX_MESSAGES = 12;
const MAX_TOTAL_CHARS = 14000;
const TOOL_CHARS = 1200;
const TEXT_CHARS = 3000;
const PLAN_THRESHOLD = 5;
const TRACE_STEPS = 10;
const MIN_AGE_MS = 15000;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PLAN_WRITE_TOOLS = new Set(['writeFile', 'editFile', 'appendToNote']);
const CHECKPOINT_SKIP_TOOLS = new Set(['load_tools', 'task_end', 'plan_select', 'plan_done', 'plan_skip']);

export function checkpointsDir(app) {
	return `${homeDir(app)}/system/checkpoints`;
}

function safeId(value) {
	const id = String(value ?? '').trim();
	return ID_RE.test(id) ? id : '';
}

export function checkpointPath(app, taskId) {
	const id = safeId(taskId);
	if (!id) throw new Error(`任务 id 不合法：${taskId}`);
	return `${checkpointsDir(app)}/${id}.json`;
}

export function planFilePath(app, taskId) {
	const id = safeId(taskId);
	if (!id) throw new Error(`任务 id 不合法：${taskId}`);
	return `${checkpointsDir(app)}/${id}_plan.md`;
}

/* ------------------------------------------------------------------ */
/* 消息整理                                                           */
/* ------------------------------------------------------------------ */

function cloneMessage(message) {
	try {
		return JSON.parse(JSON.stringify(message));
	} catch {
		return { role: message?.role ?? 'user', content: String(message?.content ?? '') };
	}
}

function trimContent(message) {
	const limit = message.role === 'tool' ? TOOL_CHARS : TEXT_CHARS;
	const content = typeof message.content === 'string' ? message.content : String(message.content ?? '');
	if (content.length <= limit) return message;
	return { ...message, content: `${content.slice(0, limit)}\n\n[断点存档已截断 ${content.length - limit} 字符]` };
}

/**
 * 只保留结构完整的对话：assistant.tool_calls 必须配齐全部 tool 结果，
 * 否则从这一组开始截断（连同其后的消息），避免恢复时发出一条没有结果的 tool_calls。
 */
export function normalizeCheckpointMessages(messages, options = {}) {
	const maxMessages = Math.max(2, Number(options.maxMessages) || MAX_MESSAGES);
	const source = (Array.isArray(messages) ? messages : []).filter(
		(message) => message && typeof message === 'object' && message.role !== 'system',
	);
	const groups = [];
	let i = 0;
	while (i < source.length) {
		const message = source[i];
		if (message.role === 'user') {
			groups.push([cloneMessage(message)]);
			i += 1;
			continue;
		}
		if (message.role === 'assistant') {
			const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
			if (calls.length === 0) {
				groups.push([cloneMessage(message)]);
				i += 1;
				continue;
			}
			const ids = calls.map((call) => String(call?.id ?? '')).filter(Boolean);
			const results = new Map();
			let j = i + 1;
			while (j < source.length && source[j].role === 'tool') {
				results.set(String(source[j].tool_call_id ?? ''), source[j]);
				j += 1;
			}
			if (ids.length === 0 || !ids.every((id) => results.has(id))) break;
			groups.push([cloneMessage(message), ...ids.map((id) => cloneMessage(results.get(id)))]);
			i = j;
			continue;
		}
		// 孤立的 tool 消息没有对应的 assistant 调用，直接跳过。
		i += 1;
	}
	let total = 0;
	let start = groups.length;
	while (start > 0) {
		const count = groups.length - start;
		if (count >= maxMessages) break;
		const chars = groups[start - 1].reduce((sum, message) => sum + String(message.content ?? '').length, 0);
		if (count > 0 && total + chars > MAX_TOTAL_CHARS) break;
		total += chars;
		start -= 1;
	}
	return groups.slice(start).flat().map(trimContent);
}

/** onToolResult 触发时，内核还没把本次结果放进 messages；这里先补齐再交给存档。 */
function messagesWithResult(run, id, text) {
	const live = Array.isArray(run?.liveMessages) ? run.liveMessages : [];
	const messages = live.map(cloneMessage);
	const present = new Map();
	for (const message of messages) {
		if (message?.role === 'tool' && message.tool_call_id) {
			present.set(String(message.tool_call_id), message);
		}
	}
	if (id) present.set(String(id), { role: 'tool', tool_call_id: String(id), content: String(text ?? '') });
	const last = [...messages].reverse().find(
		(message) => message?.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0,
	);
	if (last) {
		const ids = last.tool_calls.map((call) => String(call?.id ?? '')).filter(Boolean);
		if (ids.every((callId) => present.has(callId))) {
			const existing = new Set(
				messages
					.filter((message) => message?.role === 'tool')
					.map((message) => String(message.tool_call_id ?? '')),
			);
			for (const callId of ids) {
				if (existing.has(callId)) continue;
				const result = present.get(callId);
				messages.push({ role: 'tool', tool_call_id: callId, content: String(result?.content ?? '') });
			}
		}
	}
	return messages;
}

/* ------------------------------------------------------------------ */
/* 计划文件                                                            */
/* ------------------------------------------------------------------ */

const PLAN_ID_RE = /^[A-Za-z0-9._-]+$/;

function plainStep(value) {
	return String(value ?? '')
		.replace(/^\s*(?:[-*]\s*)?(?:\[[ xX]\]\s*)?/, '')
		.replace(/^\d+[.、)]\s*/, '')
		.trim();
}

function depListOf(value) {
	return String(value ?? '')
		.split(/[,，;；\s]+/)
		.map((item) => item.trim())
		.filter(Boolean);
}

/** 解析一行计划。DAG 行形如 `- [ ] s1 | 第一步 | depends: s2, s3`。 */
function parsePlanLine(label, done) {
	const parts = String(label ?? '').split('|').map((item) => item.trim());
	if (parts.length >= 2 && PLAN_ID_RE.test(parts[0]) && parts[0].length <= 40) {
		let textParts = parts.slice(1);
		let dependsOn = [];
		const depIndex = textParts.findIndex((part) => /^depends?\s*:/i.test(part));
		if (depIndex >= 0) {
			dependsOn = depListOf(textParts[depIndex].replace(/^depends?\s*:\s*/i, ''));
			textParts = textParts.slice(0, depIndex);
		}
		const text = plainStep(textParts.join(' | ').trim());
		if (text) return { id: parts[0], text, dependsOn, done };
	}
	const text = plainStep(label);
	return text ? { text, done } : null;
}

/** 解析 `- [x] 步骤` 清单；没有清单时退回初始 planItems。 */
export function parsePlanText(text, fallbackItems = []) {
	const parsed = [];
	for (const line of String(text ?? '').split(/\r?\n/)) {
		const match = /^\s*[-*]\s*\[([ xX])\]\s*(.+?)\s*$/.exec(line);
		if (!match) continue;
		const item = parsePlanLine(match[2], match[1].toLowerCase() === 'x');
		if (item) parsed.push(item);
	}
	const items = parsed.length
		? parsed
		: (Array.isArray(fallbackItems) ? fallbackItems : []).map((item) => ({ text: String(item), done: false })).filter((item) => item.text);
	const completed = items.filter((item) => item.done).map((item) => item.text);
	const current = items.find((item) => !item.done)?.text ?? '';
	const nodes = parsed.some((item) => item.id)
		? parsed.filter((item) => item.id).map((item) => ({
				id: item.id,
				text: item.text,
				dependsOn: item.dependsOn ?? [],
				done: item.done,
			}))
		: null;
	return { items, completed, current, total: items.length, done: items.length > 0 && !current, ...(nodes ? { nodes } : {}) };
}

export function buildPlanMarkdown(task, items) {
	const goal = flat(String(task?.goal ?? ''), 120) || '未命名任务';
	const lines = [
		`# 任务计划 · ${goal}`,
		'',
		`- 任务 ID：${task?.taskId ?? ''}`,
		`- 创建时间：${new Date().toISOString()}`,
		'- 用法：完成一步后把对应行改成 `- [x]`；系统会据此把上下文收窄到下一步。',
		'',
		'## 步骤',
		'',
	];
	items.forEach((item, index) => {
		lines.push(`- [ ] ${index + 1}. ${item}`);
	});
	return `${lines.join('\n')}\n`;
}

/** DAG 计划文件的镜像：id 与依赖都写进去，勾选只作为进度提示。 */
export function buildDagPlanMarkdown(task, graph) {
	const goal = flat(String(task?.goal ?? ''), 120) || '未命名任务';
	const lines = [
		`# 任务计划 · ${goal}`,
		'',
		`- 任务 ID：${task?.taskId ?? ''}`,
		`- 创建时间：${new Date().toISOString()}`,
		'- 模式：有向无环图（DAG）',
		'- 用法：完成一步后用 plan_done 标记，顺序不对时用 plan_skip 说明原因；本文件是镜像，权威状态在计划图。',
		'',
		'## 步骤',
		'',
	];
	for (const node of graph?.nodes ?? []) {
		const box = node.status === 'done' ? 'x' : ' ';
		const deps = node.dependsOn?.length ? ` | depends: ${node.dependsOn.join(', ')}` : '';
		const note = node.status === 'skipped' ? `（已跳过${node.skipReason ? `：${node.skipReason}` : ''}）` : '';
		lines.push(`- [${box}] ${node.id} | ${node.text}${note}${deps}`);
	}
	return `${lines.join('\n')}\n`;
}

/** 计划超过阈值时创建 {task_id}_plan.md；已存在则保留原进度。 */
export async function ensurePlanFile(app, task, items = [], options = {}) {
	const path = planFilePath(app, task?.taskId);
	await ensureFolder(app, checkpointsDir(app));
	const adapter = app.vault.adapter;
	if (!(await adapter.exists(path))) {
		const graph = options.graph;
		await adapter.write(path, graph?.nodes?.length ? buildDagPlanMarkdown(task, graph) : buildPlanMarkdown(task, items));
	}
	return path;
}

/** 计划图推进后重写镜像文件；只有已经登记了计划文件的长任务才写。 */
export async function updatePlanFile(app, task, graph) {
	const path = String(task?.planFile ?? '').trim();
	if (!app || !path || !graph?.nodes?.length) return '';
	await ensureFolder(app, checkpointsDir(app));
	await app.vault.adapter.write(path, buildDagPlanMarkdown(task, graph));
	return path;
}

/** 从存档或任务对象重建长任务状态；供恢复时使用。 */
export async function hydrateLongPlan(app, task) {
	const path = String(task?.planFile ?? task?.plan_file ?? '').trim();
	const items = Array.isArray(task?.planItems) ? task.planItems.map((item) => String(item)) : [];
	let graph = null;
	if (task?.planDag?.nodes?.length) {
		graph = normalizePlan(task.planDag, { mode: task.planDag.mode, active: task.planDag.active });
	} else if (Array.isArray(task?.planNodes) && task.planNodes.length) {
		graph = normalizePlan({ nodes: task.planNodes }, { active: task.activeStep ?? task.active_step });
	} else if (items.length) {
		graph = graphFromItems(items);
	}
	if (!graph?.nodes?.length) return null;
	if (!graph.ok) graph = graphFromItems(items);
	if (graph.nodes.length <= PLAN_THRESHOLD) return null;
	if (!path) return null;
	let progress = parsePlanText('', items);
	try {
		progress = parsePlanText(await readText(app, path), items);
	} catch {
		/* 计划文件缺失时按初始清单重来 */
	}
	if (progress.nodes?.length) {
		applyProgress(graph, progress.nodes);
	} else {
		// 旧式计划文件没有 id：按文本对齐勾选状态。
		const idByText = new Map(graph.nodes.map((node) => [node.text, node.id]));
		applyProgress(
			graph,
			progress.items
				.map((item) => ({ id: idByText.get(item.text), done: item.done }))
				.filter((item) => item.id),
		);
	}
	const doneNodes = graph.nodes.filter((node) => node.status === 'done');
	const active = graph.active ? graph.nodes.find((node) => node.id === graph.active) : null;
	const nextReady = readyIds(graph)[0];
	const currentStep = active?.text ?? (nextReady ? graph.nodes.find((node) => node.id === nextReady)?.text : '') ?? '';
	return {
		path,
		goal: String(task?.goal ?? ''),
		graph,
		items: toPlanItems(graph),
		completed: doneNodes.map((node) => node.text),
		completedCount: doneNodes.length,
		currentStep,
		total: graph.nodes.length,
		collapsePending: false,
	};
}

/**
 * 模型刚改过计划文件：重新读勾选进度；完成数增加时标记下一轮收窄上下文。
 * 只认 writeFile / editFile / appendToNote 且目标正好是计划文件。
 */
export async function notePlanOutcome(run, event) {
	const plan = run?.longPlan;
	if (!plan?.path || !PLAN_WRITE_TOOLS.has(String(event?.name ?? ''))) return false;
	let path = '';
	try {
		path = normalizeVaultPath(event?.args?.path ?? '');
	} catch {
		return false;
	}
	if (!path || path !== plan.path) return false;
	let progress;
	try {
		progress = parsePlanText(await readText(run.app, plan.path), plan.items);
	} catch {
		return false;
	}
	const before = Number(plan.completedCount) || 0;
	if (plan.graph?.nodes?.length) {
		if (progress.nodes?.length) {
			applyProgress(plan.graph, progress.nodes);
		} else {
			const idByText = new Map(plan.graph.nodes.map((node) => [node.text, node.id]));
			applyProgress(
				plan.graph,
				progress.items
					.map((item) => ({ id: idByText.get(item.text), done: item.done }))
					.filter((item) => item.id),
			);
		}
		const doneNodes = plan.graph.nodes.filter((node) => node.status === 'done');
		const active = plan.graph.active ? plan.graph.nodes.find((node) => node.id === plan.graph.active) : null;
		const nextReady = readyIds(plan.graph)[0];
		plan.items = toPlanItems(plan.graph);
		plan.completed = doneNodes.map((node) => node.text);
		plan.completedCount = doneNodes.length;
		plan.currentStep =
			active?.text ?? (nextReady ? plan.graph.nodes.find((node) => node.id === nextReady)?.text : '') ?? '';
		plan.total = plan.graph.nodes.length;
		run.emit?.({
			type: 'plan-graph',
			path: plan.path,
			nodes: planNodeView(plan.graph),
			active: plan.graph.active,
			ready: readyIds(plan.graph),
		});
	} else {
		plan.items = progress.items.map((item) => item.text);
		plan.completed = progress.completed;
		plan.completedCount = progress.completed.length;
		plan.currentStep = progress.current;
		plan.total = progress.total;
	}
	if (plan.completedCount <= before) return false;
	plan.collapsePending = true;
	run.emit?.({
		type: 'plan-step',
		path: plan.path,
		completed: plan.completedCount,
		total: plan.total,
		current: plan.currentStep,
	});
	return true;
}

/** 收窄后的上下文：目标 + 已完成 + 当前步骤 + 计划文件位置。 */
export function longPlanLedger(plan) {
	if (!plan?.path) return null;
	const completed = Array.isArray(plan.completed) ? plan.completed : [];
	const graph = plan.graph;
	const lines = [
		'<long_task>',
		`目标：${plan.goal || '（未命名）'}`,
		`计划文件：${plan.path}`,
		`进度：${completed.length}/${plan.total || plan.items?.length || completed.length}`,
		completed.length ? `已完成：\n${completed.map((item) => `- ✓ ${item}`).join('\n')}` : '已完成：（无）',
	];
	if (graph?.nodes?.length) {
		lines.push(
			`计划图：${graph.nodes.map((node) => `${node.id}${node.status === 'done' ? '✓' : node.status === 'skipped' ? '–' : node.status === 'active' ? '▶' : '○'}${node.text}`).join(' · ')}`,
			planProgressLine(graph),
		);
	}
	lines.push(
		plan.currentStep ? `当前步骤：${plan.currentStep}` : '当前步骤：全部完成，准备收尾',
		'',
		graph?.nodes?.length
			? '只处理当前步骤，不要重复已完成的步骤。完成当前步骤后调用 plan_done（step_id 填步骤 id）；顺序不对时用 plan_skip 说明原因。计划文件只是镜像，需要细节时再读它或相关笔记。'
			: '只处理当前步骤，不要重复已完成的步骤。完成当前步骤后，用 editFile 把计划文件中对应行改成 `- [x]`（未载入时先 load_tools），系统会把上下文收窄到下一步。需要细节时再读计划文件或相关笔记。',
		'</long_task>',
	);
	return [
		{ role: 'user', content: lines.filter(Boolean).join('\n') },
		{ role: 'assistant', content: '收到，只执行当前步骤；完成后推进计划图。' },
	];
}

/* ------------------------------------------------------------------ */
/* 存档读写                                                            */
/* ------------------------------------------------------------------ */

function traceSummary(trace) {
	const rows = [];
	for (const item of Array.isArray(trace) ? trace : []) {
		const tool = String(item?.tool ?? '');
		if (!tool || INTERNAL_TOOLS.has(tool)) continue;
		rows.push({
			tool,
			target: flat(String(item?.target ?? ''), 100),
			reason: flat(String(item?.reason ?? ''), 120),
			ok: item?.ok !== false,
		});
	}
	return rows.slice(-TRACE_STEPS);
}

function completedFromTrace(trace) {
	return traceSummary(trace)
		.filter((item) => item.ok)
		.slice(-8)
		.map((item) => `${item.tool}${item.target ? `(${item.target})` : ''} — ${item.reason || '已完成'}`);
}

/**
 * 写一份存档。调用方负责判断「成功、非 task_end / load_tools」。
 * @param {object} run createVaultAgent 的运行对象
 * @param {{ id?: string, text?: string, step?: number }} outcome
 */
export async function saveCheckpoint(run, outcome = {}) {
	const app = run?.app;
	const taskId = String(run?.taskId ?? '');
	if (!app || !safeId(taskId)) return false;
	const lifecycle = run?.lifecycle;
	if (!lifecycle?.started || lifecycle.ended) return false;
	const plan = run.longPlan;
	const graph = plan?.graph ?? run.lifecycle?.planGraph ?? null;
	const graphItems = graph?.nodes?.length ? toPlanItems(graph) : null;
	const graphDone = graph?.nodes?.length ? graph.nodes.filter((node) => node.status === 'done').map((node) => node.text) : null;
	const activeNode = graph?.active ? graph.nodes.find((node) => node.id === graph.active) : null;
	const messages = normalizeCheckpointMessages(
		messagesWithResult(run, outcome.id, outcome.text),
	);
	const payload = {
		task_id: taskId,
		start_time: new Date(Number(run.startedAt) || Date.now()).toISOString(),
		updated_at: new Date().toISOString(),
		session_id: String(run.sessionId ?? ''),
		// 当前分支叶：恢复时先回到这个节点，再补上尚未落成节点的存档消息。
		leaf_id: String(typeof run.getLeafId === 'function' ? run.getLeafId() ?? '' : ''),
		goal: String(run.goal ?? ''),
		current_plan: graphItems ?? (plan?.items?.length ? plan.items.map(String) : (run.planItems ?? []).map(String)),
		completed_steps: graphDone ?? (plan?.completed?.length ? plan.completed.map(String) : completedFromTrace(lifecycle.trace)),
		current_step: String(graph?.nodes?.length ? activeNode?.text ?? plan?.currentStep ?? '' : plan?.currentStep ?? ''),
		plan_file: String(plan?.path ?? ''),
		...(graphItems ? { plan_nodes: graph.nodes.map((node) => ({ ...node, dependsOn: [...(node.dependsOn ?? [])] })) } : {}),
		...(graph ? { active_step: String(graph.active ?? '') } : {}),
		trace: traceSummary(lifecycle.trace),
		messages,
	};
	const path = checkpointPath(app, taskId);
	await ensureFolder(app, checkpointsDir(app));
	await app.vault.adapter.write(path, `${JSON.stringify(payload, null, '\t')}\n`);
	return true;
}

export async function removeCheckpoint(app, taskId) {
	const id = safeId(taskId);
	if (!app || !id) return false;
	const adapter = app.vault.adapter;
	const path = checkpointPath(app, id);
	try {
		if (await adapter.exists(path)) {
			await adapter.remove(path);
			return true;
		}
	} catch {
		/* 删除失败不影响任务收尾 */
	}
	return false;
}

/** 读取全部可用存档，按更新时间倒序。损坏或缺少 task_id 的 JSON 直接跳过。 */
export async function listCheckpoints(app) {
	if (!app) return [];
	const adapter = app.vault.adapter;
	const dir = checkpointsDir(app);
	let listing;
	try {
		listing = await adapter.list(dir);
	} catch {
		return [];
	}
	const rows = [];
	for (const path of listing.files ?? []) {
		if (!path.endsWith('.json')) continue;
		try {
			const data = JSON.parse(await adapter.read(path));
			if (!data || typeof data !== 'object') continue;
			const taskId = String(data.task_id ?? '').trim();
			if (!safeId(taskId)) continue;
			rows.push({
				...data,
				task_id: taskId,
				path,
				updated_at: String(data.updated_at || data.start_time || ''),
			});
		} catch {
			/* 半截写入或非存档 JSON：忽略 */
		}
	}
	rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
	return rows;
}

export function checkpointAge(checkpoint, now = Date.now()) {
	const stamp = Date.parse(String(checkpoint?.updated_at || checkpoint?.start_time || ''));
	return Number.isFinite(stamp) ? Math.max(0, now - stamp) : Infinity;
}

/** 启动恢复候选：避开刚写入的活跃存档，也跳过太旧的残留。 */
export function isCheckpointCandidate(checkpoint, options = {}) {
	const minAge = Math.max(0, Number(options.minAgeMs) || MIN_AGE_MS);
	const maxAge = Math.max(minAge, Number(options.maxAgeMs) || MAX_AGE_MS);
	const age = checkpointAge(checkpoint, Number(options.now) || Date.now());
	return age >= minAge && age <= maxAge;
}

export function checkpointTitle(checkpoint) {
	return flat(String(checkpoint?.goal ?? ''), 80) || String(checkpoint?.task_id ?? '未命名任务');
}

/* ------------------------------------------------------------------ */
/* 恢复                                                                */
/* ------------------------------------------------------------------ */

/** 用存档里保存的任务信息重建 task 对象；沿用原 task_id，收尾时写同一条任务记录。 */
export function taskFromCheckpoint(checkpoint, sessionId = '') {
	const items = Array.isArray(checkpoint?.current_plan)
		? checkpoint.current_plan.map((item) => String(item)).filter(Boolean)
		: [];
	const startedAt = Date.parse(String(checkpoint?.start_time ?? ''));
	let graph = null;
	if (Array.isArray(checkpoint?.plan_nodes) && checkpoint.plan_nodes.length) {
		graph = normalizePlan({ nodes: checkpoint.plan_nodes }, { active: checkpoint.active_step });
	}
	if (!graph || !graph.ok) graph = graphFromItems(items, { active: checkpoint?.active_step });
	if (!checkpoint?.plan_nodes && graph?.nodes?.length) {
		const completed = new Set(
			(Array.isArray(checkpoint?.completed_steps) ? checkpoint.completed_steps : []).map((item) => String(item)),
		);
		if (completed.size) {
			const idByText = new Map(graph.nodes.map((node) => [node.text, node.id]));
			applyProgress(
				graph,
				[...completed]
					.map((text) => ({ id: idByText.get(text), done: true }))
					.filter((item) => item.id),
			);
		}
	}
	const planItems = graph?.nodes?.length ? toPlanItems(graph) : items;
	return {
		taskId: String(checkpoint?.task_id ?? ''),
		enabled: true,
		source: 'resume',
		sessionId,
		startedAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
		goal: flat(String(checkpoint?.goal ?? ''), 120),
		plan: planItems.join('；'),
		planItems,
		planDag: graph?.nodes?.length ? graph : null,
		planNodes: graph?.nodes?.length ? graph.nodes : [],
		activeStep: graph?.active ?? '',
		planFile: String(checkpoint?.plan_file ?? ''),
		difficulty: '未知',
		environment: null,
		snapshots: [],
		trigger: {
			kind: 'resume',
			ruleId: 'checkpoint',
			ruleName: '断点续传',
			entry: 'checkpoint',
			action: '恢复',
			path: String(checkpoint?.path ?? ''),
			message: flat(String(checkpoint?.goal ?? ''), 120),
		},
		started: true,
		ended: false,
		record: null,
	};
}

/** 注入系统提示的恢复说明；同时把存档里的进度交给模型，避免重复已完成步骤。 */
export function resumeBlock(checkpoint, { startedText = '' } = {}) {
	const items = Array.isArray(checkpoint?.current_plan) ? checkpoint.current_plan : [];
	const completed = Array.isArray(checkpoint?.completed_steps) ? checkpoint.completed_steps : [];
	const graph = Array.isArray(checkpoint?.plan_nodes) && checkpoint.plan_nodes.length
		? normalizePlan({ nodes: checkpoint.plan_nodes }, { active: checkpoint.active_step })
		: null;
	const lines = [
		'<resume>',
		'系统检测到断点，请接着刚才的状态继续执行。',
		`任务 ID：${checkpoint?.task_id ?? ''}`,
		startedText ? `开始时间：${startedText}` : '',
		checkpoint?.goal ? `目标：${checkpoint.goal}` : '',
	];
	if (graph?.nodes?.length) {
		lines.push(
			'计划图：',
			...planNodeView(graph).map((node) => {
				const deps = node.dependsOn.length ? `（依赖：${node.dependsOn.join('、')}）` : '';
				const skipped = node.status === 'skipped' && node.skipReason ? `，跳过原因：${node.skipReason}` : '';
				return `- [${node.status === 'done' ? 'x' : ' '}] ${node.id} ${node.text}${deps}${skipped}`;
			}),
			planProgressLine(graph),
			completed.length ? `已完成：\n${completed.map((item) => `- ✓ ${item}`).join('\n')}` : '已完成：（无）',
			graph.active ? `当前步骤：${graph.active}` : '',
			checkpoint?.plan_file ? `计划文件：${checkpoint.plan_file}（镜像；用 plan_done / plan_skip 推进）` : '',
			'先确认相关文件的当前状态，不要重复已经完成的步骤；写操作前若提示多个可执行步骤，用 plan_select 选定；结束时先推进计划图，再调用 task_end。',
		);
	} else {
		lines.push(
			items.length ? `计划：\n${items.map((item, index) => `${index + 1}. ${item}`).join('\n')}` : '',
			completed.length ? `已完成：\n${completed.map((item) => `- ✓ ${item}`).join('\n')}` : '已完成：（无）',
			checkpoint?.current_step ? `当前步骤：${checkpoint.current_step}` : '',
			checkpoint?.plan_file ? `计划文件：${checkpoint.plan_file}（完成一步后把该行改成 \`- [x]\`）` : '',
			'先确认相关文件的当前状态，不要重复已经完成的步骤；继续遵守 task 相关规则，结束时调用 task_end。',
		);
	}
	lines.push('</resume>');
	return lines.filter(Boolean).join('\n');
}

export { PLAN_THRESHOLD, MIN_AGE_MS, MAX_AGE_MS, CHECKPOINT_SKIP_TOOLS };
