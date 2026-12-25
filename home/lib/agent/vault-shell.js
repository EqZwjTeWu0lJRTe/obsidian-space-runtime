// 虚拟 Vault Shell：纯 JS 的沙盒命令（grep / tree / move），不调用系统 shell。
// 命令只有固定语法，出现 shell 元字符、引号未闭合、`..` 路径都会被拒绝。
// 供 home/lib/agent.js 的内置工具 run_vault_shell 与 sandbox.js 共用。

import {
	baseName,
	ensureFolder,
	isProtectedPath,
	normalizeVaultPath,
	parentPath,
	searchVault,
} from './vault-io.js';

export const SHELL_OUTPUT_LIMIT = 6000;
export const SHELL_COMMAND_LIMIT = 512;
export const SHELL_TREE_LIMIT = 300;
const GREP_LIMIT = 100;
const GREP_ALL_LIMIT = 500;
const GREP_PER_FILE = 5;
const GREP_LINE_CHARS = 120;
const GREP_ALL_LINE_CHARS = 80;
// 缺省即递归、忽略大小写、字面量；这些选项接受但不改变行为，避免模型按系统 grep 习惯被拦截。
const GREP_FLAGS = new Set(['n', 'r', 'i', 'f', 'e', 'l', 'c', 'a']);

/** 只拦命令拼接类字符；`|`、`$`、`\` 留给 grep -E 的正则（择一、行尾、转义）。
 *  没有系统 shell 可执行，多出来的非选项参数会由解析器报用法错误。 */
// 管道 `|` 也要拦：grep 支持多路径后，`grep a x | wc -l` 会被当成路径而放行。
const SHELL_METACHARS = /[;&<>`|]/;

/** 元字符只在引号外生效：`grep -E "(a|b)"` 的 `|` 是正则，不是管道。
 *  换行无论是否在引号里都拒绝，命令必须保持单行。 */
function hasShellMetachar(raw) {
	let quote = '';
	for (const ch of String(raw ?? '')) {
		if (ch === '\n' || ch === '\r') return true;
		if (quote) {
			if (ch === quote) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (SHELL_METACHARS.test(ch)) return true;
	}
	return false;
}

export class ShellError extends Error {
	constructor(message) {
		super(message);
		this.name = 'ShellError';
	}
}

function tokenize(raw) {
	const out = [];
	let current = '';
	let quote = '';
	for (const ch of raw) {
		if (quote) {
			if (ch === quote) quote = '';
			else current += ch;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (current) {
				out.push(current);
				current = '';
			}
			continue;
		}
		current += ch;
	}
	if (quote) throw new ShellError('引号未闭合');
	if (current) out.push(current);
	return out;
}

/**
 * 解析命令文本。语法：
 *   grep [选项] "关键词" [目录或文件]
 *   tree [目录] [深度 1–5]
 *   move 源文件 目标路径
 * grep 选项：-n 行号（默认）、-r 递归（默认）、-i 忽略大小写（默认）、-F 字面量（默认）、
 *            -E 正则、-l 只列文件、-c 按文件计数、-a 完整命中清单（不按文件截断）。
 * 解析结果只含已归一化的 Vault 相对路径，不触碰文件系统。
 */
export function parseShellCommand(input) {
	if (typeof input !== 'string') throw new ShellError('command 必须是字符串');
	const raw = input.trim();
	if (!raw) throw new ShellError('command 不能为空');
	if (raw.length > SHELL_COMMAND_LIMIT) {
		throw new ShellError(`command 过长（上限 ${SHELL_COMMAND_LIMIT} 字符）`);
	}
	if (hasShellMetachar(raw)) {
		throw new ShellError('command 含不允许的 shell 元字符（; & | < > ` 或换行）；正则里的 | 等符号请放进引号');
	}
	const tokens = tokenize(raw);
	const verb = String(tokens[0] ?? '').toLowerCase();
	if (!verb) throw new ShellError('缺少命令');

	if (verb === 'grep') {
		const flags = new Set();
		const rest = [];
		for (const token of tokens.slice(1)) {
			// 支持 -rn 这类合并写法；只认字母选项，别的壳语法一律拒绝。
			if (/^-[A-Za-z]+$/.test(token)) {
				for (const ch of token.slice(1)) {
					const flag = ch.toLowerCase();
					if (!GREP_FLAGS.has(flag)) {
						throw new ShellError(`grep 不支持选项 -${ch}（可用：-n -r -i -F -E -l -c -a）`);
					}
					flags.add(flag);
				}
				continue;
			}
			rest.push(token);
		}
		if (rest.length < 1) {
			throw new ShellError('用法：grep [选项] "关键词" [目录或文件] [更多路径…]');
		}
		const query = rest[0];
		if (!query) throw new ShellError('grep 缺少关键词');
		// 支持多个路径：逐个搜索后合并结果；重复给出的路径只算一次。
		const paths = [...new Set(rest.slice(1).map((item) => normalizeVaultPath(item)).filter(Boolean))];
		const path = paths.length === 1 ? paths[0] : '';
		return {
			verb,
			query,
			path,
			paths,
			regex: flags.has('e'),
			filesOnly: flags.has('l'),
			counts: flags.has('c'),
			all: flags.has('a'),
		};
	}

	if (verb === 'tree') {
		if (tokens.length > 3) throw new ShellError('用法：tree [目录] [深度 1–5]');
		const dir = tokens[1] ? normalizeVaultPath(tokens[1]) : '';
		const depth = tokens[2] === undefined ? 2 : Number(tokens[2]);
		if (!Number.isInteger(depth) || depth < 1 || depth > 5) {
			throw new ShellError('tree 深度必须是 1–5 的整数');
		}
		return { verb, dir, depth };
	}

	if (verb === 'move') {
		if (tokens.length !== 3) throw new ShellError('用法：move 源文件 目标路径');
		const source = normalizeVaultPath(tokens[1]);
		const rawTarget = tokens[2].replace(/\/+$/, '');
		const target = normalizeVaultPath(rawTarget);
		if (!source) throw new ShellError('move 缺少源文件');
		if (!target) throw new ShellError('move 缺少目标路径');
		const asFolder = /\/$/.test(tokens[2]);
		return { verb, source, target, asFolder };
	}

	throw new ShellError(`未知命令：${verb}（可用：grep / tree / move）`);
}

