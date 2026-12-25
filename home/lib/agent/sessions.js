// 会话持久化：一行一个事件的 JSONL，按顺序回放得到上下文。
// 事件类型：meta / message / title / snapshot / compaction / checkout / branch。
// snapshot 与 compaction 都会重置消息基线，避免增量与内核压缩后的列表对不上。
//
// 消息是 Git 式树上的节点：每条 message 带 id / parentId，会话维护 currentLeafId。
// 模型上下文只取 pathToRoot(leafId)，分支只是把 leafId 移到某个历史节点后继续追加。

import { localStamp, titleOf } from './text.js';
import { normalizeVaultPath, ensureFolder } from './vault-io.js';

const DEFAULT_TITLE = '新会话';
const ID_RE = /^[A-Za-z0-9._-]+$/;

function homeDir(app) {
	try {
		const plugin = app?.plugins?.plugins?.['space-runtime'];
		const dir = plugin?.loader?.homeDir?.();
		if (typeof dir === 'string' && dir.trim()) return dir.replace(/\/+$/, '');
	} catch {
		/* 插件接口不可用时退回默认目录 */
	}
	return 'home';
}

export function sessionRoot(app) {
	return `${homeDir(app)}/system/data/agent-sessions`;
}

export function newSessionId(date = new Date()) {
	const suffix = Math.random().toString(36).slice(2, 6);
	return `s-${localStamp(date)}-${suffix}`;
}

function now() {
	return new Date().toISOString();
}

function cloneMessage(message) {
	if (!message || typeof message !== 'object') return { role: 'user', content: String(message ?? '') };
	try {
		return JSON.parse(JSON.stringify(message));
	} catch {
		return { ...message };
	}
}

function cloneMessages(messages) {
	return (Array.isArray(messages) ? messages : []).map(cloneMessage);
}

const TITLE_SOURCES = new Set(['default', 'stub', 'model', 'user']);

function normalizeTitleSource(value) {
	const source = String(value ?? '').trim();
	return TITLE_SOURCES.has(source) ? source : 'stub';
}

/** 节点 id 只允许 JSONL 里安全的字符；旧会话没有 id 时由回放按行号补齐。 */
function safeNodeId(value) {
	const id = String(value ?? '').trim();
	return ID_RE.test(id) ? id : '';
}

