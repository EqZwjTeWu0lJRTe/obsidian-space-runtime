// 纯文本工具：frontmatter 解析、截断、XML 转义、标题提取。
// 不依赖 Obsidian API，可在任意宿主里复用。

/** 解析 `---` 包裹的简单 frontmatter（只支持 key: value 单行）。 */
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
	for (const line of lines.slice(1, end)) {
		const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
		if (!match) continue;
		data[match[1]] = unquote(match[2].trim());
	}
	return { data, body: lines.slice(end + 1).join('\n') };
}

function unquote(value) {
	if (value.length >= 2) {
		const first = value[0];
		const last = value[value.length - 1];
		if ((first === '"' && last === '"') || (first === "'" && last === "'")) return value.slice(1, -1);
	}
	return value;
}

/** 按字符数截断，尾部留下提示。 */
export function cap(text, maxChars) {
	const value = String(text ?? '');
	const max = Math.max(1, Number(maxChars) || 1);
	if (value.length <= max) return value;
	return `${value.slice(0, max)}\n\n[内容过长，已截断 ${value.length - max} 字符]`;
}

/** 把多行文本压成一行，便于生成标题或摘要。 */
export function flat(text, maxChars = 120) {
	const value = String(text ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	return value.length > maxChars ? `${value.slice(0, maxChars)}…` : value;
}

/** 用第一条非空正文行做描述（跳过标题与引用）。 */
export function firstMeaningfulLine(text) {
	for (const raw of String(text ?? '').split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#') || line.startsWith('>') || line.startsWith('---')) continue;
		return flat(line, 120);
	}
	return '';
}

/** 会话标题：压平空白后截断。 */
export function titleOf(content, maxChars = 60) {
	const value = flat(content, maxChars);
	return value || '新会话';
}

export function escapeXml(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

/** 本地日期 YYYY-MM-DD（不用 toISOString，避免时区偏移）。 */
export function localDate(date = new Date()) {
	const pad = (n) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 错误标签 id 的形状：小写英文 + 点号，如 tool.schema_mismatch、logic.incomplete。
const ERROR_TAG_ID = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/;
const EMPTY_ERROR = /^(无|none|\[?\])$/i;

/**
 * 错误条目统一为 {tag, detail}。
 * 新契约要求对象；旧记录里的字符串按「标签 id 或一句描述」兼容读取。
 */
export function normalizeErrorEntries(value, options = {}) {
	const max = Math.max(1, Number(options.max) || 8);
	const raw = Array.isArray(value) ? value : String(value ?? '').split(/[；;\n]+/);
	const out = [];
	const seen = new Set();
	for (const item of raw) {
		let tag = '';
		let detail = '';
		if (typeof item === 'string') {
			const text = flat(item, 200);
			if (!text || EMPTY_ERROR.test(text)) continue;
			if (ERROR_TAG_ID.test(text)) tag = text;
			else {
				tag = 'unknown';
				detail = text;
			}
		} else if (item && typeof item === 'object') {
			tag = flat(String(item.tag ?? '').trim(), 60);
			detail = flat(String(item.detail ?? item.error ?? item.raw ?? '').trim(), 240);
			if (!tag && !detail) continue;
			if (!tag && EMPTY_ERROR.test(detail)) continue;
			if (!tag) tag = 'unknown';
		} else {
			continue;
		}
		const key = `${tag}|${detail}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ tag, detail });
		if (out.length >= max) break;
	}
	return out;
}

/** 错误条目 → 单行文本，供界面和任务记录复用。 */
export function errorText(value, joiner = '；') {
	return normalizeErrorEntries(value, { max: 8 })
		.map((entry) => {
			if (!entry.detail) return entry.tag;
			if (!entry.tag || entry.tag === 'unknown') return entry.detail;
			return `${entry.tag}：${entry.detail}`;
		})
		.filter(Boolean)
		.join(joiner);
}

/** 本地时间戳 YYYYMMDD-HHmmss，用于会话 id。 */
export function localStamp(date = new Date()) {
	const pad = (n) => String(n).padStart(2, '0');
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}
