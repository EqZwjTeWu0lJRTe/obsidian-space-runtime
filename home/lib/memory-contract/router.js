// 确定性记忆路由：不调模型，只按查询词、路径、工具与负向条件打分。
// 两端共用同一套算法；选中哪些模块由各自的存储索引决定。

import {
	DEFAULT_BUDGET_TOKENS,
	MAX_MODULES,
	MIN_SCORE,
	SECTION_BUDGET_TOKENS,
	SECTION_THRESHOLD_TOKENS,
} from './policy.js';
import { normalizeText, queryTerms } from './text.js';

function pathSignals(context) {
	const list = [
		context.activePath,
		context.cwd,
		...(Array.isArray(context.mentionedPaths) ? context.mentionedPaths : []),
	];
	return list.map((item) => normalizeText(item)).filter(Boolean);
}

function alreadyMap(value) {
	const map = new Map();
	if (value instanceof Map) {
		for (const [id, hash] of value) map.set(String(id), String(hash));
		return map;
	}
	for (const item of Array.isArray(value) ? value : []) {
		if (item && item.id) map.set(String(item.id), String(item.hash ?? item.contentHash ?? ''));
	}
	return map;
}

function negativeHit(module, queryNorm, paths, tools) {
	for (const raw of module.match?.negative ?? []) {
		const term = normalizeText(raw);
		if (!term) continue;
		if (queryNorm.includes(term)) return `negative:${raw}`;
		if (term.endsWith('/') && paths.some((path) => path.startsWith(term))) return `negative-path:${raw}`;
		if (tools.has(term)) return `negative-tool:${raw}`;
	}
	return '';
}

function pathHit(module, paths, queryNorm) {
	let weak = '';
	const declared = new Set(
		(module.match?.declaredPaths ?? module.match?.paths ?? []).map((item) => normalizeText(item)),
	);
	for (const raw of module.match?.paths ?? []) {
		const prefix = normalizeText(raw);
		if (!prefix) continue;
		const scope = prefix.endsWith('/') ? prefix : `${prefix}/`;
		for (const path of paths) {
			if (path === prefix || path.startsWith(scope)) return { raw, strong: true };
		}
		// 用户常说「日记 / 归档」而不带斜杠；只认 frontmatter 显式声明的路径，
		// 自动从正文提取的日志目录（如 归档/mcp日志 的父级）不参与弱匹配。
		const bare = prefix.replace(/\/+$/, '');
		if (!weak && declared.has(prefix) && bare && !bare.includes('/') && bare.length >= 2 && queryNorm.includes(bare)) {
			weak = raw;
		}
	}
	return weak ? { raw: weak, strong: false } : null;
}

function toolHit(module, tools) {
	for (const raw of module.match?.tools ?? []) {
		const name = String(raw ?? '').trim();
		if (name && tools.has(name)) return name;
	}
	return '';
}

function keywordScore(module, queryNorm, terms) {
	let score = 0;
	let explicitHits = 0;
	const reasons = [];
	const matched = new Set();
	// frontmatter 显式声明的 triggers 是强信号；正文派生的词只做弱补充，
	// 否则「规则」「用户」这类通用词会把无关模块顶上来。
	const triggers = new Set((module.match?.triggers ?? []).map((item) => normalizeText(item)));
	const legacy = triggers.size === 0;
	for (const raw of module.match?.keywords ?? []) {
		const key = normalizeText(raw);
		if (key.length < 2 || matched.has(key)) continue;
		if (!queryNorm.includes(key)) continue;
		matched.add(key);
		const explicit = legacy || triggers.has(key);
		if (explicit) {
			explicitHits += 1;
			// 没有 frontmatter triggers 的旧索引保持原权重，避免升级改变既有命中。
			score += key.length >= 4 ? (legacy ? 4 : 5) : (legacy ? 3 : 4);
			reasons.push(`keyword:${raw}`);
		} else {
			score += key.length >= 4 ? 2 : 1;
			reasons.push(`weak:${raw}`);
		}
		if (reasons.length >= 6) break;
	}
	const titleText = normalizeText(`${module.title} ${(module.headings ?? []).join(' ')}`);
	let titleHits = 0;
	for (const term of terms) {
		const key = normalizeText(term);
		if (key.length < 2 || !titleText.includes(key) || matched.has(key)) continue;
		matched.add(key);
		titleHits += 1;
		if (titleHits >= 3) break;
	}
	if (titleHits > 0) {
		score += titleHits * 2;
		reasons.push(`title:${titleHits}`);
	}
	return { score, reasons, explicitHits, legacy };
}

/**
 * 只做打分与排序，不应用相关性下限、预算、去重与模块数限制。
 * 语义重排需要先拿到完整候选，再由 selectRanked 统一收口。
 * @param {{ query?: string, activePath?: string, cwd?: string, mentionedPaths?: string[], recentTools?: string[], budgetTokens?: number, maxModules?: number, minScore?: number }} context
 * @param {{ modules?: object[] }} index
 */
