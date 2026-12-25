// 记忆引擎的路径与 JSONL 追加队列。
// 数据放在 home/system/memory/（内核热重载只认 space.json / widgets/*.js / lib / components，
// 运行数据不会触发重绘），与 agent-sessions 的落盘位置保持同一层级。

import { ensureFolder } from '../agent/vault-io.js';

const FALLBACK_HOME = 'home';

export function homeDir(app) {
	try {
		const plugin = app?.plugins?.plugins?.['space-runtime'];
		const dir = plugin?.loader?.homeDir?.();
		if (typeof dir === 'string' && dir.trim()) return dir.replace(/\/+$/, '');
	} catch {
		/* 插件接口不可用时退回默认目录 */
	}
	return FALLBACK_HOME;
}

export function memoryRoot(app) {
	return `${homeDir(app)}/system/memory`;
}

export function factsDir(app) {
	return `${memoryRoot(app)}/facts`;
}

const pad2 = (value) => String(value).padStart(2, '0');

/** 本地月份键，如 2026-10。日志按此分文件，避免单个 JSONL 无限增长。 */
export function monthKey(date = new Date()) {
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

export function shiftMonth(month, delta) {
	const [year, index] = String(month).split('-').map(Number);
	return monthKey(new Date(year, index - 1 + delta, 1));
}

/** 从当前月往前数，返回 [本月, 上月, …]。 */
export function recentMonths(count = 6, from = new Date()) {
	const months = [];
	let month = monthKey(from);
	for (let i = 0; i < count; i += 1) {
		months.push(month);
		month = shiftMonth(month, -1);
	}
	return months;
}

export function factsPath(app, track, month = monthKey()) {
	const kind = track === 'agent' ? 'agent' : 'user';
	return `${factsDir(app)}/facts-${month}-${kind}.jsonl`;
}

export function gatekeeperPath(app, month = monthKey()) {
	return `${factsDir(app)}/gatekeeper-${month}.jsonl`;
}

export function evolutionPath(app, month = monthKey()) {
	return `${factsDir(app)}/evolution-${month}.jsonl`;
}

export function clusterPath(app, month = monthKey()) {
	return `${factsDir(app)}/clusters-${month}.jsonl`;
}

export function clusterStatePath(app) {
	return `${memoryRoot(app)}/cluster-state.json`;
}

/* 旧版单文件日志：只读兜底，不再写入。 */
export function legacyFactsPath(app, track) {
	return `${factsDir(app)}/${track === 'agent' ? 'agent_track' : 'user_track'}.jsonl`;
}

export function legacyGatekeeperPath(app) {
	return `${factsDir(app)}/gatekeeper.jsonl`;
}

export function legacyEvolutionPath(app) {
	return `${factsDir(app)}/evolution.jsonl`;
}

export function anchorPath(app) {
	return `${memoryRoot(app)}/active_anchor.json`;
}

/** 工具需求池：从任务反思的 suggested_tool 抽取，供人类定期查看。 */
export function toolBacklogPath(app) {
	return `${memoryRoot(app)}/tool_backlog.jsonl`;
}

/** 后台作业登记：异步子 Agent 的运行状态与结果，重启后据此标记中断。 */
export function jobsPath(app) {
	return `${homeDir(app)}/system/data/agent-jobs.json`;
}

/** 上下文剖析：每次模型请求前的 token 四段组成与单步增量。 */
export function contextProfilePath(app) {
	return `${memoryRoot(app)}/context-profile.jsonl`;
}

export function configPath(app) {
	return `${memoryRoot(app)}/config.json`;
}

export function anchorDocPath(app, relative = '') {
	return relative ? `${memoryRoot(app)}/${relative.replace(/^\/+/, '')}` : `${memoryRoot(app)}/L1_cognition/core.md`;
}

export async function ensureMemoryLayout(app) {
	const root = memoryRoot(app);
	await ensureFolder(app, `${root}/facts`);
	await ensureFolder(app, `${root}/L1_cognition`);
	await ensureFolder(app, `${root}/L2_meta`);
	await ensureFolder(app, `${root}/L3_evolution`);
	return root;
}

export async function readTextIfExists(app, path) {
	const adapter = app.vault.adapter;
	try {
		if (!(await adapter.exists(path))) return null;
		const stat = await adapter.stat(path);
		if (stat?.type === 'folder') return null;
		return await adapter.read(path);
	} catch {
		return null;
	}
}

export async function readJsonFile(app, path, fallback = null) {
	const text = await readTextIfExists(app, path);
	if (!text) return fallback;
	try {
		const parsed = JSON.parse(text);
		return parsed && typeof parsed === 'object' ? parsed : fallback;
	} catch {
		return fallback;
	}
}

export async function writeJsonFile(app, path, value) {
	const folder = path.slice(0, path.lastIndexOf('/'));
	if (folder) await ensureFolder(app, folder);
	await app.vault.adapter.write(path, `${JSON.stringify(value, null, '\t')}\n`);
}

/** 同一文件的追加串行化，避免并发 append 交错。 */
const chains = new Map();

export function appendJsonLine(app, path, value) {
	const line = `${JSON.stringify(value)}\n`;
	const previous = chains.get(path) ?? Promise.resolve();
	const next = previous
		.catch(() => undefined)
		.then(async () => {
			const adapter = app.vault.adapter;
			const folder = path.slice(0, path.lastIndexOf('/'));
			if (folder) await ensureFolder(app, folder);
			if (await adapter.exists(path)) await adapter.append(path, line);
			else await adapter.write(path, line);
		});
	chains.set(path, next);
	return next.catch((err) => {
		console.warn('[memory] 追加事实失败', path, err);
	});
}

/**
 * 原地更新 JSONL 中最后一条匹配行；与 appendJsonLine 共用同一文件队列，避免交错。
 * patch 返回对象则替换，返回 null / undefined 表示放弃修改。
 */
export function updateJsonLine(app, path, match, patch) {
	const previous = chains.get(path) ?? Promise.resolve();
	const next = previous
		.catch(() => undefined)
		.then(async () => {
			const text = await readTextIfExists(app, path);
			if (!text) return false;
			const lines = text.split('\n');
			for (let i = lines.length - 1; i >= 0; i -= 1) {
				const raw = lines[i].trim();
				if (!raw) continue;
				let row;
				try {
					row = JSON.parse(raw);
				} catch {
					continue;
				}
				if (!match(row)) continue;
				const nextRow = patch(row);
				if (!nextRow || typeof nextRow !== 'object') return false;
				lines[i] = JSON.stringify(nextRow);
				await app.vault.adapter.write(path, lines.join('\n'));
				return true;
			}
			return false;
		});
	chains.set(path, next);
	return next.catch((err) => {
		console.warn('[memory] 更新事实失败', path, err);
		return false;
	});
}

/** 读取 JSONL；超过 maxChars 时只保留尾部。 */
export async function readJsonLines(app, path, maxChars = 4000000) {
	let text = await readTextIfExists(app, path);
	if (!text) return [];
	if (text.length > maxChars) text = text.slice(text.length - maxChars);
	const rows = [];
	for (const line of text.split('\n')) {
		const raw = line.trim();
		if (!raw) continue;
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === 'object') rows.push(parsed);
		} catch {
			/* 单行损坏时跳过 */
		}
	}
	return rows;
}
