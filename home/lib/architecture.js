// 架构文档的纯解析工具：不碰文件系统，Node 检查脚本与 widget 都可复用。
// 只处理本仓库用到的 Markdown 子集（frontmatter、标题、wikilink、mermaid 围栏）。

/** 解析简单 frontmatter（只取 `key: value` 一行，够 date/updated/verified）。 */
export function parseSimpleFrontmatter(text) {
	const out = {};
	const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ''));
	if (!match) return out;
	for (const line of match[1].split(/\r?\n/)) {
		const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
		if (!m) continue;
		let value = m[2].trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1);
		}
		if (value && value !== 'null') out[m[1]] = value;
	}
	return out;
}

/** 移除 fenced code，避免把图里的示例链接当成真实 wikilink。 */
export function stripFencedCode(text) {
	const lines = String(text ?? '').split(/\r?\n/);
	const out = [];
	let fence = null;
	for (const line of lines) {
		const trimmed = line.trim();
		if (!fence) {
			const open = /^(`{3,}|~{3,})/.exec(trimmed);
			if (open) {
				fence = open[1][0].repeat(3);
				out.push('');
				continue;
			}
			out.push(line);
			continue;
		}
		if (trimmed.startsWith(fence)) fence = null;
		out.push('');
	}
	return out.join('\n');
}

/** 提取标题：{ level, text, line }，行号从 1 开始。 */
export function extractHeadings(text) {
	const out = [];
	const lines = String(text ?? '').split(/\r?\n/);
	for (let i = 0; i < lines.length; i += 1) {
		const m = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
		if (!m) continue;
		out.push({ level: m[1].length, text: m[2].trim(), line: i + 1 });
	}
	return out;
}

/** 提取 wikilink：{ path, heading, display, raw }。 */
export function extractWikiLinks(text, options = {}) {
	const source = options.stripCode === false ? String(text ?? '') : stripFencedCode(text);
	const out = [];
	const re = /\[\[([^\]]+)\]\]/g;
	let match;
	while ((match = re.exec(source))) {
		const raw = match[1];
		// 表格里的 `[[路径\|别名]]` 用反斜杠转义竖线，同样作为分隔符。
		let pipe = -1;
		for (let i = 0; i < raw.length; i += 1) {
			if (raw[i] === '|' && raw[i - 1] !== '\\') {
				pipe = i;
				break;
			}
		}
		if (pipe < 0) pipe = raw.indexOf('\\|');
		const target = (pipe >= 0 ? raw.slice(0, pipe).replace(/\\+$/, '') : raw).trim();
		const display = pipe >= 0 ? raw.slice(pipe + 1).trim() : '';
		const hash = target.indexOf('#');
		const path = (hash >= 0 ? target.slice(0, hash) : target).trim();
		const heading = hash >= 0 ? target.slice(hash + 1).trim() : '';
		if (!path) continue;
		out.push({ path, heading, display, raw: match[0] });
	}
	return out;
}

/** 提取 mermaid 围栏。unclosed=true 表示没有闭合。 */
export function extractMermaidBlocks(text) {
	const lines = String(text ?? '').split(/\r?\n/);
	const out = [];
	let current = null;
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		if (!current) {
			if (line.trim() === '```mermaid') {
				current = { startLine: i + 1, endLine: 0, code: [] };
			}
			continue;
		}
		if (line.trim() === '```') {
			current.endLine = i + 1;
			out.push({ ...current, code: current.code.join('\n'), unclosed: false });
			current = null;
			continue;
		}
		current.code.push(line);
	}
	if (current) {
		out.push({ ...current, code: current.code.join('\n'), unclosed: true });
	}
	return out;
}

/** 本地日期 YYYY-MM-DD。 */
export function todayIso(date = new Date()) {
	const pad = (n) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 文件 mtime → 本地日期 YYYY-MM-DD。 */
export function mtimeDate(mtimeMs) {
	return todayIso(new Date(Number(mtimeMs) || 0));
}

export function isIsoDate(value) {
	return /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '').trim());
}

/** 两个 YYYY-MM-DD 之间相差的天数（to - from）。 */
export function daysBetween(from, to) {
	const a = String(from ?? '').split('-').map(Number);
	const b = String(to ?? '').split('-').map(Number);
	if (a.length !== 3 || b.length !== 3 || a.some(Number.isNaN) || b.some(Number.isNaN)) return NaN;
	const utcA = Date.UTC(a[0], a[1] - 1, a[2]);
	const utcB = Date.UTC(b[0], b[1] - 1, b[2]);
	return Math.round((utcB - utcA) / 86400000);
}

/** 归一化链接目标：去空白、去 .md 后缀、去 ./ 前缀。 */
export function normalizeLinkTarget(value) {
	return String(value ?? '')
		.trim()
		.replace(/^\.\//, '')
		.replace(/\.md$/i, '');
}
