// 上下文预算：模型窗口只决定「最多能放多少」，真正的工作集由配置强制锁死。
// 默认 200k 窗口 + 15% 缓冲 → 170k；再与 maxWorkingTokens 取小，避免长上下文把成本推高。
// 保留量必须低于有效工作集的 40%，否则压缩完仍贴着阈值，下一轮立刻再次压缩。

import { DEFAULT_MEMORY_PACK, resolveMemoryPack } from '../memory-contract/policy.js';

export { DEFAULT_MEMORY_PACK, resolveMemoryPack };

export const MAX_KEEP_RATIO = 0.4;
export const BACKGROUND_COMPACT_TRIGGER = 0.85;

export const DEFAULT_BUDGET = Object.freeze({
	contextWindowTokens: 200000,
	maxWorkingTokens: 64000,
	bufferRatio: 0.15,
	keepRecentTokens: 15000,
});

const CONFIG_PATH = 'system/data/agent-config.json';
const CONFIG_CACHE = new WeakMap();

function homeDir(app) {
	try {
		const plugin = app?.plugins?.plugins?.['space-runtime'];
		const dir = plugin?.loader?.homeDir?.();
		if (typeof dir === 'string' && dir.trim()) return dir.replace(/\/+$/, '');
	} catch {
		/* 插件接口不可用时退回默认目录 */
	}
	return 'home';
}

export function agentHomeDir(app) {
	return homeDir(app);
}

export function agentConfigPath(app) {
	return `${homeDir(app)}/${CONFIG_PATH}`;
}

function number(value, fallback, min, max) {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(max, Math.max(min, parsed));
}

/** 保留量绝不能超过有效工作集的 40%；低于 1000 的保留量没有继续压缩的意义。 */
export function clampKeepRecent(value, effectiveBudget) {
	const budget = Math.max(4000, Number(effectiveBudget) || DEFAULT_BUDGET.maxWorkingTokens);
	const ceiling = Math.max(1000, Math.floor(budget * MAX_KEEP_RATIO));
	return Math.max(1000, Math.min(Number(value) || DEFAULT_BUDGET.keepRecentTokens, ceiling));
}

/**
 * 把配置里的 budget 段解析成运行参数。
 * effectiveBudget = min(窗口 × (1 - 缓冲), 工作集上限)。
 */
export function resolveBudget(raw = {}) {
	const source = raw && typeof raw === 'object' ? raw : {};
	const contextWindowTokens = number(source.contextWindowTokens, DEFAULT_BUDGET.contextWindowTokens, 8000, 2000000);
	const maxWorkingTokens = number(source.maxWorkingTokens, DEFAULT_BUDGET.maxWorkingTokens, 4000, contextWindowTokens);
	const bufferRatio = number(source.bufferRatio, DEFAULT_BUDGET.bufferRatio, 0, 0.8);
	const effectiveBudget = Math.max(
		4000,
		Math.floor(Math.min(contextWindowTokens * (1 - bufferRatio), maxWorkingTokens)),
	);
	const requestedKeep = number(source.keepRecentTokens, DEFAULT_BUDGET.keepRecentTokens, 1000, effectiveBudget);
	const keepRecentTokens = clampKeepRecent(requestedKeep, effectiveBudget);
	const backgroundTrigger = number(source.backgroundTrigger, BACKGROUND_COMPACT_TRIGGER, 0.5, 0.98);
	return Object.freeze({
		contextWindowTokens,
		maxWorkingTokens,
		bufferRatio,
		effectiveBudget,
		keepRecentTokens,
		backgroundTrigger,
		keepLimit: Math.max(1000, Math.floor(effectiveBudget * MAX_KEEP_RATIO)),
	});
}

function cacheFor(app) {
	let cache = CONFIG_CACHE.get(app);
	if (!cache) {
		cache = new Map();
		CONFIG_CACHE.set(app, cache);
	}
	return cache;
}

/**
 * 读取 home/system/data/agent-config.json；按 mtime + size 缓存，文件没改不重读。
 * 文件缺失或 JSON 损坏时退回默认预算，并把原因带回去供设置页显示。
 */
export async function loadAgentConfig(app) {
	const adapter = app?.vault?.adapter;
	const path = agentConfigPath(app);
	const fallback = {
		budget: resolveBudget(DEFAULT_BUDGET),
		memoryPack: resolveMemoryPack(),
		path,
		source: 'default',
		error: '',
	};
	if (!adapter || typeof adapter.read !== 'function') return fallback;
	const cache = cacheFor(app);
	let stamp = '';
	try {
		const stat = typeof adapter.stat === 'function' ? await adapter.stat(path) : null;
		if (!stat || stat.type === 'folder') {
			cache.delete(path);
			return fallback;
		}
		stamp = `${stat.mtime ?? 0}:${stat.size ?? 0}`;
	} catch {
		cache.delete(path);
		return fallback;
	}
	const cached = cache.get(path);
	if (cached && cached.stamp === stamp) return cached.value;
	try {
		const text = await adapter.read(path);
		const json = JSON.parse(text);
		const budget = resolveBudget(json?.budget ?? json);
		const memoryPack = resolveMemoryPack(json?.memoryPack);
		const value = { budget, memoryPack, path, source: 'config', error: '' };
		cache.set(path, { stamp, value });
		return value;
	} catch (err) {
		return {
			budget: resolveBudget(DEFAULT_BUDGET),
			memoryPack: resolveMemoryPack(),
			path,
			source: 'default',
			error: `读取预算配置失败：${err?.message ?? err}`,
		};
	}
}
