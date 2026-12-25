// 语义重排：只在确定性路由拿不准时介入，作为词面打分的校准层。
// 这里只放纯函数；向量由调用方提供（Claude hook 走本地 Ollama，Agent 不接）。
// 默认 shadow：只把语义结果写进日志，不改变实际注入，便于先观察命中率再切换。

import { flat, normalizeText } from './text.js';

export const SEMANTIC_MODES = Object.freeze(['off', 'shadow', 'inject']);

const SHORT_QUERY_DEFAULT = 12;
const TOP_SCORE_DEFAULT = 20;
const SCORE_GAP_DEFAULT = 4;

export const DEFAULT_SEMANTIC = Object.freeze({
	enabled: true,
	mode: 'shadow',
	provider: 'ollama',
	endpoint: 'http://127.0.0.1:11434',
	model: 'bge-m3:latest',
	timeoutMs: 1500,
	alpha: 0.35,
	minSimilarity: 0.45,
	introduceSimilarity: 0.65,
	trigger: Object.freeze({
		topScoreBelow: TOP_SCORE_DEFAULT,
		scoreGapBelow: SCORE_GAP_DEFAULT,
		shortQueryChars: SHORT_QUERY_DEFAULT,
	}),
});

function clamp(value, min, max, fallback) {
	const number = Number(value);
	if (!Number.isFinite(number)) return fallback;
	return Math.min(max, Math.max(min, number));
}

function normalizeMode(value, fallback) {
	const mode = String(value ?? '').trim().toLowerCase();
	return SEMANTIC_MODES.includes(mode) ? mode : fallback;
}

/** 解析 `semantic: { … }`；数字做区间约束，未知模式回落到 shadow。 */
export function resolveSemantic(raw = {}) {
	const source = raw && typeof raw === 'object' ? raw : {};
	const trigger = source.trigger && typeof source.trigger === 'object' ? source.trigger : {};
	const enabled = source.enabled === undefined ? DEFAULT_SEMANTIC.enabled : source.enabled !== false && source.enabled !== 'false';
	return Object.freeze({
		enabled,
		mode: normalizeMode(source.mode, DEFAULT_SEMANTIC.mode),
		provider: String(source.provider ?? DEFAULT_SEMANTIC.provider).trim() || DEFAULT_SEMANTIC.provider,
		endpoint: String(source.endpoint ?? DEFAULT_SEMANTIC.endpoint).trim() || DEFAULT_SEMANTIC.endpoint,
		model: String(source.model ?? DEFAULT_SEMANTIC.model).trim() || DEFAULT_SEMANTIC.model,
		timeoutMs: Math.round(clamp(source.timeoutMs, 200, 10000, DEFAULT_SEMANTIC.timeoutMs)),
		alpha: clamp(source.alpha, 0, 1, DEFAULT_SEMANTIC.alpha),
		minSimilarity: clamp(source.minSimilarity, 0, 1, DEFAULT_SEMANTIC.minSimilarity),
		introduceSimilarity: clamp(source.introduceSimilarity, 0, 1, DEFAULT_SEMANTIC.introduceSimilarity),
		trigger: Object.freeze({
			topScoreBelow: clamp(trigger.topScoreBelow, 1, 1000, DEFAULT_SEMANTIC.trigger.topScoreBelow),
			scoreGapBelow: clamp(trigger.scoreGapBelow, 0, 1000, DEFAULT_SEMANTIC.trigger.scoreGapBelow),
			shortQueryChars: Math.round(clamp(trigger.shortQueryChars, 1, 500, DEFAULT_SEMANTIC.trigger.shortQueryChars)),
		}),
	});
}

/**
 * 语义查询文本：短追问（「继续」「做吧」「真实测试一下」）拼上最近两轮，
 * 避免只拿几个字去算相似度；正常长度的提问不带上下文，防止旧话题污染。
 */
export function buildSemanticQuery(prompt, recent = [], shortQueryChars = SHORT_QUERY_DEFAULT) {
	const text = String(prompt ?? '').trim();
	if (!text) return '';
	const limit = Math.round(clamp(shortQueryChars, 1, 500, SHORT_QUERY_DEFAULT));
	if (normalizeText(text).length >= limit) return text;
	const items = (Array.isArray(recent) ? recent : [])
		.map((item) => (typeof item === 'string' ? item : item?.text))
		.map((item) => String(item ?? '').trim())
		.filter((item) => item && item !== text);
	// 连续几轮都是「继续」「做吧」时，短句会把真正的话题挤出窗口；
	// 优先取有信息量的历史轮次，没有时再退回最近两轮。
	const substantive = items.filter((item) => normalizeText(item).length >= limit);
	const previous = (substantive.length ? substantive : items).slice(-2);
	if (!previous.length) return text;
	return [...previous, text].join('；').slice(-600);
}

/**
 * 是否需要语义层。只在词面路由「空、低分、前两名接近、短追问」时介入；
 * 已经稳定命中（例如路径 + 多个工具）时不额外跑模型。
 */