function newNodeId() {
	return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function cloneNode(node) {
	return {
		id: String(node?.id ?? ''),
		parentId: String(node?.parentId ?? ''),
		message: cloneMessage(node?.message),
		at: String(node?.at ?? ''),
	};
}

function chainNodes(messages, prefix, at = '') {
	const nodes = new Map();
	let parentId = '';
	messages.forEach((message, index) => {
		const id = `${prefix}_${index}`;
		nodes.set(id, { id, parentId, message: cloneMessage(message), at });
		parentId = id;
	});
	return { nodes, leafId: parentId };
}

// 注入的记忆包与状态注释不是用户写的内容。快照落盘的是注入后的正文，增量事件是注入前的，
// 按原样比对会把同一条用户消息当成两条：一条归档、一条留在当前路径。
const INJECTED_MEMORY_RE = /<memory_pack\b[^>]*>[\s\S]*?<\/memory_pack>|<!--\s*memory-state:[^>]*-->/gi;

function messageKey(message) {
	try {
		if (message?.role === 'user' && typeof message.content === 'string') {
			const content = message.content.replace(INJECTED_MEMORY_RE, '').trim();
			if (content !== message.content) return JSON.stringify({ ...message, content });
		}
		return JSON.stringify(message);
	} catch {
		return String(message?.content ?? '');
	}
}

/**
 * 新基线带回了哪些旧消息：按内容做多重集计数。
 * 快照用新 id 重写整条历史（resetSessionMessages 每次换前缀），只看尾部重叠
 * 会把整段旧历史再归档一次，面板随快照次数线性膨胀；这里按内容抵消。
 */
function carriedMessages(head) {
	const counts = new Map();
	for (const node of head) {
		const key = messageKey(node.message);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
}

/**
 * 界面用回放：与 replaySessionEntries 不同，压缩 / 快照不会让此前的对话消失。
 * 每遇到一次基线重置，就把重置前的分支路径冻结成历史；新基线原样带回的尾部按消息内容去重。
 * 返回的条目多带 archived 标记，历史条目已不在当前节点树里，不能用于分支操作。
 */
export function displaySessionEntries(entries) {
	const archive = [];
	let nodes = new Map();
	let leafId = '';
	const list = Array.isArray(entries) ? entries : [];
	list.forEach((entry, index) => {
		if (!entry || typeof entry !== 'object') return;
		if (entry.type === 'message') {
			if (!entry.message) return;
			const id = safeNodeId(entry.id) || `m_l${index}`;
			let parentId = entry.parentId == null ? String(leafId ?? '') : String(entry.parentId);
			if (parentId && !nodes.has(parentId)) parentId = '';
			nodes.set(id, {
				id,
				parentId,
				message: cloneMessage(entry.message),
				at: String(entry.at ?? ''),
			});
			leafId = id;
			return;
		}
		if (entry.type === 'snapshot' || entry.type === 'compaction') {
			const baseline = nodesFromEntry(entry, index);
			if (!baseline) return;
			const oldPath = pathToRoot(nodes, leafId, { includeNodes: true });
			const newPath = pathToRoot(baseline.nodes, baseline.leafId, { includeNodes: true });
			const isCompaction =
				entry.type === 'compaction' &&
				String(newPath[0]?.message?.content ?? '').startsWith('[上下文摘要');
			const head = isCompaction ? newPath.slice(1) : newPath;
			const carried = carriedMessages(head);
			for (const node of oldPath) {
				const key = messageKey(node.message);
				const count = carried.get(key) ?? 0;
				if (count > 0) {
					// 新基线里已有同一条消息（快照常整段带回），不再归档。
					carried.set(key, count - 1);
					continue;
				}
				archive.push({
					id: node.id,
					parentId: node.parentId,
					message: node.message,
					at: node.at,
					archived: true,
				});
			}
			nodes = baseline.nodes;
			leafId = baseline.leafId;
			return;
		}
		if (entry.type === 'checkout' || entry.type === 'branch') {
			const target = String(entry.leafId ?? '');
			if (!target || nodes.has(target)) leafId = target;
		}
	});
	const current = pathToRoot(nodes, leafId, { includeNodes: true }).map((node) => ({
		id: node.id,
		parentId: node.parentId,
		message: node.message,
		at: node.at,
		archived: false,
	}));
	return archive.concat(current);
}

function nodesFromEntry(entry, index) {
	if (Array.isArray(entry?.nodes)) {
		const nodes = new Map();
		let last = '';
		entry.nodes.forEach((raw, i) => {
			if (!raw || !raw.message) return;
			const id = safeNodeId(raw.id) || `m_n${index}_${i}`;
			const parentId = safeNodeId(raw.parentId);
			nodes.set(id, {
				id,
				parentId: parentId && nodes.has(parentId) ? parentId : '',
				message: cloneMessage(raw.message),
				at: String(raw.at ?? entry.at ?? ''),
			});
			last = id;
		});
		const wanted = String(entry.leafId ?? '');
		return { nodes, leafId: nodes.has(wanted) ? wanted : last };
	}
	if (Array.isArray(entry?.messages)) {
		return chainNodes(entry.messages, `m_s${index}`, String(entry.at ?? ''));
	}
	return null;
}

function serializeNodes(session) {
	const nodes = session?.nodes instanceof Map ? session.nodes : new Map();
	return [...nodes.values()].map(cloneNode);
}

/** 从叶节点回溯到根；返回消息（默认）或节点。 */
export function pathToRoot(nodes, leafId, options = {}) {
	const out = [];
	const map = nodes instanceof Map ? nodes : new Map();
	const seen = new Set();
	let cursor = String(leafId ?? '');
	while (cursor && map.has(cursor) && !seen.has(cursor)) {
		seen.add(cursor);
		const node = map.get(cursor);
		out.push(options.includeNodes ? node : node.message);
		cursor = String(node.parentId ?? '');
	}
	return out.reverse();
}

/**
 * 纯函数回放：JSONL 事件 → 节点树 + 当前叶 + 当前分支的消息。
 * 旧会话没有 id/parentId 时按行号生成稳定 id，保证界面与运行时看到同一套分支节点。
 */
export function replaySessionEntries(entries) {
	const out = {
		title: DEFAULT_TITLE,
		titleSource: 'default',
		createdAt: '',
		updatedAt: '',
		cwd: '',
		summary: '',
		nodes: new Map(),
		leafId: '',
		messages: [],
		items: [],
	};
	const list = Array.isArray(entries) ? entries : [];
	list.forEach((entry, index) => {
		if (!entry || typeof entry !== 'object') return;
		if (entry.at) out.updatedAt = String(entry.at);
		if (entry.type === 'meta') {
			const title = typeof entry.title === 'string' && entry.title ? entry.title : DEFAULT_TITLE;
			out.title = title;
			out.titleSource = title === DEFAULT_TITLE ? 'default' : 'user';
			out.createdAt = typeof entry.createdAt === 'string' ? entry.createdAt : '';
			out.cwd = typeof entry.cwd === 'string' ? entry.cwd : '';
			return;
		}
		if (entry.type === 'title') {
			if (typeof entry.title === 'string' && entry.title) {
				out.title = entry.title;
				out.titleSource = normalizeTitleSource(entry.source);
			}
			return;
		}
		if (entry.type === 'message') {
			if (!entry.message) return;
			const id = safeNodeId(entry.id) || `m_l${index}`;
			let parentId = entry.parentId == null ? String(out.leafId ?? '') : String(entry.parentId);
			if (parentId && !out.nodes.has(parentId)) parentId = '';
			out.nodes.set(id, {
				id,
				parentId,
				message: cloneMessage(entry.message),
				at: String(entry.at ?? ''),
			});
			out.leafId = id;
			return;
		}
		if (entry.type === 'snapshot' || entry.type === 'compaction') {
			const baseline = nodesFromEntry(entry, index);
			if (baseline) {
				out.nodes = baseline.nodes;
				out.leafId = baseline.leafId;
			}
			if (entry.type === 'compaction') out.summary = String(entry.summary ?? '');
			return;
		}
		if (entry.type === 'checkout' || entry.type === 'branch') {
			const target = String(entry.leafId ?? '');
			if (!target || out.nodes.has(target)) out.leafId = target;
		}
	});
	const items = pathToRoot(out.nodes, out.leafId, { includeNodes: true });
	out.messages = items.map((node) => cloneMessage(node.message));
	out.items = items.map((node) => ({
		id: node.id,
		parentId: node.parentId,
		message: node.message,
		at: node.at,
	}));
	if (out.title === DEFAULT_TITLE) {
		const firstUser = out.messages.find((message) => message.role === 'user');
		if (firstUser) {
			// 快照里的首条提问带注入段；回放兜底标题也要只看用户原话。
			out.title = titleFromContent(firstUser.content);
			out.titleSource = 'stub';
		}
	}
	if (!out.createdAt) out.createdAt = out.updatedAt;
	return out;
}

function sameMessages(a, b) {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		if (!sameMessage(a[i], b[i])) return false;
	}
	return true;
}

function safeId(id) {
	const value = String(id ?? '').trim();
	if (!ID_RE.test(value)) throw new Error(`会话 id 不合法：${id}`);
	return value;
}

function sessionPath(app, id) {
	return `${sessionRoot(app)}/${safeId(id)}.jsonl`;
}

function lastSessionPath(app) {
	return `${homeDir(app)}/system/data/agent-last-session.json`;
}

/** 上次使用的会话；文件缺失、损坏或 id 非法时返回 null。 */
export async function readLastSession(app) {
	const adapter = app.vault.adapter;
	const path = lastSessionPath(app);
	try {
		if (!(await adapter.exists(path))) return null;
		const data = JSON.parse(await adapter.read(path));
		const id = String(data?.id ?? '').trim();
		if (!ID_RE.test(id)) return null;
		return {
			id,
			title: typeof data?.title === 'string' ? data.title : '',
			updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : '',
		};
	} catch {
		return null;
	}
}

/** 记录上次使用的会话；失败只影响启动恢复，不影响当前轮。 */
export async function writeLastSession(app, session) {
	if (!session?.id) return false;
	try {
		const path = lastSessionPath(app);
		await ensureFolder(app, path.slice(0, path.lastIndexOf('/')));
		await app.vault.adapter.write(
			path,
			`${JSON.stringify({
				id: session.id,
				title: session.title ?? '',
				updatedAt: session.updatedAt || now(),
			})}\n`,
		);
		return true;
	} catch {
		return false;
	}
}

/** 会话文件的 Vault 相对路径；压缩不会删掉旧事件，可用于回查原文。 */
export function sessionFilePath(app, id) {
	return sessionPath(app, id);
}

/** 读取原始会话事件（meta/message/title/snapshot/compaction）。 */
export async function readSessionEntries(app, id) {
	return (await readEntries(app, sessionPath(app, id))) ?? [];
}

function entryLine(entry) {
	return `${JSON.stringify(entry)}\n`;
}

async function readEntries(app, path) {
	const adapter = app.vault.adapter;
	if (!(await adapter.exists(path))) return null;
	const text = await adapter.read(path);
	const entries = [];
	for (const line of text.split('\n')) {
		const raw = line.trim();
		if (!raw) continue;
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === 'object') entries.push(parsed);
		} catch {
			/* 单行损坏时跳过 */
		}
	}
	return entries;
}

