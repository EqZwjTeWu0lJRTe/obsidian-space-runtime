// 双轨事实记录：Agent 工具调用 + 用户写作/打开/切空间/拖拽。
// 用户轨按「写作会话」切段，避免每次保存都写一条碎字。

import { appendFact } from './facts.js';
import { weightOf } from './config.js';

const WRITE_TTL = 1000;
const AGENT_BUSY_TTL = 2500;
const WRITE_EXT = new Set(['md', 'canvas', 'base', 'txt']);
const PROTECTED = ['.obsidian', '.trash', '.dashboard-backup'];

// 只压制 Agent 刚写完的路径 1 秒；再长会把用户紧随其后的真实编辑一起吞掉。
const agentWrites = new Map();
let agentBusyUntil = 0;

export function markAgentWrite(name, args) {
	if (!['writeFile', 'editFile', 'appendToNote'].includes(name)) return;
	const path = String(args?.path ?? '').trim();
	if (!path) return;
	agentWrites.set(path, Date.now() + WRITE_TTL);
	// 写文件可能顺带创建父目录；create 事件没有路径线索时靠这个短窗口兜底。
	agentBusyUntil = Date.now() + AGENT_BUSY_TTL;
}

function consumedAgentWrite(path) {
	const until = agentWrites.get(path);
	if (until === undefined) return false;
	agentWrites.delete(path);
	return Date.now() <= until;
}

function peekAgentWrite(path) {
	const until = agentWrites.get(path);
	return until !== undefined && Date.now() <= until;
}

