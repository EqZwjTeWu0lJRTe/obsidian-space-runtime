// 认知锚点：指针文件 + 当前版本正文。
// 主上下文只注入 active_anchor.json 指向的那一份文档，避免把整条演化链塞进提示词。

import { cap } from '../agent/text.js';
import { anchorPath, memoryRoot, readJsonFile, readTextIfExists, writeJsonFile } from './paths.js';

const DEFAULT_LEVEL = 'L1_cognition';
const MIN_ANCHOR_CHARS = 200;

export const SEED_DOC = `# 认知节点 L1 · 初始基线

## 用户画像

- 使用中文交流，在 Obsidian 中维护笔记、任务与项目。
- 偏好冷静、克制、去营销腔的表达；引用需要标明来源。
- 重视系统化、可维护的工具链，愿意为长期结构投入一次性的建设成本。

## 协作方式

- 先核对事实与文件现状，再给结论；记忆与实际文件冲突时以文件为准。
- 修改前先读，局部改动优先，不擅自扩大范围。
- 不确定时直说，不用猜测填补空白。

## Agent 自我修养

- 记录事实，不臆造记忆；只有重大变化才升级认知。
- 输出简洁，避免重复、空话与表演式热情。

## 待验证

- 以上只是初始基线，由后续事实轨迹持续修正。
`;

let cache = { path: '', mtime: -1, text: '', at: 0 };

export function defaultAnchor(app) {
	return {
		path: `${memoryRoot(app)}/${DEFAULT_LEVEL}/core.md`,
		level: DEFAULT_LEVEL,
		version: 1,
		updatedAt: '',
	};
}

export async function ensureAnchor(app) {
	const current = await readJsonFile(app, anchorPath(app), null);
	const anchor = normalizeAnchor(app, current);
	const valid = Boolean(current?.path) && current.path === anchor.path;
	if (!valid) await writeJsonFile(app, anchorPath(app), anchor);
	const doc = await readTextIfExists(app, anchor.path);
	if (doc === null) await writeAnchorDoc(app, anchor.path, SEED_DOC);
	return anchor;
}

export function normalizeAnchor(app, raw) {
	const fallback = defaultAnchor(app);
	if (!raw || typeof raw !== 'object') return fallback;
	const path = String(raw.path ?? '').trim();
	if (!path || !path.startsWith(`${memoryRoot(app)}/`)) return fallback;
	return {
		path,
		level: String(raw.level ?? levelOf(path, DEFAULT_LEVEL)),
		version: Math.max(1, Number(raw.version) || 1),
		updatedAt: String(raw.updatedAt ?? ''),
	};
}

export function levelOf(path, fallback = 'L2_meta') {
	const match = /\/(L[123]_[a-z]+)\//i.exec(String(path ?? ''));
	return match ? match[1] : fallback;
}

export async function writeAnchorDoc(app, path, text) {
	const folder = path.slice(0, path.lastIndexOf('/'));
	if (folder) {
		const adapter = app.vault.adapter;
		const segments = folder.split('/');
		let current = '';
		for (const part of segments) {
			current = current ? `${current}/${part}` : part;
			if (!(await adapter.exists(current))) {
				try {
					await adapter.mkdir(current);
				} catch {
					/* 已存在 */
				}
			}
		}
	}
	const existing = app.vault.getAbstractFileByPath(path);
	if (existing) await app.vault.modify(existing, text);
	else await app.vault.create(path, text);
	cache = { path: '', mtime: -1, text: '', at: 0 };
	return { path, chars: text.length };
}

export async function updateAnchor(app, next) {
	const value = {
		path: next.path,
		level: next.level,
		version: Math.max(1, Number(next.version) || 1),
		updatedAt: new Date().toISOString(),
	};
	await writeJsonFile(app, anchorPath(app), value);
	cache = { path: '', mtime: -1, text: '', at: 0 };
	return value;
}

export async function readAnchorDoc(app, maxChars = 8000) {
	const anchor = await ensureAnchor(app);
	const adapter = app.vault.adapter;
	let mtime = -1;
	try {
		const stat = await adapter.stat(anchor.path);
		mtime = Number(stat?.mtime ?? 0);
	} catch {
		/* 读不到就直读 */
	}
	const now = Date.now();
	if (cache.path === anchor.path && cache.mtime === mtime && cache.text && now - cache.at < 30000) {
		return { anchor, text: cap(cache.text, maxChars) };
	}
	const raw = await readTextIfExists(app, anchor.path);
	const text = raw ?? '';
	cache = { path: anchor.path, mtime, text, at: now };
	return { anchor, text: cap(text, maxChars) };
}

// 认知文档里维护系统本身用的章节，不必每轮进上下文；需要时按路径读原文。
const SYSTEM_ONLY_SECTIONS = new Set(['未决问题', '待验证']);

/** 去掉「未决问题 / 待验证」这类只服务记忆维护的小节，保留行为相关的画像与协作方式。 */
export function behavioralAnchorText(text) {
	const lines = String(text ?? '').split(/\r?\n/);
	const out = [];
	let skip = false;
	for (const line of lines) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading) skip = SYSTEM_ONLY_SECTIONS.has(heading[1].trim());
		if (!skip) out.push(line);
	}
	return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function buildAnchorBlock(anchor, text) {
	const body = behavioralAnchorText(text);
	if (!body || body.length < MIN_ANCHOR_CHARS) return '';
	return [
		`<memory_anchor level="${anchor.level}" version="${anchor.version}" path="${anchor.path}">`,
		'以下是根据事实轨迹演化的长期认知模型。把它当作理解用户的背景，不要逐条复述；',
		'与当轮明确指令冲突时，以当轮指令为准。',
		'',
		body,
		'</memory_anchor>',
	].join('\n');
}

/** 把锚点注入请求的系统消息；同一轮里靠标记去重。 */
export async function injectAnchor(api, request, maxChars) {
	const { anchor, text } = await readAnchorDoc(api.app, maxChars);
	const block = buildAnchorBlock(anchor, text);
	if (!block) return;
	const messages = request.messages;
	if (!Array.isArray(messages) || messages.length === 0) return;
	const first = messages[0];
	if (first?.role === 'system' && typeof first.content === 'string') {
		if (first.content.includes('<memory_anchor')) return;
		first.content = `${first.content}\n\n${block}`;
		return;
	}
	if (messages.some((message) => message?.role === 'system' && String(message.content).includes('<memory_anchor'))) return;
	messages.unshift({ role: 'system', content: block });
}