async function appendEntries(app, session, entries) {
	const path = sessionPath(app, session.id);
	const adapter = app.vault.adapter;
	if (!(await adapter.exists(path))) {
		const folder = path.slice(0, path.lastIndexOf('/'));
		await ensureFolder(app, folder);
		const meta = {
			type: 'meta',
			id: session.id,
			title: session.title || DEFAULT_TITLE,
			createdAt: session.createdAt || now(),
			cwd: session.cwd || '',
			at: now(),
		};
		await adapter.write(path, entryLine(meta) + entries.map(entryLine).join(''));
		return;
	}
	if (entries.length === 0) return;
	await adapter.append(path, entries.map(entryLine).join(''));
}

/** 创建并落盘一个空会话。 */
export async function startSession(app, options = {}) {
	const id = options.id ? safeId(options.id) : newSessionId();
	const createdAt = now();
	const title = typeof options.title === 'string' && options.title.trim() ? options.title.trim() : DEFAULT_TITLE;
	const session = {
		id,
		title,
		titleSource: title === DEFAULT_TITLE ? 'default' : 'user',
		createdAt,
		updatedAt: createdAt,
		cwd: typeof options.cwd === 'string' && options.cwd.trim() ? normalizeVaultPath(options.cwd) : '',
		messages: [],
		nodes: new Map(),
		leafId: '',
		summary: '',
		cursor: [],
		pending: new Set(),
		snapshotNeeded: false,
	};
	await appendEntries(app, session, []);
	return session;
}