function ignoredPrefix(path, config) {
	if (!path) return true;
	if (PROTECTED.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return true;
	return weightOf(config, path) <= 0;
}

function isIgnored(path, config) {
	if (ignoredPrefix(path, config)) return true;
	const dot = path.lastIndexOf('.');
	const ext = dot < 0 ? '' : path.slice(dot + 1).toLowerCase();
	return !WRITE_EXT.has(ext);
}

function isFolder(file, path) {
	if (file && typeof file === 'object' && 'children' in file) return true;
	if (file && typeof file === 'object' && 'extension' in file) return false;
	const name = String(path ?? '').split('/').pop() ?? '';
	return !name.includes('.');
}

function summariseArgs(args) {
	try {
		return String(JSON.stringify(args ?? {})).slice(0, 400);
	} catch {
		return '[无法序列化]';
	}
}

function summariseResult(result) {
	if (result === null || result === undefined) return '';
	if (typeof result === 'string') return result.slice(0, 500);
	if (typeof result === 'object' && 'error' in result) {
		return `error: ${String(result.error).slice(0, 300)}`;
	}
	try {
		return JSON.stringify(result).slice(0, 500);
	} catch {
		return '[无法序列化]';
	}
}

const inflightCalls = new Map();

export function trackToolCall(event, traceId = '') {
	if (!event?.id) return;
	inflightCalls.set(event.id, {
		name: event.name,
		args: summariseArgs(event.args),
		at: new Date().toISOString(),
		traceId: String(traceId ?? ''),
	});
	markAgentWrite(event.name, event.args);
}

export function trackToolResult(api, config, event, result, traceId = '', skipRecord = false) {
	if (!event?.id) return;
	const started = inflightCalls.get(event.id);
	inflightCalls.delete(event.id);
	if (skipRecord) return;
	const failed = Boolean(result && typeof result === 'object' && 'error' in result);
	void appendFact(api.app, 'agent', {
		type: 'tool',
		traceId: started?.traceId || String(traceId ?? ''),
		tool: event.name,
		ok: !failed,
		args: started?.args ?? summariseArgs(event.args),
		result: summariseResult(result),
		weight: weightOf(config, String(event.args?.path ?? '')),
		startedAt: started?.at ?? '',
		durationMs: started ? Date.now() - new Date(started.at).getTime() : null,
	});
}

function diffCounts(prev, next) {
	const before = String(prev ?? '');
	const after = String(next ?? '');
	const max = Math.min(before.length, after.length);
	let prefix = 0;
	while (prefix < max && before[prefix] === after[prefix]) prefix += 1;
	let suffix = 0;
	while (
		suffix < max - prefix &&
		before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
	) {
		suffix += 1;
	}
	return {
		added: Math.max(0, after.length - prefix - suffix),
		removed: Math.max(0, before.length - prefix - suffix),
	};
}

function excerpt(text, limit = 3000) {
	const value = String(text ?? '');
	if (value.length <= limit) return value;
	const head = Math.floor(limit * 0.4);
	const tail = limit - head;
	return `${value.slice(0, head)}\n\n……（中略）……\n\n${value.slice(value.length - tail)}`;
}

/** 用户轨跟踪器；返回 stop()。 */
export function createUserTracker(api, getConfig, onEvent) {
	const app = api.app;
	const adapter = app.vault.adapter;
	const plugin = api.getPlugin?.('space-runtime');
	const doc = app.workspace?.containerEl?.ownerDocument ?? window.document;
	const states = new Map();
	const timers = new Map();
	const readTimers = new Map();
	let disposed = false;
	let currentFile = '';
	let openedAt = 0;
	let lastSpace = currentSpace();

	function currentSpace() {
		try {
			return String(plugin?.navigator?.current?.() ?? api.currentSpace?.() ?? '');
		} catch {
			return '';
		}
	}

	/** 原始节点照旧落盘；聚类器只消费副本，UI 不再直接展示这一层。 */
	function recordUser(record) {
		void appendFact(app, 'user', record).catch((err) => console.warn('[memory] 写用户事实失败', err));
		if (typeof onEvent !== 'function') return;
		try {
			void Promise.resolve(onEvent(record)).catch((err) => console.warn('[memory] 事件聚类失败', err));
		} catch (err) {
			console.warn('[memory] 事件聚类失败', err);
		}
	}

	function scheduleFlush(path) {
		const config = getConfig();
		const old = timers.get(path);
		if (old) window.clearTimeout(old);
		const timer = window.setTimeout(() => {
			timers.delete(path);
			if (!disposed) void flush(path, config);
		}, config.writing.idleMs);
		timers.set(path, timer);
	}

	async function flush(path, config) {
		const state = states.get(path);
		if (!state) return;
		const weight = weightOf(config, path);
		const qualifies =
			state.added >= config.writing.minAdded ||
			(state.maxRatio >= config.writing.majorDeletionRatio && state.maxRemoved >= 80);
		if (qualifies) {
			const record = {
				type: 'writing',
				path,
				weight,
				durationMs: Math.max(0, state.lastAt - state.startedAt),
				added: state.added,
				removed: state.removed,
				deletionRatio: Number(state.maxRatio.toFixed(3)),
				majorRewrite: state.maxRatio >= config.writing.majorDeletionRatio && state.maxRemoved >= 80,
				chars: state.text.length,
				text: excerpt(state.text, 600),
			};
			recordUser(record);
			state.added = 0;
			state.removed = 0;
			state.maxRatio = 0;
			state.maxRemoved = 0;
			state.startedAt = state.lastAt;
		} else {
			state.added = 0;
			state.removed = 0;
			state.maxRatio = 0;
			state.maxRemoved = 0;
			state.startedAt = state.lastAt;
		}
	}

	async function processFile(path) {
		const config = getConfig();
		let text;
		try {
			text = await adapter.read(path);
		} catch {
			return;
		}
		if (disposed) return;
		if (text.length > 400000) text = text.slice(0, 400000);
		const state = states.get(path);
		if (!state) {
			states.set(path, {
				text,
				added: 0,
				removed: 0,
				maxRatio: 0,
				maxRemoved: 0,
				startedAt: Date.now(),
				lastAt: Date.now(),
			});
			return;
		}
		if (state.text === text) return;
		const counts = diffCounts(state.text, text);
		const prevLength = state.text.length;
		state.added += counts.added;
		state.removed += counts.removed;
		if (prevLength > 0 && counts.removed > 0) {
			state.maxRatio = Math.max(state.maxRatio, counts.removed / prevLength);
			state.maxRemoved = Math.max(state.maxRemoved, counts.removed);
		}
		state.text = text;
		state.lastAt = Date.now();
		scheduleFlush(path);
	}

	function queueRead(file) {
		const path = String(file?.path ?? '');
		if (!path || disposed) return;
		const old = readTimers.get(path);
		if (old) window.clearTimeout(old);
		const timer = window.setTimeout(() => {
			readTimers.delete(path);
			if (!disposed) void processFile(path);
		}, 400);
		readTimers.set(path, timer);
	}

	async function seed(path) {
		if (!path || states.has(path)) return;
		try {
			const text = await adapter.read(path);
			if (disposed) return;
			states.set(path, {
				text: text.slice(0, 400000),
				added: 0,
				removed: 0,
				maxRatio: 0,
				maxRemoved: 0,
				startedAt: Date.now(),
				lastAt: Date.now(),
			});
		} catch {
			/* 读不到就等第一次 modify */
		}
	}

	function primeState(path, text = '') {
		states.set(path, {
			text: String(text ?? '').slice(0, 400000),
			added: 0,
			removed: 0,
			maxRatio: 0,
			maxRemoved: 0,
			startedAt: Date.now(),
			lastAt: Date.now(),
		});
	}

	async function closeOpen(config) {
		if (!currentFile || !openedAt) return;
		const dwell = Date.now() - openedAt;
		const path = currentFile;
		currentFile = '';
		openedAt = 0;
		if (dwell < config.writing.minFileSeconds * 1000) return;
		const weight = weightOf(config, path);
		if (weight <= 0) return;
		recordUser({
			type: 'file_open',
			path,
			weight,
			dwellMs: dwell,
		});
	}

	api.events.on('file-open', (file) => {
		void (async () => {
			const config = getConfig();
			await closeOpen(config);
			const path = String(file?.path ?? '');
			if (!path || isIgnored(path, config)) return;
			currentFile = path;
			openedAt = Date.now();
			await seed(path);
		})();
	});

	api.events.on('modify', (file) => {
		const path = String(file?.path ?? '');
		const config = getConfig();
		if (!path || isIgnored(path, config)) return;
		if (consumedAgentWrite(path)) return;
		queueRead(file);
	});

	api.events.on('create', (file) => {
		const path = String(file?.path ?? '');
		const config = getConfig();
		if (!path || ignoredPrefix(path, config)) return;
		const folder = isFolder(file, path);
		if (folder) {
			if (Date.now() < agentBusyUntil) return;
		} else {
			if (isIgnored(path, config) || peekAgentWrite(path) || Date.now() < agentBusyUntil) return;
			primeState(path, '');
		}
		recordUser({
			type: folder ? 'folder_create' : 'file_create',
			path,
			weight: weightOf(config, path),
			space: currentSpace(),
		});
	});

	api.events.on('delete', (file) => {
		const path = String(file?.path ?? '');
		const config = getConfig();
		if (!path || ignoredPrefix(path, config)) return;
		const folder = isFolder(file, path);
		if (!folder && isIgnored(path, config)) return;
		states.delete(path);
		const timer = timers.get(path);
		if (timer) {
			window.clearTimeout(timer);
			timers.delete(path);
		}
		if (currentFile === path) {
			currentFile = '';
			openedAt = 0;
		}
		recordUser({
			type: folder ? 'delete_folder' : 'delete_file',
			path,
			weight: weightOf(config, path),
			space: currentSpace(),
		});
	});

	api.events.on('rename', (file, oldPath) => {
		const path = String(file?.path ?? '');
		const from = String(oldPath ?? '');
		const config = getConfig();
		if (!path || ignoredPrefix(path, config)) return;
		const folder = isFolder(file, path);
		if (!folder && isIgnored(path, config)) return;
		if (from && states.has(from)) {
			states.set(path, states.get(from));
			states.delete(from);
		}
		const timer = timers.get(from);
		if (timer) {
			window.clearTimeout(timer);
			timers.delete(from);
			scheduleFlush(path);
		}
		if (currentFile === from) currentFile = path;
		recordUser({
			type: folder ? 'rename_folder' : 'rename_file',
			path,
			from,
			weight: weightOf(config, path),
			space: currentSpace(),
		});
	});

	if (typeof plugin?.navigator?.onChange === 'function') {
		const off = plugin.navigator.onChange((id) => {
			const value = String(id ?? '');
			if (!value || value === lastSpace) return;
			lastSpace = value;
			const config = getConfig();
			recordUser({
				type: 'space_switch',
				space: value,
				weight: weightOf(config, value),
			});
		});
		api.effect(off);
	}

	let drag = null;
	const onPointerDown = (event) => {
		if (event.button !== 0) return;
		// 只认工具条 / 缩放手柄，避免把正文里的文字选择当成拖拽。
		const handle = event.target?.closest?.('.sr-widget-toolbar, .sr-resize, .sr-drag');
		if (!handle) return;
		const widget = handle.closest('.sr-widget');
		if (!widget) return;
		const rect = widget.getBoundingClientRect();
		drag = {
			id: widget.dataset?.srWidgetId ?? '',
			x: event.clientX,
			y: event.clientY,
			rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
			at: Date.now(),
		};
	};
	const onPointerUp = (event) => {
		const start = drag;
		drag = null;
		if (!start || !start.id) return;
		const dx = Math.round(event.clientX - start.x);
		const dy = Math.round(event.clientY - start.y);
		if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
		if (Date.now() - start.at < 120) return;
		recordUser({
			type: 'widget_move',
			widget: start.id,
			space: currentSpace(),
			dx,
			dy,
			weight: 0.3,
		});
	};
	doc.addEventListener('pointerdown', onPointerDown, true);
	doc.addEventListener('pointerup', onPointerUp, true);

	api.effect(() => {
		disposed = true;
		for (const timer of timers.values()) window.clearTimeout(timer);
		for (const timer of readTimers.values()) window.clearTimeout(timer);
		timers.clear();
		readTimers.clear();
		doc.removeEventListener('pointerdown', onPointerDown, true);
		doc.removeEventListener('pointerup', onPointerUp, true);
		const config = getConfig();
		void closeOpen(config);
	});

	return {
		stop() {
			disposed = true;
			for (const timer of timers.values()) window.clearTimeout(timer);
			for (const timer of readTimers.values()) window.clearTimeout(timer);
			timers.clear();
			readTimers.clear();
			doc.removeEventListener('pointerdown', onPointerDown, true);
			doc.removeEventListener('pointerup', onPointerUp, true);
		},
	};
}
