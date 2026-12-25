// readFile：读取 Vault 内文本文件，返回带行号的内容。
// 行号仅用于定位；用 editFile 时不要把行号写进 oldText。

import { MIN_READ_CHARS, formatReadResult, normalizeVaultPath, readTextWithStat } from '../agent/vault-io.js';

const PREVIEW_HEAD = 90;
const PREVIEW_TAIL = 30;
// 头尾预览 + 章节索引合计控制在 1900 字符内，既控制上下文体积，也远低于 hooks 的落盘阈值；
// 这样大文件预览会原样进上下文，而不是被换成「磁盘指针 + 短预览」。模型按章节索引和 offset/limit 精确回读。
const PREVIEW_HEAD_CHARS = 1050;
const PREVIEW_TAIL_CHARS = 320;
const PREVIEW_HEADING_MAX_CHARS = 320;
const PREVIEW_MIN_LINES = PREVIEW_HEAD + PREVIEW_TAIL + 20;
const PREVIEW_MIN_CHARS = 1900;
const PREVIEW_MAX_CHARS = 1900;
// 显式读取默认 1500 字符：正文预算 + 头部 + 提示仍很短，不会触发落盘。
// maxChars 是「正文字符预算」，不含文件头与截断提示；调用方要 2500 就应拿到 2500 字正文。
const EXPLICIT_DEFAULT_CHARS = 1500;
const MAX_READ_CHARS = 400000;

export const name = 'readFile';
export const description =
	'读取 Vault 内文本文件，返回带行号的内容。大文件第一次只回开头 90 行与末尾 30 行（约 1900 字符内），文件头带大小与修改时间，Markdown 另附章节索引；超长单行会标注截断与完整读取参数。需要正文时用 offset（1 起）与 limit 分段读取；单次默认 1500 字符，需要整段时传 maxChars（100–400000）。';
export const group = 'files';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：一句话说明为什么读它（用于执行卷宗）。必填。' },
		path: { type: 'string', description: 'Vault 相对路径，如 日记/2026-10-23.md' },
		expectedOutput: {
			type: 'string',
			description:
				'预期结果：调用前先预测会看到什么，例如「包含 5 行的 Markdown 表格」「约 120 行的日记」。结果为空或形态严重不符时会被断言拦截，返回 AssertionError 让你重试。确知应为空时写「会 0 命中 / 为空」，确知应报错时写「文件不存在 / 应被拦截」；仅不确定时写「可能为空」。',
		},
		offset: { type: 'number', description: '起始行号（从 1 开始），默认 1' },
		limit: { type: 'number', description: '最多读取多少行' },
		maxChars: {
			type: 'number',
			description:
				'本次正文字符预算（不含文件头与提示），默认 1500；需要整段时调大，上限 400000，低于 100 会按下限 100 处理',
		},
	},
	required: ['reason', 'path'],
	additionalProperties: false,
};

/** Markdown 一至三级标题的定位索引；让模型直接跳到需要的段落，而不是从头翻。
 * 返回 { entries, total }：entries 受 limit/字符预算限制，total 是全文标题总数，
 * 渲染时要标明「仅显示前 k 条」，否则调用方会以为文件只有这几个章节。 */
