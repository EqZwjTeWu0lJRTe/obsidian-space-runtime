// 提示词模板：把 `/命令 参数` 展开为 .claude/commands/<命令>.md 的正文。
// 支持 $ARGUMENTS、$@、$1..$9、${N:-默认值}。

import { parseFrontmatter, flat } from './text.js';

const DEFAULT_DIR = '.claude/commands';

/** 列出可用命令（名称 + 描述）。 */
export async function listTemplates(app, options = {}) {
	const dir = String(options.dir ?? DEFAULT_DIR).replace(/\/+$/, '');
	let listing;
	try {
		listing = await app.vault.adapter.list(dir);
	} catch {
		return [];
	}
	const templates = [];
	for (const path of listing.files ?? []) {
		if (!/\.md$/i.test(path)) continue;
		let text = '';
		try {
			text = await app.vault.adapter.read(path);
		} catch {
			continue;
		}
		const name = path.slice(path.lastIndexOf('/') + 1, -'.md'.length);
		const parsed = parseFrontmatter(text);
		const description = flat(parsed.data.description ?? '', 160);
		templates.push({ name, description, path });
	}
	templates.sort((a, b) => a.name.localeCompare(b.name));
	return templates;
}

/** 解析参数串，保留引号内的空格。 */
export function parseCommandArgs(input) {
	const args = [];
	let current = '';
	let hasToken = false;
	let quote = null;
	for (const char of String(input ?? '')) {
		if (quote) {
			if (char === quote) quote = null;
			else current += char;
		} else if (char === '"' || char === "'") {
			quote = char;
			hasToken = true;
		} else if (/\s/.test(char)) {
			if (hasToken) {
				args.push(current);
				current = '';
				hasToken = false;
			}
		} else {
			current += char;
			hasToken = true;
		}
	}
	if (hasToken) args.push(current);
	return args;
}

/** 替换占位符（只替换模板本身，不递归处理参数内容）。 */
export function substituteArgs(content, args) {
	const all = args.join(' ');
	return String(content ?? '').replace(
		/\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$(\d+|ARGUMENTS|@)/g,
		(_full, withDefault, fallback, plain) => {
			if (withDefault !== undefined) {
				if (withDefault === 'ARGUMENTS' || withDefault === '@') return all || fallback;
				const index = Number(withDefault) - 1;
				return args[index] || fallback;
			}
			if (plain === 'ARGUMENTS' || plain === '@') return all;
			const index = Number(plain) - 1;
			return args[index] ?? '';
		},
	);
}

/**
 * 展开提示词模板。
 * 返回 { text, template }：未命中命令时原样返回 text，template 为 null。
 */
export async function expandTemplate(app, input, options = {}) {
	const dir = String(options.dir ?? DEFAULT_DIR).replace(/\/+$/, '');
	const raw = String(input ?? '');
	const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(raw.trim());
	if (!match) return { text: raw, template: null };
	let name = match[1];
	let args = parseCommandArgs(match[2] ?? '');
	// 允许 `/命令:参数` 这种紧凑写法
	const colon = name.indexOf(':');
	if (colon > 0) {
		args = [name.slice(colon + 1), ...args].filter(Boolean);
		name = name.slice(0, colon);
	}
	const path = `${dir}/${name}.md`;
	if (!(await app.vault.adapter.exists(path))) return { text: raw, template: null };
	const source = await app.vault.adapter.read(path);
	const { body } = parseFrontmatter(source);
	return { text: substituteArgs(body, args).trim(), template: { name, path, args } };
}