/** 回放一个会话文件；不存在时返回 null。 */
export async function openSession(app, id) {
	const path = sessionPath(app, id);
	const entries = await readEntries(app, path);
	if (!entries) return null;
	const replayed = replaySessionEntries(entries);
	const session = {
		id: safeId(id),
		title: replayed.title,
		titleSource: replayed.titleSource,
		createdAt: replayed.createdAt || replayed.updatedAt,
		updatedAt: replayed.updatedAt,
		cwd: replayed.cwd,
		messages: replayed.messages,
		nodes: replayed.nodes,
		leafId: replayed.leafId,
		summary: replayed.summary,
		cursor: cloneMessages(replayed.messages),
		pending: new Set(),
		snapshotNeeded: false,
	};
	return session;
}

// 会话列表缓存：文件未变（mtime + size 相同）时不重复解析整份 JSONL。
// 会话列表打开频率低，但单个会话可能几百 KB，滚动重开时缓存能省掉线性成本。
const LIST_CACHE = new WeakMap();

function listCacheFor(app) {
	let cache = LIST_CACHE.get(app);
	if (!cache) {
		cache = new Map();
		LIST_CACHE.set(app, cache);
	}
	return cache;
}

/** 列出会话（按更新时间倒序）。 */
export async function listSessions(app, options = {}) {
	const limit = Math.max(1, Math.min(Number(options.limit) || 30, 200));
	const root = sessionRoot(app);
	let listing;
	try {
		listing = await app.vault.adapter.list(root);
	} catch {
		return [];
	}
	const files = (listing.files ?? []).filter((path) => path.endsWith('.jsonl'));
	const cache = listCacheFor(app);
	const live = new Set(files);
	for (const key of cache.keys()) {
		if (!live.has(key)) cache.delete(key);
	}
	const sessions = [];
	for (const path of files) {
		const id = path.slice(path.lastIndexOf('/') + 1, -'.jsonl'.length);
		let stamp = '';
		let mtime = 0;
		try {
			const stat = await app.vault.adapter.stat(path);
			if (stat) {
				mtime = Number(stat.mtime) || 0;
				stamp = `${stat.mtime ?? 0}:${stat.size ?? 0}`;
			}
		} catch {
			continue;
		}
		const cached = stamp ? cache.get(path) : null;
		if (cached && cached.stamp === stamp) {
			sessions.push({ ...cached.info });
			continue;
		}
		let entries;
		try {
			entries = await readEntries(app, path);
		} catch {
			continue;
		}
		if (!entries || entries.length === 0) continue;
		const info = {
			id,
			title: DEFAULT_TITLE,
			createdAt: '',
			updatedAt: '',
			messageCount: 0,
			preview: '',
			lastPreview: '',
		};
		for (const entry of entries) {
			if (entry.at) info.updatedAt = entry.at;
			if (entry.type === 'meta') {
				info.title = typeof entry.title === 'string' && entry.title ? entry.title : DEFAULT_TITLE;
				info.createdAt = typeof entry.createdAt === 'string' ? entry.createdAt : '';
			} else if (entry.type === 'title' && entry.title) {
				info.title = entry.title;
			} else if (entry.type === 'message' && entry.message) {
				info.messageCount += 1;
				if (entry.message.role === 'user') {
					info.lastPreview = titleOf(entry.message.content, 80);
					if (!info.preview) info.preview = info.lastPreview;
				}
			}
		}
		if (info.title === DEFAULT_TITLE && info.preview) info.title = info.preview;
		// 没有可用的条目时间时退回文件时间：今天改动过的会话仍落在「今天」。
		if (!info.updatedAt) info.updatedAt = info.createdAt || (mtime ? new Date(mtime).toISOString() : '');
		if (stamp) cache.set(path, { stamp, info });
		sessions.push(info);
	}
	sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
	return sessions.slice(0, limit);
}

