// 写操作局部 Diff：只保留改动块，供卷宗与 UI 展示。
// 用「公共前缀 / 公共后缀」定位改动区间，不追求逐行 LCS——写文件场景足够，且成本恒定。

const MAX_LINES = 20;
const MAX_CHARS = 900;

function lines(text) {
	return String(text ?? '').split('\n');
}

function clipSnippet(linesOut) {
	let total = 0;
	const kept = [];
	for (const line of linesOut) {
		if (kept.length >= MAX_LINES) break;
		if (total + line.length + 1 > MAX_CHARS && kept.length > 0) break;
		kept.push(line);
		total += line.length + 1;
	}
	const omitted = linesOut.length - kept.length;
	if (omitted > 0) kept.push(`…（还有 ${omitted} 行未展示）`);
	return kept.join('\n');
}

/**
 * @param {string} before 旧内容
 * @param {string} after 新内容
 * @param {{startLine?: number, maxLines?: number, maxChars?: number}} [options]
 * @returns {{added:number, removed:number, startLine:number, snippet:string, truncated:boolean}}
 */
export function diffText(before, after, options = {}) {
	const oldLines = lines(before);
	const newLines = lines(after);
	const oldLen = oldLines.length;
	const newLen = newLines.length;
	const maxPrefix = Math.min(oldLen, newLen);
	let prefix = 0;
	while (prefix < maxPrefix && oldLines[prefix] === newLines[prefix]) prefix += 1;

	let suffix = 0;
	while (
		suffix < oldLen - prefix &&
		suffix < newLen - prefix &&
		oldLines[oldLen - 1 - suffix] === newLines[newLen - 1 - suffix]
	) {
		suffix += 1;
	}

	const removedStart = prefix;
	const removedEnd = oldLen - suffix;
	const addedStart = prefix;
	const addedEnd = newLen - suffix;
	const removed = Math.max(0, removedEnd - removedStart);
	const added = Math.max(0, addedEnd - addedStart);
	const startLine = Math.max(1, Math.round(Number(options.startLine) || 1) + prefix);

	const out = [];
	for (let i = removedStart; i < removedEnd; i += 1) out.push(`- ${oldLines[i]}`);
	for (let i = addedStart; i < addedEnd; i += 1) out.push(`+ ${newLines[i]}`);
	const snippet = clipSnippet(out);
	return {
		added,
		removed,
		startLine,
		snippet,
		truncated: out.length > MAX_LINES || snippet.length >= MAX_CHARS,
	};
}

/** 供 UI 使用的单行摘要，例如 `+3 -1`。 */
export function diffSummary(diff) {
	if (!diff || (!diff.added && !diff.removed)) return '';
	return `+${Number(diff.added) || 0} -${Number(diff.removed) || 0}`;
}
