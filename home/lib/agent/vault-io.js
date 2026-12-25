// Vault 读写基础层：路径归一、保护目录、文本读取与截断、搜索。
// 供 home/lib/agent/ 与 home/lib/agent-tools/ 共用；只依赖传入的 app.vault。

/** 只读允许，写入禁止（插件配置、回收站、备份与 pivi 的目录）。 */
const PROTECTED_PREFIXES = [
	'.obsidian',
	'.trash',
	'.dashboard-backup',
	'.git',
	'规则',
	// Agent 自己的快照由 control-plane 直接走 adapter 写入，不让模型读写或搜索。
	'home/system/data/agent-backups',
	// 工具手术日志与备份由 tool-surgery 直接走 adapter 写入，不让模型读写或搜索。
	'home/system/data/agent-surgery',
];

const BINARY_EXTENSIONS = new Set([
	'png',
	'jpg',
	'jpeg',
	'gif',
	'webp',
	'bmp',
	'ico',
	'avif',
	'pdf',
	'zip',
	'gz',
	'7z',
	'rar',
	'mp3',
	'mp4',
	'mov',
	'wav',
	'ogg',
	'webm',
	'woff',
	'woff2',
	'ttf',
	'otf',
	'sqlite',
	'sqlite3',
	'db',
	'exe',
	'dll',
	'so',
	'dylib',
	'bin',
	'class',
	'jar',
	'apk',
	'wasm',
	'psd',
	'blend',
	'epub',
	'docx',
	'xlsx',
	'pptx',
	'heic',
	'tif',
	'tiff',
	'flac',
	'aac',
	'm4a',
	'mkv',
	'avi',
]);

const TEXT_EXTENSIONS = new Set([
	'md',
	'canvas',
	'json',
	'jsonl',
	'js',
	'mjs',
	'cjs',
	'ts',
	'tsx',
	'jsx',
	'css',
	'html',
	'xml',
	'svg',
	'txt',
	'yaml',
	'yml',
	'toml',
	'ini',
	'csv',
	'base',
	'log',
]);

/** 归一为 Vault 相对路径；拒绝绝对路径与 `..`。 */
export function normalizeVaultPath(input) {
	if (typeof input !== 'string') throw new Error('路径必须是字符串');
	const raw = input.trim().replace(/\\/g, '/');
	if (!raw) throw new Error('路径不能为空');
	if (raw === '/' || raw === '.') return '';
	if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) {
		throw new Error(`需要 Vault 相对路径，不能使用绝对路径：${input}`);
	}
	const parts = [];
	for (const segment of raw.split('/')) {
		if (!segment || segment === '.') continue;
		if (segment === '..') throw new Error(`路径不能包含 ..：${input}`);
		if (segment.includes('\0')) throw new Error('路径包含非法字符');
		parts.push(segment);
	}
	return parts.join('/');
}

export function parentPath(path) {
	const index = path.lastIndexOf('/');
	return index < 0 ? '' : path.slice(0, index);
}

export function baseName(path) {
	const index = path.lastIndexOf('/');
	return index < 0 ? path : path.slice(index + 1);
}

