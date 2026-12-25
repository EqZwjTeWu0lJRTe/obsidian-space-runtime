// 索引编译与校验：输入是某个存储根目录下的 Markdown 条目，输出是 context-index.json。
// 两库各自编译、各自校验；这里只认识“一个存储”，不跨库读取。

import { deriveModule, relativeId } from './derive.js';
import { CONTRACT_VERSION, MAX_MODULE_CHARS, STORE_ROOTS } from './policy.js';
import { hashText, splitList } from './text.js';

function normalizePath(value) {
	return String(value ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function isModuleFile(path) {
	const value = normalizePath(path);
	if (!/\.md$/i.test(value)) return false;
	const base = value.slice(value.lastIndexOf('/') + 1);
	if (base === 'INDEX.md') return false;
	if (/^\./.test(base)) return false;
	if (/(\.bak|\.old|\.orig|~|\.swp)$/i.test(base)) return false;
	return true;
}

/**
 * 编译一个存储。
 * @param {{ store: 'claude'|'agent', root?: string, entries: Array<{path: string, text: string, mtime?: number, hint?: string}>, now?: string }} input
 */
export function compileStore(input = {}) {
	const store = String(input.store ?? '');
	const root = String(input.root ?? STORE_ROOTS[store] ?? '').replace(/\/+$/, '');
	if (!STORE_ROOTS[store]) throw new Error(`未知记忆存储：${store || '未指定'}`);
	if (!root) throw new Error(`记忆存储 ${store} 缺少根目录`);
	const entries = (Array.isArray(input.entries) ? input.entries : [])
		.filter((entry) => entry && isModuleFile(entry.path))
		.map((entry) => ({
			path: normalizePath(entry.path),
			text: String(entry.text ?? ''),
			mtime: Number(entry.mtime) || 0,
			hint: String(entry.hint ?? ''),
		}))
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const modules = entries
		.map((entry) =>
			deriveModule({
				path: entry.path,
				text: entry.text,
				mtime: entry.mtime,
				root,
				hint: entry.hint,
			}),
		)
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const sourceHash = hashText(
		entries
			.map((entry) => `${entry.path} ${hashText(entry.text)} ${hashText(entry.hint)}`)
			.join('\n'),
	);
	return {
		contract: CONTRACT_VERSION,
		store,
		root,
		generatedAt: String(input.now ?? new Date().toISOString()),
		sourceHash,
		modules,
	};
}

/** 机械校验索引：版本、路径边界、必填字段、重复 id。返回问题清单。 */
export function validateIndex(index) {
	const problems = [];
	const value = index && typeof index === 'object' ? index : {};
	if (value.contract !== CONTRACT_VERSION) {
		problems.push(`contract 应为 ${CONTRACT_VERSION}，实际 ${String(value.contract)}`);
	}
	if (!STORE_ROOTS[value.store]) problems.push(`store 非法：${String(value.store)}`);
	const root = normalizePath(value.root).replace(/\/+$/, '');
	if (!root) problems.push('缺少 root');
	if (typeof value.sourceHash !== 'string' || !value.sourceHash) problems.push('缺少 sourceHash');
	if (!Array.isArray(value.modules)) {
		problems.push('modules 必须是数组');
		return problems;
	}
	const ids = new Set();
	const paths = new Set();
	for (const module of value.modules) {
		const label = module?.id || module?.path || '(未知模块)';
		if (!module || typeof module !== 'object') {
			problems.push('modules 里存在非对象项');
			continue;
		}
		if (!module.id) problems.push(`${label}: 缺少 id`);
		if (!module.title) problems.push(`${label}: 缺少 title`);
		if (ids.has(module.id)) problems.push(`${label}: id 重复`);
		ids.add(module.id);
		const path = normalizePath(module.path);
		if (!path) problems.push(`${label}: 缺少 path`);
		else {
			if (paths.has(path)) problems.push(`${label}: path 重复`);
			paths.add(path);
			if (!path.startsWith(`${root}/`)) problems.push(`${label}: 路径不在 ${root}/ 内`);
			if (path.includes('..')) problems.push(`${label}: 路径包含 ..`);
			if (!/\.md$/i.test(path)) problems.push(`${label}: 不是 .md 文件`);
			if (relativeId(path, root) !== module.id) problems.push(`${label}: id 与路径不一致`);
		}
		if (!Number.isFinite(module.chars) || module.chars <= 0) problems.push(`${label}: chars 非法`);
		if (module.chars > MAX_MODULE_CHARS) problems.push(`${label}: ${module.chars} 字符，超过 ${MAX_MODULE_CHARS}`);
		if (!Number.isFinite(module.tokens) || module.tokens <= 0) problems.push(`${label}: tokens 非法`);
		if (typeof module.hash !== 'string' || !module.hash) problems.push(`${label}: 缺少 hash`);
		if (typeof module.always !== 'boolean') problems.push(`${label}: always 必须是布尔值`);
		if (!Number.isFinite(module.priority)) problems.push(`${label}: priority 必须是数字`);
		const match = module.match;
		if (!match || typeof match !== 'object') {
			problems.push(`${label}: 缺少 match`);
			continue;
		}
		for (const key of ['keywords', 'paths', 'tools', 'negative']) {
			if (!Array.isArray(match[key])) problems.push(`${label}: match.${key} 必须是数组`);
		}
	}
	return problems;
}

/** 生成人类可读的路由表，写进 INDEX.md 的自动块。 */
export function buildRouteBlock(index) {
	const modules = Array.isArray(index?.modules) ? index.modules : [];
	const lines = ['| 模块 | 路径 | 何时读取 |', '| --- | --- | --- |'];
	for (const module of modules) {
		const hint = String(module.summary || module.headings?.slice(0, 3).join('、') || '按需读取').replace(/\|/g, '\\|');
		lines.push(`| ${module.title} | \`${module.path}\` | ${hint} |`);
	}
	return lines.join('\n');
}

/** 用标记块替换生成内容；没有标记时追加。 */
export function upsertBlock(text, block, start = '<!-- MEMORY_ROUTE:START -->', end = '<!-- MEMORY_ROUTE:END -->') {
	const source = String(text ?? '');
	const body = String(block ?? '').trim();
	const generated = `${start}\n${body}\n${end}`;
	const startIndex = source.indexOf(start);
	const endIndex = source.indexOf(end, startIndex + start.length);
	if (startIndex >= 0 && endIndex > startIndex) {
		return `${source.slice(0, startIndex)}${generated}${source.slice(endIndex + end.length)}`;
	}
	const suffix = source.endsWith('\n') ? '' : '\n';
	return `${source}${suffix}\n## 路由表（自动生成）\n\n${generated}\n`;
}

/** 从 INDEX.md 的表格里读“何时读取”提示，作为自动摘要的种子。 */
export function parseRouteHints(text) {
	const hints = new Map();
	let inBlock = false;
	for (const line of String(text ?? '').split(/\r?\n/)) {
		if (line.includes('<!-- MEMORY_ROUTE:START -->')) {
			inBlock = true;
			continue;
		}
		if (line.includes('<!-- MEMORY_ROUTE:END -->')) {
			inBlock = false;
			continue;
		}
		if (inBlock) continue;
		const cells = line.split('|').map((cell) => cell.trim());
		if (cells.length < 4) continue;
		const pathCell = cells.find((cell) => /\.claude\/memory\/[^\s`|]+\.md|home\/agent-memory\/[^\s`|]+\.md/.test(cell));
		if (!pathCell) continue;
		const path = pathCell.replace(/`/g, '').trim();
		const hintCell = cells[cells.length - 2] || '';
		const hint = splitList(hintCell).join('、');
		if (path && hint) hints.set(path, hint);
	}
	return hints;
}
