// 纯文本工具：不依赖 Obsidian 或 Node，Claude hook 与 Agent 可以共用同一份实现。

const CJK_RE = /[㐀-䶿一-鿿぀-ヿ가-힯]/;
const WORD_SPLIT_RE = /[\s，。；、：！？,.;:!?()[\]{}"'“”‘’/\\|+*~=<>`《》【】]+/;

// 高频双字常跨词边界（「的记」「件时」）；首尾是虚词时不像一个词，直接丢弃。
const GRAM_EDGE_STOP = new Set('的了是在和与或等这那而就也都把被让给对从向于以之其为'.split(''));

// 用字符串切分而不是数组字面量：内核的 import 重写正则为 \bfrom 后接引号，
// 数组里的英文 from 后面紧跟单引号时会被误当成 import 语句并抛「无法解析 import」。
const STOPWORDS = new Set(
	[
		'the and for with from this that these those are was were',
		'have has had not but you your our their its can will',
		'一个 一种 一些 这个 那个 这些 那些 我们 你们 他们 自己',
		'什么 怎么 如何 以及 如果 但是 然后 因为 所以 可以 需要',
		'使用 进行 通过 根据 其中 对于 关于 不是 没有 就是 还是',
		'已经 正在 应该 必须 不要 不能 不会 可能 时候 之前',
		'之后 现在 这里 那里 为了 并且 或者 而且 不过 只是 这样',
	].join(' ').split(/\s+/),
);

/** FNV-1a 32 位哈希；跨 Node / 浏览器稳定，不需要 crypto。 */
export function hashText(value) {
	let hash = 2166136261;
	const text = String(value ?? '');
	for (let i = 0; i < text.length; i += 1) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return `fnv1a:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function normalizeText(value) {
	return String(value ?? '')
		.normalize('NFKC')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim();
}

/** 粗略 token：中文按字、其他按 4 字符约 1 token。索引里只用于预算判断。 */
export function estimateTokens(value) {
	let cjk = 0;
	let other = 0;
	for (const ch of String(value ?? '')) {
		if (CJK_RE.test(ch)) cjk += 1;
		else other += 1;
	}
	return Math.max(0, Math.ceil(cjk + other / 4));
}

export function unique(values) {
	const seen = new Set();
	const out = [];
	for (const value of Array.isArray(values) ? values : []) {
		const text = String(value ?? '').trim();
		if (!text || seen.has(text)) continue;
		seen.add(text);
		out.push(text);
	}
	return out;
}

export function splitList(value) {
	if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean);
	return String(value ?? '')
		.split(/[、,，;；|\n]+/)
		.map((item) => item.trim())
		.filter(Boolean);
}

/** 解析简单 frontmatter：支持单行值与 `key:\n  - a\n  - b` 列表。 */
export function parseFrontmatter(text) {
	const source = String(text ?? '');
	const lines = source.split(/\r?\n/);
	if (lines.length === 0 || lines[0].trim() !== '---') return { data: {}, body: source };
	let end = -1;
	for (let i = 1; i < lines.length; i += 1) {
		if (lines[i].trim() === '---') {
			end = i;
			break;
		}
	}
	if (end < 0) return { data: {}, body: source };
	const data = {};
	let key = '';
	for (let i = 1; i < end; i += 1) {
		const line = lines[i];
		const listItem = /^\s*-\s+(.*)$/.exec(line);
		if (listItem && key) {
			if (!Array.isArray(data[key])) data[key] = [];
			data[key].push(unquote(listItem[1].trim()));
			continue;
		}
		const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
		if (!match) continue;
		key = match[1];
		const value = match[2].trim();
		if (value.startsWith('[') && value.endsWith(']')) {
			data[key] = value
				.slice(1, -1)
				.split(',')
				.map((item) => unquote(item.trim()))
				.filter(Boolean);
		} else {
			data[key] = value ? unquote(value) : [];
		}
	}
	return { data, body: lines.slice(end + 1).join('\n') };
}

function unquote(value) {
	const text = String(value ?? '');
	if (text.length >= 2) {
		const first = text[0];
		const last = text[text.length - 1];
		if ((first === '"' && last === '"') || (first === "'" && last === "'")) return text.slice(1, -1);
	}
	return text;
}

export function stripFrontmatter(text) {
	return parseFrontmatter(text).body;
}

export function firstHeading(body) {
	const match = /^#\s+(.+?)\s*$/m.exec(String(body ?? ''));
	return match ? match[1].trim() : '';
}

/** H2 / H3 章节；包含标题行与正文，供按段注入。 */
export function sectionsOf(body) {
	const lines = String(body ?? '').split(/\r?\n/);
	const sections = [];
	let current = null;
	for (const line of lines) {
		const match = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
		if (match) {
			if (current) sections.push(current);
			current = { level: match[1].length, title: match[2].trim(), lines: [line] };
			continue;
		}
		if (current) current.lines.push(line);
	}
	if (current) sections.push(current);
	return sections.map((section) => ({
		level: section.level,
		title: section.title,
		text: section.lines.join('\n').trim(),
	}));
}

export function headingsOf(body) {
	return sectionsOf(body).map((section) => section.title);
}

/** 第一段非标题、非引用、非代码的正文，用作摘要。 */
export function firstParagraph(body) {
	const lines = String(body ?? '').split(/\r?\n/);
	const buffer = [];
	let inFence = false;
	const flush = () => {
		const text = buffer.join(' ').replace(/\s+/g, ' ').trim();
		buffer.length = 0;
		return text;
	};
	for (const raw of lines) {
		const line = raw.trim();
		if (line.startsWith('```')) {
			inFence = !inFence;
			if (buffer.length) {
				const text = flush();
				if (text) return text;
			}
			continue;
		}
		if (inFence) continue;
		if (!line) {
			const text = flush();
			if (text) return text;
			continue;
		}
		if (line.startsWith('#') || line.startsWith('>') || line.startsWith('---')) {
			const text = flush();
			if (text) return text;
			continue;
		}
		buffer.push(line);
	}
	return flush();
}

