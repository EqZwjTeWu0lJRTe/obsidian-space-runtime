// 工具手术日志：改 home/lib 代码或生成工具之前先快照，异常中止时按日志回滚。
// 与 control-plane 的通用写前快照分工：这里只盯「工具代码 / 生成工具清单」，
// 每个任务对同一路径只记一次修改前版本；回滚只恢复这些路径，不碰普通笔记。
//
// 日志写在 home/system/data/agent-surgery/<task_id>.json，备份放在同目录的子目录；
// 两者都在受保护目录里，模型不能读写。插件崩溃 / 重载导致 runTurn 来不及回滚时，
// 灵动岛下次挂载会按这份持久化日志补做导入校验并回滚坏文件。

import { baseName, ensureFolder, isProtectedPath, normalizeVaultPath, parentPath } from './vault-io.js';
import { homeDir } from '../memory/paths.js';
import { parseShellCommand } from './vault-shell.js';
import { resetGeneratedToolCache, unregisterGeneratedTool } from './generated-tools.js';

export const SURGERY_ROOT = 'home/system/data/agent-surgery';
const MAX_CHARS = 2_000_000;
const ID_RE = /^[A-Za-z0-9._-]+$/;
const PATH_TOOLS = new Set(['writeFile', 'editFile', 'appendToNote', 'trashFile', 'move']);
const LIB_RE = /^home\/lib\/.+\.js$/i;
const REGISTRY_PATH = 'home/system/data/agent-tools.json';

function safeId(value) {
	const id = String(value ?? '').trim();
	return ID_RE.test(id) ? id : '';
}

function dataOf(args) {
	return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
}

function stampOf(now) {
	const pad = (value) => String(value).padStart(2, '0');
	return `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${String(now.getMilliseconds()).padStart(3, '0')}`;
}

