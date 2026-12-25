// listFiles：列目录。默认只列一层；depth 可递归到 5 层。

import { normalizeVaultPath, listFolder } from '../agent/vault-io.js';

// 列表视图只隐藏插件配置 / 回收站 / 备份这类系统目录；「规则」等业务目录即使禁止写入，
// 也应该能被浏览，否则 listFiles 与 searchFiles 的行为会对不上。
const HIDDEN = new Set(['.obsidian', '.trash', '.git', '.dashboard-backup']);
const HIDDEN_PREFIXES = ['home/system/data/agent-backups'];
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;
const MAX_DEPTH = 5;
const OUTPUT_CHARS = 6000;

export const name = 'listFiles';
export const description =
	'列出文件夹内容（先目录后文件）。path 省略表示 Vault 根；depth 默认 1，最大 5；limit 默认 200 项。输出过长时只列前一部分；项太多就调大 limit（最大 1000）或缩小目录，层数太深就降低 depth。失败时返回 { error }。';
export const group = 'files';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：一句话说明为什么列目录。必填。' },
		path: { type: 'string', description: 'Vault 相对目录，省略为根目录' },
		expectedOutput: {
			type: 'string',
			description:
				'预期结果：先预测会列出什么，例如「至少 2 个子目录、若干 .md 文件」。目录为空或严重不符时会被断言拦截。确知应为空时写「为空」，确知应报错时写「目录不存在」；仅不确定时写「可能为空」。',
		},
		depth: { type: 'number', description: '递归层数，默认 1，最大 5' },
		limit: { type: 'number', description: '最多列出多少项，默认 200' },
		includeHidden: { type: 'boolean', description: '是否包含 .obsidian 等隐藏目录，默认 false' },
		withMeta: {
			type: 'boolean',
			description: '是否附带文件大小与修改时间（每项一行，输出更长；需要判断新旧或找大文件时再开），默认 false',
		},
	},
	additionalProperties: false,
};

/** 人类可读的大小与时间，只用于 withMeta 的可选元信息。 */
function formatSize(bytes) {
	if (!Number.isFinite(bytes) || bytes < 0) return '?';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(ms) {
	if (!Number.isFinite(ms)) return '?';
	const date = new Date(ms);
	const pad = (value) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export async function run(app, args) {
	const root = args?.path ? normalizeVaultPath(args.path) : '';
	const requestedDepth = Number(args?.depth);
	const requestedLimit = Number(args?.limit);
	const depth = Math.max(1, Math.min(requestedDepth || 1, MAX_DEPTH));
	const limit = Math.max(1, Math.min(requestedLimit || DEFAULT_LIMIT, MAX_LIMIT));
	const includeHidden = args?.includeHidden === true;
	const listing = await listFolder(app, root, { depth, limit: limit + 40 });
	const isHidden = (item) => {
		const path = String(item ?? '');
		return (
			path.split('/').some((segment) => HIDDEN.has(segment)) ||
			HIDDEN_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
		);
	};
	const folders = listing.folders.filter((item) => includeHidden || !isHidden(item));
	const files = listing.files.filter((item) => includeHidden || !isHidden(item));
	const items = [];
	for (const folder of folders) items.push({ text: `[目录] ${folder}/` });
	for (const file of files) items.push({ text: `[文件] ${file}`, path: file, isFile: true });
	// 大小与修改时间要逐项 stat，默认关闭以免 200 项目录被拖慢；需要时再开。
	if (args?.withMeta === true) {
		const stat = app.vault.adapter?.stat ? (path) => app.vault.adapter.stat(path) : null;
		if (stat) {
			await Promise.all(
				items
					.filter((item) => item.isFile)
					.map(async (item) => {
						try {
							const info = await stat(item.path);
							if (!info) return;
							const size = typeof info.size === 'number' ? formatSize(info.size) : '?';
							const time = typeof info.mtime === 'number' ? formatTime(info.mtime) : '?';
							item.text += `（${size} · ${time}）`;
						} catch {
							/* stat 失败就不加元信息，不影响列表本身 */
						}
					}),
			);
		} else {
			warnings.push('当前环境不支持 stat，已忽略 withMeta=true');
		}
	}
	const lines = [];
	let used = 0;
	let cutByLimit = false;
	let cutByChars = false;
	for (const item of items) {
		if (lines.length >= limit) {
			cutByLimit = true;
			break;
		}
		if (lines.length > 0 && used + item.text.length + 1 > OUTPUT_CHARS) {
			cutByChars = true;
			break;
		}
		lines.push(item.text);
		used += item.text.length + 1;
	}
	const total = items.length;
	const shown = lines.length;
	const notes = [];
	const warnings = [];
	notes.push(`${folders.length} 个目录，${files.length} 个文件`);
	const rawItems = (listing.folders?.length ?? 0) + (listing.files?.length ?? 0);
	const hiddenItems = rawItems - folders.length - files.length;
	if (!includeHidden && hiddenItems > 0 && rawItems === hiddenItems) {
		notes.push(`该目录下 ${hiddenItems} 项全部为隐藏项，当前视图不展示；需要查看时传 includeHidden=true`);
	}
	// 参数被压到上限时单独成行，避免告警混在普通统计里被忽略。
	if (Number.isFinite(requestedDepth) && requestedDepth > MAX_DEPTH) {
		warnings.push(`depth=${requestedDepth} 超过上限 ${MAX_DEPTH}，已按 ${MAX_DEPTH} 层`);
	}
	if (Number.isFinite(requestedLimit) && requestedLimit > MAX_LIMIT) {
		warnings.push(`limit=${requestedLimit} 超过上限 ${MAX_LIMIT}，已按 ${MAX_LIMIT} 项`);
	}
	if (shown < total || listing.truncated) {
		if (cutByChars) {
			notes.push(`输出过长，仅列出前 ${shown} 项；用 path 缩小目录或提高 limit`);
		} else if (cutByLimit) {
			// limit 已经是生效的那个限制，再让用户「缩小 limit」只会更少。
			notes.push(`仅列出前 ${shown} 项；要更多就把 limit 调到 ${Math.min(MAX_LIMIT, total)} 以上，或缩小目录`);
		} else {
			notes.push(`仅列出 ${shown} 项（扫描上限）；可用 path 缩小范围`);
		}
	}
	if (cutByLimit) notes.push(`已按 limit=${limit} 截断（单次最多 ${MAX_LIMIT} 项）`);
	if (!includeHidden) {
		notes.push('已隐藏 .obsidian/.trash/.git/.dashboard-backup 与 agent-backups；「规则」等业务目录和其他点目录（如 .claude、.pivi）会正常列出');
	}
	const header = `目录：${root || '/'}（${notes.join('；')}）`;
	const warnLines = warnings.map((text) => `[警告] ${text}`);
	return [header, ...warnLines, lines.join('\n') || '（空）'].join('\n');
}
