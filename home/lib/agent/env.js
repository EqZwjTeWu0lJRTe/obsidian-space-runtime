// 环境快照：空间切换、文件打开、光标位置。
// 只保留最近若干条「有价值」的变化，供任务包裹的外层（用户意图窗口）使用。
// 状态挂在 globalThis 的 Symbol.for 上：热重载 / 跨模块实例仍共享同一份缓冲区。

const STORE_KEY = Symbol.for('space-runtime.agent.env');
const MAX_EVENTS = 24;
const CURSOR_POLL_MS = 1500;
const CURSOR_MIN_LINE_DELTA = 3;
const CURSOR_MIN_CHAR_DELTA = 12;
const CURSOR_MIN_GAP_MS = 5000;
const LABEL_CAP = 100;

function emptyStore() {
	return {
		owner: null,
		events: [],
		listeners: new Set(),
		disposers: [],
		fileOpenBound: false,
		space: '',
		file: '',
		cursor: null,
		lastCursorAt: 0,
	};
}

function store() {
	let current = globalThis[STORE_KEY];
	if (!current || typeof current !== 'object') {
		current = emptyStore();
		globalThis[STORE_KEY] = current;
	}
	if (!Array.isArray(current.events)) current.events = [];
	if (!(current.listeners instanceof Set)) current.listeners = new Set();
	if (!Array.isArray(current.disposers)) current.disposers = [];
	return current;
}

function clip(value, limit = LABEL_CAP) {
	const text = String(value ?? '').replace(/\s+/g, ' ').trim();
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function baseName(path) {
	const text = String(path ?? '');
	const index = text.lastIndexOf('/');
	return index < 0 ? text : text.slice(index + 1);
}

function emit(entry) {
	const state = store();
	try {
		for (const listener of [...state.listeners]) {
			try {
				listener({ ...entry });
			} catch (err) {
				console.warn('[agent-env] 环境监听失败', err);
			}
		}
	} catch {
		/* 监听器异常不影响记录 */
	}
}

function record(kind, data = {}) {
	const state = store();
	const path = String(data.path ?? '');
	const label = clip(data.label ?? '');
	if (!label) return null;
	const last = state.events[state.events.length - 1];
	if (last && last.kind === kind && last.path === path && last.label === label) return null;
	const entry = {
		at: new Date().toISOString(),
		kind,
		path,
		label,
		space: String(data.space ?? state.space ?? ''),
		line: Number.isFinite(Number(data.line)) ? Number(data.line) : null,
		ch: Number.isFinite(Number(data.ch)) ? Number(data.ch) : null,
	};
	state.events.push(entry);
	if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS);
	emit(entry);
	return entry;
}

function activeSpaceOf(api) {
	try {
		const plugin = api?.getPlugin?.('space-runtime') ?? api?.app?.plugins?.plugins?.['space-runtime'];
		const id = plugin?.navigator?.current?.();
		if (typeof id === 'string' && id.trim()) return id.trim();
	} catch {
		/* 插件接口不可用时退回 api.currentSpace */
	}
	try {
		const id = api?.currentSpace?.();
		if (typeof id === 'string' && id.trim()) return id.trim();
	} catch {
		/* 忽略 */
	}
	return '';
}

function activeFileOf(app) {
	try {
		const file = app?.workspace?.getActiveFile?.();
		return file && typeof file.path === 'string' ? file : null;
	} catch {
		return null;
	}
}

function cursorOf(app) {
	try {
		const editor = app?.workspace?.activeEditor?.editor;
		if (!editor) return null;
		const cursor = editor.getCursor?.();
		if (!cursor || typeof cursor.line !== 'number') return null;
		return { line: Number(cursor.line), ch: Number(cursor.ch) };
	} catch {
		return null;
	}
}

/** 当前空间 / 当前文件 / 光标，作为任务包裹的中层。 */
export function currentEnvironment(api) {
	const app = api?.app ?? api;
	const state = store();
	const space = activeSpaceOf(api) || state.space || '';
	const file = activeFileOf(app);
	const cursor = cursorOf(app);
	return {
		space,
		file: file?.path ?? '',
		fileTitle: file ? baseName(file.path) : '',
		cursor: cursor ? { line: cursor.line + 1, ch: cursor.ch } : null,
		at: new Date().toISOString(),
	};
}

