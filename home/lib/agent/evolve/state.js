// 演化状态：版本号、错误状态机、水位线、锚点与并发锁。
// 所有写入都走 memory/paths 的 JSON 工具；坏文件一律回退默认值，不抛给主对话。

import { localDate } from '../text.js';
import {
	readJsonFile,
	writeJsonFile,
	appendJsonLine,
	readJsonLines,
} from '../../memory/paths.js';
import { appendFact } from '../../memory/facts.js';
import {
	activeAnchorPath,
	auditPath,
	distilledPath,
	ensureCognitionLayout,
	errorStatePath,
	versionPath,
} from './paths.js';

export const VERSION_SEED = {
	version: '1.0.0',
	counters: { core: 0, category: 0, basic: 0 },
	latest: { core: [], category: [], basic: [] },
	updatedAt: '',
};

export const ERROR_STATE_SEED = {
	version: 1,
	tags: {},
	observation: { sinceVersion: '', tasks: 0, errorTags: [] },
	blacklist: [],
	// 画像窗口计数：lastAt 是上次更新 Core 的时间，tasksSince 是之后经过的任务数。
	profile: { lastAt: '', tasksSince: 0 },
};

const MAX_DISTILLED = 800;

/* ------------------------------------------------------------------ */
/* 版本号                                                              */

export function parseVersion(text) {
	const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(text ?? '').trim());
	if (!match) return { major: 1, minor: 0, patch: 0 };
	return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function formatVersion(parts) {
	return `${parts.major}.${parts.minor}.${parts.patch}`;
}

/** micro 不变；minor +patch；medium +minor 且 patch 归零；major +major。 */
export function bumpVersion(current, magnitude) {
	const parts = parseVersion(current);
	if (magnitude === 'major') return formatVersion({ major: parts.major + 1, minor: 0, patch: 0 });
	if (magnitude === 'medium') return formatVersion({ major: parts.major, minor: parts.minor + 1, patch: 0 });
	if (magnitude === 'minor') return formatVersion({ major: parts.major, minor: parts.minor, patch: parts.patch + 1 });
	return formatVersion(parts);
}

export async function readVersion(app) {
	const raw = await readJsonFile(app, versionPath(app), null);
	const counters = raw?.counters && typeof raw.counters === 'object' ? raw.counters : {};
	const latest = raw?.latest && typeof raw.latest === 'object' ? raw.latest : {};
	return {
		version: /^\d+\.\d+\.\d+$/.test(String(raw?.version ?? '')) ? String(raw.version) : VERSION_SEED.version,
		counters: {
			core: Math.max(0, Number(counters.core) || 0),
			category: Math.max(0, Number(counters.category) || 0),
			basic: Math.max(0, Number(counters.basic) || 0),
		},
		latest: {
			core: Array.isArray(latest.core) ? latest.core.map(String) : [],
			category: Array.isArray(latest.category) ? latest.category.map(String) : [],
			basic: Array.isArray(latest.basic) ? latest.basic.map(String) : [],
		},
		snapshots: Array.isArray(raw?.snapshots)
			? raw.snapshots
					.map((item) => ({
						version: String(item?.version ?? ''),
						fromVersion: String(item?.fromVersion ?? ''),
						dir: String(item?.dir ?? ''),
						at: String(item?.at ?? ''),
					}))
					.filter((item) => item.version && item.dir)
					.slice(-20)
			: [],
		updatedAt: String(raw?.updatedAt ?? ''),
	};
}

export async function writeVersion(app, value) {
	await ensureCognitionLayout(app);
	await writeJsonFile(app, versionPath(app), value);
	return value;
}

/* ------------------------------------------------------------------ */
/* 错误状态机                                                          */

function normalizeTagState(raw) {
	if (!raw || typeof raw !== 'object') return null;
	const status = raw.status === 'fixed' ? 'fixed' : 'active';
	return {
		status,
		count: Math.max(0, Number(raw.count) || 0),
		label: String(raw.label ?? ''),
		firstAt: String(raw.firstAt ?? ''),
		lastAt: String(raw.lastAt ?? ''),
		lastTaskId: String(raw.lastTaskId ?? ''),
		evolutionCount: Math.max(0, Number(raw.evolutionCount) || 0),
		// 这三个字段决定回滚目标与审查冷却，读盘时必须保留，否则重启后退化为未知版本。
		...(raw.fixedAt ? { fixedAt: String(raw.fixedAt) } : {}),
		...(raw.fixedVersion ? { fixedVersion: String(raw.fixedVersion) } : {}),
		...(raw.regressedAt ? { regressedAt: String(raw.regressedAt) } : {}),
		...(raw.lastReviewAt ? { lastReviewAt: String(raw.lastReviewAt) } : {}),
		// 演练冷却与真实审查冷却分开记：关掉 dry-run 后不能被演练记录挡住。
		...(raw.lastReviewDryRun === true ? { lastReviewDryRun: true } : {}),
	};
}

export async function readErrorState(app) {
	const raw = await readJsonFile(app, errorStatePath(app), null);
	const tags = {};
	for (const [id, value] of Object.entries(raw?.tags && typeof raw.tags === 'object' ? raw.tags : {})) {
		const state = normalizeTagState(value);
		if (state && id) tags[String(id)] = state;
	}
	return {
		version: Math.max(1, Number(raw?.version) || 1),
		tags,
		observation: {
			sinceVersion: String(raw?.observation?.sinceVersion ?? ''),
			tasks: Math.max(0, Number(raw?.observation?.tasks) || 0),
			errorTags: Array.isArray(raw?.observation?.errorTags) ? raw.observation.errorTags.map(String) : [],
		},
		blacklist: Array.isArray(raw?.blacklist)
			? raw.blacklist
					.map((item) => ({
						version: String(item?.version ?? ''),
						at: String(item?.at ?? ''),
						reason: String(item?.reason ?? ''),
					}))
					.filter((item) => item.version)
			: [],
		profile: {
			lastAt: String(raw?.profile?.lastAt ?? ''),
			tasksSince: Math.max(0, Number(raw?.profile?.tasksSince) || 0),
		},
	};
}

