// searchFiles：全文搜索，返回 路径:行号 与整行内容。

import { normalizeVaultPath, searchVault } from '../agent/vault-io.js';

export const name = 'searchFiles';
export const description =
	'按字面量或正则搜索 Vault 内的文本文件。结果按文件归组，默认每个文件最多列 10 处；需要完整行号清单时提高 perFile；只想统计哪些文件包含 X 时用 namesOnly，不列行内容。默认跳过隐藏/保护目录与二进制文件，最多 100 条命中。格式错误（如非法正则）时返回 { error }。';
export const group = 'files';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：一句话说明为什么搜它。必填。' },
		query: { type: 'string', description: '搜索词或正则' },
		expectedOutput: {
			type: 'string',
			description:
				'预期结果：先预测会命中什么，例如「至少 3 个文件包含该标题」。结果为空或形态严重不符时会被断言拦截，返回 AssertionError 让你重试。确知应为空时写「会 0 命中 / 为空」，确知应报错时写「非法正则应报错」；仅不确定时写「可能为空」。',
		},
		path: { type: 'string', description: '限定目录前缀，如 领域/（省略为全库）' },
		regex: { type: 'boolean', description: '把 query 当正则，默认 false' },
		caseSensitive: { type: 'boolean', description: '区分大小写，默认 false' },
		limit: { type: 'number', description: '最多命中条数，默认 100，最大 500' },
		perFile: {
			type: 'number',
			description: '每个文件最多列几处命中，默认 10，最大 200；需要完整行号清单时调到 200',
		},
		namesOnly: {
			type: 'boolean',
			description: '只列命中的文件路径与各文件命中数，不列行内容；统计「哪些文件包含 X」时用，默认 false',
		},
		extensions: {
			type: 'array',
			items: { type: 'string' },
			description: '只搜这些扩展名，如 ["md","canvas"]',
		},
	},
	required: ['reason', 'query'],
	additionalProperties: false,
};

const PER_FILE_LIMIT = 10;
const PER_FILE_MAX = 200;
const LIMIT_MAX = 500;
const OUTPUT_CHARS = 6000;
const LINE_CHARS = 180;

function positiveNumber(value) {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : 0;
}

function perFileLimit(value) {
	const n = positiveNumber(value);
	if (!n) return PER_FILE_LIMIT;
	return Math.min(Math.floor(n), PER_FILE_MAX);
}

