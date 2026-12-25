// trashFile：把文件或文件夹移入回收站（遵守 Obsidian 的回收站设置）。
// 删除规则要求「先进回收站、保留相对路径」，用 move 写 .trash 会被保护目录拦下，所以单独提供这个工具。

import { isProtectedPath, normalizeVaultPath } from '../agent/vault-io.js';

export const name = 'trashFile';
export const description =
	'把文件或文件夹移入回收站（不是永久删除）；受保护目录不可操作。清理测试残留、删除失效文件时用它，不要用 run_vault_shell move 写 .trash。返回 { path, trashed, mode, trashPath }：本地回收站可确认最终位置，系统回收站 trashPath 为 null。失败时返回 { error }。';
export const group = 'files';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：一句话说明为什么删除这个文件。必填。' },
		path: { type: 'string', description: 'Vault 相对路径，文件或文件夹' },
		reversible: {
			type: 'boolean',
			description: '这次删除能否撤销。默认 true（回收站可恢复）；确需永久删除时填 false，但工具仍走回收站。',
		},
		confidence: {
			type: 'number',
			description: '对这次删除的置信度（0–1）。低于 0.6 会在执行轨迹里标黄，提示复核。',
		},
	},
	required: ['reason', 'path'],
	additionalProperties: false,
};

export async function run(app, args) {
	const path = normalizeVaultPath(args?.path);
	if (!path) throw new Error('trashFile 需要路径');
	if (isProtectedPath(path)) throw new Error(`受保护路径不能删除：${path}`);
	const file = app.vault.getAbstractFileByPath(path);
	if (!file) throw new Error(`文件不存在：${path}`);
	// Obsidian 的回收站可能是本地 .trash，也可能是系统回收站；只有本地模式能确认最终路径。
	const localTrashPath = `.trash/${path}`;
	// 桌面端默认 trashOption=system：文件进系统回收站，Vault 里根本查不到，
	// 旧版只查 .trash 就返回 trashPath:null，调用方无从判断文件去了哪里。
	const trashOption = (() => {
		try {
			if (typeof app.vault?.getConfig === 'function') {
				const value = app.vault.getConfig('trashOption');
				if (value) return String(value);
			}
		} catch {
			/* 读配置失败时按未知处理 */
		}
		const value = app.vault?.config?.trashOption;
		return value ? String(value) : '';
	})();
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const detectTrashPath = async () => {
		// 本地回收站在部分平台是异步落盘，轮询几次再判定，避免把「还没写完」误报成不可核验。
		const attempts = trashOption === 'local' ? 6 : 1;
		for (let i = 0; i < attempts; i += 1) {
			try {
				if (await app.vault.adapter?.exists?.(localTrashPath)) return localTrashPath;
			} catch {
				/* 探测失败按未找到处理 */
			}
			if (i < attempts - 1) await sleep(60);
		}
		return null;
	};
	const finish = async (mode) => {
		const trashPath = await detectTrashPath();
		if (trashPath) {
			return {
				path,
				trashed: true,
				mode,
				trashPath,
				preservedPath: true,
				trashOption: trashOption || 'local',
				note: '已移入 Vault 内 .trash，保留原相对路径，可还原。',
			};
		}
		if (trashOption === 'permanent') {
			return {
				path,
				trashed: true,
				mode,
				trashPath: null,
				preservedPath: false,
				trashOption,
				warning: 'Obsidian 的删除设置是「永久删除」，文件已不可恢复；此操作只应在用户明确要求时执行。',
			};
		}
		return {
			path,
			trashed: true,
			mode,
			trashPath: null,
			preservedPath: false,
			trashOption: trashOption || 'unknown',
			note: '文件已进入系统回收站（不在 Vault 内），无法用 Vault 路径核验；要可核验请在 Obsidian 设置里把「删除的文件」改为 Vault 内 .trash。',
		};
	};
	const manager = app.fileManager;
	if (typeof manager?.trashFile === 'function') {
		await manager.trashFile(file);
		return finish('obsidian');
	}
	if (typeof app.vault.trash === 'function') {
		await app.vault.trash(file, true);
		return finish('vault');
	}
	throw new Error('当前环境不支持回收站操作（没有 fileManager.trashFile / vault.trash）');
}