export function extensionOf(path) {
	const name = baseName(path);
	const dot = name.lastIndexOf('.');
	return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/** 路径是否位于保护目录（或就是保护目录本身）。 */
export function isProtectedPath(path) {
	const value = normalizeVaultPath(path);
	return PROTECTED_PREFIXES.some((prefix) => value === prefix || value.startsWith(`${prefix}/`));
}

export function assertWritable(path) {
	if (isProtectedPath(path)) throw new Error(`该路径不允许写入：${path}`);
}

export function isProtectedForSearch(path) {
	return isProtectedPath(path);
}

export function isTextFile(path) {
	const ext = extensionOf(path);
	if (!ext) return true;
	return !BINARY_EXTENSIONS.has(ext) && (TEXT_EXTENSIONS.has(ext) || ext.length <= 5);
}

export function assertTextFile(path) {
	if (!isTextFile(path)) throw new Error(`不是文本文件，无法直接读写：${path}`);
}

export function countLines(text) {
	const value = String(text ?? '');
	if (!value) return 0;
	return value.split('\n').length;
}

/** 逐级创建目录；已存在时静默。 */
export async function ensureFolder(app, folder) {
	const dir = normalizeVaultPath(folder);
	if (!dir) return;
	let current = '';
	for (const part of dir.split('/')) {
		current = current ? `${current}/${part}` : part;
		if (!(await app.vault.adapter.exists(current))) {
			try {
				await app.vault.adapter.mkdir(current);
			} catch {
				/* 并发创建或已存在 */
			}
		}
	}
}

/** 读取文本并返回 stat（大小 / 修改时间），供调用方在结果头部标注快照信息。 */
export async function readTextWithStat(app, path) {
	const target = normalizeVaultPath(path);
	const adapter = app.vault.adapter;
	if (!(await adapter.exists(target))) throw new Error(`文件不存在：${target}`);
	const stat = await adapter.stat(target);
	if (stat && stat.type === 'folder') throw new Error(`这是文件夹，不是文件：${target}`);
	assertTextFile(target);
	return { text: await adapter.read(target), stat: stat ?? null };
}

export async function readText(app, path) {
	return (await readTextWithStat(app, path)).text;
}

/** 覆盖写入（不存在则创建）。 */
export async function writeText(app, path, content) {
	const target = normalizeVaultPath(path);
	assertWritable(target);
	if (!target) throw new Error('写入需要文件路径');
	const text = String(content ?? '');
	const folder = parentPath(target);
	if (folder) await ensureFolder(app, folder);
	const existing = app.vault.getAbstractFileByPath(target);
	if (existing && 'children' in existing) throw new Error(`目标是文件夹：${target}`);
	if (existing) await app.vault.modify(existing, text);
	else await app.vault.create(target, text);
	return { path: target, chars: text.length, lines: countLines(text) };
}

/** 追加写入（不存在则创建）。 */
export async function appendText(app, path, text) {
	const target = normalizeVaultPath(path);
	assertWritable(target);
	if (!target) throw new Error('追加需要文件路径');
	const value = String(text ?? '');
	const folder = parentPath(target);
	if (folder) await ensureFolder(app, folder);
	const existing = app.vault.getAbstractFileByPath(target);
	if (existing && 'children' in existing) throw new Error(`目标是文件夹：${target}`);
	if (existing) await app.vault.append(existing, value);
	else await app.vault.create(target, value);
	return { path: target, chars: value.length };
}

// 单次读取的字符预算下限：调用方传更小的 maxChars 是想精确取样，不应被强行放大。
export const MIN_READ_CHARS = 100;

/** 带行号读取。返回 { text, totalLines, shown }；超出上限时在尾部给出续读提示。 */
export function formatReadResult(text, options = {}) {
	const source = String(text ?? '');
	const lines = source.split('\n');
	const maxLines = Math.max(1, Math.min(Number(options.maxLines) || 2000, 10000));
	const maxChars = Math.max(MIN_READ_CHARS, Math.min(Number(options.maxChars) || 50000, 400000));
	const start = Math.max(1, Number(options.offset) || 1);
	if (start > lines.length) throw new Error(`起始行 ${start} 超出范围（共 ${lines.length} 行）`);
	const requested = Number(options.limit) > 0 ? Number(options.limit) : maxLines;
	const limit = Math.max(1, Math.min(requested, maxLines));
	const end = Math.min(lines.length, start + limit - 1);

	let body = '';
	let shown = 0;
	let truncatedByChars = false;
	let clippedLine = 0;
	let clippedChars = 0;
	for (let i = start - 1; i < end; i += 1) {
		const raw = lines[i];
		const line = `${i + 1}|${raw}`;
		const remaining = maxChars - body.length - (shown === 0 ? 0 : 1);
		if (line.length <= remaining) {
			body += shown === 0 ? line : `\n${line}`;
			shown += 1;
			continue;
		}
		// 单行本身超出剩余预算时，至少露出开头并明确标注，不要让调用方误以为看到了整行。
		// 带上 maxChars：显式读取默认预算较小，只给 offset/limit 读不完长行。
		const fullLineChars = Math.min(Math.max(raw.length + 64, 1000), 400000);
		const marker = `…[本行已截断，原 ${raw.length} 字符；用 offset=${i + 1}&limit=1&maxChars=${fullLineChars} 读取整行]`;
		const room = remaining - `${i + 1}|`.length - marker.length;
		if (room < 40) {
			truncatedByChars = shown > 0;
			break;
		}
		const piece = `${i + 1}|${raw.slice(0, room)}${marker}`;
		body += shown === 0 ? piece : `\n${piece}`;
		shown += 1;
		clippedLine = i + 1;
		clippedChars = raw.length;
		truncatedByChars = true;
		break;
	}
	const lastShown = shown === 0 ? start - 1 : start + shown - 1;
	const notes = [];
	if (lastShown < lines.length) notes.push(`共 ${lines.length} 行；用 offset=${lastShown + 1} 继续读取。`);
	if (clippedLine > 0) {
		const needChars = Math.min(Math.max(clippedChars + 64, 1000), 400000);
		notes.push(
			`第 ${clippedLine} 行原长 ${clippedChars} 字符，已截断显示；用 offset=${clippedLine}&limit=1&maxChars=${needChars} 读取整行。`,
		);
	}
	if (truncatedByChars) notes.push(`本次因字符上限停止（${maxChars} 字符）。`);
	return {
		text: body,
		totalLines: lines.length,
		shown: lastShown,
		note: notes.join(' '),
	};
}

/** 列目录；depth 最多 5 层。 */
export async function listFolder(app, path, options = {}) {
	const root = path === undefined || path === null || String(path).trim() === '' ? '' : normalizeVaultPath(path);
	// 不存在的目录与空目录必须区分：adapter.list 对二者都可能返回空数组。
	if (root) {
		let stat = null;
		try {
			stat = await app.vault.adapter.stat(root);
		} catch {
			stat = null;
		}
		if (!stat) throw new Error(`目录不存在：${root}`);
		if (stat.type !== 'folder') throw new Error(`不是文件夹：${root}`);
	}
	const depth = Math.max(1, Math.min(Number(options.depth) || 1, 5));
	const limit = Math.max(1, Math.min(Number(options.limit) || 200, 20000));
	const result = { root, folders: [], files: [], truncated: false };
	const walk = async (folder, level) => {
		if (result.truncated) return;
		let listing;
		try {
			listing = await app.vault.adapter.list(folder);
		} catch {
			return;
		}
		for (const item of listing.folders ?? []) {
			if (result.folders.length + result.files.length >= limit) {
				result.truncated = true;
				return;
			}
			result.folders.push(item);
			if (level < depth) await walk(item, level + 1);
			if (result.truncated) return;
		}
		for (const item of listing.files ?? []) {
			if (result.folders.length + result.files.length >= limit) {
				result.truncated = true;
				return;
			}
			result.files.push(item);
		}
	};
	await walk(root, 1);
	result.folders.sort((a, b) => a.localeCompare(b));
	result.files.sort((a, b) => a.localeCompare(b));
	return result;
}

/** 全文搜索；默认跳过保护目录与二进制文件。返回逐行命中。 */
/** 运行时数据（会话存档、缓存）默认不参与搜索；显式指定该目录时仍放行。 */
const RUNTIME_DATA_PREFIXES = ['home/system/data', 'home/system/checkpoints'];

function inRuntimeData(path) {
	const value = normalizeVaultPath(path);
	return RUNTIME_DATA_PREFIXES.some((prefix) => value === prefix || value.startsWith(`${prefix}/`));
}

export async function searchVault(app, options = {}) {
	const query = String(options.query ?? '');
	if (!query) throw new Error('搜索词不能为空');
	const prefix = options.path ? normalizeVaultPath(options.path) : '';
	const limit = Math.max(1, Math.min(Number(options.limit) || 100, 500));
	const caseSensitive = options.caseSensitive === true;
	const useRegex = options.regex === true;
	// 按文件计数模式：每文件只回一条 { path, line, text, count }，不受行命中配额截断。
	// grep -l / -c 需要完整文件清单，逐行配额会让后面的文件被静默漏掉。
	const countFiles = options.countFiles === true;
	const needle = caseSensitive ? query : query.toLowerCase();
	let pattern = null;
	if (useRegex) {
		try {
			pattern = new RegExp(query, caseSensitive ? '' : 'i');
		} catch (err) {
			throw new Error(`正则无效：${err.message}（收到的模式：${query}）`);
		}
	}
	const extensions =
		Array.isArray(options.extensions) && options.extensions.length > 0
			? new Set(options.extensions.map((item) => String(item).replace(/^\./, '').toLowerCase()))
			: null;
	// 默认扫描全部文本文件；20000 只是防超大库拖垮请求的硬上限，超出时结果会明确提示。
	const MAX_SEARCH_FILES = 20000;
	const maxFiles = Math.max(1, Math.min(Number(options.maxFiles) || MAX_SEARCH_FILES, MAX_SEARCH_FILES));
	let files = (app.vault.getFiles?.() ?? [])
		.filter((file) => !prefix || file.path === prefix || file.path.startsWith(`${prefix}/`))
		.filter((file) => !isProtectedForSearch(file.path) && isTextFile(file.path))
		.filter((file) => !inRuntimeData(file.path) || (prefix && inRuntimeData(prefix)))
		.filter((file) => !extensions || extensions.has(extensionOf(file.path)));

	// Obsidian 的索引不包含 .claude 之类的点目录；显式指定目录时改用 adapter 遍历。
	// 索引为空时先看 prefix 是不是单个文件（getFiles 缺失或未收录时也要支持文件级搜索）。
	if (prefix && files.length === 0) {
		let stat = null;
		try {
			stat = await app.vault.adapter.stat(prefix);
		} catch {
			stat = null;
		}
		if (stat?.type === 'file') {
			files = [{ path: prefix }].filter((item) => isTextFile(item.path));
		} else {
			const listing = await listFolder(app, prefix, { depth: 5, limit: MAX_SEARCH_FILES });
			files = listing.files
				.filter((path) => isTextFile(path) && (!extensions || extensions.has(extensionOf(path))))
				.filter((path) => !inRuntimeData(path) || (prefix && inRuntimeData(prefix)))
				.map((path) => ({ path }));
		}
	}
	const totalFiles = files.length;
	const skippedFiles = Math.max(0, totalFiles - maxFiles);
	if (skippedFiles > 0) files = files.slice(0, maxFiles);

	const matches = [];
	let scanned = 0;
	let totalHits = 0;
	for (const file of files) {
		let text = '';
		try {
			text =
				typeof file.extension === 'string'
					? await app.vault.cachedRead(file)
					: await app.vault.adapter.read(file.path);
		} catch {
			continue;
		}
		scanned += 1;
		const lines = text.split('\n');
		let fileHits = 0;
		let firstLine = 0;
		let firstText = '';
		for (let i = 0; i < lines.length; i += 1) {
			const line = lines[i];
			const hit = pattern
				? pattern.test(line)
				: caseSensitive
					? line.includes(needle)
					: line.toLowerCase().includes(needle);
			if (!hit) continue;
			if (countFiles) {
				fileHits += 1;
				if (!firstLine) {
					firstLine = i + 1;
					firstText = line.trim().slice(0, 240);
				}
				continue;
			}
			matches.push({ path: file.path, line: i + 1, text: line.trim().slice(0, 240) });
			totalHits += 1;
			if (matches.length >= limit) {
				return {
					matches,
					scanned,
					total: totalFiles,
					scannedFiles: files.length,
					skippedFiles,
					totalHits,
					truncated: true,
				};
			}
		}
		if (countFiles && fileHits > 0) {
			matches.push({ path: file.path, line: firstLine, text: firstText, count: fileHits });
			totalHits += fileHits;
		}
	}
	return {
		matches,
		scanned,
		total: totalFiles,
		scannedFiles: files.length,
		skippedFiles,
		totalHits,
		truncated: false,
	};
}
