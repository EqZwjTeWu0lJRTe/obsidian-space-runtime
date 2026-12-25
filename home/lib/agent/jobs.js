// 后台作业登记：异步子 Agent 跨轮执行的状态与结果。
// 进程内单例挂在 globalThis（Symbol.for），热重载后仍能读到同一份作业表；
// 落盘到 home/system/data/agent-jobs.json，重启时把未收尾的 running 标成 interrupted。

import { cap, flat } from './text.js';
import { jobsPath, readJsonFile, writeJsonFile } from '../memory/paths.js';

const STORE = Symbol.for('space-runtime.agent.jobs');
const LISTENERS = Symbol.for('space-runtime.agent.jobs-listeners');
const LOADED = Symbol.for('space-runtime.agent.jobs-loaded');
const MAX_RETAINED = 50;
const MAX_RESULT = 4000;
const MAX_ERROR = 800;
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'timeout', 'interrupted']);
const KNOWN = new Set(['running', ...TERMINAL]);

function store() {
	let value = globalThis[STORE];
	if (!value || !(value.jobs instanceof Map)) {
		value = { jobs: new Map(), app: null, writes: Promise.resolve() };
		globalThis[STORE] = value;
	}
	return value;
}

function listeners() {
	let set = globalThis[LISTENERS];
	if (!(set instanceof Set)) {
		set = new Set();
		globalThis[LISTENERS] = set;
	}
	return set;
}

function emit() {
	for (const listener of [...listeners()]) {
		try {
			listener();
		} catch (err) {
			console.warn('[jobs] 作业监听器失败', err);
		}
	}
}

