// move：移动 / 重命名文件，走 Obsidian 的 fileManager.renameFile，让引用按设置同步更新。
// 与 run_vault_shell 的 move 子命令同源，但提供结构化返回与在工具清单里的入口。

import { baseName, ensureFolder, isProtectedPath, normalizeVaultPath, parentPath } from '../agent/vault-io.js';

export const name = 'move';
export const description =
	'移动或重命名一个文件；通过 Obsidian 的 renameFile 执行（存在 [[wikilink]] 引用时会按设置同步更新）。返回 { from, to, path, moved }；失败时返回 { error }。代码块与 frontmatter 里的纯文本路径不会自动改。';
export const group = 'files';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：一句话说明为什么移动这个文件。必填。' },
		path: { type: 'string', description: '源文件路径（Vault 相对）' },
		to: { type: 'string', description: '目标路径；以 / 结尾或指向已有文件夹时按「目标目录/原文件名」处理' },
		reversible: {
			type: 'boolean',
			description: '这次移动能否撤销。默认 true；确认不可恢复时填 false，执行前会自动保存源文件快照。',
		},
		confidence: {
			type: 'number',
			description: '对这次移动的置信度（0–1）。低于 0.6 会在执行轨迹里标黄，提示复核。',
		},
	},
	required: ['reason', 'path', 'to'],
	additionalProperties: false,
};

export async function run(app, args) {
	const from = normalizeVaultPath(args?.path);
	if (!from) throw new Error('move 需要源文件路径 path');
	if (isProtectedPath(from)) throw new Error(`源路径在受保护目录，不能移动：${from}`);
	const file = app.vault.getAbstractFileByPath(from);
	if (!file) throw new Error(`源文件不存在：${from}`);
	if ('children' in file) throw new Error('move 只支持文件；文件夹请用 Obsidian 的文件夹重命名');
	const rawTo = String(args?.to ?? '').trim();
	let to = normalizeVaultPath(rawTo);
	if (!to) throw new Error('move 需要目标路径 to');
	// 「以 / 结尾」是调用方明确的目录意图：目录还不存在时也要拼上原文件名，
	// 否则目录名会被当成新文件名，文件会丢掉扩展名（旧版实测会把 a.md 变成 sub）。
	const target = app.vault.getAbstractFileByPath(to);
	const toIsFolder = Boolean(target && 'children' in target) || /[\\/]$/.test(rawTo);
	if (toIsFolder) to = normalizeVaultPath(`${to}/${baseName(from)}`);
	if (!to) throw new Error('目标路径为空');
	if (isProtectedPath(to)) throw new Error(`目标在受保护目录，不能写入：${to}`);
	if (to === from) throw new Error('源与目标相同');
	if (app.vault.getAbstractFileByPath(to)) throw new Error(`目标已存在：${to}`);

	const folder = parentPath(to);
	if (folder) await ensureFolder(app, folder);
	await app.fileManager.renameFile(file, to);
	const landed = app.vault.getAbstractFileByPath(to);
	if (!landed || 'children' in landed) throw new Error(`移动未生效：${to} 不存在，请核对目标路径`);
	// 显式改名但把扩展名丢了，多半是误把目录写成了新文件名；结果照旧返回，但要把风险说出来。
	const warnings = [];
	const destExt = /\.([^./]+)$/.exec(to)?.[1];
	const srcExt = /\.([^./]+)$/.exec(from)?.[1];
	if (!destExt && srcExt) warnings.push(`目标没有扩展名（原文件是 .${srcExt}）：${to}；确认这是有意重命名`);
	return {
		from,
		to,
		path: to,
		moved: true,
		note: '已通过 Obsidian renameFile 移动；代码块与 frontmatter 中的纯文本路径不会自动改。',
		...(warnings.length > 0 ? { warnings } : {}),
	};
}

export default { name, description, group, parameters, run };
