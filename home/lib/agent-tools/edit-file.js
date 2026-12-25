// editFile：在文件中做精确文本替换，默认要求 oldText 唯一。

import { diffText } from '../agent/diff.js';
import { normalizeVaultPath, readText, writeText } from '../agent/vault-io.js';

export const name = 'editFile';
export const description =
	'在已有文件里做精确文本替换。oldText 必须在文件中唯一（否则传入更多上下文，或设 replaceAll=true）。返回 { path, replacements, chars, lines, diff }；失败时返回 { error }。';
export const group = 'files';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：一句话说明为什么改这里。必填。' },
		path: { type: 'string', description: 'Vault 相对路径' },
		oldText: { type: 'string', description: '要被替换的原文（必须与文件完全一致，不含行号）' },
		newText: { type: 'string', description: '替换后的文本；传空串表示删除' },
		replaceAll: { type: 'boolean', description: '替换所有匹配项，默认 false' },
		reversible: {
			type: 'boolean',
			description:
				'这次修改能否撤销。默认 true；删除原文、大段替换等难以恢复的操作填 false。填 false 或修改超过 500 字时，执行前会自动保存原文件快照。',
		},
		confidence: {
			type: 'number',
			description: '对这次修改的置信度（0–1）。低于 0.6 会在执行轨迹里标黄，提示复核。',
		},
	},
	required: ['reason', 'path', 'oldText', 'newText'],
	additionalProperties: false,
};

function lineOf(content, index) {
	const before = content.slice(0, Math.max(0, index));
	let line = 1;
	for (let i = 0; i < before.length; i += 1) {
		if (before[i] === '\n') line += 1;
	}
	return line;
}

/** 锚点失配时找一行最像 oldText 的原文，省一次 readFile 往返（只做提示，不自动改）。 */
function closestHint(content, oldText) {
	const probe = (oldText.split('\n').find((line) => line.trim()) ?? oldText).trim();
	if (!probe) return '';
	const grams = (text) => {
		const out = new Set();
		for (let i = 0; i < text.length - 1; i += 1) out.add(text.slice(i, i + 2));
		return out;
	};
	const probeGrams = grams(probe);
	if (probeGrams.size === 0) return '';
	const score = (text) => {
		const other = grams(text);
		if (other.size === 0) return 0;
		let hit = 0;
		for (const gram of probeGrams) if (other.has(gram)) hit += 1;
		return (2 * hit) / (probeGrams.size + other.size);
	};
	const lines = content.split('\n');
	let bestLine = 0;
	let bestText = '';
	let bestScore = 0;
	for (let i = 0; i < lines.length; i += 1) {
		const text = lines[i].trim();
		if (!text) continue;
		const value = score(text);
		if (value > bestScore) {
			bestScore = value;
			bestLine = i + 1;
			bestText = lines[i];
		}
	}
	if (bestScore < 0.5) return '文件中没有与 oldText 相近的行；';
	return `最接近的是第 ${bestLine} 行：「${bestText.trim().slice(0, 80)}」；`;
}

/** replaceAll 的 diff：按每处替换累计增删行数；snippet 与单次替换保持同样的 `- / +` 格式。 */
function diffRepeated(content, oldText, newText, count) {
	const oldLineCount = oldText.split('\n').length;
	const newLineCount = newText.split('\n').length;
	const positions = [];
	let index = content.indexOf(oldText);
	while (index >= 0 && positions.length < count) {
		positions.push(lineOf(content, index));
		index = content.indexOf(oldText, index + Math.max(1, oldText.length));
	}
	const shown = positions.slice(0, 8);
	const firstOld = oldText.split('\n')[0];
	const firstNew = newText.split('\n')[0];
	const snippet = [
		...shown.flatMap(() => [`- ${firstOld}`, `+ ${firstNew}`]),
		positions.length > shown.length ? `…（还有 ${positions.length - shown.length} 处未展示）` : '',
	]
		.filter(Boolean)
		.join('\n');
	return {
		added: count * newLineCount,
		removed: count * oldLineCount,
		startLine: positions[0] ?? 1,
		snippet,
		truncated: positions.length > shown.length,
	};
}

export async function run(app, args) {
	const path = normalizeVaultPath(args?.path);
	const oldText = typeof args?.oldText === 'string' ? args.oldText : '';
	const newText = typeof args?.newText === 'string' ? args.newText : '';
	if (!oldText) throw new Error('editFile 需要非空的 oldText');
	const replaceAll = args?.replaceAll === true;
	const content = await readText(app, path);
	const first = content.indexOf(oldText);
	if (first < 0) {
		throw new Error(
			`未在 ${path} 中找到 oldText。${closestHint(content, oldText)}请先用 readFile 核对原文（注意不要带行号）。`,
		);
	}
	if (!replaceAll && content.indexOf(oldText, first + oldText.length) >= 0) {
		throw new Error('oldText 在文件中出现多次。请提供更多上下文使其唯一，或传 replaceAll=true。');
	}
	const replacements = replaceAll ? content.split(oldText).length - 1 : 1;
	const next = replaceAll
		? content.split(oldText).join(newText)
		: `${content.slice(0, first)}${newText}${content.slice(first + oldText.length)}`;
	const written = await writeText(app, path, next);
	return {
		path,
		replacements,
		chars: written.chars,
		lines: written.lines,
		diff:
			replaceAll && replacements > 1
				? diffRepeated(content, oldText, newText, replacements)
				: diffText(oldText, newText, { startLine: lineOf(content, first) }),
	};
}