export function needsSemantic({ prompt, route, semantic } = {}) {
	const config = resolveSemantic(semantic);
	if (!config.enabled || config.mode === 'off') return { needed: false, reason: 'disabled' };
	const text = String(prompt ?? '').trim();
	if (!text) return { needed: false, reason: 'empty-prompt' };
	const selected = Array.isArray(route?.selected) ? route.selected : [];
	if (!selected.length) {
		if (Array.isArray(route?.already) && route.already.length) return { needed: false, reason: 'already' };
		return { needed: true, reason: 'empty' };
	}
	const top = Number(selected[0]?.score) || 0;
	if (top < config.trigger.topScoreBelow) return { needed: true, reason: 'low-top' };
	if (selected.length >= 2) {
		const gap = top - (Number(selected[1]?.score) || 0);
		if (gap <= config.trigger.scoreGapBelow) return { needed: true, reason: 'close-gap' };
	}
	if (normalizeText(text).length < config.trigger.shortQueryChars) return { needed: true, reason: 'short-query' };
	return { needed: false, reason: 'confident' };
}

/** 单模块的向量化文本：标题 + 显式触发词 + 摘要 + 小标题，够区分主题即可。 */
export function moduleCard(module) {
	const title = String(module?.title ?? '').trim();
	const triggers = (Array.isArray(module?.match?.triggers) ? module.match.triggers : [])
		.map((item) => String(item ?? '').trim())
		.filter(Boolean)
		.slice(0, 16)
		.join('、');
	const summary = String(module?.summary ?? '').trim();
	const headings = (Array.isArray(module?.headings) ? module.headings : []).slice(0, 6).join('、');
	return flat([title, triggers ? `触发：${triggers}` : '', summary, headings].filter(Boolean).join('。'), 360);
}

export function cosine(a, b) {
	const left = Array.isArray(a) ? a : [];
	const right = Array.isArray(b) ? b : [];
	const length = Math.min(left.length, right.length);
	if (!length || left.length !== right.length) return 0;
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < length; i += 1) {
		const x = Number(left[i]);
		const y = Number(right[i]);
		if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
		dot += x * y;
		na += x * x;
		nb += y * y;
	}
	if (na === 0 || nb === 0) return 0;
	return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function sortRanked(a, b) {
	return b.score - a.score || b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * 把语义相似度融回候选。
 * - 已有词面候选：final = 词面分 + alpha × 超出门槛的相似度（0–100 分制）；
 * - 词面完全没候选、或最高分仍偏低时，允许高相似度模块「被引入」；
 * - negative / always 模块不参与，避免语义绕过否决条件。
 */
export function fuseRanked({ ranked = [], index = {}, scores, semantic, blocked } = {}) {
	const config = resolveSemantic(semantic);
	const scoreMap = scores instanceof Map ? scores : new Map(Object.entries(scores ?? {}));
	const blockedIds = blocked instanceof Set ? blocked : new Set(blocked ?? []);
	const modules = new Map((Array.isArray(index.modules) ? index.modules : []).map((module) => [module.id, module]));
	const merged = new Map();
	for (const item of Array.isArray(ranked) ? ranked : []) {
		if (!item?.id) continue;
		const similarity = Number(scoreMap.get(item.id)) || 0;
		const bonus = config.alpha * Math.max(0, similarity - config.minSimilarity) * 100;
		merged.set(item.id, {
			...item,
			score: Math.round((item.score + bonus) * 10) / 10,
			semantic: { similarity, bonus: Math.round(bonus * 10) / 10 },
		});
	}

	// 用加分前的词面最高分判断能否引入，避免语义加分把门槛自己抬高。
	const lexicalTop = ranked.length ? Math.max(...ranked.map((item) => Number(item.score) || 0)) : 0;
	// 词面已有多个候选、或最高分不算太低时，语义只重排，不另拉新模块，
	// 避免一次相似度计算把原本正确的候选挤掉。
	const allowIntroduce = merged.size === 0 || (merged.size < 2 && lexicalTop < 8);
	const introduced = [];
	if (allowIntroduce) {
		const candidates = [...scoreMap.entries()]
			.filter(([id, similarity]) => id && !merged.has(id) && !blockedIds.has(id) && Number(similarity) >= config.introduceSimilarity)
			.sort((a, b) => Number(b[1]) - Number(a[1]))
			.slice(0, 2);
		for (const [id, similarity] of candidates) {
			const module = modules.get(id);
			if (!module || module.always) continue;
			const raw = config.alpha * Number(similarity) * 100;
			const score = Math.round((merged.size ? Math.min(raw, lexicalTop + 6) : raw) * 10) / 10;
			merged.set(id, {
				id,
				title: module.title,
				path: module.path,
				hash: module.hash,
				tokens: Number(module.tokens) || 0,
				priority: Number(module.priority) || 0,
				score,
				reason: `semantic:${Number(similarity).toFixed(3)}`,
				semantic: { similarity: Number(similarity), bonus: score, introduced: true },
			});
			introduced.push(id);
		}
	}

	return {
		ranked: [...merged.values()].sort(sortRanked),
		introduced,
		allowedIntroduction: allowIntroduce,
	};
}

export { sortRanked };