function headingIndex(lines, limit = 12, maxChars = PREVIEW_HEADING_MAX_CHARS) {
	const out = [];
	let size = 0;
	let total = 0;
	for (let i = 0; i < lines.length; i += 1) {
		const match = /^(#{1,3})\s+(.+?)\s*$/.exec(lines[i]);
		if (!match) continue;
		total += 1;
		if (out.length >= limit) continue;
		const entry = `${i + 1}: ${match[1]} ${match[2].slice(0, 60)}`;
		if (out.length > 0 && size + entry.length + 1 > maxChars) continue;
		out.push(entry);
		size += entry.length + 1;
	}
	return { entries: out, total };
}

/** 读取一整行所需的最小字符预算；截断提示里给出可直接照做的参数。 */
function fullLineChars(raw) {
	return Math.min(Math.max(String(raw).length + 64, 1000), MAX_READ_CHARS);
}

/** 从文件末尾往回取，保证返回的确实是最后几行（formatReadResult 从头截字符会切掉行尾）。 */
function tailPreview(lines, count, maxChars, minLine = 1) {
	const start = Math.max(0, Math.max(lines.length - count, minLine - 1));
	const picked = [];
	let size = 0;
	for (let i = lines.length - 1; i >= start; i -= 1) {
		const raw = lines[i];
		const line = `${i + 1}|${raw}`;
		const remaining = maxChars - size - (picked.length > 0 ? 1 : 0);
		if (line.length > remaining) {
			if (picked.length > 0) break;
			// 末行也可能超长；截断时要标注，避免把半行当成完整行。
			const marker = `…[本行已截断，原 ${raw.length} 字符；用 offset=${i + 1}&limit=1&maxChars=${fullLineChars(raw)} 读取整行]`;
			const room = remaining - `${i + 1}|`.length - marker.length;
			if (room < 40) break;
			picked.push(`${i + 1}|${raw.slice(0, room)}${marker}`);
			break;
		}
		picked.push(line);
		size += line.length + (picked.length > 1 ? 1 : 0);
	}
	picked.reverse();
	return {
		text: picked.join('\n'),
		shown: picked.length,
		firstLine: lines.length - picked.length + 1,
	};
}

function formatBytes(bytes) {
	const n = Number(bytes);
	if (!Number.isFinite(n) || n < 0) return '';
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 本地日期时间；测试桩的 mtime 是计数器，不当作真实时间显示。 */
function formatMtime(ms) {
	const value = Number(ms);
	if (!Number.isFinite(value) || value < 946684800000) return '';
	const d = new Date(value);
	const pad = (n) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 文件快照信息：大小与修改时间，帮助区分「同一个路径的不同版本」。 */
function fileMeta(stat) {
	const size = formatBytes(stat?.size);
	const mtime = formatMtime(stat?.mtime);
	const parts = [size, mtime].filter(Boolean);
	return parts.length > 0 ? ` · ${parts.join(' · ')}` : '';
}

export async function run(app, args) {
	const path = normalizeVaultPath(args?.path);
	const { text, stat } = await readTextWithStat(app, path);
	const meta = fileMeta(stat);
	const lines = text.split('\n');
	const totalLines = lines.length;
	const explicitChars = Number.isFinite(Number(args?.maxChars)) && Number(args?.maxChars) > 0;
	const explicit = args?.offset !== undefined || args?.limit !== undefined || explicitChars;

	// 行数多或单行很长（总字符超阈值）都走头尾预览，避免整读结果超出对话预算被整体淘汰。
	if (!explicit && (totalLines > PREVIEW_MIN_LINES || text.length > PREVIEW_MIN_CHARS)) {
		const head = formatReadResult(text, { offset: 1, limit: PREVIEW_HEAD, maxChars: PREVIEW_HEAD_CHARS });
		// 短小文件（字符多但行少）不让头尾重复同一段。
		const tail = head.shown < totalLines
			? tailPreview(lines, PREVIEW_TAIL, PREVIEW_TAIL_CHARS, head.shown + 1)
			: null;
		const omitted = tail
			? Math.max(0, tail.firstLine - head.shown - 1)
			: Math.max(0, totalLines - head.shown);
		const index = /\.md$/i.test(path) ? headingIndex(lines) : { entries: [], total: 0 };
		const headings = index.entries;
		// 索引是有上限的采样：必须写出总数，否则模型会误以为文件只有这几节。
		const indexTitle = index.total > headings.length
			? `[章节索引：共 ${index.total} 条，此处仅列前 ${headings.length} 条]`
			: `[章节索引：共 ${index.total} 条]`;
		const parts = [
			`文件：${path}（共 ${totalLines} 行${meta}，已显示开头 ${head.shown} 行${tail ? `与末尾 ${tail.shown} 行` : ''}）`,
			// 索引放在正文前面：极端长行触发末尾截断时，定位信息不会先被切掉。
			headings.length > 0 ? `${indexTitle}\n${headings.join('\n')}` : '',
			head.text,
			omitted > 0 ? `…（中间省略 ${omitted} 行；用 offset=${head.shown + 1} 分段读取）…` : '',
			tail?.text ?? '',
			'',
			'[行号仅用于定位；不要为了看全文一次读完整份，按需分段。]',
		];
		const out = parts.filter(Boolean).join('\n');
		// 极端长行仍可能顶破预算；宁可在这里截断，也不要被 hook 换成需要二次回读的指针。
		if (out.length <= PREVIEW_MAX_CHARS) return out;
		return `${out.slice(0, PREVIEW_MAX_CHARS)}\n…[预览已达字符上限；用 offset/limit 读取指定行]`;
	}

	const requestedChars = Number(args?.maxChars);
	const hasChars = Number.isFinite(requestedChars) && requestedChars > 0;
	const bodyChars = hasChars
		? Math.max(MIN_READ_CHARS, Math.min(Math.floor(requestedChars), MAX_READ_CHARS))
		: EXPLICIT_DEFAULT_CHARS;
	const out = formatReadResult(text, {
		offset: Number(args?.offset) || 1,
		limit: Number(args?.limit) || 0,
		maxChars: bodyChars,
	});
	const head = `文件：${path}（共 ${out.totalLines} 行${meta}，本次显示到第 ${out.shown} 行）`;
	const cappedNote =
		bodyChars === EXPLICIT_DEFAULT_CHARS && /字符上限/.test(out.note)
			? ` 默认单次 ${EXPLICIT_DEFAULT_CHARS} 字符以控制上下文；需要整段时传 maxChars（${MIN_READ_CHARS}–${MAX_READ_CHARS}，maxChars 只算正文）。`
			: '';
	const note = (out.note || cappedNote) ? `\n\n[${out.note}${cappedNote}]` : '';
	return `${head}\n${out.text || '（空文件）'}${note}`;
}
