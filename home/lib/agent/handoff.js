// 新任务交接：把上一任务的 task_end 摘要压成一段 <previous_task>，带进新会话。
// 旧会话与 JSONL 原样保留；交接块只注入新会话的第一条用户消息，随后清掉待用文件。

import { readTrack } from '../memory/facts.js';
import { ensureFolder, normalizeVaultPath } from './vault-io.js';
import { agentHomeDir } from './budget.js';
import { flat } from './text.js';

const PENDING_REL = 'system/data/agent-handoff.json';
const MAX_CHARS = 1000;
const MAX_PATHS = 6;
const MAX_ERRORS = 4;
const READ_CHARS = 4000000;

function pendingPath(app) {
	return `${agentHomeDir(app)}/${PENDING_REL}`;
}

function taskIdOf(row) {
	return String(row?.taskId ?? '').trim();
}

/** 从 trace 里挑出能当「关键路径」看的 target：带目录或扩展名，排除工具名。 */
function keyPaths(trace) {
	const seen = new Set();
	for (const entry of Array.isArray(trace) ? trace : []) {
		const target = String(entry?.target ?? '').trim();
		if (!target || target.length > 100) continue;
		if (!target.includes('/') && !/\.[A-Za-z0-9]{1,8}$/.test(target)) continue;
		seen.add(target);
	}
	return [...seen].slice(-MAX_PATHS);
}

function errorLines(errors) {
	const list = [];
	for (const entry of Array.isArray(errors) ? errors : []) {
		const detail = flat(entry?.detail ?? entry?.message ?? entry, 100);
		if (!detail) continue;
		const tag = flat(entry?.tag ?? 'unknown', 24);
		list.push(`- [${tag}] ${detail}`);
		if (list.length >= MAX_ERRORS) break;
	}
	return list;
}

function wrap(attrs, lines) {
	const head = `<previous_task${attrs}>`;
	const tail = '（上一任务摘要，仅在相关时参考；当前指令以这条用户消息为准，不要重复已完成的工作。）\n</previous_task>';
	let body = lines.filter(Boolean).join('\n');
	const budget = MAX_CHARS - head.length - tail.length - 2;
	if (body.length > budget) body = `${body.slice(0, Math.max(0, budget - 14))}…（摘要已截断）`;
	return `${head}\n${body}\n${tail}`;
}

/** 把一条 task_end 记录压成交接块；没有目标与结果时返回 null。 */
export function renderTaskHandoff(row) {
	const taskId = taskIdOf(row);
	const goal = flat(row?.goal, 140);
	const summary = flat(row?.summary, 260);
	if (!taskId || (!goal && !summary)) return null;
	const at = String(row?.at ?? '').replace('T', ' ').slice(0, 16);
	const status = flat(row?.status ?? row?.stopped ?? '', 24);
	const paths = keyPaths(row?.trace);
	const errors = errorLines(row?.errors);
	const lines = [
		goal ? `目标：${goal}` : '',
		summary ? `结果：${summary}` : '',
		errors.length ? '遗留问题：' : '',
		...errors,
		paths.length ? `关键路径：${paths.map((path) => flat(path, 50)).join('、')}` : '',
	];
	// 未完成的任务再带一行原计划，避免新任务从半截状态重新摸索。
	if (status && status !== 'success' && status !== 'done') {
		const plan = flat(row?.plan, 180);
		if (plan) lines.push(`原计划：${plan}`);
	}
	const text = wrap(` source="task" task_id="${taskId}" status="${status}" at="${at}"`, lines);
	return { source: 'task', taskId, sessionId: String(row?.sessionId ?? ''), at, status, goal, text, chars: text.length };
}