export async function writeErrorState(app, value) {
	await ensureCognitionLayout(app);
	await writeJsonFile(app, errorStatePath(app), value);
	return value;
}

/* ------------------------------------------------------------------ */
/* 水位线                                                              */

export async function readDistilled(app) {
	const raw = await readJsonFile(app, distilledPath(app), null);
	return {
		taskIds: Array.isArray(raw?.taskIds) ? raw.taskIds.map(String).filter(Boolean).slice(-MAX_DISTILLED) : [],
		updatedAt: String(raw?.updatedAt ?? ''),
	};
}

export function isDistilled(state, taskId) {
	const id = String(taskId ?? '');
	return Boolean(id) && state.taskIds.includes(id);
}

export async function markDistilled(app, taskId, meta = {}) {
	const state = await readDistilled(app);
	const id = String(taskId ?? '');
	if (!id) return state;
	if (!state.taskIds.includes(id)) state.taskIds.push(id);
	state.updatedAt = new Date().toISOString();
	if (state.taskIds.length > MAX_DISTILLED) state.taskIds = state.taskIds.slice(-MAX_DISTILLED);
	await ensureCognitionLayout(app);
	await writeJsonFile(app, distilledPath(app), state);
	// 在 Agent 事实线里留一条标记，回看日志时能直接看出哪些轨迹已被提炼。
	await appendFact(app, 'agent', {
		type: 'distilled',
		taskId: id,
		distilled: true,
		version: String(meta.version ?? ''),
		evolutionId: String(meta.evolutionId ?? ''),
	}).catch((err) => console.warn('[evolve] 写水位线标记失败', err));
	return state;
}

/* ------------------------------------------------------------------ */
/* 锚点                                                                */

export async function readActiveAnchor(app) {
	return readJsonFile(app, activeAnchorPath(app), null);
}

export async function writeActiveAnchor(app, next) {
	const current = (await readActiveAnchor(app)) ?? {};
	const value = {
		...current,
		...next,
		updatedAt: new Date().toISOString(),
	};
	await writeJsonFile(app, activeAnchorPath(app), value);
	return value;
}

/* ------------------------------------------------------------------ */
/* 审计                                                                */

const AUDIT_MAX_BYTES = 1_500_000;
const AUDIT_KEEP_LINES = 1200;
const AUDIT_ARCHIVES = 3;

/** 审计超过阈值时归档旧文件，只保留最近若干条，避免 UI 每次刷新都读一个无限增长的文件。 */
async function rotateAudit(app) {
	const path = auditPath(app);
	let size = 0;
	try {
		const info = await app.vault.adapter.stat?.(path);
		size = Number(info?.size) || 0;
	} catch {
		return;
	}
	if (size <= AUDIT_MAX_BYTES) return;
	try {
		const text = await app.vault.adapter.read(path);
		const dir = path.slice(0, path.lastIndexOf('/'));
		const stamp = new Date().toISOString().replace(/[:.]/g, '-');
		await app.vault.adapter.write(`${dir}/audit-${stamp}.jsonl`, text);
		const lines = String(text).trimEnd().split('\n');
		await app.vault.adapter.write(path, `${lines.slice(-AUDIT_KEEP_LINES).join('\n')}\n`);
		const listing = await app.vault.adapter.list?.(dir);
		const archives = (listing?.files ?? [])
			.filter((item) => item !== path && /\/audit-.+\.jsonl$/i.test(item))
			.sort();
		for (const old of archives.slice(0, Math.max(0, archives.length - AUDIT_ARCHIVES))) {
			try {
				await app.vault.adapter.remove(old);
			} catch {
				/* 已不存在 */
			}
		}
	} catch (err) {
		console.warn('[evolve] 审计轮转失败', err);
	}
}

export async function appendAudit(app, entry) {
	await ensureCognitionLayout(app);
	await rotateAudit(app);
	await appendJsonLine(app, auditPath(app), {
		date: localDate(),
		at: new Date().toISOString(),
		...entry,
	});
}

export async function recentAudit(app, limit = 40) {
	const rows = await readJsonLines(app, auditPath(app), 800000);
	return rows.slice(-Math.max(1, limit)).reverse();
}

/* ------------------------------------------------------------------ */
/* 并发锁                                                              */

const LOCKS = new Map();

/**
 * 命名锁：整条演化链用 `evolve:run`，写入段再套 `evolve:apply`。
 * 同一把锁串行执行；前一个失败不影响后一个。
 */
export function withLock(name, fn) {
	const key = String(name || 'global');
	const previous = LOCKS.get(key) ?? Promise.resolve();
	const run = previous.catch(() => undefined).then(() => fn());
	const tail = run.catch(() => undefined);
	LOCKS.set(key, tail);
	return run.finally(() => {
		if (LOCKS.get(key) === tail) LOCKS.delete(key);
	});
}

/** 测试用：等待全部锁释放（不新增任务）。 */
export async function drainLocks() {
	await Promise.all([...LOCKS.values()]);
}
