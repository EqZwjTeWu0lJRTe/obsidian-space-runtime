// passive-intents.js — 被动意图服务：文件打开、长文、选中文字时，
// 按 home/system/passive-intents.json 的规则向灵动岛推送一条带按钮的提示。
// 命中后按「规则 + 文件」冷却；倒计时结束或点「忽略」即视为忽略。

import { countWords, cooldownKey, fillTemplate, matchRule, normalizeIntentConfig } from 'lib/intents.js';
import {
	INTENT_LOG_LIMIT,
	intentConfigPath,
	intentLogPath,
	intentStatePath,
	normalizeIntentLog,
} from 'lib/intents-log.js';
import { fileTags } from 'lib/context-rules.js';
import { getActiveRun } from 'lib/agent/events.js';

const CHANNEL = 'agent';
const BUS_KEY = Symbol.for('space-runtime.passive-intents.bus');
const OWNER_KEY = Symbol.for('space-runtime.passive-intents.owner');
const STATE_VERSION = 1;
const MAX_ENTRIES = 240;

function baseName(path) {
	const text = String(path ?? '');
	const index = text.lastIndexOf('/');
	return index < 0 ? text : text.slice(index + 1);
}

function folderOf(path) {
	const text = String(path ?? '');
	const index = text.lastIndexOf('/');
	return index < 0 ? '' : text.slice(0, index);
}

function clip(value, limit = 1200) {
	const text = String(value ?? '');
	return text.length > limit ? text.slice(0, limit) : text;
}

export default {
	id: 'passive-intents',
	meta: { system: true, name: '被动意图' },
	name: '被动意图',
	icon: 'lightbulb',
	chrome: false,
	surfaces: { background: true },
	mount(_el, api) {
		start(api);
	},
};