/** 没有任务卷宗时的兜底：用上一会话最后一条用户指令与回复。 */
export function renderSessionHandoff(session) {
	const messages = Array.isArray(session?.messages) ? session.messages : [];
	const lastUser = [...messages].reverse().find((message) => message?.role === 'user');
	const lastReply = [...messages].reverse().find((message) => message?.role === 'assistant');
	const ask = flat(typeof lastUser?.content === 'string' ? lastUser.content : '', 220);
	const reply = flat(typeof lastReply?.content === 'string' ? lastReply.content : '', 320);
	if (!ask && !reply) return null;
	const lines = [ask ? `上一轮指令：${ask}` : '', reply ? `上一轮回答：${reply}` : ''];
	const at = String(session?.updatedAt ?? '').replace('T', ' ').slice(0, 16);
	const text = wrap(` source="session" at="${at}"`, lines);
	return {
		source: 'session',
		taskId: '',
		sessionId: String(session?.id ?? ''),
		at: String(session?.updatedAt ?? ''),
		status: 'session',
		goal: ask,
		text,
		chars: text.length,
	};
}

/**
 * 读取当前会话最近一条 task_end 生成交接块；该会话没有卷宗时退回它的最后问答。
 * 没有当前会话（首次启动）时才取全局最近一条。excludeTaskId 用于显式跳过某条卷宗。
 */
export async function buildHandoff(app, options = {}) {
	const exclude = String(options.excludeTaskId ?? '').trim();
	const session = options.session ?? null;
	const sessionId = String(session?.id ?? '').trim();
	try {
		const rows = await readTrack(app, 'agent', READ_CHARS);
		const ends = rows
			.filter((row) => row?.type === 'task_end' && taskIdOf(row) && taskIdOf(row) !== exclude)
			.filter((row) => !sessionId || String(row.sessionId ?? '') === sessionId)
			.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
		for (const row of ends) {
			const handoff = renderTaskHandoff(row);
			if (handoff) return handoff;
		}
	} catch (err) {
		console.warn('[agent] 读取任务卷宗失败', err);
	}
	return sessionId ? renderSessionHandoff(session) : null;
}

export async function readPendingHandoff(app) {
	try {
		const path = pendingPath(app);
		if (!(await app.vault.adapter.exists(path))) return null;
		const data = JSON.parse(await app.vault.adapter.read(path));
		if (!data || typeof data.text !== 'string' || !data.text.trim()) return null;
		return data;
	} catch {
		return null;
	}
}

export async function writePendingHandoff(app, handoff) {
	const text = String(handoff?.text ?? '');
	const sessionId = String(handoff?.sessionId ?? '').trim();
	if (!text || !sessionId) return false;
	try {
		const path = pendingPath(app);
		await ensureFolder(app, path.slice(0, path.lastIndexOf('/')));
		await app.vault.adapter.write(
			path,
			`${JSON.stringify({
				sessionId,
				taskId: String(handoff.taskId ?? ''),
				source: String(handoff.source ?? 'task'),
				at: String(handoff.at ?? ''),
				goal: String(handoff.goal ?? ''),
				chars: text.length,
				text,
			})}\n`,
		);
		return true;
	} catch (err) {
		console.warn('[agent] 写入交接摘要失败', err);
		return false;
	}
}

export async function clearPendingHandoff(app) {
	try {
		const path = pendingPath(app);
		if (await app.vault.adapter.exists(path)) await app.vault.adapter.remove(path);
	} catch {
		/* 清理失败不影响主流程 */
	}
}

/**
 * 取出属于当前会话的空会话交接块。只在该会话还没有任何消息时生效；
 * 会话已经开跑或 id 不符时返回 null，避免把摘要塞进无关对话。
 */
export async function takeHandoff({ app, session } = {}) {
	const pending = await readPendingHandoff(app);
	if (!pending) return null;
	const id = String(session?.id ?? '');
	if (!id || String(pending.sessionId) !== id) return null;
	if (!Array.isArray(session.messages) || session.messages.length > 0) {
		await clearPendingHandoff(app);
		return null;
	}
	await clearPendingHandoff(app);
	return pending;
}

/** 测试与诊断用：交接文件在 Vault 里的相对路径。 */
export function handoffPath(app) {
	return normalizeVaultPath(pendingPath(app));
}