/** 最近 N 次有价值的环境变化（默认 3），按时间正序返回副本。 */
export function snapshotEnvironment(limit = 3) {
	const state = store();
	const count = Math.max(1, Math.min(Number(limit) || 3, 10));
	return state.events.slice(-count).map((entry) => ({ ...entry }));
}

/** 订阅环境变化；返回取消函数。 */
export function onEnvironment(listener) {
	if (typeof listener !== 'function') return () => undefined;
	const state = store();
	state.listeners.add(listener);
	return () => state.listeners.delete(listener);
}

/**
 * 安装环境观察器。只由灵动岛（长期在线的后台服务）调用一次；
 * 重复安装会先卸掉上一份，避免热重载后监听器叠加。
 */
export function startEnvironmentWatcher(api) {
	const app = api?.app ?? api;
	const state = store();
	for (const dispose of state.disposers.splice(0)) {
		try {
			dispose();
		} catch {
			/* 旧监听器可能已随 scope 释放 */
		}
	}

	const disposers = [];
	const add = (fn) => {
		if (typeof fn === 'function') disposers.push(fn);
	};

	try {
		const plugin = api?.getPlugin?.('space-runtime');
		if (typeof plugin?.navigator?.onChange === 'function') {
			add(
				plugin.navigator.onChange((id) => {
					const value = String(id ?? '').trim();
					if (!value || value === state.space) return;
					state.space = value;
					record('space', { label: `空间：${value}`, space: value });
				}),
			);
		}
	} catch (err) {
		console.warn('[agent-env] 空间观察失败', err);
	}

	try {
		state.space = activeSpaceOf(api) || state.space;
		const file = activeFileOf(app);
		if (file) state.file = file.path;
		// api.events.on 不返回 disposer，热重载后重复安装会叠加监听；只绑定一次。
		if (!state.fileOpenBound) {
			state.fileOpenBound = true;
			api.events?.on?.('file-open', (opened) => {
				const path = String(opened?.path ?? '');
				if (!path) return;
				const current = store();
				current.file = path;
				record('file', { label: `打开：${clip(baseName(path), 48)}`, path, space: current.space });
			});
		}
		// file-open 只会覆盖新事件；启动时补记一次当前文件。
		if (file) record('file', { label: `打开：${clip(baseName(file.path), 48)}`, path: file.path, space: state.space });
	} catch (err) {
		console.warn('[agent-env] 文件观察失败', err);
	}

	// 光标不做 DOM 监听，轮询 activeEditor：编辑器重建、弹窗切换都不用额外处理。
	const poll = () => {
		try {
			const file = activeFileOf(app);
			if (!file) return;
			const cursor = cursorOf(app);
			if (!cursor) return;
			const now = Date.now();
			const prev = state.cursor;
			const sameFile = prev && state.file === file.path;
			const lineDelta = sameFile ? Math.abs(cursor.line - prev.line) : Infinity;
			const charDelta = sameFile ? Math.abs(cursor.ch - prev.ch) : Infinity;
			const moved = !sameFile || lineDelta >= CURSOR_MIN_LINE_DELTA || charDelta >= CURSOR_MIN_CHAR_DELTA;
			if (!moved) return;
			if (now - state.lastCursorAt < CURSOR_MIN_GAP_MS) return;
			state.cursor = { line: cursor.line, ch: cursor.ch };
			state.file = file.path;
			state.lastCursorAt = now;
			record('cursor', {
				label: `光标：${baseName(file.path)} L${cursor.line + 1}`,
				path: file.path,
				space: state.space,
				line: cursor.line + 1,
				ch: cursor.ch,
			});
		} catch (err) {
			console.warn('[agent-env] 光标观察失败', err);
		}
	};
	const timer = window.setInterval(poll, CURSOR_POLL_MS);
	add(() => window.clearInterval(timer));

	const stop = () => {
		for (const dispose of disposers.splice(0)) {
			try {
				dispose();
			} catch {
				/* 已释放 */
			}
		}
		if (state.disposers === disposers) state.disposers = [];
	};
	state.disposers = disposers;
	return stop;
}