export function flat(text, maxChars = 120) {
	const value = String(text ?? '').replace(/\s+/g, ' ').trim();
	const max = Math.max(1, Number(maxChars) || 120);
	return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function escapeXml(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function pushTerm(out, seen, value, min = 2, max = 40) {
	const text = String(value ?? '').trim();
	if (!text || text.length < min || text.length > max) return;
	const key = text.toLowerCase();
	if (STOPWORDS.has(key) || seen.has(key)) return;
	seen.add(key);
	out.push(text);
}

/** 从标题、章节、反引号标识符与正文高频双字中提取触发词。
 * 顺序：反引号标识符 → 高频中文双字 → 英文标识符 → 中文整词 → 其余双字。
 * 正文很长时，先出现不代表更重要；高频双字（新建 / 删除 / 备份）必须先占位。
 */
export function keywordCandidates(text, limit = 24) {
	const source = String(text ?? '');
	const out = [];
	const seen = new Set();

	for (const match of source.matchAll(/`([^`\n]{2,60})`/g)) {
		const value = match[1].trim();
		if (!/[/\\]/.test(value)) pushTerm(out, seen, value, 2, 32);
	}

	const counts = new Map();
	for (const raw of source.split(WORD_SPLIT_RE)) {
		const value = raw.trim();
		if (!/^[㐀-䶿一-鿿]{2,}$/.test(value)) continue;
		for (let i = 0; i + 2 <= value.length && i < 80; i += 1) {
			const gram = value.slice(i, i + 2);
			if (STOPWORDS.has(gram) || GRAM_EDGE_STOP.has(gram[0]) || GRAM_EDGE_STOP.has(gram[1])) continue;
			counts.set(gram, (counts.get(gram) || 0) + 1);
		}
	}
	const frequent = [...counts.entries()]
		.filter(([, count]) => count >= 2)
		.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
		.slice(0, 14);
	for (const [gram] of frequent) pushTerm(out, seen, gram, 2, 2);

	for (const match of source.matchAll(/\b[A-Za-z][A-Za-z0-9_.-]{2,30}\b/g)) {
		pushTerm(out, seen, match[0], 3, 32);
	}
	const tokens = source
		.split(WORD_SPLIT_RE)
		.map((raw) => raw.trim())
		.filter((value) => CJK_RE.test(value));
	for (const value of tokens) pushTerm(out, seen, value, 2, 12);
	for (const value of tokens) {
		for (let i = 0; i + 2 <= value.length && i < 20; i += 1) {
			pushTerm(out, seen, value.slice(i, i + 2), 2, 2);
		}
	}

	return out.slice(0, Math.max(1, limit));
}

/** 路由查询词：中文双字 + 英文标识符 + 路径 + 引号内的短语。 */
export function queryTerms(text, limit = 48) {
	const source = String(text ?? '');
	const out = [];
	const seen = new Set();
	for (const match of source.matchAll(/`([^`\n]{2,80})`|"([^"\n]{2,80})"|“([^”\n]{2,80})”/g)) {
		pushTerm(out, seen, match[1] || match[2] || match[3], 2, 80);
	}
	for (const match of source.matchAll(/\b[A-Za-z][A-Za-z0-9_.-]{2,40}\b/g)) {
		pushTerm(out, seen, match[0], 3, 40);
	}
	for (const raw of source.split(WORD_SPLIT_RE)) {
		const value = raw.trim();
		if (!CJK_RE.test(value)) continue;
		for (let i = 0; i + 2 <= value.length && i < 48; i += 1) {
			pushTerm(out, seen, value.slice(i, i + 2), 2, 2);
		}
	}
	return out.slice(0, Math.max(1, limit));
}

/** 正文里出现的路径前缀，展开成 `home/`、`home/lib/`、`日记/` 这样的触发项。 */
export function pathPrefixes(text, limit = 16) {
	const out = [];
	const seen = new Set();
	const push = (value) => {
		const path = String(value ?? '')
			.replace(/^`|`$/g, '')
			.replace(/^\.\//, '')
			.trim();
		if (!path || path === '/') return;
		if (path.includes('..') || path.includes('//') || path.includes(':')) return;
		if (!path.includes('/')) return;
		if (path.split('/').some((segment) => /[一-鿿]{6,}/.test(segment))) return;
		if (seen.has(path)) return;
		seen.add(path);
		out.push(path);
	};
	for (const match of String(text ?? '').matchAll(/(?:^|[^\w./-])([\w.\-一-鿿]+(?:\/[\w.\-一-鿿*]+)+\/?)/g)) {
		const raw = match[1].trim();
		if (!raw) continue;
		const star = raw.indexOf('*');
		const clean = star >= 0 ? raw.slice(0, star) : raw;
		const parts = clean.split('/').filter(Boolean);
		if (parts.length === 0) continue;
		if (parts.some((segment) => /[一-鿿]{6,}/.test(segment))) continue;
		for (let i = 1; i <= parts.length; i += 1) {
			const last = parts[i - 1];
			if (i === parts.length && !last.includes('.') && !clean.endsWith('/')) {
				push(`${parts.slice(0, i).join('/')}/`);
			} else {
				push(`${parts.slice(0, i).join('/')}${i < parts.length ? '/' : ''}`);
			}
			if (i >= 3) break;
		}
	}
	return out.slice(0, Math.max(1, limit));
}

/** 从正文识别已知工具名。 */
export function toolNamesIn(text, knownTools = []) {
	const source = String(text ?? '');
	const out = [];
	for (const name of knownTools) {
		const pattern = new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(name)}([^A-Za-z0-9_]|$)`);
		if (pattern.test(source)) out.push(name);
	}
	return unique(out);
}

function escapeRegExp(value) {
	return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 只从显式标记里读负向条件，不从普通正文猜。 */
export function negativeTerms(text) {
	const out = [];
	for (const match of String(text ?? '').matchAll(/^(?:负向|不加载|不适用|不要读)[：:]\s*(.+)$/gm)) {
		out.push(...splitList(match[1]));
	}
	return unique(out);
}