export function truncateShellOutput(text, limit = SHELL_OUTPUT_LIMIT) {
	const value = String(text ?? '');
	if (value.length <= limit) return value;
	return `${value.slice(0, limit)}\n…[输出已截断：共 ${value.length} 字符，仅显示前 ${limit} 字符]`;
}

function grepMode({ regex, filesOnly, counts, all }) {
	const bits = [regex ? '正则' : '字面量'];
	if (filesOnly) bits.push('仅列文件');
	else if (counts) bits.push('按文件计数');
	else if (all) bits.push('完整清单');
	return bits.join('，');
}

/** 多路径 grep：逐个搜索后合并命中，扫描数与截断标记累加。
 *  路径之间有重叠时同一行可能被重复计入 total，统计值只作量级参考。
 *  countFiles 模式按文件归并（同文件取最大命中数），不受行命中配额影响。 */
async function grepSearch(app, { query, paths = [], regex, limit, countFiles = false }) {
	if (paths.length <= 1) {
		return searchVault(app, { query, path: paths[0] || '', regex, limit, countFiles });
	}
	if (countFiles) {
		const merged = { matches: [], scanned: 0, total: 0, scannedFiles: 0, skippedFiles: 0, truncated: false, totalHits: 0 };
		const byPath = new Map();
		for (const target of paths) {
			let result = null;
			try {
				result = await searchVault(app, { query, path: target, regex, limit, countFiles: true });
			} catch (err) {
				throw new ShellError(`路径不可搜索：${target}（${err.message}）`);
			}
			for (const hit of result.matches || []) {
				const prev = byPath.get(hit.path);
				if (!prev || (Number(hit.count) || 0) > (Number(prev.count) || 0)) byPath.set(hit.path, hit);
			}
			merged.scanned += Number(result.scanned) || 0;
			merged.total += Number(result.total) || 0;
			merged.scannedFiles += Number(result.scannedFiles) || 0;
			merged.skippedFiles += Number(result.skippedFiles) || 0;
		}
		merged.matches = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
		merged.totalHits = merged.matches.reduce((sum, hit) => sum + (Number(hit.count) || 0), 0);
		return merged;
	}
	const merged = { matches: [], scanned: 0, total: 0, scannedFiles: 0, skippedFiles: 0, truncated: false };
	const seen = new Set();
	const perPath = Math.max(1, Math.ceil(limit / paths.length));
	for (const target of paths) {
		let result = null;
		try {
			result = await searchVault(app, { query, path: target, regex, limit: perPath });
		} catch (err) {
			throw new ShellError(`路径不可搜索：${target}（${err.message}）`);
		}
		for (const hit of result.matches || []) {
			const key = `${hit.path}:${hit.line}:${String(hit.text ?? '').trim()}`;
			if (seen.has(key)) continue;
			seen.add(key);
			merged.matches.push(hit);
		}
		merged.scanned += Number(result.scanned) || 0;
		merged.total += Number(result.total) || 0;
		merged.scannedFiles += Number(result.scannedFiles) || 0;
		merged.skippedFiles += Number(result.skippedFiles) || 0;
		if (result.truncated) merged.truncated = true;
	}
	merged.matches.sort((a, b) => (a.path === b.path ? a.line - b.line : a.path.localeCompare(b.path)));
	if (merged.matches.length > limit) merged.truncated = true;
	return { ...merged, matches: merged.matches.slice(0, limit) };
}