function sameMessage(a, b) {
	if (!a || !b || a.role !== b.role) return false;
	if (String(a.content ?? '') !== String(b.content ?? '')) return false;
	if (String(a.tool_call_id ?? '') !== String(b.tool_call_id ?? '')) return false;
	return JSON.stringify(a.tool_calls ?? null) === JSON.stringify(b.tool_calls ?? null);
}

function isPrefix(previous, next) {
	if (previous.length > next.length) return false;
	for (let i = 0; i < previous.length; i += 1) {
		if (!sameMessage(previous[i], next[i])) return false;
	}
	return true;
}

/** 取标题前剥掉注入段：占位标题只该是用户写的话，不能把整段记忆包塞进去。 */
function titleFromContent(content) {
	return titleOf(String(content ?? '').replace(INJECTED_MEMORY_RE, ''));
}

function maybeTitle(session, message, entries) {
	const source = session.titleSource ?? 'default';
	// 占位标题只取「第一条用户消息」。之后再发消息（比如「继续」）不能把已有标题覆盖掉。
	if (source !== 'default' || message.role !== 'user') return;
	const title = titleFromContent(message.content);
	if (title === DEFAULT_TITLE || title === session.title) return;
	session.title = title;
	session.titleSource = 'stub';
	entries.push({ type: 'title', title, source: 'stub', at: now() });
}