function safeName(path) {
	return String(path ?? '')
		.replace(/\//g, '__')
		.replace(/[\\:*?"<>|]/g, '_')
		.slice(0, 120) || 'file';
}

function journalPath(app, taskId) {
	return `${SURGERY_ROOT}/${safeId(taskId)}.json`;
}

function backupDir(app, taskId) {
	return `${SURGERY_ROOT}/${safeId(taskId)}`;
}

let chain = Promise.resolve();
function serial(fn) {
	const next = chain.catch(() => undefined).then(fn);
	chain = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

/** 工具代码路径：home/lib 下的 .js；包含手写模块与生成工具。 */
export function isToolCodePath(path) {
	let value = '';
	try {
		value = normalizeVaultPath(path);
	} catch {
		return false;
	}
	return LIB_RE.test(value);
}

function isSurgeryTarget(path) {
	if (!path) return false;
	try {
		if (isProtectedPath(path)) return false;
	} catch {
		return false;
	}
	return isToolCodePath(path) || path === REGISTRY_PATH;
}

function addTarget(list, path, reason) {
	let value = '';
	try {
		value = normalizeVaultPath(path);
	} catch {
		return;
	}
	if (!value || !isSurgeryTarget(value)) return;
	if (list.some((item) => item.path === value)) return;
	list.push({ path: value, reason });
}

/**
 * 从一次工具调用里找出需要手术快照的路径。
 * 只覆盖真正会改 home/lib 的工具；普通笔记仍交给 control-plane。
 */
export function targetsForCall(tool, args, { app = null } = {}) {
	const name = String(tool ?? '');
	const data = dataOf(args);
	const targets = [];

	if (name === 'run_vault_shell') {
		try {
			const parsed = parseShellCommand(String(data.command ?? ''));
			if (parsed.verb !== 'move') return targets;
			addTarget(targets, parsed.source, '移动源文件');
			let destination = parsed.target;
			try {
				const existing = app?.vault?.getAbstractFileByPath?.(parsed.target);
				if (parsed.asFolder || (existing && 'children' in existing)) {
					destination = `${parsed.target}/${baseName(parsed.source)}`;
				}
			} catch {
				/* 目标按原样记录 */
			}
			addTarget(targets, destination, '移动目标');
		} catch {
			/* 解析失败时没有可靠目标 */
		}
		return targets;
	}

	if (!PATH_TOOLS.has(name)) return targets;
	let path = '';
	try {
		path = normalizeVaultPath(data.path);
	} catch {
		return targets;
	}
	const reasons = {
		writeFile: '写入工具代码',
		editFile: '编辑工具代码',
		appendToNote: '追加工具代码',
		trashFile: '删除工具代码',
		move: '移动源文件',
	};
	addTarget(targets, path, reasons[name] || '修改工具代码');
	if (name === 'move') {
		let destination = '';
		try {
			destination = normalizeVaultPath(data.to);
		} catch {
			destination = '';
		}
		try {
			const existing = destination ? app?.vault?.getAbstractFileByPath?.(destination) : null;
			if (destination && existing && 'children' in existing) {
				destination = normalizeVaultPath(`${destination}/${baseName(path)}`);
			}
		} catch {
			/* 目标按原样记录 */
		}
		addTarget(targets, destination, '移动目标');
	}
	return targets;
}

function normalizeJournal(data, taskId, path) {
	if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
	return {
		...data,
		taskId,
		path,
		status: ['open', 'pending-verify', 'closed', 'rolled-back'].includes(data.status)
			? data.status
			: 'open',
		entries: Array.isArray(data.entries)
			? data.entries.filter((entry) => entry && typeof entry.path === 'string')
			: [],
		tools: Array.isArray(data.tools) ? data.tools.map(String).filter(Boolean) : [],
		errors: Array.isArray(data.errors) ? data.errors : [],
	};
}

export async function readSurgery(app, taskId) {
	const id = safeId(taskId);
	const adapter = app?.vault?.adapter;
	if (!adapter || !id) return null;
	const path = journalPath(app, id);
	try {
		if (!(await adapter.exists(path))) return null;
		return normalizeJournal(JSON.parse(await adapter.read(path)), id, path);
	} catch {
		return null;
	}
}

async function persist(app, journal) {
	await ensureFolder(app, SURGERY_ROOT);
	journal.updatedAt = new Date().toISOString();
	await app.vault.adapter.write(journalPath(app, journal.taskId), `${JSON.stringify(journal, null, '\t')}\n`);
	return journal;
}

async function readTarget(app, path) {
	const adapter = app?.vault?.adapter;
	if (!adapter) return { exists: false };
	try {
		if (!(await adapter.exists(path))) return { exists: false };
		const stat = await adapter.stat(path);
		if (stat?.type === 'folder') return { exists: true, folder: true };
		if (Number(stat?.size) > MAX_CHARS) {
			return { exists: true, skipped: `文件超过 ${MAX_CHARS} 字符，未备份` };
		}
		return { exists: true, text: await adapter.read(path) };
	} catch (err) {
		return { exists: true, skipped: `读取失败：${String(err?.message ?? err).slice(0, 160)}` };
	}
}

function snapshotOf(entry) {
	if (!entry) return null;
	return {
		path: entry.backup || '',
		source: entry.path,
		chars: Number(entry.chars) || 0,
		reason: entry.reason || '工具代码快照（异常时自动回滚）',
		at: entry.at,
		surgery: true,
		existed: entry.existed === true,
	};
}

async function recordTargets(app, run, taskId, targets, { tool = '', reason = '' } = {}) {
	const now = new Date().toISOString();
	let journal =
		run?.surgery && run.surgery.taskId === taskId ? run.surgery : await readSurgery(app, taskId);
	if (!journal) {
		journal = {
			taskId,
			sessionId: String(run?.sessionId ?? ''),
			status: 'open',
			startedAt: now,
			updatedAt: now,
			attempt: 1,
			entries: [],
			tools: [],
			errors: [],
		};
	} else if (journal.status === 'closed' || journal.status === 'rolled-back') {
		// 同一任务恢复后再次动代码：上一轮日志已结束，开一份新日志；只保留尝试次数。
		journal = {
			...journal,
			status: 'open',
			startedAt: now,
			attempt: (Number(journal.attempt) || 1) + 1,
			entries: [],
			tools: [],
			errors: [],
			restored: [],
			removed: [],
			rolledBackAt: undefined,
			closedAt: undefined,
		};
	}

	const added = [];
	for (const target of targets) {
		if (journal.entries.some((entry) => entry.path === target.path)) continue;
		const read = await readTarget(app, target.path);
		if (read.folder) continue;
		let backup = '';
		if (read.exists && typeof read.text === 'string') {
			const dir = backupDir(app, taskId);
			await ensureFolder(app, dir);
			backup = `${dir}/${stampOf(new Date())}-${safeName(target.path)}`;
			await app.vault.adapter.write(backup, read.text);
		}
		const entry = {
			path: target.path,
			existed: read.exists === true,
			backup,
			chars: typeof read.text === 'string' ? read.text.length : 0,
			skipped: read.skipped ?? '',
			reason: target.reason || reason || '',
			tool,
			at: now,
		};
		journal.entries.push(entry);
		added.push(entry);
	}

	if (added.length > 0) await persist(app, journal);
	if (run) run.surgery = journal;
	const first =
		journal.entries.find((entry) => targets.some((target) => target.path === entry.path)) ||
		added[0] ||
		null;
	return {
		targets: targets.map((target) => target.path),
		journal,
		entries: added,
		snapshot: snapshotOf(first),
	};
}

/**
 * 写工具代码前调用。返回 null 表示本次调用不涉及工具代码；
 * 返回里的 targets 用于登记插件 recentWrites，避免文件监听在任务中途重挂界面。
 */
export async function beginToolSurgery(app, run, { tool, args } = {}) {
	const targets = targetsForCall(tool, args, { app });
	if (targets.length === 0) return null;
	const taskId = safeId(run?.taskId);
	if (!taskId) {
		return { targets: targets.map((target) => target.path), journal: null, entries: [], snapshot: null };
	}
	return serial(() =>
		recordTargets(app, run, taskId, targets, { tool: String(tool ?? ''), reason: '' }),
	);
}

/** create_agent_tool 在安装 / 覆盖 / 删除前后调用：同时快照生成工具文件与清单。 */
export async function beginGeneratedToolSurgery(app, run, { toolName, action = 'create' } = {}) {
	const name = String(toolName ?? '').trim();
	if (!name) return null;
	const removing = action === 'remove';
	const targets = [
		{
			path: `${homeDir(app)}/lib/agent-tools/${name}.js`,
			reason: removing ? '删除生成工具文件' : '创建或覆盖生成工具文件',
		},
		{
			path: `${homeDir(app)}/system/data/agent-tools.json`,
			reason: '生成工具清单',
		},
	].filter((target) => isSurgeryTarget(target.path));
	if (targets.length === 0) return null;
	const taskId = safeId(run?.taskId);
	if (!taskId) {
		return { targets: targets.map((target) => target.path), journal: null, entries: [], snapshot: null };
	}
	const result = await serial(() =>
		recordTargets(app, run, taskId, targets, {
			tool: 'create_agent_tool',
			reason: removing ? '删除生成工具' : '创建或覆盖生成工具',
		}),
	);
	if (result?.journal) {
		if (!result.journal.tools.includes(name)) result.journal.tools.push(name);
		await persist(app, result.journal);
		if (run) run.surgery = result.journal;
	}
	return result;
}

/** 成功收尾：日志先转「待校验」，由灵动岛导入检查后 close 或 rollback。 */
export async function markSurgeryPending(app, run) {
	const taskId = safeId(run?.taskId);
	if (!taskId) return null;
	return serial(async () => {
		const journal =
			run?.surgery && run.surgery.taskId === taskId ? run.surgery : await readSurgery(app, taskId);
		if (!journal || journal.entries.length === 0) return null;
		if (journal.status === 'closed' || journal.status === 'rolled-back') return journal;
		journal.status = 'pending-verify';
		return persist(app, journal);
	});
}

export async function closeSurgery(app, taskId) {
	const id = safeId(taskId);
	if (!id) return false;
	return serial(async () => {
		const journal = await readSurgery(app, id);
		if (!journal) return false;
		if (journal.status === 'closed') return true;
		// 已回滚的日志保持原状态，不能被「校验通过」改回 closed。
		if (journal.status === 'rolled-back') return false;
		journal.status = 'closed';
		journal.closedAt = new Date().toISOString();
		await persist(app, journal);
		return true;
	});
}

export function surgerySummary(journal) {
	if (!journal) return null;
	return {
		taskId: journal.taskId,
		sessionId: journal.sessionId ?? '',
		status: journal.status,
		files: (journal.entries ?? []).map((entry) => entry.path),
		tools: [...(journal.tools ?? [])],
		restored: [...(journal.restored ?? [])],
		removed: [...(journal.removed ?? [])],
		errors: [...(journal.errors ?? [])],
		startedAt: journal.startedAt ?? '',
		updatedAt: journal.updatedAt ?? '',
	};
}

/**
 * 按日志回滚：已有文件恢复备份，新建文件删除，生成的工具注销运行时注册。
 * 返回摘要；没有日志或日志已回滚时返回 null / 原摘要。
 */
export async function rollbackSurgery(app, taskId) {
	const id = safeId(taskId);
	if (!id) return null;
	return serial(async () => {
		const journal = await readSurgery(app, id);
		if (!journal || journal.entries.length === 0) return null;
		if (journal.status === 'rolled-back') return surgerySummary(journal);
		const adapter = app?.vault?.adapter;
		if (!adapter) return null;
		const restored = [];
		const removed = [];
		const errors = [];
		// 逆序恢复：同一次任务里若先改名再写，后写的先还原。
		for (const entry of [...journal.entries].reverse()) {
			const path = entry.path;
			try {
				if (entry.existed) {
					if (!entry.backup) {
						errors.push(`${path}: 没有可用备份${entry.skipped ? `（${entry.skipped}）` : ''}`);
						continue;
					}
					if (!(await adapter.exists(entry.backup))) {
						errors.push(`${path}: 备份缺失 ${entry.backup}`);
						continue;
					}
					const text = await adapter.read(entry.backup);
					const folder = parentPath(path);
					if (folder) await ensureFolder(app, folder);
					await adapter.write(path, text);
					restored.push(path);
				} else if (await adapter.exists(path)) {
					await adapter.remove(path);
					removed.push(path);
				}
			} catch (err) {
				errors.push(`${path}: ${String(err?.message ?? err).slice(0, 160)}`);
			}
		}
		for (const name of journal.tools ?? []) {
			try {
				unregisterGeneratedTool(name);
			} catch {
				/* 运行时可能已失效 */
			}
		}
		try {
			resetGeneratedToolCache();
		} catch {
			/* 旧模块没有缓存清理接口 */
		}
		noteRuntimeWrite(app, [...restored, ...removed]);
		invalidateModules(app);
		journal.status = 'rolled-back';
		journal.rolledBackAt = new Date().toISOString();
		journal.restored = restored;
		journal.removed = removed;
		journal.errors = errors;
		await persist(app, journal);
		return surgerySummary(journal);
	});
}

/** 启动恢复候选：open / pending-verify 且还有待处理文件。 */
export async function listOpenSurgery(app) {
	const adapter = app?.vault?.adapter;
	if (!adapter) return [];
	let listing;
	try {
		listing = await adapter.list(SURGERY_ROOT);
	} catch {
		return [];
	}
	const rows = [];
	for (const path of listing.files ?? []) {
		if (!path.endsWith('.json')) continue;
		try {
			const data = JSON.parse(await adapter.read(path));
			const taskId = safeId(data?.taskId);
			if (!taskId) continue;
			if (data.status !== 'open' && data.status !== 'pending-verify') continue;
			if (!Array.isArray(data.entries) || data.entries.length === 0) continue;
			rows.push(normalizeJournal(data, taskId, path));
		} catch {
			/* 半截写入或非日志 JSON */
		}
	}
	rows.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
	return rows;
}

/** 回滚后交给模型的自恢复说明。 */
export function buildRecoveryPrompt(surgery, error = '') {
	const files = Array.isArray(surgery?.files) ? surgery.files.filter(Boolean).slice(0, 12) : [];
	const tools = Array.isArray(surgery?.tools) ? surgery.tools.filter(Boolean).slice(0, 6) : [];
	const reason = String(error ?? '').trim();
	return [
		'[自动恢复] 上一轮在修改工具或模块时异常中止；系统已按手术日志回滚相关文件。',
		reason ? `原始错误：${reason.slice(0, 400)}` : '',
		files.length ? `已回滚：\n${files.map((path) => `- ${path}`).join('\n')}` : '',
		tools.length ? `已注销生成工具：${tools.join('、')}` : '',
		'请先读回相关文件确认当前状态，再继续原任务；不要原样重复已回滚的改动。若上次写入的是生成工具，先确认旧版本是否可用，再决定是否重新创建。',
	]
		.filter(Boolean)
		.join('\n\n');
}

/** 写入 home/lib 时登记插件 recentWrites：只阻止文件监听重挂，不主动失效缓存。 */
export function noteRuntimeWrite(app, paths) {
	const list = Array.isArray(paths) ? paths : [paths];
	let writes = null;
	try {
		writes = app?.plugins?.plugins?.['space-runtime']?.recentWrites;
	} catch {
		return false;
	}
	if (!writes || typeof writes.set !== 'function') return false;
	const now = Date.now();
	let count = 0;
	for (const path of list) {
		const value = String(path ?? '').trim();
		if (!value) continue;
		writes.set(value, now);
		count += 1;
	}
	return count > 0;
}

export function invalidateModules(app) {
	try {
		app?.plugins?.plugins?.['space-runtime']?.loader?.invalidateAll?.();
	} catch {
		/* 旧内核没有该接口 */
	}
}
