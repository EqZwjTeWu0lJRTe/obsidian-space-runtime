// home/lib/memo.js — 「重点事件」memo 共享逻辑
// 供 memo-composer / memo-feed / memo-stats 等 widget 静态 import：
//   import { appendMemo } from 'lib/memo.js';
// 机制复刻 附件/日记表单/inline.js：季节路径 + `**📝 重点事件**` marker + 缺文件补结构。

export const MARKER = '**📝 重点事件**';

const SEASONS = [
	[3, 5, '春季'],
	[6, 8, '夏季'],
	[9, 11, '秋季'],
	[12, 2, '冬季'],
];

export function pad2(n) {
	return String(n).padStart(2, '0');
}

export function seasonOf(month) {
	for (const [a, b, name] of SEASONS) {
		if (a <= b ? month >= a && month <= b : month >= a || month <= b) return name;
	}
	return '冬季';
}

export function dayStr(d) {
	const date = d instanceof Date ? d : new Date(d);
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 今日（或指定日）日记的相对路径 */
export function diaryPathFor(d) {
	const date = d instanceof Date ? d : new Date();
	return `日记/${date.getFullYear()}年/${seasonOf(date.getMonth() + 1)}/${dayStr(date)}.md`;
}

export function isDiaryName(name) {
	return /^\d{4}-\d{2}-\d{2}$/.test(name);
}

// ---------- 读写 ----------

export async function readText(api, path) {
	const f = api.app.vault.getAbstractFileByPath(path);
	if (f) return api.app.vault.cachedRead(f);
	try {
		return await api.app.vault.adapter.read(path);
	} catch (e) {
		return '';
	}
}

async function ensureFolder(api, folder) {
	const parts = folder.split('/').filter(Boolean);
	let cur = '';
	for (const p of parts) {
		cur = cur ? `${cur}/${p}` : p;
		if (!api.app.vault.getAbstractFileByPath(cur)) {
			try {
				await api.app.vault.createFolder(cur);
			} catch (e) {
				/* 已存在 */
			}
		}
	}
}

export async function writeText(api, path, text) {
	const idx = path.lastIndexOf('/');
	if (idx > 0) await ensureFolder(api, path.slice(0, idx));
	const vault = api.app.vault;
	const existing = vault.getAbstractFileByPath(path);
	try {
		if (existing) await vault.modify(existing, text);
		else await vault.create(path, text);
	} catch (e) {
		await vault.adapter.write(path, text); // 兜底
	}
}

// ---------- 「重点事件」段落 ----------

/** 把一条 entry 插到 marker 下方；无 marker 则补结构再追加 */
export function insertEntry(content, entry) {
	const idx = content.indexOf(MARKER);
	if (idx === -1) {
		const empty = content.trim() === '';
		const head = empty ? '---\ntags:\n---\n\n' : '';
		const tail = content.trimEnd() + (empty ? '' : '\n\n') + MARKER + '\n\n' + entry + '\n';
		return head + tail;
	}
	const lineEnd = content.indexOf('\n', idx);
	const pos = lineEnd === -1 ? content.length : lineEnd + 1;
	return content.slice(0, pos) + entry + '\n\n' + content.slice(pos);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 新建日记文件：先建「空文件」，让 Templater 的「文件夹模板」自动套上（日记 → 模板/日记模板）。
 * Templater 只在「新建后正文（去 frontmatter）为空」时触发，且内部固定 sleep 300ms 后才写入，
 * 所以这里轮询等它落盘（正文非空即视为已套上）；Templater 未启用时超时后退化为空文件。
 */
async function createWithTemplate(api, path) {
	const vault = api.app.vault;
	const idx = path.lastIndexOf('/');
	if (idx > 0) await ensureFolder(api, path.slice(0, idx));
	const file = await vault.create(path, '');
	for (let i = 0; i < 8; i++) {
		await sleep(200);
		try {
			if ((await vault.read(file)).trim() !== '') break;
		} catch (e) {
			/* 读取失败则继续等 */
		}
	}
	return file;
}

/** 追加一条 memo（默认今天），返回写入路径 */
export async function appendMemo(api, entry, date) {
	const path = diaryPathFor(date);
	let content = '';
	if (!api.app.vault.getAbstractFileByPath(path)) {
		// 今日日记尚未创建：交给 Templater 套上文件夹模板，再读回插入
		const file = await createWithTemplate(api, path);
		try {
			content = await api.app.vault.read(file);
		} catch (e) {
			content = '';
		}
	} else {
		content = await readText(api, path);
	}
	await writeText(api, path, insertEntry(content, entry));
	return path;
}

function toEntry(block) {
	const raw = block.join('\n');
	const first = block[0];

	// 任务行（- [ ] / - [x] …）不算 memo
	if (/^-\s+\[[ xX]\]/.test(first)) return null;

	// `**键**：值` 字段（结构式条目）
	const fields = {};
	const fre = /\*\*([^*\n]+)\*\*[：:]\s*([^\n]*)/g;
	let fm;
	while ((fm = fre.exec(raw)) !== null) {
		const k = fm[1].trim();
		if (!(k in fields)) fields[k] = fm[2].trim();
	}

	// 时间：**时间**：[22:28] / - [10:15:55] / - **09:30**
	const TM = '([0-9]{1,2}[:.][0-9]{2}(?::[0-9]{2})?)';
	let time = '';
	let tm = String(fields['时间'] || '').match(new RegExp(TM));
	if (!tm) tm = first.match(new RegExp(`^-\\s*\\[${TM}\\]`));
	if (!tm) tm = first.match(new RegExp(`^\\*\\*${TM}\\*\\*`));
	if (!tm) tm = first.match(new RegExp(`^\\*\\*时间\\*\\*[：:]\\s*\\[?${TM}\\]?`));
	if (tm) time = tm[1].replace(/\./, ':');

	// 正文
	let text = fields['事件'] || '';
	if (!text) {
		text = first.replace(/^-\s+/, '');
		text = text
			.replace(/^\*\*时间\*\*[：:]\s*\[?[0-9]{1,2}[:.][0-9]{2}(?::[0-9]{2})?\]?\s*/, '')
			.replace(/^\[[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?\]\s*/, '')
			.replace(/^\*\*[0-9]{1,2}:[0-9]{2}\*\*\s*/, '');
	}

	const tags = [];
	const re = /#([^\s#，。！？、；：]+)/g;
	let m;
	while ((m = re.exec(raw)) !== null) {
		if (!tags.includes(m[1])) tags.push(m[1]);
	}
	const clean = text.replace(/#[^\s#]+/g, '').replace(/[ \t]+/g, ' ').trim();

	// 保留换行与标签的正文（供 markdown 渲染）：首行去时间前缀，续行去最多两格缩进
	const rest = block.slice(1).map((l) => l.replace(/^ {1,2}/, ''));
	const body = [text, ...rest].join('\n').trim();

	return {
		raw,
		time,
		body,
		text: clean || text,
		tags,
		place: fields['地点'] || '',
		kind: fields['类型'] || '',
	};
}

/** 解析某篇日记的「重点事件」条目（按文件中出现顺序） */
export function parseEntries(content) {
	const idx = content.indexOf(MARKER);
	if (idx === -1) return [];
	const lineEnd = content.indexOf('\n', idx);
	let body = lineEnd === -1 ? '' : content.slice(lineEnd + 1);
	const stop = body.search(/^(\*\*|#{1,6}\s)/m);
	if (stop !== -1) body = body.slice(0, stop);

	const blocks = [];
	let cur = null;
	for (const line of body.split('\n')) {
		if (/^-\s/.test(line)) {
			cur = [line];
			blocks.push(cur);
		} else if (cur && /^\s/.test(line)) {
			cur.push(line);
		}
	}
	return blocks.map(toEntry).filter((e) => e && (e.text || e.tags.length));
}

/** 最近 N 篇日记文件（按文件名倒序） */
export function recentDiaryFiles(api, limit = 40) {
	return api.app.vault
		.getMarkdownFiles()
		.filter((f) => f.path.startsWith('日记/') && isDiaryName(f.basename))
		.sort((a, b) => (a.basename < b.basename ? 1 : -1))
		.slice(0, limit);
}

/** 跨最近日记聚合成 memo 时间线（新→旧） */
export async function loadRecentMemos(api, limit = 30) {
	const files = recentDiaryFiles(api, 40);
	const out = [];
	for (const f of files) {
		let content = '';
		try {
			content = await api.app.vault.cachedRead(f);
		} catch (e) {
			continue;
		}
		// 日记表单把新条目插在 marker 正下方 → 文件里已是「新在前」
		const entries = parseEntries(content);
		for (const e of entries) {
			out.push(Object.assign({ file: f, date: f.basename }, e));
			if (out.length >= limit) return out;
		}
	}
	return out;
}

// ---------- 时间 / 工具 ----------

export function nowHM() {
	const d = new Date();
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatRelative(ts) {
	const diff = Date.now() - ts;
	const min = 60000;
	const hour = 3600000;
	const day = 86400000;
	if (diff < min) return '刚刚';
	if (diff < hour) return `${Math.floor(diff / min)} 分钟前`;
	if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
	if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
	const d = new Date(ts);
	return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function countNotes(api) {
	return api.app.vault.getMarkdownFiles().length;
}

export function filesUnder(api, folder) {
	const p = folder.endsWith('/') ? folder : `${folder}/`;
	return api.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(p));
}

export function subfoldersOf(api, folder) {
	const p = folder.replace(/\/+$/, '');
	const out = [];
	for (const f of api.app.vault.getAllLoadedFiles()) {
		if (f.children !== undefined && f.parent && f.parent.path === p) out.push(f.name);
	}
	return out;
}

// ---------- 跨 widget 广播（api.bus：同空间内传递，不持久化、不回放） ----------

export const MEMO_EVENT = 'memo:changed';

export function notifyChanged(api) {
	api.bus.emit(MEMO_EVENT);
}

/** 注册监听（随 widget 卸载自动移除） */
export function onChanged(api, cb) {
	api.bus.on(MEMO_EVENT, () => cb());
}