/** 在会话当前叶下追加一条消息；返回新节点。 */
export function appendNode(session, message, options = {}) {
	if (!(session.nodes instanceof Map)) session.nodes = new Map();
	const id = safeNodeId(options.id) || newNodeId();
	const parentId = options.parentId !== undefined ? String(options.parentId ?? '') : String(session.leafId ?? '');
	const node = {
		id,
		parentId: parentId && session.nodes.has(parentId) ? parentId : '',
		message: cloneMessage(message),
		at: String(options.at ?? now()),
	};
	session.nodes.set(id, node);
	session.leafId = id;
	session.messages = [...(Array.isArray(session.messages) ? session.messages : []), node.message];
	if (!(session.pending instanceof Set)) session.pending = new Set();
	session.pending.add(id);
	return node;
}

/** 用一组消息重建线性基线（压缩 / 断点恢复 / 内核整体替换时使用）。 */
export function resetSessionMessages(session, messages) {
	const list = cloneMessages(messages);
	const prefix = `m_b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
	const base = chainNodes(list, prefix, now());
	session.nodes = base.nodes;
	session.leafId = base.leafId;
	session.messages = list;
	session.pending = new Set();
	session.snapshotNeeded = true;
	return session;
}

/**
 * 断点恢复：优先回到存档记录的分支节点，再把存档消息里尚未成为节点的尾部补上。
 * 找不到锚点（旧存档 / 节点已随压缩重建）时退回存档消息的线性基线。
 */
export function restoreSessionPath(session, options = {}) {
	const messages = cloneMessages(options.messages);
	const target = String(options.leafId ?? '');
	if (!(session.nodes instanceof Map)) session.nodes = new Map();
	if (!target || !session.nodes.has(target)) {
		if (messages.length > 0) resetSessionMessages(session, messages);
		return { restored: messages.length > 0 ? 'baseline' : 'none', leafId: session.leafId };
	}
	const path = pathToRoot(session.nodes, target);
	if (messages.length === 0) {
		session.leafId = target;
		session.messages = path;
		session.pending = new Set();
		session.snapshotNeeded = false;
		return { restored: 'leaf', leafId: target, overlap: path.length, extras: 0 };
	}
	let overlap = Math.min(path.length, messages.length);
	while (overlap > 0 && !sameMessages(path.slice(path.length - overlap), messages.slice(0, overlap))) {
		overlap -= 1;
	}
	if (overlap === 0) {
		resetSessionMessages(session, messages);
		return { restored: 'baseline', leafId: session.leafId };
	}
	session.leafId = target;
	session.messages = [...path];
	session.pending = new Set();
	session.snapshotNeeded = true;
	for (const message of messages.slice(overlap)) appendNode(session, message);
	return { restored: 'leaf', leafId: target, overlap, extras: messages.length - overlap };
}

/**
 * 把会话内存态同步到磁盘：
 * - 节点树有新增节点 → 只写 message 增量；
 * - 否则整体重建（压缩 / 断点恢复 / 内核替换）→ 写 nodes + leafId 的 snapshot。
 */
export async function persistDelta(app, session, nextMessages) {
	if (!session?.id) throw new Error('persistDelta 需要已创建的会话');
	const next = cloneMessages(nextMessages);
	if (!(session.nodes instanceof Map)) session.nodes = new Map();
	if (!(session.pending instanceof Set)) session.pending = new Set();
	const current = pathToRoot(session.nodes, session.leafId);
	if (!sameMessages(current, next)) {
		if (isPrefix(current, next)) {
			for (const message of next.slice(current.length)) appendNode(session, message);
		} else {
			resetSessionMessages(session, next);
		}
	}
	const entries = [];
	if (session.snapshotNeeded) {
		entries.push({
			type: 'snapshot',
			nodes: serializeNodes(session),
			leafId: session.leafId,
			at: now(),
		});
		maybeTitleForPath(session, next, entries);
	} else {
		for (const id of session.pending) {
			const node = session.nodes.get(id);
			if (!node) continue;
			entries.push({
				type: 'message',
				id: node.id,
				parentId: node.parentId,
				message: cloneMessage(node.message),
				at: node.at,
			});
			maybeTitle(session, node.message, entries);
		}
	}
	if (entries.length === 0) {
		session.messages = next;
		session.cursor = cloneMessages(next);
		return;
	}
	await appendEntries(app, session, entries);
	session.messages = next;
	session.cursor = cloneMessages(next);
	session.pending = new Set();
	session.snapshotNeeded = false;
	session.updatedAt = now();
}

function maybeTitleForPath(session, messages, entries) {
	const source = session.titleSource ?? 'default';
	if (source !== 'default' && source !== 'stub') return;
	const firstUser = messages.find((message) => message.role === 'user');
	if (!firstUser) return;
	const title = titleFromContent(firstUser.content);
	// 已有同名标题就不再写一条 title 事件；快照落盘的正文带注入段，不能拿它覆盖用户原话。
	if (title === DEFAULT_TITLE || title === session.title) return;
	session.title = title;
	session.titleSource = 'stub';
	entries.push({ type: 'title', title, source: 'stub', at: now() });
}

/** 写入压缩结果：节点基线重置为摘要 + 保留的尾部。 */
export async function appendCompaction(app, session, compaction) {
	if (!session?.id) throw new Error('appendCompaction 需要已创建的会话');
	const summary = String(compaction.summary ?? '');
	resetSessionMessages(session, compaction.messages);
	await appendEntries(app, session, [
		{
			type: 'compaction',
			nodes: serializeNodes(session),
			leafId: session.leafId,
			summary,
			at: now(),
		},
	]);
	session.pending = new Set();
	session.snapshotNeeded = false;
	session.summary = summary;
	session.updatedAt = now();
}

/** 把当前叶切到某个节点；后续消息从这里分叉。 */
export async function checkoutSession(app, session, leafId, options = {}) {
	if (!session?.id) throw new Error('checkoutSession 需要已创建的会话');
	if (!(session.nodes instanceof Map)) session.nodes = new Map();
	const target = String(leafId ?? '');
	if (target && !session.nodes.has(target)) throw new Error(`消息不存在：${leafId}`);
	if (session.pending?.size) await persistDelta(app, session, session.messages);
	session.leafId = target;
	session.messages = pathToRoot(session.nodes, target);
	session.pending = new Set();
	session.snapshotNeeded = false;
	const entry = { type: options.branch ? 'branch' : 'checkout', leafId: target, at: now() };
	if (options.fromId) entry.fromId = String(options.fromId);
	await appendEntries(app, session, [entry]);
	session.cursor = cloneMessages(session.messages);
	session.updatedAt = now();
	return { leafId: target, messageCount: session.messages.length };
}

/** 从某条消息开出新分支：把叶移回该节点，下一条消息成为新的兄弟节点。 */
export function createBranch(app, session, fromMessageId) {
	return checkoutSession(app, session, fromMessageId, { branch: true, fromId: fromMessageId });
}

/** 切到某个已有分支的叶节点。 */
export function switchBranch(app, session, leafId) {
	return checkoutSession(app, session, leafId, { branch: false });
}

/** 当前树的所有叶节点 + 正在编辑的中间节点，作为分支切换器数据。 */
export function branchHeads(session) {
	const nodes = session?.nodes instanceof Map ? session.nodes : new Map();
	if (nodes.size === 0) return [];
	const parents = new Set();
	for (const node of nodes.values()) {
		if (node.parentId) parents.add(String(node.parentId));
	}
	const leaves = [];
	for (const node of nodes.values()) {
		if (!parents.has(node.id)) leaves.push(node);
	}
	const active = String(session.leafId ?? '');
	if (active && nodes.has(active) && !leaves.some((node) => node.id === active)) {
		leaves.push(nodes.get(active));
	}
	const rows = leaves.map((node) => {
		const path = pathToRoot(nodes, node.id, { includeNodes: true });
		const lastUser = [...path].reverse().find((item) => item.message?.role === 'user');
		const lastText = [...path].reverse().find((item) => String(item.message?.content ?? '').trim());
		return {
			id: node.id,
			leafId: node.id,
			label: titleOf(lastUser?.message?.content || lastText?.message?.content || node.message?.content, 42),
			messageCount: path.filter((item) => item.message?.role !== 'tool' && item.message?.role !== 'system').length,
			total: path.length,
			at: node.at,
			current: node.id === active,
			pending: node.id === active && parents.has(node.id),
		};
	});
	rows.sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0) || String(b.at).localeCompare(String(a.at)));
	return rows;
}

function outlineLabel(nodes, node) {
	const path = pathToRoot(nodes, node.id, { includeNodes: true });
	const lastUser = [...path].reverse().find(
		(item) => item.message?.role === 'user' && String(item.message?.content ?? '').trim(),
	);
	const lastText = [...path].reverse().find((item) => String(item.message?.content ?? '').trim());
	return titleOf(lastUser?.message?.content || lastText?.message?.content || node.message?.content, 42);
}

function pathMessageCount(nodes, node) {
	return pathToRoot(nodes, node.id, { includeNodes: true }).filter(
		(item) => item.message?.role !== 'tool' && item.message?.role !== 'system',
	).length;
}

/**
 * 分支树：把单链压成一行，只保留分叉点与叶节点。
 * 返回按 DFS 顺序排列的行，`prefix` 已带缩进与 ├─ / └─ 连接符；
 * 有 `leafId` 的行可点击切换，分叉点（非当前）只作为结构显示。
 */
export function branchOutline(session) {
	const nodes = session?.nodes instanceof Map ? session.nodes : new Map();
	const active = String(session?.leafId ?? '');
	if (nodes.size === 0) return { rows: [], leaves: 0, currentLeafId: active };
	const children = new Map();
	const roots = [];
	for (const node of nodes.values()) {
		const parentId = node.parentId && nodes.has(String(node.parentId)) ? String(node.parentId) : '';
		if (!parentId) {
			roots.push(node);
			continue;
		}
		if (!children.has(parentId)) children.set(parentId, []);
		children.get(parentId).push(node);
	}
	for (const list of children.values()) list.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
	roots.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
	if (roots.length === 0) roots.push(...nodes.values());

	const rows = [];
	const pushRow = (node, kids, indent, connector, depth) => {
		const current = node.id === active;
		const leafId = kids.length === 0 || current ? node.id : '';
		rows.push({
			id: node.id,
			parentId: String(node.parentId ?? ''),
			kind: kids.length > 0 ? 'fork' : 'leaf',
			depth,
			prefix: `${indent}${connector}`,
			leafId,
			leaf: Boolean(leafId),
			current,
			pending: current && kids.length > 0,
			role: String(node.message?.role ?? ''),
			label: outlineLabel(nodes, node),
			messageCount: pathMessageCount(nodes, node),
			children: kids.length,
			at: String(node.at ?? ''),
		});
	};
	const visit = (node, indent, connector, depth) => {
		const kids = children.get(node.id) || [];
		if (kids.length === 0 || node.id === active) {
			pushRow(node, kids, indent, connector, depth);
			if (kids.length === 0) return;
			const childIndent = `${indent}${connector ? (connector.startsWith('└') ? '   ' : '│  ') : ''}`;
			kids.forEach((kid, index) => {
				visit(kid, childIndent, index === kids.length - 1 ? '└─ ' : '├─ ', depth + 1);
			});
			return;
		}
		if (kids.length === 1) {
			// 单链不逐条铺开，直接走到下一个分叉点或叶。
			visit(kids[0], indent, connector, depth);
			return;
		}
		pushRow(node, kids, indent, connector, depth);
		const childIndent = `${indent}${connector ? (connector.startsWith('└') ? '   ' : '│  ') : ''}`;
		kids.forEach((kid, index) => {
			visit(kid, childIndent, index === kids.length - 1 ? '└─ ' : '├─ ', depth + 1);
		});
	};
	for (const root of roots) visit(root, '', '', 0);
	return {
		rows,
		leaves: rows.filter((row) => row.leaf).length,
		currentLeafId: active,
	};
}

/** 改名并落盘。source: user（手动）/ model（模型根据上下文命名）。 */
export async function renameSession(app, session, title, options = {}) {
	const next = String(title ?? '').trim();
	if (!next) throw new Error('标题不能为空');
	const source = options.source === 'model' ? 'model' : 'user';
	session.title = next;
	session.titleSource = source;
	await appendEntries(app, session, [{ type: 'title', title: next, source, at: now() }]);
	session.updatedAt = now();
	return next;
}
