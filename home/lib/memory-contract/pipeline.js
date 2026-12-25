// 一次记忆投喂的完整纯逻辑：路由 → 读模块 → 渲染 → 状态行。
// 读写存储由调用方提供 readText；Claude hook 用 fs，Agent 用 vault.adapter，算法完全一致。

import { DEFAULT_BUDGET_TOKENS, normalizeMemoryMode } from './policy.js';
import { hashText } from './text.js';
import { rankMemory, selectRanked } from './router.js';
import { renderPack, stateLine } from './render.js';
import {
	buildSemanticQuery,
	cosine,
	fuseRanked,
	moduleCard,
	needsSemantic,
	resolveSemantic,
} from './semantic.js';

const STATE_RE = /<!--\s*memory-state:\s*([^|]*?)\s*\|\s*([^>]*?)\s*-->/gi;

function blockText(value) {
	if (typeof value === 'string') return value;
	if (Array.isArray(value)) {
		return value
			.map((block) => {
				if (typeof block === 'string') return block;
				if (block && typeof block.text === 'string') return block.text;
				return '';
			})
			.filter(Boolean)
			.join('\n');
	}
	if (value === null || value === undefined) return '';
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return '';
	}
}

/** 消息正文；同时兼容字符串与 Anthropic 的 text block 数组。 */
export function messageText(message) {
	return blockText(message?.content).trim();
}

/** 最后一条真实用户消息的正文；工具结果和 system 不算。 */
export function lastUserText(messages) {
	for (let i = (Array.isArray(messages) ? messages.length : 0) - 1; i >= 0; i -= 1) {
		const message = messages[i];
		if (message?.role !== 'user') continue;
		const text = messageText(message);
		if (text) return text;
	}
	return '';
}

function stateItems(payload) {
	return String(payload ?? '')
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry) => {
			const at = entry.lastIndexOf('@');
			return at > 0 ? { id: entry.slice(0, at), hash: entry.slice(at + 1) } : { id: entry, hash: '' };
		});
}

/**
 * 汇总历史里的 memory-state 行；后出现的同名模块覆盖前一次。
 * store 为空时返回全部，否则只收该存储的行。
 */
export function collectMemoryState(messages, store = '') {
	const map = new Map();
	for (const message of Array.isArray(messages) ? messages : []) {
		const text = blockText(message?.content);
		if (!text.includes('memory-state')) continue;
		STATE_RE.lastIndex = 0;
		for (const match of text.matchAll(STATE_RE)) {
			const current = String(match[1] ?? '').trim();
			if (store && current !== String(store)) continue;
			for (const item of stateItems(match[2])) {
				if (item.id) map.set(item.id, item.hash);
			}
		}
	}
	return map;
}

function routeIds(route) {
	return (Array.isArray(route?.selected) ? route.selected : []).map((item) => item.id);
}

function topSemanticScores(scores, limit = 6) {
	return [...scores.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, limit)
		.map(([id, similarity]) => ({ id, similarity: Math.round(similarity * 1000) / 1000 }));
}

/**
 * 语义校准一次：只在 needsSemantic 命中时调用 embed，失败退回路词路由。
 * embed({ query, cards, model, timeoutMs }) 由调用方提供并负责超时与缓存。
 */
async function semanticPass({ index, ranking, lexical, semantic, query, recent, embed, context }) {
	const config = resolveSemantic(semantic);
	const need = needsSemantic({ prompt: query, route: lexical, semantic: config });
	const base = {
		mode: config.mode,
		model: config.model,
		status: 'skipped',
		reason: need.reason,
		tookMs: 0,
		scores: [],
		introduced: [],
		effective: routeIds(lexical),
		shadow: null,
	};
	if (!need.needed) return base;
	if (typeof embed !== 'function') return { ...base, status: 'unavailable', reason: 'no-embed' };

	const modules = (Array.isArray(index.modules) ? index.modules : []).filter((module) => module?.id && !module.always);
	const cards = modules.map((module) => {
		const text = moduleCard(module);
		return { id: module.id, hash: hashText(text), text };
	});
	const semanticQuery = buildSemanticQuery(query, recent, config.trigger.shortQueryChars);
	const started = Date.now();
	let result;
	try {
		result = await embed({ query: semanticQuery, cards, model: config.model, timeoutMs: config.timeoutMs });
	} catch (error) {
		return {
			...base,
			status: 'error',
			reason: 'embed-error',
			error: String(error?.message ?? error).slice(0, 160),
			tookMs: Date.now() - started,
		};
	}
	const queryVector = Array.isArray(result?.query) ? result.query : [];
	const vectors = result?.modules instanceof Map ? result.modules : new Map(Object.entries(result?.modules ?? {}));
	const scores = new Map();
	for (const card of cards) {
		const similarity = cosine(queryVector, vectors.get(card.id));
		if (Number.isFinite(similarity) && similarity > 0) scores.set(card.id, similarity);
	}
	if (!scores.size) {
		return { ...base, status: 'error', reason: 'empty-vectors', tookMs: Date.now() - started };
	}
	const blocked = new Set(
		(Array.isArray(ranking.skipped) ? ranking.skipped : [])
			.filter((item) => String(item?.reason ?? '').startsWith('negative') || item?.reason === 'always-in-system')
			.map((item) => item.id),
	);
	const fused = fuseRanked({ ranked: ranking.ranked, index, scores, semantic: config, blocked });
	const shadowRoute = selectRanked(
		{ ...ranking, ranked: fused.ranked, floorScore: ranking.ranked[0]?.score ?? 0 },
		context,
	);
	return {
		...base,
		status: 'ok',
		reason: need.reason,
		tookMs: Date.now() - started,
		query: semanticQuery.slice(0, 120),
		scores: topSemanticScores(scores),
		introduced: fused.introduced,
		shadow: routeIds(shadowRoute),
		shadowRoute,
	};
}

