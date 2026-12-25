// 从模块 Markdown 自动派生索引元数据：标题、摘要、章节、触发词、路径、工具、负向条件。
// 不要求模块手写路由表；frontmatter 只作为可选覆盖。

import { defaultPriority, KNOWN_TOOLS, MAX_KEYWORDS, MAX_NEGATIVE, MAX_PATHS, MAX_TOOLS } from './policy.js';
import {
	estimateTokens,
	firstHeading,
	firstParagraph,
	flat,
	hashText,
	headingsOf,
	keywordCandidates,
	negativeTerms,
	parseFrontmatter,
	pathPrefixes,
	splitList,
	stripFrontmatter,
	toolNamesIn,
	unique,
} from './text.js';

function basenameOf(id) {
	const value = String(id ?? '');
	const index = value.lastIndexOf('/');
	return index >= 0 ? value.slice(index + 1) : value;
}

function relativeId(path, root) {
	const value = String(path ?? '').replace(/\\/g, '/');
	const prefix = `${String(root ?? '').replace(/\/+$/, '')}/`;
	const rel = value.startsWith(prefix) ? value.slice(prefix.length) : value;
	return rel.replace(/\.md$/i, '');
}

function truthy(value) {
	return value === true || value === 'true' || value === 'yes' || value === 1 || value === '1';
}

/**
 * 派生单个模块。
 * @param {{ path: string, text: string, mtime?: number, root?: string, hint?: string }} input
 */
export function deriveModule(input = {}) {
	const path = String(input.path ?? '').replace(/\\/g, '/');
	const text = String(input.text ?? '');
	const root = String(input.root ?? '').replace(/\/+$/, '');
	const id = relativeId(path, root);
	const { data, body } = parseFrontmatter(text);
	const title = String(data.title ?? firstHeading(body) ?? basenameOf(id)).trim() || basenameOf(id);
	const headings = headingsOf(body);
	const hint = String(input.hint ?? '').trim();
	const summary = flat(String(data.summary || hint || firstParagraph(body) || headings.join('、') || ''), 160);
	const tags = splitList(data.tags);
	const triggers = splitList(data.triggers);
	const keywords = unique([
		...triggers,
		...keywordCandidates(title, 6),
		...keywordCandidates(headings.join(' '), 8),
		...tags.filter((tag) => tag !== 'memory').map((tag) => tag.trim()),
		...keywordCandidates(stripFrontmatter(text), 24),
	]).slice(0, MAX_KEYWORDS);
	const declaredPaths = splitList(data.paths);
	const paths = unique([...declaredPaths, ...pathPrefixes(body, MAX_PATHS)]).slice(0, MAX_PATHS);
	const tools = unique([...splitList(data.tools), ...toolNamesIn(body, KNOWN_TOOLS)]).slice(0, MAX_TOOLS);
	const negative = unique([...splitList(data.negative), ...negativeTerms(body)]).slice(0, MAX_NEGATIVE);
	const priorityValue = Number(data.priority);
	const priority = Number.isFinite(priorityValue) ? priorityValue : defaultPriority(id);
	return {
		id,
		path,
		title,
		summary,
		headings,
		match: { keywords, triggers, paths, declaredPaths: declaredPaths.slice(0, MAX_PATHS), tools, negative },
		priority,
		always: truthy(data.always) || id === 'core',
		chars: text.length,
		tokens: estimateTokens(stripFrontmatter(text)),
		hash: hashText(text),
		updated: String(data.updated ?? '').trim(),
	};
}

export { relativeId };
