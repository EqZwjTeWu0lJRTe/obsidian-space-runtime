// 记忆引擎装配层：后台服务只负责 start / stop。
// 切面、用户轨、配置热更新都在这里接起来，失败一律降级为日志。

import { loadConfig, saveConfig, weightOf } from './config.js';
import { ensureAnchor, injectAnchor } from './anchor.js';
import {
	appendFact,
	countRows,
	readTrack,
	recentClusters,
	recentEvolutions,
	recentGatekeeper,
} from './facts.js';
import { configPath, ensureMemoryLayout, readJsonFile } from './paths.js';
import { createUserTracker, trackToolCall, trackToolResult } from './tracker.js';
import { createClusterer } from './cluster.js';
import { emitMemory, onMemoryEvent } from './bus.js';
import { getActiveRun } from '../agent/events.js';
import { cap } from '../agent/text.js';
import { buildCognitionSlice } from '../agent/evolve.js';

const STORE = Symbol.for('space-runtime.memory.engine');
const SEEN_TTL = 10 * 60 * 1000;
const TRACE_TTL = 10 * 60 * 1000;
// 同一条 request 的后续步骤（工具回调后的继续生成）复用切片，避免每步都重读整张图谱。
const SLICE_TTL = 60 * 1000;

function newTraceId() {
	try {
		if (globalThis.crypto?.randomUUID) return `tr-${globalThis.crypto.randomUUID()}`;
	} catch {
		/* 旧环境退回时间戳 */
	}
	return `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// onRequest 每步模型调用都会触发；step 0 视为新一轮请求，后续步骤沿用同一个 trace。
function resolveTrace(state, request, ctx) {
	const now = Date.now();
	const step = Number(ctx?.step ?? 0);
	if (step > 0 && state.traceId && now - state.traceAt < TRACE_TTL) {
		state.traceAt = now;
		return state.traceId;
	}
	state.traceId = newTraceId();
	state.traceAt = now;
	return state.traceId;
}

function store() {
	if (!globalThis[STORE]) globalThis[STORE] = null;
	return globalThis[STORE];
}

function setStore(value) {
	globalThis[STORE] = value;
}

/** system 里是否已经有完整锚点；有的话切片不再复制「核心认知」那段。 */
function hasAnchorBlock(request) {
	const messages = request?.messages;
	if (!Array.isArray(messages)) return false;
	return messages.some(
		(message) => message?.role === 'system' && typeof message.content === 'string' && message.content.includes('<memory_anchor'),
	);
}

function lastUserMessage(messages) {
	if (!Array.isArray(messages)) return '';
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const message = messages[i];
		if (message?.role !== 'user') continue;
		if (typeof message.content === 'string') return message.content;
	}
	return '';
}

// 合成提示不是用户说的话：压缩摘要、插话、收尾反思的卷宗都不进用户轨。
const INTERNAL_PROMPT_PREFIXES = ['[', '<task_dossier>'];

function isInternalPrompt(text) {
	return INTERNAL_PROMPT_PREFIXES.some((prefix) => text.startsWith(prefix));
}

/** 把认知切片追加到系统消息尾部；同一轮按标记去重，避免多步调用重复注入。 */
function injectSystemBlock(request, block, marker) {
	const messages = request?.messages;
	if (!Array.isArray(messages) || messages.length === 0 || !block) return;
	const first = messages[0];
	if (first?.role === 'system' && typeof first.content === 'string') {
		if (first.content.includes(marker)) return;
		first.content = `${first.content}\n\n${block}`;
		return;
	}
	if (messages.some((message) => message?.role === 'system' && String(message.content).includes(marker))) return;
	messages.unshift({ role: 'system', content: block });
}

export function startMemoryEngine(api) {
	const previous = store();
	if (previous?.stop) {
		try {
			previous.stop();
		} catch {
			/* 旧实例可能已随热重载失效 */
		}
	}

	const state = {
		api,
		app: api.app,
		config: null,
		running: false,
		startedAt: Date.now(),
		lastError: '',
		lastInstructionAt: 0,
		traceId: '',
		traceAt: 0,
		sliceCache: null,
		stop: null,
		seen: new Map(),
		userTracker: null,
		clusterer: null,
		disposers: [],
	};

	const getConfig = () => state.config;

	const report = (err, label) => {
		const message = `${label}: ${String(err?.message ?? err)}`.slice(0, 400);
		state.lastError = message;
		console.warn('[memory]', message);
		emitMemory({ type: 'error', error: message });
	};

	const scanInstruction = (request, traceId) => {
		const config = state.config;
		if (!config?.enabled) return;
		const text = lastUserMessage(request.messages).trim();
		if (!text || text.length < 2) return;
		if (isInternalPrompt(text)) return;
		const key = `${text.length}|${text.slice(0, 160)}`;
		const now = Date.now();
		const seenAt = state.seen.get(key);
		if (seenAt && now - seenAt < SEEN_TTL) return;
		state.seen.set(key, now);
		for (const [oldKey, at] of state.seen) {
			if (now - at > SEEN_TTL) state.seen.delete(oldKey);
		}
		state.lastInstructionAt = now;
		const active = state.app.workspace?.getActiveFile?.();
		const path = String(active?.path ?? '');
		const weight = path ? weightOf(config, path) : 0.5;
		void appendFact(state.app, 'user', {
			type: 'instruction',
			traceId,
			path,
			weight,
			text: cap(text, 500),
		});
		// 指令同时作为行为边界：先收束正在进行的写作/阅读簇，再单列一条提问簇。
		try {
			void state.clusterer
				?.ingestInstruction(text, { path, weight })
				.catch((err) => report(err, '指令聚类失败'));
		} catch (err) {
			report(err, '指令聚类失败');
		}
		// 门卫已废弃：认知演化只由 task_end 的自评（magnitude / errors）触发。
	};

	const installHooks = () => {
		if (!state.api.agent?.registerHook) return;
		const add = (name, fn) => {
			try {
				state.disposers.push(state.api.agent.registerHook(name, fn));
			} catch (err) {
				report(err, `安装切面 ${name} 失败`);
			}
		};

		add('onRequest', async (request, ctx) => {
			if (!state.config) return undefined;
			// 副角色子 Agent 自带系统提示与只读工具：不注入记忆切片，也不把角色任务记成用户指令。
			if (getActiveRun(ctx)?.subagent === true) return undefined;
			const traceId = resolveTrace(state, request, ctx);
			try {
				if (state.config.cognition?.enabled !== false) {
					const text = lastUserMessage(request.messages);
					// 锚点已随 system 注入时，切片只留类规则 / 基础规则，避免同一份认知进两遍上下文。
					const includeAnchor = !hasAnchorBlock(request);
					const cached = state.sliceCache;
					const reusable =
						Boolean(cached) &&
						cached.traceId === traceId &&
						cached.text === text &&
						cached.includeAnchor === includeAnchor &&
						Date.now() - cached.at < SLICE_TTL;
					const slice = reusable
						? cached.value
						: await buildCognitionSlice(state.api, { text, config: state.config, includeAnchor });
					if (!reusable) {
						state.sliceCache = { traceId, text, includeAnchor, value: slice, at: Date.now() };
					}
					if (slice.text) {
						injectSystemBlock(
							request,
							[
								'<cognition_slice>',
								includeAnchor
									? '以下认知按层级组织：核心认知（Agent 设定与用户画像）→ 类规则 → 基础规则。把它当作执行背景，不要逐条复述；与当轮明确指令冲突时，以当轮指令为准。'
									: '以下为类规则与基础规则；核心认知（Agent 设定与用户画像）已在上方 <memory_anchor> 中，不重复。把它当作执行背景，不要逐条复述；与当轮明确指令冲突时，以当轮指令为准。',
								'',
								slice.text,
								'</cognition_slice>',
							].join('\n'),
							'<cognition_slice',
						);
					}
				} else {
					await injectAnchor(state.api, request, state.config.evolve.maxAnchorChars);
				}
			} catch (err) {
				report(err, '注入认知切片失败');
			}
			try {
				scanInstruction(request, traceId);
			} catch (err) {
				report(err, '用户指令记录失败');
			}
			return undefined;
		});

		add('onToolCall', (event, ctx) => {
			if (getActiveRun(ctx)?.subagent === true) return undefined;
			try {
				trackToolCall(event, state.traceId);
			} catch (err) {
				report(err, '工具事实记录失败');
			}
			return undefined;
		});

		add('onToolResult', (event, result, ctx) => {
			if (getActiveRun(ctx)?.subagent === true) return undefined;
			try {
				// 任务状态机已经收口为 task_end 的 tools_used；有任务时不再逐条记工具参数。
				const skipRecord = Boolean(getActiveRun(ctx)?.taskId);
				trackToolResult(state.api, state.config, event, result, state.traceId, skipRecord);
			} catch (err) {
				report(err, '工具结果记录失败');
			}
			return undefined;
		});
	};

	const watchConfig = () => {
		state.api.events.on('modify', (file) => {
			if (String(file?.path ?? '') !== configPath(state.app)) return;
			void loadConfig(state.app)
				.then((config) => {
					state.config = config;
					state.sliceCache = null;
					emitMemory({ type: 'config', config });
				})
				.catch((err) => report(err, '重载配置失败'));
		});
	};

	state.stop = () => {
		for (const dispose of state.disposers.splice(0)) {
			try {
				dispose();
			} catch {
				/* 已失效 */
			}
		}
		try {
			state.userTracker?.stop();
		} catch {
			/* 已失效 */
		}
		try {
			state.clusterer?.stop();
		} catch {
			/* 已失效 */
		}
		state.running = false;
		if (store()?.api === api) setStore(null);
	};

	// 图谱或配置变化时立即作废切片缓存，不必等 60 秒 TTL 过期。
	state.disposers.push(
		onMemoryEvent((event) => {
			const type = String(event?.type ?? '');
			if (type === 'evolved' || type === 'evolve-rollback' || type === 'evolve-rollback-done' || type === 'config') {
				state.sliceCache = null;
			}
		}),
	);

	setStore(state);

	void (async () => {
		try {
			await ensureMemoryLayout(state.app);
			const existing = await readJsonFile(state.app, configPath(state.app), null);
			state.config = existing ? await loadConfig(state.app) : await saveConfig(state.app, {});
			await ensureAnchor(state.app);
			state.clusterer = createClusterer(state.api, getConfig);
			await state.clusterer.restore().catch((err) => report(err, '恢复聚类状态失败'));
			installHooks();
			watchConfig();
			state.userTracker = createUserTracker(state.api, getConfig, (event) =>
				state.clusterer?.ingest(event),
			);
			state.running = true;
			emitMemory({ type: 'started', startedAt: state.startedAt });
		} catch (err) {
			report(err, '记忆引擎启动失败');
		}
	})();

	return state;
}

export function stopMemoryEngine() {
	const current = store();
	if (current?.stop) current.stop();
	setStore(null);
}

export function isMemoryEngineRunning() {
	return Boolean(store()?.running);
}

export function getMemoryConfig() {
	return store()?.config ?? null;
}

export async function getMemorySnapshot(api) {
	const app = api?.app ?? store()?.app;
	if (!app) throw new Error('缺少 app');
	const config = await loadConfig(app);
	const anchor = await ensureAnchor(app);
	const [agentRows, userRows, gatekeeperRows, evolutionRows, clusterRows] = await Promise.all([
		readTrack(app, 'agent'),
		readTrack(app, 'user'),
		recentGatekeeper(app, 30),
		recentEvolutions(app, 30),
		recentClusters(app, 60),
	]);
	const current = store();
	return {
		running: Boolean(current?.running),
		startedAt: current?.startedAt ?? 0,
		lastError: current?.lastError ?? '',
		config,
		anchor,
		counts: countRows(agentRows, userRows),
		gatekeeper: gatekeeperRows,
		evolutions: evolutionRows,
		clusters: clusterRows,
		logs: {
			user: userRows.slice(-60).reverse(),
			agent: agentRows.slice(-60).reverse(),
		},
	};
}