/**
 * 路由并渲染一次记忆包。
 * @param {{ store?: string, mode?: string, query?: string, index?: object, readText?: (path: string) => Promise<string>|string, budgetTokens?: number, activePath?: string, cwd?: string, mentionedPaths?: string[], recentTools?: string[], alreadyInjected?: Map|Array, maxModules?: number, semantic?: object, recentPrompts?: Array<string|{text: string}>, embed?: Function }} options
 */
export async function planMemoryPack(options = {}) {
	const store = String(options.store ?? '');
	const mode = normalizeMemoryMode(options.mode);
	const query = String(options.query ?? '');
	const emptyPack = { text: '', tokens: 0, ids: [], truncated: false };
	if (mode === 'off') {
		return {
			mode,
			decision: 'off',
			route: null,
			items: [],
			pack: emptyPack,
			state: '',
			missing: [],
			selected: [],
			semantic: null,
			recent: null,
		};
	}

	const index = options.index && typeof options.index === 'object' ? options.index : { modules: [] };
	const budgetTokens = Math.max(0, Number(options.budgetTokens) || DEFAULT_BUDGET_TOKENS);
	const context = {
		query,
		activePath: options.activePath,
		cwd: options.cwd,
		mentionedPaths: options.mentionedPaths,
		recentTools: options.recentTools,
		alreadyInjected: options.alreadyInjected,
		budgetTokens,
		maxModules: options.maxModules,
	};
	const semanticConfig = resolveSemantic(options.semantic);
	let ranking = rankMemory(context, index);
	let lexicalRoute = selectRanked(ranking, context);
	let recentInfo = null;
	// 短追问（「继续」「做吧」）先尝试带上前两轮再做词面路由；
	// 只在当前词面为空或极弱时启用，避免旧话题污染正常提问。
	const recentQuery = buildSemanticQuery(query, options.recentPrompts, semanticConfig.trigger.shortQueryChars);
	if (recentQuery !== query && (lexicalRoute.selected.length === 0 || (Number(lexicalRoute.selected[0]?.score) || 0) < 8)) {
		const recentContext = { ...context, query: recentQuery };
		const recentRanking = rankMemory(recentContext, index);
		const recentRoute = selectRanked(recentRanking, context);
		// 命中的模块上一轮已经注入过时，selected 为空但 already 有值；
		// 同样算作「最近上下文可用」，只是决策应为 already 而不是 empty。
		const applied = recentRoute.selected.length > 0 || recentRoute.already.length > 0;
		recentInfo = { applied, query: recentQuery.slice(0, 160) };
		if (applied) {
			ranking = recentRanking;
			lexicalRoute = recentRoute;
		}
	}
	let route = lexicalRoute;
	let semanticInfo = null;
	if (semanticConfig.enabled && semanticConfig.mode !== 'off') {
		const pass = await semanticPass({
			index,
			ranking,
			lexical: lexicalRoute,
			semantic: semanticConfig,
			query,
			recent: options.recentPrompts,
			embed: options.embed,
			context,
		});
		const applied = pass.status === 'ok' && semanticConfig.mode === 'inject';
		if (applied) route = pass.shadowRoute;
		semanticInfo = {
			mode: semanticConfig.mode,
			status: pass.status,
			reason: pass.reason,
			provider: semanticConfig.provider,
			model: semanticConfig.model,
			tookMs: pass.tookMs,
			scores: pass.scores,
			introduced: pass.introduced,
			effective: routeIds(route),
			shadow: pass.status === 'ok' ? pass.shadow : null,
			...(pass.query ? { query: pass.query } : {}),
			...(pass.error ? { error: pass.error } : {}),
		};
	}

	const items = [];
	const missing = [];
	if (route.selected.length > 0 && typeof options.readText === 'function') {
		for (const item of route.selected) {
			let text = '';
			try {
				text = String((await options.readText(item.path)) ?? '');
			} catch {
				text = '';
			}
			if (!text.trim()) {
				missing.push(item.path);
				continue;
			}
			items.push({ ...item, text });
		}
	}

	const pack = items.length > 0
		? renderPack({ store, query, budgetTokens, items })
		: emptyPack;
	const state = pack.text ? stateLine(store, pack.ids) : '';
	const decision = pack.text ? 'inject' : route.already.length > 0 ? 'already' : 'empty';

	return {
		mode,
		decision,
		route,
		items,
		pack,
		state,
		missing,
		selected: items.map((item) => item.id),
		semantic: semanticInfo,
		recent: recentInfo,
	};
}

/** 把记忆包与状态行追加到最后一条用户消息末尾；没有用户消息或已含同一包时返回 null。 */
export function appendPack(messages, plan) {
	const packText = String(plan?.pack?.text ?? '');
	if (!Array.isArray(messages) || !packText || !plan?.state) return null;
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const message = messages[i];
		if (message?.role !== 'user' || typeof message.content !== 'string') continue;
		const text = message.content;
		if (text.includes(packText)) return null;
		const next = [...messages];
		next[i] = {
			...message,
			content: `${text.trimEnd()}\n\n${packText}\n${plan.state}`,
		};
		return next;
	}
	return null;
}