function start(api) {
	const plugin = api.getPlugin('space-runtime');
	const app = api.app;
	// 热重载可能重复 mount：旧实例的事件监听无法移除，用全局 owner 让它只做无害空转。
	const owner = {};
	globalThis[OWNER_KEY] = owner;
	const isOwner = () => globalThis[OWNER_KEY] === owner;

	const configPath = () => intentConfigPath(app);
	const statePath = () => intentStatePath(app);
	const logPath = () => intentLogPath(app);

	const emit = (event, payload) => {
		try {
			plugin?.busEmit?.(CHANNEL, event, payload);
		} catch (err) {
			console.warn('[passive-intents] 广播失败', err);
		}
	};

	const state = {
		config: normalizeIntentConfig({}),
		entries: {},
		log: normalizeIntentLog(null),
		current: null,
		disposed: false,
		timer: 0,
		pendingReason: '',
		pollTimer: 0,
		saveTimer: 0,
		logTimer: 0,
		evalToken: 0,
		selection: '',
		selectionPath: '',
		selectionSeen: 0,
		content: { path: '', mtime: 0, text: '' },
	};

	const adapter = () => app?.vault?.adapter;

	const activeFile = () => {
		try {
			const file = app?.workspace?.getActiveFile?.();
			return file && typeof file.path === 'string' ? file : null;
		} catch {
			return null;
		}
	};

	const activeSpace = () => {
		try {
			const id = plugin?.navigator?.current?.();
			if (typeof id === 'string' && id.trim()) return id.trim();
		} catch {
			/* 插件接口不可用时退回 api */
		}
		try {
			const id = api.currentSpace?.();
			return typeof id === 'string' ? id.trim() : '';
		} catch {
			return '';
		}
	};

	const isAgentRunning = () => {
		try {
			return Boolean(getActiveRun());
		} catch {
			return false;
		}
	};

	// ---- 配置 ----
	const readConfig = async () => {
		try {
			const io = adapter();
			if (!io || !(await io.exists(configPath()))) return normalizeIntentConfig({});
			const raw = await io.read(configPath());
			return normalizeIntentConfig(JSON.parse(raw));
		} catch (err) {
			console.warn('[passive-intents] 读取规则失败', err);
			return normalizeIntentConfig({});
		}
	};

	// ---- 冷却状态：按规则 + 文件持久化，冷却期内不再打扰 ----
	const loadState = async () => {
		try {
			const io = adapter();
			if (!io || !(await io.exists(statePath()))) return;
			const data = JSON.parse(await io.read(statePath()));
			const entries = data && typeof data.entries === 'object' ? data.entries : {};
			for (const [key, value] of Object.entries(entries)) {
				if (!value || typeof value !== 'object') continue;
				state.entries[key] = {
					lastAt: Number(value.lastAt) || 0,
					lastAction: String(value.lastAction ?? ''),
					shown: Math.max(0, Number(value.shown) || 0),
					ignored: Math.max(0, Number(value.ignored) || 0),
					accepted: Math.max(0, Number(value.accepted) || 0),
				};
			}
		} catch (err) {
			console.warn('[passive-intents] 读取冷却状态失败', err);
		}
	};

	const saveState = () => {
		if (state.disposed) return;
		window.clearTimeout(state.saveTimer);
		state.saveTimer = window.setTimeout(() => {
			state.saveTimer = 0;
			void writeState();
		}, 800);
	};

	const writeState = async () => {
		try {
			const io = adapter();
			if (!io) return;
			const entries = Object.entries(state.entries)
				.sort((a, b) => (Number(b[1]?.lastAt) || 0) - (Number(a[1]?.lastAt) || 0))
				.slice(0, MAX_ENTRIES);
			const payload = { version: STATE_VERSION, updatedAt: new Date().toISOString(), entries: Object.fromEntries(entries) };
			const path = statePath();
			const dir = path.slice(0, path.lastIndexOf('/'));
			if (dir && !(await io.exists(dir))) await app.vault.createFolder(dir);
			await io.write(path, `${JSON.stringify(payload, null, 2)}\n`);
		} catch (err) {
			console.warn('[passive-intents] 写入冷却状态失败', err);
		}
	};

	const remember = (key, patch) => {
		const entry = state.entries[key] ?? { lastAt: 0, lastAction: '', shown: 0, ignored: 0, accepted: 0 };
		state.entries[key] = { ...entry, ...patch };
		saveState();
	};

	// ---- 意图日志：每次推送一条，落到 system/data 供设置页查看 ----
	const loadLog = async () => {
		try {
			const io = adapter();
			if (!io || !(await io.exists(logPath()))) return;
			state.log = normalizeIntentLog(JSON.parse(await io.read(logPath())));
			// 服务重启后，上一轮还在倒计时的记录已不可能再收到回执，直接收束。
			let changed = false;
			for (const entry of state.log.entries) {
				if (entry.outcome !== 'pending') continue;
				entry.outcome = 'interrupted';
				entry.resolvedAt = new Date().toISOString();
				changed = true;
			}
			if (changed) saveLog();
		} catch (err) {
			console.warn('[passive-intents] 读取意图日志失败', err);
		}
	};

	const saveLog = () => {
		if (state.disposed) return;
		window.clearTimeout(state.logTimer);
		state.logTimer = window.setTimeout(() => {
			state.logTimer = 0;
			void writeLog();
		}, 600);
	};

	const writeLog = async () => {
		try {
			const io = adapter();
			if (!io) return;
			const entries = state.log.entries.slice(0, INTENT_LOG_LIMIT);
			const payload = { version: 1, updatedAt: new Date().toISOString(), entries };
			const path = logPath();
			const dir = path.slice(0, path.lastIndexOf('/'));
			if (dir && !(await io.exists(dir))) await app.vault.createFolder(dir);
			await io.write(path, `${JSON.stringify(payload, null, 2)}\n`);
		} catch (err) {
			console.warn('[passive-intents] 写入意图日志失败', err);
		}
	};

	/** 回执可能晚于切换（key 已不在 current），优先按 logId 找回那一条。 */
	const resolveLogged = (logId, key, outcome, action = '') => {
		let entry = logId ? state.log.entries.find((item) => item.id === logId) : null;
		if ((!entry || entry.outcome !== 'pending') && key) {
			entry = state.log.entries.find((item) => item.key === key && item.outcome === 'pending') ?? null;
		}
		if (!entry || entry.outcome !== 'pending') return;
		entry.outcome = outcome;
		entry.resolvedAt = new Date().toISOString();
		if (action) entry.action = action;
		saveLog();
	};

	// ---- 上下文 ----
	const readText = async (file) => {
		try {
			const mtime = Number(file?.stat?.mtime) || 0;
			if (state.content.path === file.path && state.content.mtime === mtime) return state.content.text;
			const text = await app.vault.cachedRead(file).catch(() => '');
			state.content = { path: file.path, mtime, text: String(text ?? '') };
			return state.content.text;
		} catch {
			return '';
		}
	};

	const contextOf = async (file, selection = '', source = 'event') => {
		const text = await readText(file);
		const selectionText = clip(selection, state.config.maxSelectionChars);
		return {
			path: file.path,
			title: baseName(file.path),
			folder: folderOf(file.path),
			space: activeSpace(),
			tags: [...fileTags(api, file)],
			wordCount: countWords(text),
			selection: selectionText,
			selectionLength: countWords(selectionText),
			source,
		};
	};

	const isInternalFile = (path) =>
		path === configPath() || path === statePath() || path === logPath();

	// ---- 展示 ----
	const clearCurrent = (reason) => {
		if (!state.current) return;
		const key = state.current.key;
		const logId = state.current.logId;
		resolveLogged(logId, key, reason === 'service-stop' ? 'interrupted' : 'navigated');
		state.current = null;
		emit('intent:clear', { key, reason });
	};

	const show = (rule, ctx, now) => {
		if (state.current && now < state.current.expiresAt) return;
		if (isAgentRunning()) return;
		const key = cooldownKey(rule, ctx);
		const entry = state.entries[key];
		if (entry && now - Number(entry.lastAt || 0) < rule.cooldownMs) return;

		const buttons = rule.buttons.map((button) => ({
			label: button.label,
			ignore: button.ignore === true,
			prompt: button.ignore ? '' : fillTemplate(button.prompt, ctx, state.config.maxSelectionChars),
		}));
		const message = fillTemplate(rule.message, ctx, state.config.maxSelectionChars);
		const payload = {
			key,
			ruleId: rule.id,
			name: rule.name,
			message,
			buttons,
			countdownMs: state.config.countdownMs,
			path: ctx.path,
			title: ctx.title,
			folder: ctx.folder,
			space: ctx.space,
			wordCount: ctx.wordCount,
			selectionLength: ctx.selectionLength || 0,
			source: ctx.source,
			at: new Date(now).toISOString(),
		};
		const logId = `${now}-${Math.random().toString(36).slice(2, 8)}`;
		state.current = {
			key,
			logId,
			ruleId: rule.id,
			path: ctx.path,
			expiresAt: now + state.config.countdownMs,
			payload,
		};
		state.log.entries.unshift({
			id: logId,
			key,
			ruleId: rule.id,
			name: rule.name,
			message,
			path: ctx.path,
			title: ctx.title,
			folder: ctx.folder,
			space: ctx.space,
			tags: ctx.tags,
			wordCount: ctx.wordCount,
			selectionLength: ctx.selectionLength || 0,
			source: ctx.source,
			countdownMs: state.config.countdownMs,
			buttons: buttons.map((button) => ({ label: button.label, ignore: button.ignore })),
			shownAt: payload.at,
			expiresAt: new Date(now + state.config.countdownMs).toISOString(),
			outcome: 'pending',
			action: '',
			resolvedAt: '',
		});
		if (state.log.entries.length > INTENT_LOG_LIMIT) state.log.entries.length = INTENT_LOG_LIMIT;
		saveLog();
		const prev = state.entries[key];
		remember(key, { lastAt: now, lastAction: 'shown', shown: Math.max(0, Number(prev?.shown) || 0) + 1 });
		emit('intent:show', payload);
	};

	// ---- 求值 ----
	const evaluate = async (reason, options = {}) => {
		if (!isOwner() || state.disposed || !state.config?.enabled) return;
		const file = activeFile();
		if (!file || isInternalFile(file.path)) return;
		const onlySelection = options.onlySelection === true;
		const selection = onlySelection ? String(options.selection ?? '') : '';
		if (onlySelection && !selection.trim()) return;

		const token = ++state.evalToken;
		let ctx;
		try {
			ctx = await contextOf(file, selection, reason);
		} catch (err) {
			console.warn('[passive-intents] 构造上下文失败', err);
			return;
		}
		if (state.disposed || token !== state.evalToken) return;

		const now = Date.now();
		if (state.current && now > state.current.expiresAt + 1500) {
			resolveLogged(state.current.logId, state.current.key, 'timeout');
			state.current = null;
		}

		for (const rule of state.config.rules) {
			if (onlySelection && !rule.conditions.some((item) => item.type === 'TextSelected')) continue;
			let matched = false;
			try {
				matched = matchRule(rule, ctx);
			} catch (err) {
				console.warn('[passive-intents] 规则匹配失败', rule.id, err);
			}
			if (state.disposed || token !== state.evalToken) return;
			if (!matched) continue;
			show(rule, ctx, now);
			return;
		}
	};

	// ---- 选择轮询：连续两次读到同一段才算稳定，避免拖选过程中反复弹 ----
	const selectionOf = () => {
		try {
			const editor = app?.workspace?.activeEditor?.editor;
			return String(editor?.getSelection?.() ?? '');
		} catch {
			return '';
		}
	};

	const pollSelection = () => {
		if (!isOwner() || state.disposed || !state.config?.enabled) return;
		if (state.current && Date.now() < state.current.expiresAt) return;
		const file = activeFile();
		if (!file || isInternalFile(file.path)) return;
		if (!state.config.rules.some((rule) => rule.conditions.some((item) => item.type === 'TextSelected'))) {
			return;
		}
		const selection = selectionOf();
		if (!selection.trim()) {
			state.selection = '';
			state.selectionPath = '';
			state.selectionSeen = 0;
			return;
		}
		if (state.selection === selection && state.selectionPath === file.path) {
			state.selectionSeen += 1;
		} else {
			state.selection = selection;
			state.selectionPath = file.path;
			state.selectionSeen = 1;
			return;
		}
		if (state.selectionSeen !== 2) return;
		state.selectionSeen = 3;
		void evaluate('selection', { onlySelection: true, selection });
	};

	// 打开文件和切换标签往往在同一轮里先后触发；文件打开优先，
	// 这样日志里记的是「打开文件」，不会退化成含糊的「事件」。
	const schedule = (reason = 'event', delay = 120) => {
		if (!isOwner() || state.disposed) return;
		if (reason === 'file-open' || !state.pendingReason) state.pendingReason = reason;
		window.clearTimeout(state.timer);
		state.timer = window.setTimeout(() => {
			state.timer = 0;
			const pendingReason = state.pendingReason || reason;
			state.pendingReason = '';
			void evaluate(pendingReason);
		}, delay);
	};

	const startPolling = () => {
		if (!isOwner()) return;
		window.clearInterval(state.pollTimer);
		state.pollTimer = window.setInterval(pollSelection, Math.max(400, state.config.pollMs));
	};

	const reload = async () => {
		if (!isOwner()) return;
		state.config = await readConfig();
		state.selection = '';
		state.selectionPath = '';
		state.selectionSeen = 0;
		startPolling();
	};

	// ---- 灵动岛回执 ----
	const DISMISS_OUTCOME = {
		timeout: 'timeout',
		ignore: 'ignored',
		busy: 'busy',
		'island-stop': 'interrupted',
	};

	const onDismiss = (payload) => {
		if (!isOwner()) return;
		const key = String(payload?.key ?? '');
		const reason = String(payload?.reason ?? 'dismiss');
		const logId = state.current?.key === key ? state.current.logId : '';
		resolveLogged(logId, key, DISMISS_OUTCOME[reason] ?? 'interrupted');
		if (state.current?.key === key) state.current = null;
		if (!key) return;
		const entry = state.entries[key];
		if (!entry) return;
		const ignored = reason === 'timeout' || reason === 'ignore';
		remember(key, {
			lastAction: reason,
			ignored: Math.max(0, Number(entry.ignored) || 0) + (ignored ? 1 : 0),
		});
	};

	const onAction = (payload) => {
		if (!isOwner()) return;
		const key = String(payload?.key ?? '');
		const logId = state.current?.key === key ? state.current.logId : '';
		resolveLogged(logId, key, 'accepted', String(payload?.label ?? ''));
		if (state.current?.key === key) state.current = null;
		if (!key) return;
		const entry = state.entries[key];
		if (!entry) return;
		remember(key, { lastAction: 'accepted', accepted: Math.max(0, Number(entry.accepted) || 0) + 1 });
	};

	const onPing = () => {
		if (!isOwner()) return;
		if (state.current && Date.now() < state.current.expiresAt) emit('intent:show', state.current.payload);
	};

	// ---- 事件 ----
	api.events.on('file-open', () => {
		if (!isOwner()) return;
		clearCurrent('navigate');
		state.selection = '';
		state.selectionPath = '';
		state.selectionSeen = 0;
		schedule('file-open', 80);
	});
	api.events.on('active-leaf-change', () => {
		if (!isOwner()) return;
		clearCurrent('navigate');
		schedule('leaf-change', 140);
	});
	const onConfigTouched = (file) => {
		if (!isOwner()) return;
		if (file?.path === configPath()) void reload();
	};
	api.events.on('modify', onConfigTouched);
	api.events.on('create', onConfigTouched);
	api.events.on('delete', onConfigTouched);
	api.events.on('rename', (file) => {
		if (!isOwner()) return;
		clearCurrent('navigate');
		onConfigTouched(file);
	});

	if (plugin?.busOn) {
		// 与灵动岛同理：热重载可能重复 mount，旧订阅不清会让一次回执被处理两次。
		const previousBus = globalThis[BUS_KEY];
		if (typeof previousBus === 'function') {
			try {
				previousBus();
			} catch {
				/* 旧实例可能已释放 */
			}
		}
		const stops = [];
		const busOn = (event, handler) => {
			const stop = plugin.busOn(CHANNEL, event, handler);
			if (typeof stop === 'function') stops.push(stop);
		};
		const disposeBus = () => {
			for (const stop of stops.splice(0)) {
				try {
					stop();
				} catch {
					/* 已释放 */
				}
			}
			if (globalThis[BUS_KEY] === disposeBus) delete globalThis[BUS_KEY];
		};
		globalThis[BUS_KEY] = disposeBus;
		api.effect(disposeBus);
		busOn('intent:dismiss', onDismiss);
		busOn('intent:action', onAction);
		busOn('intent:ping', onPing);
	}

	api.effect(() => {
		if (state.current) {
			const entry = state.log.entries.find((item) => item.id === state.current.logId);
			if (entry && entry.outcome === 'pending') {
				entry.outcome = 'interrupted';
				entry.resolvedAt = new Date().toISOString();
				void writeLog();
			}
			try {
				emit('intent:clear', { key: state.current.key, reason: 'service-stop' });
			} catch {
				/* 卸载时广播失败无需处理 */
			}
			state.current = null;
		}
		state.disposed = true;
		if (globalThis[OWNER_KEY] === owner) delete globalThis[OWNER_KEY];
		window.clearTimeout(state.timer);
		window.clearTimeout(state.saveTimer);
		window.clearTimeout(state.logTimer);
		window.clearInterval(state.pollTimer);
	});

	void Promise.all([loadState(), loadLog()]).then(async () => {
		await reload();
		window.setTimeout(() => schedule(0), 1500);
	});
}
