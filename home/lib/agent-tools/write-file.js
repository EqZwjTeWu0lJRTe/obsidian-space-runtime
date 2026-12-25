// writeFile：创建或整体覆盖文件。局部修改请用 editFile。

import { diffText } from '../agent/diff.js';
import { normalizeVaultPath, writeText } from '../agent/vault-io.js';

export const name = 'writeFile';
export const description =
	'创建或整体覆盖一个文本文件；父目录不存在时自动创建。只用于整篇写入，局部修改请用 editFile。返回 { path, chars, lines, diff, warnings? }：.md 缺少 YAML frontmatter 时会在 warnings 中提示。失败时返回 { error }。';
export const group = 'files';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：一句话说明为什么写这个文件。必填。' },
		path: { type: 'string', description: 'Vault 相对路径' },
		content: { type: 'string', description: '完整文件内容' },
		reversible: {
			type: 'boolean',
			description:
				'这次写入能否撤销。默认 true；整体覆盖、删除式改写等难以恢复的操作填 false。填 false 时执行前会自动保存原文件快照。',
		},
		confidence: {
			type: 'number',
			description: '对这次写入的置信度（0–1）。低于 0.6 会在执行轨迹里标黄，提示复核。',
		},
	},
	required: ['reason', 'path', 'content'],
	additionalProperties: false,
};

async function readBefore(app, path) {
	try {
		const file = app.vault.getAbstractFileByPath(path);
		if (!file || 'children' in file) return '';
		return await app.vault.adapter.read(path);
	} catch {
		return '';
	}
}

/** .md 的 frontmatter 检查：规则要求新笔记带 YAML 属性，这里只提示，不擅自改写调用方内容。 */
function frontmatterWarning(path, content, existed) {
	if (!/\.md$/i.test(path)) return '';
	if (/^---\r?\n/.test(String(content ?? '').replace(/^\uFEFF/, '').trimStart())) return '';
	return existed
		? '覆盖后的 Markdown 没有 YAML frontmatter（原文件若带属性，已经丢失）'
		: '新建 Markdown 未包含 YAML frontmatter（规则建议补 date / updated / tags / permalink）';
}

export async function run(app, args) {
	const path = normalizeVaultPath(args?.path);
	if (typeof args?.content !== 'string') throw new Error('writeFile 需要 content 字符串');
	const before = await readBefore(app, path);
	const existed = Boolean(app.vault.getAbstractFileByPath(path));
	const result = await writeText(app, path, args.content);
	const warning = frontmatterWarning(path, args.content, existed);
	return {
		...result,
		diff: diffText(before, args.content, { startLine: 1 }),
		...(warning ? { warnings: [warning] } : {}),
	};
}