/** 字面量查询里出现 ^ / $ / \b 这类锚点时，按字面量匹配几乎一定不是调用方想要的。 */
function looksAnchored(query) {
	return /(^|[^\\])(\^|\$)|\\(?:b|B)/.test(String(query ?? ''));
}

async function runGrep(app, parsed) {
	const { query, paths = [], filesOnly, counts, all } = parsed;
	const scope = paths.length === 0 ? '全库' : `路径 ${paths.join(' + ')}`;
	const limit = all ? GREP_ALL_LIMIT : GREP_LIMIT;
	// -l / -c 按文件统计：逐文件计数，不共享行命中配额，避免后面的文件被静默漏掉。
	const countMode = filesOnly || counts;
	let result;
	try {
		result = await grepSearch(app, { query, paths, regex: parsed.regex, limit, countFiles: countMode });
	} catch (err) {
		const message = String(err?.message ?? err);
		// shell 里反斜杠只写一层；把这条提示留在 run_vault_shell 内，别污染 searchFiles。
		if (message.startsWith('正则无效')) {
			throw new ShellError(`${message}；命令里的反斜杠只写一层，例如 grep -E "import\\(" x`);
		}
		throw err;
	}
	const anchored = !parsed.regex && looksAnchored(query);
	const prefix = `grep「${query}」（${scope}；${grepMode(parsed)}）`;
	if (result.matches.length === 0) {
		const skipped =
			result.skippedFiles > 0 ? `，另有 ${result.skippedFiles} 个文件超出单次上限未扫描` : '';
		const lines = [`${prefix}：无命中（扫描 ${result.scanned}/${result.total} 个文件${skipped}）。`];
		// 锚点是正则语义，字面量模式找不到并不代表内容不存在；明确指路而不是静默重试。
		if (anchored) {
			lines.push('', `[查询含 ^ / $ 锚点，但默认按字面量匹配；要按行首 / 行尾匹配请改用 grep -E "${query}"]`);
		} else if (!parsed.regex && /[[\](){}^$.*+?|\\]/.test(query)) {
			lines.push('', `[查询含正则符号；如果要按正则匹配，改用 grep -E "${query}"]`);
		}
		return lines.join('\n');
	}

	const groups = new Map();
	for (const match of result.matches) {
		const list = groups.get(match.path);
		if (list) list.push(match);
		else groups.set(match.path, [match]);
	}
	const hitTotal = countMode ? Number(result.totalHits) || 0 : result.matches.length;
	const lines = [
		`${prefix}：命中 ${hitTotal} 处，涉及 ${groups.size} 个文件，扫描 ${result.scanned}/${result.total} 个文件。`,
	];
	const notes = [];
	if (filesOnly) {
		for (const [file, hits] of groups) lines.push(`${file}（${Number(hits[0]?.count) || 1} 处）`);
	} else if (counts) {
		for (const [file, hits] of groups) lines.push(`${file}: ${Number(hits[0]?.count) || 1}`);
	} else if (all) {
		// 完整清单：不做每文件截断，只压缩正文，便于直接拿全部行号。
		for (const hit of result.matches) {
			lines.push(`${hit.path}:${hit.line}: ${String(hit.text ?? '').slice(0, GREP_ALL_LINE_CHARS)}`);
		}
	} else {
		for (const [file, hits] of groups) {
			lines.push(`${file}（${hits.length} 处）`);
			for (const hit of hits.slice(0, GREP_PER_FILE)) {
				lines.push(`  ${hit.line}: ${String(hit.text ?? '').slice(0, GREP_LINE_CHARS)}`);
			}
			if (hits.length > GREP_PER_FILE) lines.push(`  …其余 ${hits.length - GREP_PER_FILE} 处省略`);
		}
		notes.push(`每个文件最多列 ${GREP_PER_FILE} 处；完整清单用 grep -a「关键词」（只改展示方式，不改变字面量匹配；正则用 -E）`);
	}
	if (anchored) notes.push('查询含 ^ / $ 锚点，当前按字面量匹配；需要行首 / 行尾语义请用 grep -E');
	if (result.skippedFiles > 0) {
		notes.push(`单次最多扫描 ${result.scannedFiles} 个文件，另有 ${result.skippedFiles} 个未扫描；可用更具体的路径`);
	}
	if (!countMode && result.truncated) {
		notes.push(`命中已达上限 ${limit} 条，结果可能不完整；可缩小路径或更换关键词`);
	}
	if (notes.length > 0) lines.push('', `[${notes.join('；')}]`);
	return truncateShellOutput(lines.join('\n'));
}

