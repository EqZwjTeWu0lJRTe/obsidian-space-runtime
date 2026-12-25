// search_session_history：在会话原始 JSONL 里回查压缩前的早期内容。
// 不再单独存 folds/：压缩只改模型上下文，message 事件一直留在 agent-sessions/*.jsonl。
// 返回严格限流（最多 10 条、每条 200 字、附路径与行号），防止搜索本身把上下文撑爆。

import { sessionRoot } from '../agent/sessions.js';

export const name = 'search_session_history';
export const description =
	'在当前与历史会话的原始 JSONL 中检索早期对话（压缩不会删除旧记录）。优先检索历史会话，当前会话的命中排在最后并标注。按关键词返回最多 10 条，每条 200 字，附文件路径与行号；需要完整原文时按路径用 readFile 回读。';
export const group = 'agent';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么需要回查早期会话。必填。' },
		keyword: { type: 'string', description: '要检索的关键词（大小写不敏感）' },
		limit: { type: 'number', description: '最多返回几条（1–10），默认 8' },
	},
	required: ['reason', 'keyword'],
	additionalProperties: false,
};

const MAX_RESULTS = 10;
const DEFAULT_RESULTS = 8;
const SNIPPET_CHARS = 200;
const MAX_FILES = 60;
const MAX_LINES = 20000;

function textOf(value) {
	if (typeof value === 'string') return value;
	if (value === null || value === undefined) return '';
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

function snippetAround(text, keyword) {
	const value = text.replace(/\s+/g, ' ').trim();
	if (value.length <= SNIPPET_CHARS) return value;
	const at = value.toLowerCase().indexOf(keyword.toLowerCase());
	if (at < 0) return `${value.slice(0, SNIPPET_CHARS)}…`;
	const start = Math.max(0, at - Math.floor(SNIPPET_CHARS / 3));
	const end = Math.min(value.length, start + SNIPPET_CHARS);
	const head = start > 0 ? '…' : '';
	const tail = end < value.length ? '…' : '';
	return `${head}${value.slice(start, end)}${tail}`;
}

function roleLabel(role) {
	if (role === 'user') return '用户';
	if (role === 'assistant') return '助手';
	if (role === 'tool') return '工具';
	return String(role ?? '消息');
}

async function sessionFiles(app) {
	const root = sessionRoot(app);
	const adapter = app?.vault?.adapter;
	if (!adapter || typeof adapter.list !== 'function') return { root, files: [] };
	try {
		const listing = await adapter.list(root);
		const files = (listing?.files ?? [])
			.filter((file) => /\.jsonl$/i.test(file))
			// 文件名带时间戳，倒序即新的在前。
			.sort((a, b) => b.localeCompare(a));
		return { root, files: files.slice(0, MAX_FILES) };
	} catch {
		return { root, files: [] };
	}
}

export async function run(app, args) {
	const keyword = String(args?.keyword ?? '').trim();
	if (!keyword) throw new Error('search_session_history 需要 keyword');
	const lower = keyword.toLowerCase();
	const limit = Math.max(1, Math.min(MAX_RESULTS, Number(args?.limit) || DEFAULT_RESULTS));
	const adapter = app?.vault?.adapter;
	if (!adapter || typeof adapter.read !== 'function') {
		return { error: '当前环境没有可读的会话存档' };
	}
	const currentId = app?.plugins?.plugins?.['space-runtime']?.agent?.sessionId ?? '';
	const { root, files } = await sessionFiles(app);
	if (files.length === 0) return '没有找到会话存档（agent-sessions/*.jsonl）。';

	// 历史会话优先：当前会话的最近几轮模型已经知道，先查历史才不容易被自指命中占满额度。
	const ordered = files.slice().sort((a, b) => {
		const aCurrent = currentId ? a.includes(currentId) : false;
		const bCurrent = currentId ? b.includes(currentId) : false;
		if (aCurrent !== bCurrent) return aCurrent ? 1 : -1;
		return b.localeCompare(a);
	});

	const hits = [];
	let scannedLines = 0;
	for (const file of ordered) {
		if (hits.length >= limit || scannedLines >= MAX_LINES) break;
		let text = '';
		try {
			text = await adapter.read(file);
		} catch {
			continue;
		}
		const lines = text.split('\n');
		for (let i = 0; i < lines.length && hits.length < limit; i += 1) {
			scannedLines += 1;
			if (scannedLines > MAX_LINES) break;
			const line = lines[i];
			if (!line || !line.toLowerCase().includes(lower)) continue;
			let entry = null;
			try {
				entry = JSON.parse(line);
			} catch {
				continue;
			}
			if (entry?.type !== 'message' || !entry.message) continue;
			const content = textOf(entry.message.content);
			if (!content.toLowerCase().includes(lower)) continue;
			hits.push({
				path: file,
				line: i + 1,
				role: roleLabel(entry.message.role),
				snippet: snippetAround(content, keyword),
			});
		}
	}

	if (hits.length === 0) {
		return `在 ${files.length} 个会话存档中没有找到「${keyword}」。可以换一个更短的关键词，或直接用 readFile 查看 ${root} 下的 JSONL。`;
	}
	const rows = hits.map((hit, index) => {
		const tag = currentId && hit.path.includes(currentId) ? ' · 当前会话' : '';
		return `${index + 1}. [${hit.role}${tag}] ${hit.snippet}\n   ${hit.path}:${hit.line}`;
	});
	return [
		`找到 ${hits.length} 条（最多 ${limit} 条；扫描 ${files.length} 个会话文件）：`,
		...rows,
		'',
		'需要完整原文时，用 readFile 读取上述路径的对应行段。',
	].join('\n');
}