export function rankMemory(context = {}, index = {}) {
	const modules = Array.isArray(index.modules) ? index.modules : [];
	const query = String(context.query ?? '');
	const queryNorm = normalizeText(query);
	const terms = queryTerms(query);
	const paths = pathSignals(context);
	const mentioned = new Set(terms.map((term) => normalizeText(term)));
	const tools = new Set((Array.isArray(context.recentTools) ? context.recentTools : []).map((item) => String(item ?? '').trim()).filter(Boolean));
	for (const path of paths) {
		for (const part of path.split('/')) {
			if (part) mentioned.add(part);
		}
	}
	const budget = Math.max(0, Number(context.budgetTokens) || DEFAULT_BUDGET_TOKENS);
	const maxModules = Math.max(1, Number(context.maxModules) || MAX_MODULES);
	const minScore = Number.isFinite(Number(context.minScore)) ? Number(context.minScore) : MIN_SCORE;
	const ranked = [];
	const skipped = [];

	for (const module of modules) {
		if (!module || !module.id) continue;
		if (module.always) {
			skipped.push({ id: module.id, reason: 'always-in-system' });
			continue;
		}
		const negative = negativeHit(module, queryNorm, paths, tools);
		if (negative) {
			skipped.push({ id: module.id, reason: negative });
			continue;
		}
		const reasons = [];
		let score = 0;
		const explicit = queryNorm.includes(`@memory:${normalizeText(module.id)}`);
		if (explicit) {
			score += 1000;
			reasons.push('explicit');
		}
		const path = pathHit(module, paths, queryNorm);
		if (path) {
			score += path.strong ? 80 : 12;
			reasons.push(`${path.strong ? 'path' : 'path-name'}:${path.raw}`);
		}
		const tool = toolHit(module, tools);
		if (tool) {
			score += 60;
			reasons.push(`tool:${tool}`);
		}
		const keyword = keywordScore(module, queryNorm, terms);
		score += keyword.score;
		reasons.push(...keyword.reasons);
		// 有显式 triggers 的模块，必须命中至少一个 trigger / 路径 / 工具；
		// 正文派生词只加权重，不能单独把模块拉进来。
		const matched = explicit || Boolean(path) || Boolean(tool)
			|| keyword.explicitHits > 0
			|| (keyword.legacy && keyword.score > 0);
		if (!matched) {
			skipped.push({ id: module.id, reason: 'no-match' });
			continue;
		}
		// 优先级只做同分排序的微调；10 分相当于 3 个关键词，会把「只沾一个词」的规则模块顶上来。
		score += Math.min(3, Math.round((Number(module.priority) || 0) / 3));
		if (score < minScore) {
			skipped.push({ id: module.id, reason: 'low-score', score });
			continue;
		}
		ranked.push({
			id: module.id,
			title: module.title,
			path: module.path,
			hash: module.hash,
			tokens: Number(module.tokens) || 0,
			priority: Number(module.priority) || 0,
			score,
			reason: reasons.join('|'),
		});
	}

	const sorted = [...ranked].sort(sortRanked);
	return { ranked: sorted, skipped, budget, maxModules, minScore };
}

function sortRanked(a, b) {
	return b.score - a.score || b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * 从完整候选里选出最终注入的模块：相关性下限 → 模块数 → 去重 → 预算。
 * @param {{ ranked: object[], skipped: object[], budget: number, maxModules: number, minScore: number }} ranking
 * @param {{ alreadyInjected?: Array<{id: string, hash: string}>|Map, budgetTokens?: number, maxModules?: number, minScore?: number }} context
 */
export function selectRanked(ranking = {}, context = {}) {
	const ranked = Array.isArray(ranking.ranked) ? ranking.ranked : [];
	const minScore = Number.isFinite(Number(ranking.minScore))
		? Number(ranking.minScore)
		: Number.isFinite(Number(context.minScore))
			? Number(context.minScore)
			: MIN_SCORE;
	const budget = Math.max(0, Number(ranking.budget ?? context.budgetTokens) || DEFAULT_BUDGET_TOKENS);
	const maxModules = Math.max(1, Number(ranking.maxModules ?? context.maxModules) || MAX_MODULES);
	const already = alreadyMap(context.alreadyInjected);
	const skipped = [...(Array.isArray(ranking.skipped) ? ranking.skipped : [])];

	// 有一个明显强命中（路径 / 工具 / 多关键词）时，只带上同一量级的模块；
	// 否则一个「归档」会把 Skills 管理、体系边界这类只沾一个词的模块一起拖进来。
	// 语义重排不应收紧词面阶段的相关性门槛；调用方可显式给出 floorScore。
	const topScore = Number.isFinite(Number(ranking.floorScore)) ? Number(ranking.floorScore) : (ranked[0]?.score ?? 0);
	const relevanceFloor = topScore >= 20
		? Math.max(minScore, Math.ceil(topScore * 0.7))
		: topScore >= 12
			? Math.max(minScore, Math.ceil(topScore * 0.6))
			: minScore;

	const selected = [];
	const alreadySelected = [];
	let used = 0;
	for (const item of ranked) {
		if (item.score < relevanceFloor) {
			skipped.push({ id: item.id, reason: 'low-relevance', score: item.score });
			continue;
		}
		if (selected.length >= maxModules) {
			skipped.push({ id: item.id, reason: 'max-modules', score: item.score });
			continue;
		}
		const previous = already.get(item.id);
		if (previous && previous === item.hash) {
			alreadySelected.push(item);
			continue;
		}
		const sectionOnly = item.tokens > SECTION_THRESHOLD_TOKENS;
		const cost = sectionOnly ? Math.min(item.tokens, SECTION_BUDGET_TOKENS) : item.tokens;
		if (used + cost > budget) {
			skipped.push({ id: item.id, reason: 'budget', score: item.score });
			continue;
		}
		selected.push({ ...item, sectionOnly, cost });
		used += cost;
	}

	return {
		selected,
		already: alreadySelected,
		skipped,
		tokens: used,
		decision: selected.length > 0 ? 'inject' : alreadySelected.length > 0 ? 'already' : 'empty',
		budget,
	};
}

/** 路由一次请求（确定性打分 + 统一收口）。 */
export function routeMemory(context = {}, index = {}) {
	return selectRanked(rankMemory(context, index), context);
}
