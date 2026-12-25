// 渲染注入包：把选中的模块（或它命中的章节）拼成尾部注入的 <memory_pack>。
// 渲染是确定性的，不调模型；预算不够时截断并打标记。

import { SECTION_BUDGET_TOKENS, SECTION_THRESHOLD_TOKENS } from './policy.js';
import { escapeXml, estimateTokens, normalizeText, queryTerms, sectionsOf, stripFrontmatter } from './text.js';

function scoreSection(section, terms) {
	const haystack = normalizeText(`${section.title} ${section.text}`);
	let score = 0;
	for (const term of terms) {
		const key = normalizeText(term);
		if (key.length < 2 || !haystack.includes(key)) continue;
		score += key.length >= 4 ? 2 : 1;
		if (score >= 20) break;
	}
	return score;
}

/** 从长模块里挑出与查询最相关的 H2/H3 章节；没有命中时保留开头一段。 */
export function pickSections(text, query, budgetTokens = SECTION_BUDGET_TOKENS) {
	const sections = sectionsOf(text);
	if (sections.length === 0) return { selected: [], tokens: 0, index: [] };
	const terms = queryTerms(query);
	const scored = sections.map((section, order) => ({
		...section,
		order,
		score: scoreSection(section, terms),
	}));
	const ranked = [...scored].sort((a, b) => b.score - a.score || a.order - b.order);
	const budget = Math.max(1, Number(budgetTokens) || SECTION_BUDGET_TOKENS);
	const selected = [];
	let used = 0;
	for (const section of ranked) {
		if (section.score <= 0 && selected.length > 0) continue;
		const cost = estimateTokens(section.text);
		if (selected.length > 0 && used + cost > budget) continue;
		selected.push(section);
		used += cost;
		if (used >= budget) break;
	}
	selected.sort((a, b) => a.order - b.order);
	return { selected, tokens: used, index: sections.map((section) => section.title) };
}

function sanitize(text) {
	return String(text ?? '')
		.replace(/<\/memory_pack>/gi, '<\\/memory_pack>')
		.replace(/<\/memory(?=[\s>])/gi, '<\\/memory');
}

function truncateToTokens(text, maxTokens) {
	const value = String(text ?? '');
	const limit = Math.max(0, Number(maxTokens) || 0);
	if (limit <= 0) return '';
	let low = 0;
	let high = value.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (estimateTokens(value.slice(0, mid)) <= limit - 1) low = mid;
		else high = mid - 1;
	}
	return `${value.slice(0, low).trimEnd()}\n…`;
}

/**
 * 渲染记忆包。
 * @param {{ store?: string, query?: string, budgetTokens?: number, items?: Array<{id: string, title?: string, path?: string, text?: string, hash?: string, sectionOnly?: boolean}> }} input
 */
export function renderPack(input = {}) {
	const store = String(input.store ?? '');
	const query = String(input.query ?? '');
	const budget = Math.max(0, Number(input.budgetTokens) || 0);
	const reserve = budget > 0 ? estimateTokens(`<memory_pack store="${store}" tokens="9999">\n\n</memory_pack>`) + 4 : 0;
	const bodyBudget = budget > 0 ? Math.max(0, budget - reserve) : 0;
	const items = Array.isArray(input.items) ? input.items.filter((item) => item && item.id) : [];
	const parts = [];
	const ids = [];
	let used = 0;
	let truncated = false;
	for (const item of items) {
		let body = stripFrontmatter(String(item.text ?? '')).trim();
		if (!body) continue;
		const sectionOnly = item.sectionOnly ?? estimateTokens(body) > SECTION_THRESHOLD_TOKENS;
		let mode = 'full';
		if (sectionOnly) {
			const picked = pickSections(body, query, SECTION_BUDGET_TOKENS);
			if (picked.selected.length > 0) {
				const indexLine = picked.index.length > 1 ? `<!-- 章节：${picked.index.join(' / ')} -->\n` : '';
				body = `${indexLine}${picked.selected.map((section) => section.text).join('\n\n')}`;
				mode = 'sections';
			} else {
				body = truncateToTokens(body, SECTION_BUDGET_TOKENS);
				mode = 'excerpt';
				truncated = true;
			}
		}
		const attrs = [`id="${escapeXml(item.id)}"`];
		if (item.path) attrs.push(`path="${escapeXml(item.path)}"`);
		if (item.title) attrs.push(`title="${escapeXml(item.title)}"`);
		const overhead = estimateTokens(`<memory ${attrs.join(' ')}>\n\n</memory>`);
		const cost = estimateTokens(body);
		if (bodyBudget > 0 && used + overhead + cost > bodyBudget) {
			const remaining = bodyBudget - used - overhead;
			if (remaining < 80) {
				truncated = true;
				break;
			}
			body = truncateToTokens(body, remaining);
			if (mode === 'full') mode = 'excerpt';
			truncated = true;
		}
		if (mode !== 'full') attrs.push(`mode="${mode}"`);
		const rendered = `<memory ${attrs.join(' ')}>\n${sanitize(body)}\n</memory>`;
		parts.push(rendered);
		ids.push({ id: item.id, hash: String(item.hash ?? '') });
		used += estimateTokens(rendered);
	}
	if (parts.length === 0) return { text: '', tokens: 0, ids: [], truncated: false };
	const header = `<memory_pack store="${escapeXml(store)}" tokens="${used}">`;
	const text = `${header}\n${parts.join('\n')}\n</memory_pack>`;
	return { text, tokens: estimateTokens(text), ids, truncated };
}

/** 已注入状态的单行标记，下一轮据此做增量。 */
export function stateLine(store, selected) {
	const items = (Array.isArray(selected) ? selected : []).filter((item) => item && item.id);
	if (items.length === 0) return '';
	const payload = items.map((item) => `${item.id}@${String(item.hash ?? '')}`).join(', ');
	return `<!-- memory-state: ${String(store ?? '')} | ${payload} -->`;
}

export function parseStateLine(text) {
	const match = /<!--\s*memory-state:\s*([^|]*?)\s*\|\s*([^>]*?)\s*-->/i.exec(String(text ?? ''));
	if (!match) return { store: '', items: [] };
	const store = match[1].trim();
	const items = match[2]
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry) => {
			const at = entry.lastIndexOf('@');
			return at > 0 ? { id: entry.slice(0, at), hash: entry.slice(at + 1) } : { id: entry, hash: '' };
		});
	return { store, items };
}