export async function run(app, args) {
	const query = String(args?.query ?? '');
	const namesOnly = args?.namesOnly === true;
	const requestedPerFile = positiveNumber(args?.perFile);
	const perFile = perFileLimit(args?.perFile);
	const requestedLimit = positiveNumber(args?.limit);
	// 仅文件名模式要尽量把命中扫全，避免文件计数被较小的默认 limit 截断。
	const limit = Math.max(1, Math.min(requestedLimit || (namesOnly ? LIMIT_MAX : 100), LIMIT_MAX));
	const prefix = args?.path ? normalizeVaultPath(args.path) : '';
	const result = await searchVault(app, {
		query,
		path: prefix,
		regex: args?.regex === true,
		caseSensitive: args?.caseSensitive === true,
		limit,
		extensions: Array.isArray(args?.extensions) ? args.extensions : null,
	});
	const scope = prefix ? `目录 ${prefix}` : '全库';
	if (result.matches.length === 0) {
		const skipped =
			result.skippedFiles > 0
				? `，另有 ${result.skippedFiles} 个文件超出单次上限未扫描，请用 path 缩小范围`
				: '';
		return `搜索「${query}」（${scope}）：未找到命中（扫描 ${result.scanned}/${result.total} 个文件${skipped}）。`;
	}

	// 按文件归组：先说清「哪些文件命中、各几处」，比铺 100 行原文更省上下文。
	const groups = new Map();
	for (const match of result.matches) {
		const list = groups.get(match.path);
		if (list) list.push(match);
		else groups.set(match.path, [match]);
	}
	const entries = [...groups.entries()];
	if (namesOnly) {
		const lines = entries.map(([path, hits]) => `${path}（${hits.length} 处）`);
		const shown = [];
		let used = 0;
		for (const line of lines) {
			if (shown.length > 0 && used + line.length + 1 > OUTPUT_CHARS) break;
			shown.push(line);
			used += line.length + 1;
		}
		const notes = [];
		if (shown.length < lines.length) notes.push(`另有 ${lines.length - shown.length} 个文件未列出；用 path 缩小范围`);
		if (result.skippedFiles > 0) {
			notes.push(`单次最多扫描 ${result.scannedFiles} 个文件，另有 ${result.skippedFiles} 个未扫描；请用 path 缩小范围`);
		}
		if (result.truncated) {
			notes.push(`命中已达上限 ${limit} 条，文件计数可能偏少；用 path 或更精确的词缩小范围`);
		}
		if (requestedLimit > LIMIT_MAX) notes.push(`limit=${requestedLimit} 超过上限 ${LIMIT_MAX}，已按 ${LIMIT_MAX} 搜索`);
		const note = notes.length ? `\n\n[${notes.join('；')}]` : '';
		return [
			`搜索「${query}」（${scope}，仅文件）：命中 ${result.matches.length} 处，涉及 ${groups.size} 个文件，扫描 ${result.scanned}/${result.total} 个文件。`,
			...shown,
		]
			.join('\n')
			.concat(note);
	}
	const blocks = [];
	let used = 0;
	let shownFiles = 0;
	let omittedFiles = 0;
	let omittedHits = 0;
	let truncatedLines = 0;
	for (let i = 0; i < entries.length; i += 1) {
		const [path, hits] = entries[i];
		const shown = hits.slice(0, perFile);
		const lines = [`${path}（${hits.length} 处）`];
		for (const match of shown) {
			const raw = String(match.text ?? '');
			const clipped = raw.length > LINE_CHARS;
			if (clipped) truncatedLines += 1;
			// 行尾 … 表示预览被截断；否则模型会把半行当成整行。
			lines.push(`  ${match.line}: ${clipped ? `${raw.slice(0, LINE_CHARS)}…` : raw}`);
		}
		if (hits.length > shown.length) {
			lines.push(`  …其余 ${hits.length - shown.length} 处未列出（每文件最多列 ${perFile} 处，调高 perFile 可看全）`);
		}
		const block = lines.join('\n');
		if (shownFiles > 0 && used + block.length + 2 > OUTPUT_CHARS) {
			for (let j = i; j < entries.length; j += 1) {
				omittedFiles += 1;
				omittedHits += entries[j][1].length;
			}
			break;
		}
		blocks.push(block);
		used += block.length + 2;
		shownFiles += 1;
	}

	const notes = [];
	if (result.skippedFiles > 0) {
		notes.push(
			`单次最多扫描 ${result.scannedFiles} 个文件，另有 ${result.skippedFiles} 个未扫描；请用 path 缩小范围`,
		);
	}
	if (omittedHits > 0) {
		notes.push(`另有 ${omittedFiles} 个文件、${omittedHits} 处未列出；用 path、更精确的词、更大的 limit 或 perFile 缩小范围`);
	}
	if (result.truncated) notes.push(`搜索已到上限 ${result.matches.length} 条，可提高 limit 或缩小范围`);
	if (requestedLimit > LIMIT_MAX) notes.push(`limit=${requestedLimit} 超过上限 ${LIMIT_MAX}，已按 ${LIMIT_MAX} 搜索`);
	if (requestedPerFile > PER_FILE_MAX) notes.push(`perFile=${requestedPerFile} 超过上限 ${PER_FILE_MAX}，已按 ${PER_FILE_MAX} 处理`);
	if (truncatedLines > 0) {
		notes.push(`有 ${truncatedLines} 行命中内容被截断（行尾 …）；用 readFile 按对应行号读取整行`);
	}
	const note = notes.length ? `\n\n[${notes.join('；')}]` : '';
	return [
		`搜索「${query}」（${scope}）：命中 ${result.matches.length} 处，涉及 ${groups.size} 个文件，扫描 ${result.scanned}/${result.total} 个文件。`,
		...blocks,
	]
		.join('\n')
		.concat(note);
}
