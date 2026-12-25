// Agent 侧记忆投喂：读 agent-memory 索引，按用户这句话路由，默认只影子记录。
// 真正注入时把 <memory_pack> 追加到当轮最后一条用户消息末尾，保护 system 前缀的 KV Cache。

import { DEFAULT_MEMORY_PACK, resolveMemoryPack } from '../memory-contract/policy.js';
import {
	appendPack,
	collectMemoryState,
	lastUserText,
	planMemoryPack,
} from '../memory-contract/pipeline.js';
import { flat, pathPrefixes } from '../memory-contract/text.js';
import { agentHomeDir, loadAgentConfig } from './budget.js';

const INDEX_REL = 'agent-memory/context-index.json';
const LOG_REL = 'system/memory/memory-route.jsonl';
const INDEX_CACHE = new WeakMap();

function cacheFor(app) {
	let cache = INDEX_CACHE.get(app);
	if (!cache) {
		cache = new Map();
		INDEX_CACHE.set(app, cache);
	}
	return cache;
}

function indexPath(app) {
	return `${agentHomeDir(app)}/${INDEX_REL}`;
}

/** 读取 home/agent-memory/context-index.json；按 mtime + size 缓存。 */
export async function loadMemoryIndex(app) {
	const adapter = app?.vault?.adapter;
	if (!adapter || typeof adapter.read !== 'function') return null;
	const path = indexPath(app);
	const cache = cacheFor(app);
	let stamp = '';
	try {
		const stat = typeof adapter.stat === 'function' ? await adapter.stat(path) : null;
		if (!stat || stat.type === 'folder') {
			cache.delete(path);
			return null;
		}
		stamp = `${stat.mtime ?? 0}:${stat.size ?? 0}`;
	} catch {
		cache.delete(path);
		return null;
	}
	const cached = cache.get(path);
	if (cached && cached.stamp === stamp) return cached.value;
	try {
		const index = JSON.parse(await adapter.read(path));
		if (!index || !Array.isArray(index.modules)) {
			cache.delete(path);
			return null;
		}
		cache.set(path, { stamp, value: index });
		return index;
	} catch {
		cache.delete(path);
		return null;
	}
}

async function logRoute(app, entry) {
	try {
		await app.vault.adapter.append(`${agentHomeDir(app)}/${LOG_REL}`, `${JSON.stringify(entry)}\n`);
	} catch {
		// 日志失败不影响主流程
	}
}

function logEntry({ mode, step, plan, config, query, activePath, tools, reason = '' }) {
	const route = plan?.route;
	return {
		ts: new Date().toISOString(),
		store: 'agent',
		mode,
		step: Number(step) || 0,
		decision: plan?.decision ?? reason,
		selected: plan?.selected ?? [],
		candidates: (route?.selected ?? []).map((item) => item.id),
		already: (route?.already ?? []).map((item) => item.id),
		skipped: (route?.skipped ?? []).slice(0, 8),
		tokens: plan?.pack?.tokens ?? 0,
		budget: config.budgetTokens,
		truncated: Boolean(plan?.pack?.truncated),
		missing: plan?.missing ?? [],
		activePath,
		tools,
		query: flat(query, 120),
	};
}

/**
 * 在当轮用户消息末尾投喂记忆包。
 * 只在最后一条是用户消息时工作；工具循环中间步骤直接跳过，避免重复注入与缓存失效。
 * shadow：只写 home/system/memory/memory-route.jsonl；inject：追加 <memory_pack> 与状态行。
 */
export async function applyMemoryPack({ app, run, messages, step = 0, query } = {}) {
	const loaded = await loadAgentConfig(app).catch(() => null);
	const config = loaded?.memoryPack ?? resolveMemoryPack(DEFAULT_MEMORY_PACK);
	const mode = config.mode;
	if (mode === 'off') return { mode, injected: false, reason: 'off', plan: null };
	if (!Array.isArray(messages) || messages.length === 0) {
		return { mode, injected: false, reason: 'no-messages', plan: null };
	}
	if (run?.subagent || run?.lifecycle?.reflecting) {
		return { mode, injected: false, reason: 'skip-turn', plan: null };
	}
	const last = messages[messages.length - 1];
	if (last?.role !== 'user') return { mode, injected: false, reason: 'not-user-turn', plan: null };
	const text = String(query ?? lastUserText(messages)).trim();
	if (!text) return { mode, injected: false, reason: 'no-query', plan: null };

	const index = await loadMemoryIndex(app);
	if (!index) return { mode, injected: false, reason: 'no-index', plan: null };

	const tools = Array.from(run?.toolsUsed ?? []).filter(Boolean).map(String).slice(0, 12);
	const activePath = String(app.workspace?.getActiveFile?.()?.path ?? '');
	const already = collectMemoryState(messages, 'agent');
	const plan = await planMemoryPack({
		store: 'agent',
		mode,
		query: text,
		index,
		readText: (path) => app.vault.adapter.read(path),
		budgetTokens: config.budgetTokens,
		activePath,
		mentionedPaths: pathPrefixes(text),
		recentTools: tools,
		alreadyInjected: already,
	});

	let next = null;
	if (mode === 'inject' && plan.decision === 'inject') next = appendPack(messages, plan);
	await logRoute(app, logEntry({ mode, step, plan, config, query: text, activePath, tools }));
	return {
		mode,
		injected: Boolean(next),
		messages: next ?? messages,
		plan,
	};
}