function jobId() {
	try {
		if (globalThis.crypto?.randomUUID) return `job-${globalThis.crypto.randomUUID()}`;
	} catch {
		/* 旧环境退回时间戳 */
	}
	return `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 对外只给纯数据，AbortController 不进入返回值、也不落盘。 */
function publicJob(job) {
	if (!job) return null;
	const { controller, ...rest } = job;
	return { ...rest };
}

function sortedJobs(s) {
	return [...s.jobs.values()].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}

/** 运行中的作业全部保留；已结束的只留最近 MAX_RETAINED 个，避免文件无限增长。 */
function prune(s) {
	const all = sortedJobs(s);
	const keep = new Set();
	let finished = 0;
	for (const job of all) {
		if (job.status === 'running') {
			keep.add(job.id);
			continue;
		}
		if (finished >= MAX_RETAINED) continue;
		finished += 1;
		keep.add(job.id);
	}
	for (const id of [...s.jobs.keys()]) {
		if (!keep.has(id)) s.jobs.delete(id);
	}
}

function persist(s) {
	const app = s.app;
	if (!app?.vault?.adapter) return Promise.resolve();
	const jobs = sortedJobs(s).map((job) => publicJob(job));
	s.writes = s.writes
		.catch(() => undefined)
		.then(() => writeJsonFile(app, jobsPath(app), { version: 1, jobs }))
		.catch((err) => console.warn('[jobs] 写入作业登记失败', err));
	return s.writes;
}

export function subscribeJobs(listener) {
	if (typeof listener !== 'function') throw new Error('subscribeJobs 需要函数');
	const set = listeners();
	set.add(listener);
	return () => set.delete(listener);
}

export function getJob(id) {
	const key = String(id ?? '').trim();
	if (!key) return null;
	return publicJob(store().jobs.get(key));
}

export function listJobs(options = {}) {
	const status = String(options.status ?? '').trim();
	const limit = Math.max(1, Math.min(200, Number(options.limit) || 20));
	const rows = sortedJobs(store()).filter((job) => !status || job.status === status);
	return rows.slice(0, limit).map(publicJob);
}

/**
 * 读回上一次进程的作业表；running 说明上次没有正常收尾，标记为 interrupted。
 * 每个进程只读一次，后续调用直接返回内存快照。
 */
export async function loadJobs(app, options = {}) {
	const s = store();
	if (app) s.app = app;
	if (globalThis[LOADED]) return listJobs({ limit: 200 });
	globalThis[LOADED] = true;
	const data = await readJsonFile(app, jobsPath(app), null).catch(() => null);
	const rows = Array.isArray(data?.jobs) ? data.jobs : [];
	const now = Date.now();
	let changed = false;
	for (const raw of rows) {
		const id = String(raw?.id ?? '').trim();
		if (!id || s.jobs.has(id)) continue;
		const job = { ...raw, id, controller: null };
		job.status = KNOWN.has(String(job.status ?? '')) ? String(job.status) : 'done';
		if (job.status === 'running') {
			job.status = 'interrupted';
			job.error = '插件重载或进程中断，作业状态未知';
			job.endedAt = now;
			job.durationMs = Math.max(0, now - (Number(job.startedAt) || now));
			job.lastActivityAt = now;
			changed = true;
		}
		s.jobs.set(id, job);
	}
	prune(s);
	if (changed) await persist(s);
	emit();
	return listJobs({ limit: 200 });
}

export async function createJob(app, options = {}) {
	const s = store();
	if (app) s.app = app;
	const id = String(options.id ?? '').trim() || jobId();
	const now = Date.now();
	const job = {
		id,
		kind: String(options.kind ?? 'subagent'),
		label: flat(String(options.label ?? options.goal ?? ''), 120),
		goal: flat(String(options.goal ?? ''), 300),
		files: Array.isArray(options.files) ? options.files.map((path) => String(path)).slice(0, 20) : [],
		threadId: flat(String(options.threadId ?? ''), 120),
		sessionId: flat(String(options.sessionId ?? ''), 120),
		taskId: flat(String(options.taskId ?? ''), 120),
		timeoutMs: Math.max(0, Number(options.timeoutMs) || 0),
		status: 'running',
		createdAt: now,
		startedAt: now,
		lastActivityAt: now,
		endedAt: 0,
		durationMs: 0,
		result: '',
		error: '',
		controller: options.controller ?? null,
	};
	s.jobs.set(id, job);
	prune(s);
	await persist(s);
	emit();
	return publicJob(job);
}

/** 作业心跳：运行时目前没有逐工具进度回调，先留作后续 watchdog 的空闲判定。 */
export function touchJob(id) {
	const job = store().jobs.get(String(id ?? '').trim());
	if (job && job.status === 'running') job.lastActivityAt = Date.now();
	return job ? publicJob(job) : null;
}

/** 更新作业；status 为终态时补 endedAt / durationMs 并落盘。 */
export async function updateJob(app, id, patch = {}) {
	const s = store();
	if (app) s.app = app;
	const job = s.jobs.get(String(id ?? '').trim());
	if (!job) return null;
	if (patch.label !== undefined) job.label = flat(String(patch.label), 120);
	if (patch.goal !== undefined) job.goal = flat(String(patch.goal), 300);
	if (patch.status !== undefined) job.status = KNOWN.has(String(patch.status)) ? String(patch.status) : job.status;
	if (patch.result !== undefined) job.result = cap(String(patch.result ?? ''), MAX_RESULT);
	if (patch.error !== undefined) job.error = cap(String(patch.error ?? ''), MAX_ERROR);
	if (patch.threadId !== undefined) job.threadId = flat(String(patch.threadId), 120);
	job.lastActivityAt = Date.now();
	if (TERMINAL.has(job.status)) {
		job.endedAt = job.endedAt || Date.now();
		job.durationMs = Math.max(0, job.endedAt - (Number(job.startedAt) || job.endedAt));
	}
	prune(s);
	await persist(s);
	emit();
	return publicJob(job);
}

export function finishJob(app, id, patch = {}) {
	return updateJob(app, id, patch);
}

/** 取消运行中的作业；返回是否真的发出了中止。 */
export async function cancelJob(app, id) {
	const s = store();
	if (app) s.app = app;
	const job = s.jobs.get(String(id ?? '').trim());
	if (!job) return false;
	if (job.status !== 'running') return false;
	try {
		job.controller?.abort?.();
	} catch {
		/* 控制器可能已结束 */
	}
	await updateJob(s.app, job.id, { status: 'cancelled', error: '作业已取消' });
	return true;
}

/** 测试隔离用：清空内存表与读取标记，不影响已落盘文件。 */
export function resetJobs() {
	globalThis[STORE] = { jobs: new Map(), app: null, writes: Promise.resolve() };
	globalThis[LISTENERS] = new Set();
	delete globalThis[LOADED];
}