async function runTree(app, { dir, depth }) {
	const root = dir;
	if (root && isProtectedPath(root)) throw new ShellError(`受保护目录不可浏览：${root}`);
	if (root) {
		let stat = null;
		try {
			stat = await app.vault.adapter.stat(root);
		} catch {
			stat = null;
		}
		if (!stat) throw new ShellError(`目录不存在：${root}`);
		if (stat.type !== 'folder') throw new ShellError(`不是目录：${root}`);
	}

	const lines = [];
	let truncated = false;
	const walk = async (folder, prefix, level) => {
		if (truncated) return;
		let listing;
		try {
			listing = await app.vault.adapter.list(folder);
		} catch {
			return;
		}
		const entries = [
			...(listing.folders ?? [])
				.filter((path) => !isProtectedPath(path))
				.sort((a, b) => a.localeCompare(b))
				.map((path) => ({ path, isDir: true })),
			...(listing.files ?? [])
				.filter((path) => !isProtectedPath(path))
				.sort((a, b) => a.localeCompare(b))
				.map((path) => ({ path, isDir: false })),
		];
		for (let i = 0; i < entries.length; i += 1) {
			if (lines.length >= SHELL_TREE_LIMIT) {
				truncated = true;
				return;
			}
			const entry = entries[i];
			const last = i === entries.length - 1;
			const name = `${baseName(entry.path)}${entry.isDir ? '/' : ''}`;
			lines.push(`${prefix}${last ? '└── ' : '├── '}${name}`);
			if (entry.isDir && level < depth && !isProtectedPath(entry.path)) {
				await walk(entry.path, `${prefix}${last ? '    ' : '│   '}`, level + 1);
				if (truncated) return;
			}
		}
	};

	await walk(root, '', 1);
	const note = truncated ? `；已截断到 ${SHELL_TREE_LIMIT} 项` : '';
	return truncateShellOutput(
		[`${root ? `${root}/` : '/'}（深度 ${depth}；受保护目录已隐藏${note}）`, ...lines].join('\n'),
	);
}

async function runMove(app, { source, target, asFolder }) {
	if (isProtectedPath(source)) throw new ShellError(`源路径在受保护目录，不能移动：${source}`);
	const file = app.vault.getAbstractFileByPath(source);
	if (!file) throw new ShellError(`源文件不存在：${source}`);
	if ('children' in file) throw new ShellError('move 只支持文件，暂不支持文件夹');

	let destination = target;
	const existing = app.vault.getAbstractFileByPath(target);
	if (asFolder || (existing && 'children' in existing)) {
		destination = normalizeVaultPath(`${target}/${baseName(source)}`);
	}
	if (!destination) throw new ShellError('目标路径为空');
	if (isProtectedPath(destination)) throw new ShellError(`目标在受保护目录，不能写入：${destination}`);
	if (app.vault.getAbstractFileByPath(destination)) {
		throw new ShellError(`目标已存在：${destination}`);
	}
	if (destination === source) throw new ShellError('源与目标相同');

	const folder = parentPath(destination);
	if (folder) await ensureFolder(app, folder);
	await app.fileManager.renameFile(file, destination);
	// renameFile 会同步改写 [[wikilink]]；但代码块、frontmatter 里的纯文本路径不会被改，仍需自查。
	return `已移动：${source} → ${destination}\n[提示] 已通过 Obsidian renameFile 移动：存在 [[wikilink]] 引用时会同步更新；代码块与 frontmatter 里的纯文本路径不会自动改。`;
}

/** 执行一条解析后的命令；所有分支都包在 try...catch 里，返回字符串或 { error }。 */
export async function runVaultShell(app, command) {
	try {
		const parsed = parseShellCommand(command);
		if (parsed.verb === 'grep') return await runGrep(app, parsed);
		if (parsed.verb === 'tree') return await runTree(app, parsed);
		if (parsed.verb === 'move') return await runMove(app, parsed);
		throw new ShellError(`未知命令：${parsed.verb}`);
	} catch (err) {
		return { error: `run_vault_shell 失败：${err?.message ?? String(err)}` };
	}
}
