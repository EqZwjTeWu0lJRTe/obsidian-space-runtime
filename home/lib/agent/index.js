// Vault Agent 收束层：会话、系统提示、工具选择、压缩、事件与插话。
// 内核只跑标准循环；这里提供 pi 风格的 harness：有状态会话 + 渐进式技能 + 提示词模板 + 压缩 + steering。

import { buildSystemPrompt } from './prompt.js';
import { completeCompaction, compactMessages, messageFingerprint, planCompaction, slideToBudget } from './compaction.js';
import { rebuildContextAfterCompact } from './context.js';
import {
	BACKGROUND_COMPACT_TRIGGER,
	DEFAULT_BUDGET,
	MAX_KEEP_RATIO,
	clampKeepRecent,
	loadAgentConfig,
	resolveBudget,
} from './budget.js';
import { bindRunSignal, createEmitter, setActiveRun } from './events.js';
import { createRunGuard, isRetryableError, sleepWithSignal } from './retry.js';
import {
	appendCompaction,
	appendNode,
	branchHeads,
	branchOutline,
	createBranch as createSessionBranch,
	listSessions,
	openSession,
	persistDelta,
	readLastSession,
	readSessionEntries,
	renameSession as renameSessionFile,
	restoreSessionPath,
	sessionFilePath,
	startSession,
	switchBranch as switchSessionBranch,
	writeLastSession,
} from './sessions.js';
import {
	buildHandoff,
	clearPendingHandoff,
	readPendingHandoff,
	takeHandoff,
	writePendingHandoff,
} from './handoff.js';
import { generateSessionTitle } from './titling.js';
import { expandTemplate, listTemplates } from './templates.js';
import { listSkills } from './skills.js';
import { listMcpServers, syncMcpTools } from './mcp.js';
import { beginTask } from '../memory/tasks.js';
import { REFLECTION_SYSTEM, createTaskLifecycle } from './lifecycle.js';
import { currentEnvironment, snapshotEnvironment } from './env.js';
import { flat } from './text.js';
import { RESIDENT_TOOL_NAMES } from './tool-registry.js';
import { createProgressiveState, injectLoadedTools } from './progressive-tools.js';
import { buildArchitecturePrompt } from './evolve/architecture.js';
import { markSurgeryPending, rollbackSurgery, surgerySummary } from './tool-surgery.js';
import {
	hydrateLongPlan,
	longPlanLedger,
	normalizeCheckpointMessages,
	removeCheckpoint,
	resumeBlock,
	taskFromCheckpoint,
} from './checkpoint.js';

// 首轮只挂常驻工具；其余工具经 load_tools 注入尾部，保护 KV cache 前缀。
const DEFAULT_TOOLS = [...RESIDENT_TOOL_NAMES];

// 轻问答：没有执行实质工具、回复也不长时，跳过额外的反思模型调用。
// task_start / task_end / load_tools 只做登记，不算实质操作。
const LIGHT_TOOLS = new Set(['task_start', 'task_end', 'load_tools', 'plan_select', 'plan_done', 'plan_skip']);
const LIGHT_MAX_CHARS = 600;

// 用户输入上限：超过这个字符数就落盘，只把头尾和路径交给模型。
// 6,000 字符约相当于一次 3–4k token 的粘贴；再长基本都是在整段贴文件。
const INPUT_INLINE_CHARS = 6000;
const INPUT_PREVIEW_HEAD = 2000;
const INPUT_PREVIEW_TAIL = 1000;

function isLightTurn(run, result, maxChars = LIGHT_MAX_CHARS) {
	if (!result || result.stopped !== 'done') return false;
	if (run?.compaction) return false;
	const content = String(result.content ?? '').trim();
	if (!content || content.length > maxChars) return false;
	for (const name of run?.toolsUsed ?? []) {
		if (!LIGHT_TOOLS.has(name)) return false;
	}
	return true;
}

function taskBootstrap(task) {
	if (!task) return '';
	return [
		'<task_bootstrap>',
		'这是任务型对话。纯问答（不读写文件、不需要工具）可以直接回答，系统会自动补记；执行任务前必须调用 task_start，填写 goal（一句话目标）与 plan / steps（2–4 步）。',
		'steps 是有向无环图：每步 {id,text,dependsOn}，顺序步骤把前置 id 写进 dependsOn，能并行的才留空。字符串 plan 按线性链处理。',
		'计划图推进：完成当前步骤调用 plan_done（step_id），必须跳过时用 plan_skip 说明原因；多个步骤同时就绪、写操作被拦截时，先用 plan_select 选定当前步骤。所有步骤 done / skipped 后 task_end 才放行。',
		'信息不足时最多先做 2 次只读探查（readFile / listFiles / searchFiles / run_vault_shell），之后必须先登记；超过预算的调用会被拦截。',
		'未调用 task_start 前不能写文件，也不能派遣子 Agent。每次调用工具都必须带 reason。执行任务的轮次结束时系统会拦截并要求调用 task_end；纯问答由系统自动收尾。',
		'</task_bootstrap>',
	].join('\n');
}

function stripSystem(messages) {
	return (Array.isArray(messages) ? messages : []).filter((message) => message && message.role !== 'system');
}

function currentFolder(app) {
	const file = app.workspace.getActiveFile?.();
	if (!file || typeof file.path !== 'string') return '';
	const index = file.path.lastIndexOf('/');
	return index < 0 ? '' : file.path.slice(0, index);
}

function sessionInfo(session) {
	if (!session) return null;
	return {
		id: session.id,
		title: session.title,
		titleSource: session.titleSource ?? 'default',
		createdAt: session.createdAt,
		updatedAt: session.updatedAt,
		cwd: session.cwd,
		summary: session.summary,
		messageCount: session.messages.length,
		leafId: session.leafId ?? '',
		branches: branchHeads(session),
		tree: branchOutline(session),
	};
}

/** FNV-1a：超长输入落盘文件名用，只求稳定不占位。 */
function inputFingerprint(text) {
	let hash = 2166136261;
	const value = String(text ?? '');
	for (let i = 0; i < value.length; i += 1) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(16);
}

/** 不同 provider 的用量字段名不同；统一成 prompt / completion / total。 */
function usageInfo(usage) {
	if (!usage || typeof usage !== 'object') return null;
	const prompt = Number(usage.prompt_tokens ?? usage.input_tokens) || 0;
	const completion = Number(usage.completion_tokens ?? usage.output_tokens) || 0;
	const total = Number(usage.total_tokens) || prompt + completion;
	if (!prompt && !completion && !total) return null;
	return { prompt, completion, total };
}

/**
 * 模块求值时间戳。widget 自带的 import 图与 `api.import` 的缓存是两个独立模块实例，
 * 函数引用永远不相等；用它判断「模块是否真的重新求值过」，热更新兜底才不会每次提交都换实例。
 */
export const AGENT_MODULE_STAMP = Date.now();

/**
 * 创建有状态的 Vault Agent。同一个实例串行运行；运行中可 steer / followUp。
 * @param {object} api 带 app 与 agent 的宿主 api（widget / system 组件均可）
 * @param {object} [options]
 */
export function createVaultAgent(api, options = {}) {
	const app = options.app ?? api?.app ?? api;
	const runtime = api?.agent;
	if (!app || !runtime) throw new Error('createVaultAgent 需要带 app 与 agent 的宿主 api');

	// 显式传入 tokenBudget 的调用方（测试 / 子 Agent）锁定预算，不被 agent-config.json 覆盖。
	const explicitBudget = Number(options.tokenBudget);
	const budgetLocked = Number.isFinite(explicitBudget) && explicitBudget > 0;
	const explicitKeep = Number(options.keepRecentTokens);
	const explicitKeepTokens = Number.isFinite(explicitKeep) && explicitKeep > 0 ? Math.max(1000, explicitKeep) : null;
	const initialBudget = resolveBudget(DEFAULT_BUDGET);
	const settings = {
		tools: Array.isArray(options.tools) && options.tools.length > 0 ? [...options.tools] : [...DEFAULT_TOOLS],
		maxSteps: Math.max(1, Math.min(32, Number(options.maxSteps) || 12)),
		tokenBudget: budgetLocked ? Math.max(1000, explicitBudget) : initialBudget.effectiveBudget,
		keepRecentTokens: clampKeepRecent(
			explicitKeepTokens ?? initialBudget.keepRecentTokens,
			budgetLocked ? Math.max(1000, explicitBudget) : initialBudget.effectiveBudget,
		),
		model: options.model,
		temperature: options.temperature,
		systemExtra: String(options.systemExtra ?? ''),
		compactionModel: String(options.compactionModel ?? '').trim(),
		source: String(options.source ?? 'user').trim() || 'user',
		budgetLocked,
		explicitKeepTokens,
		explicitAutoCompactKeep: Number.isFinite(Number(options.autoCompactKeepTokens)),
	};
	const ratio = Number(options.autoCompactRatio);
	settings.autoCompactRatio = Number.isFinite(ratio)
		? Math.max(0, Math.min(0.98, ratio))
		: BACKGROUND_COMPACT_TRIGGER;
	settings.autoCompactKeepTokens = Math.max(
		1000,
		Number(options.autoCompactKeepTokens) || settings.keepRecentTokens,
	);
	settings.autoCompactIntervalMs = Math.max(0, Number(options.autoCompactIntervalMs) || 60000);
	settings.idleTimeoutMs = Math.max(30000, Number(options.idleTimeoutMs) || 180000);
	settings.totalTimeoutMs = Math.max(settings.idleTimeoutMs, Number(options.totalTimeoutMs) || 900000);
	settings.lightTurns = options.lightTurns !== false;
	settings.lightTurnMaxChars = Math.max(80, Number(options.lightTurnMaxChars) || LIGHT_MAX_CHARS);
	const retries = Number(options.maxRetries ?? 2);
	settings.maxRetries = Number.isFinite(retries) ? Math.max(0, Math.min(3, retries)) : 2;
	// 单轮步数用完后自动续跑几轮；0 表示保持旧行为（到步数上限就停）。
	const continuations = Number(options.maxContinuations);
	settings.maxContinuations = Number.isFinite(continuations) ? Math.max(0, Math.min(5, continuations)) : 3;
	settings.retryDelays = Array.isArray(options.retryDelays) && options.retryDelays.length > 0
		? options.retryDelays.map((ms) => Math.max(0, Number(ms) || 0))
		: [1200, 3000, 6000];

	const emitter = createEmitter();
	const state = {
		session: null,
		busy: false,
		starting: false,
		controller: null,
		run: null,
		followUps: [],
		compacting: false,
		compactTask: null,
		autoCompactAt: 0,
		// 预算配置与本次请求的上下文占用；灵动岛据此显示 Idle / Compacting / Ready / Compacted。
		budget: initialBudget,
		budgetPath: '',
		budgetError: '',
		context: null,
		precompact: null,
		systemTokens: 0,
		toolTokens: 0,
		lastUsage: null,
		// 字符估算与真实 tokenizer 的比值；用最近几轮的真实 usage 平滑校正。
		tokenScale: 1,
		titleJobs: new WeakMap(),
	};

	/** 空闲压缩可能正改写会话数组；开始新一轮/切会话前先等它落定。 */
	async function waitCompaction() {
		const task = state.compactTask;
		if (!task) return;
		try {
			await task;
		} catch {
			/* 失败已由发起方处理 */
		}
	}

	/** 记录上次会话；失败不影响当前轮，只影响下次启动恢复。 */
	async function touchLastSession(session) {
		if (!session?.id) return;
		try {
			await writeLastSession(app, session);
		} catch {
			/* 静默失败 */
		}
	}

	function resetSessionMetrics() {
		state.systemTokens = 0;
		state.toolTokens = 0;
		state.lastUsage = null;
		state.context = null;
		resetPrecompact();
	}

	function resetPrecompact() {
		state.precompact = null;
	}

	/**
	 * 读取 agent-config.json 并刷新预算；显式 tokenBudget 的调用方保持锁定。
	 * 保留量始终不超过有效工作集的 40%，避免压缩完立刻再次触发。
	 */
	async function refreshBudget() {
		if (settings.budgetLocked) {
			// 测试 / 子 Agent 显式锁预算时，诊断数据也要反映实际生效值。
			state.budget = {
				...state.budget,
				effectiveBudget: settings.tokenBudget,
				keepRecentTokens: settings.keepRecentTokens,
				keepLimit: Math.max(1000, Math.floor(settings.tokenBudget * MAX_KEEP_RATIO)),
			};
			return state.budget;
		}
		try {
			const loaded = await loadAgentConfig(app);
			state.budget = loaded.budget;
			state.budgetPath = loaded.path;
			state.budgetError = loaded.error ?? '';
			settings.tokenBudget = loaded.budget.effectiveBudget;
			const keep = clampKeepRecent(
				settings.explicitKeepTokens ?? loaded.budget.keepRecentTokens,
				loaded.budget.effectiveBudget,
			);
			settings.keepRecentTokens = keep;
			if (!settings.explicitAutoCompactKeep) {
				settings.autoCompactKeepTokens = Math.max(
					1000,
					Math.min(keep, loaded.budget.keepLimit),
				);
			}
		} catch (err) {
			state.budgetError = `读取预算配置失败：${err?.message ?? err}`;
		}
		return state.budget;
	}

	function emitSession(session) {
		if (!session || state.session !== session) return;
		emitter.emit({ type: 'session', sessionId: session.id, session: sessionInfo(session) });
	}

	/**
	 * 用模型根据上下文命名；auto 只在标题仍是占位时覆盖，force 供按钮重命名使用。
	 * 命名失败只记日志，不影响会话本身。
	 */
	function maybeModelTitle(session, options = {}) {
		if (!session) return Promise.resolve(null);
		const force = options.force === true;
		if (!force && (session.titleSource === 'user' || session.titleSource === 'model')) {
			return Promise.resolve(null);
		}
		if (!session.messages.some((message) => message.role === 'user')) return Promise.resolve(null);
		const running = state.titleJobs.get(session);
		if (running) return running;
		const job = (async () => {
			try {
				const title = await generateSessionTitle(api, session.messages);
				if (!title) return null;
				if (!force && session.titleSource === 'user') return null;
				await renameSessionFile(app, session, title, { source: 'model' });
				emitSession(session);
				return title;
			} catch (err) {
				console.warn('[agent] 会话命名失败', err);
				return null;
			} finally {
				state.titleJobs.delete(session);
			}
		})();
		state.titleJobs.set(session, job);
		return job;
	}

	async function createSession(sessionOptions = {}) {
		state.session = await startSession(app, {
			title: sessionOptions.title,
			cwd: sessionOptions.cwd ?? currentFolder(app),
		});
		resetSessionMetrics();
		await touchLastSession(state.session);
		emitter.emit({ type: 'session', sessionId: state.session.id, session: sessionInfo(state.session) });
		return sessionInfo(state.session);
	}

	/**
	 * 首次提交时按需建会话：优先续上次会话，文件已删/损坏再开新的。
	 * 懒恢复而不是挂载即恢复，避免热重载时和旧实例的收尾写入抢同一个 JSONL。
	 */
	async function ensureSession() {
		if (state.session) return;
		const saved = await readLastSession(app).catch(() => null);
		if (saved?.id) {
			try {
				const session = await openSession(app, saved.id);
				if (session) {
					state.session = session;
					resetSessionMetrics();
					emitter.emit({ type: 'session', sessionId: session.id, session: sessionInfo(session) });
					await touchLastSession(session);
					return;
				}
			} catch {
				/* 上次会话不可用，退回新会话 */
			}
		}
		await createSession();
	}

	async function newSession(sessionOptions = {}) {
		if (state.busy || state.starting) throw new Error('运行中不能新建会话');
		await waitCompaction();
		// 硬换会话不继承任何东西；上一任务留下的待用交接块一并清掉。
		await clearPendingHandoff(app);
		return createSession(sessionOptions);
	}

	/**
	 * 新任务（保留摘要）：读上一任务的 task_end 生成 <previous_task>，换一个新会话。
	 * 旧会话与 JSONL 不动，可随时回查；摘要只在新会话第一条用户消息里注入一次。
	 */
	async function newTask(options = {}) {
		if (state.busy || state.starting) throw new Error('运行中不能开始新任务');
		await waitCompaction();
		const previous = state.session;
		let handoff = options.handoff === false ? null : await buildHandoff(app, { session: previous });
		// 连点两次「新任务」时当前会话还是空的、没有新卷宗：沿用上一次挂起的摘要。
		if (!handoff && previous) {
			const pending = await readPendingHandoff(app).catch(() => null);
			if (pending?.sessionId === previous.id) handoff = pending;
		}
		const summary = handoff
			? {
					source: handoff.source,
					taskId: handoff.taskId,
					goal: handoff.goal,
					at: handoff.at,
					chars: handoff.chars,
				}
			: null;
		const info = await createSession({
			title: options.title ?? (handoff?.goal ? `新任务 · ${flat(handoff.goal, 18)}` : undefined),
			cwd: options.cwd,
		});
		if (handoff) await writePendingHandoff(app, { ...handoff, sessionId: info.id });
		emitter.emit({ type: 'handoff', sessionId: info.id, handoff: summary });
		return { ...info, handoff: summary };
	}

	async function open(id) {
		if (state.busy || state.starting) throw new Error('运行中不能切换会话');
		await waitCompaction();
		if (!id) return newSession();
		const session = await openSession(app, id);
		if (!session) throw new Error(`会话不存在：${id}`);
		state.session = session;
		resetSessionMetrics();
		emitter.emit({ type: 'session', sessionId: session.id, session: sessionInfo(session) });
		await touchLastSession(session);
		queueMicrotask(() => {
			void maybeIdleCompact();
		});
		return sessionInfo(session);
	}

	/**
	 * 带超时与重试的模型调用。
	 * 只有「这一轮还没执行过任何工具」时才重试，避免重复写文件；
	 * 重试前发 retrying 事件，界面清掉失败那次的半截流式文本。
	 */
	async function runGuarded(run, params) {
		for (let attempt = 0; ; attempt += 1) {
			const guard = createRunGuard({
				parentSignal: state.controller?.signal,
				idleTimeoutMs: settings.idleTimeoutMs,
				totalTimeoutMs: settings.totalTimeoutMs,
				lastActivity: () => run.lastActivity || Date.now(),
			});
			run.signal = guard.signal;
			const unbind = bindRunSignal(run, guard.signal);
			const toolsBefore = run.toolsUsed instanceof Set ? run.toolsUsed.size : 0;
			try {
				return await runtime.run({ ...params, signal: guard.signal });
			} catch (err) {
				const reason = guard.reason();
				if (reason === 'idle') {
					throw new Error(
						`本轮超过 ${Math.round(settings.idleTimeoutMs / 1000)} 秒没有新进展，已中止。可以重试，或把任务拆小一点。`,
					);
				}
				if (reason === 'total') {
					throw new Error(
						`本轮超过 ${Math.round(settings.totalTimeoutMs / 60000)} 分钟仍未完成，已中止。可以重试，或把任务拆小一点。`,
					);
				}
				if (state.controller?.signal.aborted) throw err;
				const usedTools = (run.toolsUsed?.size ?? 0) > toolsBefore;
				if (attempt >= settings.maxRetries || usedTools || !isRetryableError(err)) throw err;
				const delay = settings.retryDelays[Math.min(attempt, settings.retryDelays.length - 1)];
				run.emit({
					type: 'retrying',
					attempt: attempt + 1,
					max: settings.maxRetries,
					delayMs: delay,
					message: flat(err?.message ?? String(err), 160),
				});
				await sleepWithSignal(delay, state.controller?.signal);
			} finally {
				unbind();
				guard.dispose();
			}
		}
	}

	/** 收尾反思：主循环结束后再跑一轮，工具只允许 task_end。 */
	async function reflectTurn({ run, result, system }) {
		const lifecycle = run.lifecycle;
		const begun = await lifecycle.beginReflection();
		if (!begun) return;
		const messages = stripSystem(result.messages);
		messages.push({ role: 'user', content: lifecycle.dossier(result.content) });
		const reflection = await runGuarded(run, {
			system: `${system}\n\n<reflection_mode>\n${REFLECTION_SYSTEM}\n</reflection_mode>`,
			messages,
			tools: ['task_end'],
			model: settings.model,
			temperature: settings.temperature,
			maxSteps: 2,
			tokenBudget: settings.tokenBudget,
		});
		if (!lifecycle.ended) {
			// 模型仍只回文本：用卷宗自动收尾，不再重试，避免死循环。
			await lifecycle.fallbackFinish({
				reason: '模型未调用 task_end',
				summary: flat(reflection.content, 180),
				stopped: result.stopped,
			});
		}
	}

	/**
	 * 超长用户输入落盘：完整原文写进 agent-cache，只把头尾 + 路径交给模型。
	 * 和工具结果落盘同一思路；落盘失败时也必须截断，不能把整段粘贴放行。
	 */
	async function guardUserInput(text) {
		const value = String(text ?? '');
		if (value.length <= INPUT_INLINE_CHARS) return value;
		let path = '';
		try {
			const pointer = await runtime.utils.toFilePointer(value, {
				name: `user-input-${Date.now()}-${inputFingerprint(value)}`,
			});
			path = String(pointer?.path ?? '');
		} catch (err) {
			console.warn('[agent] 用户输入落盘失败', err);
		}
		const head = value.slice(0, INPUT_PREVIEW_HEAD);
		const tail = value.slice(-INPUT_PREVIEW_TAIL);
		const omitted = Math.max(0, value.length - head.length - tail.length);
		const where = path ? `完整内容：${path}` : '完整内容未能落盘';
		const readHint = path ? `；需要中段时用 readFile 分段读取 ${path}` : '';
		return [
			`[用户输入过长，已截断] 原文 ${value.length} 字符，${where}。`,
			`以下保留开头 ${head.length} 字符与末尾 ${tail.length} 字符；中间省略 ${omitted} 字符${readHint}。`,
			'',
			head,
			'',
			`…（中间省略 ${omitted} 字符）…`,
			'',
			tail,
		].join('\n');
	}

	async function runTurn(text, meta = {}) {
		// 配置可能被用户改了；每轮开始前刷新一次预算（显式锁定预算的实例直接返回）。
		await refreshBudget();
		const session = state.session;
		const trigger = meta?.trigger ?? null;
		const checkpoint = meta?.checkpoint ?? null;
		// 回滚后的自动恢复说明：随首条用户消息交给模型，避免它重复已回滚的改动。
		const recoveryNote = String(meta?.note ?? '').trim();
		let mainStored = false;
		// 失败 / 中止会给会话补一条 assistant 标记，避免历史停在一条没有回答的 user 上。
		const noteFailure = async (content) => {
			try {
				appendNode(session, { role: 'assistant', content });
				await persistDelta(app, session, session.messages);
				await touchLastSession(session);
			} catch (persistErr) {
				console.warn('[agent] 失败标记落盘失败', persistErr);
			}
		};
		// 任务目标与界面仍用原文；真正进了会话、发给模型的是 guard 后的版本。
		let delivered = await guardUserInput(text);
		// 新任务的交接摘要只贴在新会话的第一条用户消息尾部，不影响 system 前缀缓存。
		try {
			const handoff = await takeHandoff({ app, session });
			if (handoff?.text) delivered = `${delivered}\n\n${handoff.text}`;
		} catch (err) {
			console.warn('[agent] 读取交接摘要失败', err);
		}
		if (recoveryNote) delivered = `${delivered}\n\n<auto_recovery>\n${recoveryNote}\n</auto_recovery>`;
		appendNode(session, { role: 'user', content: delivered });
		await persistDelta(app, session, session.messages);

		const background = settings.source === 'background';
		// 被动意图唤起的一轮记成 environment，避免 Agent 轨里把环境触发误读成用户输入。
		const source = trigger?.kind === 'passive-intent' ? 'environment' : settings.source;
		const environment = background ? null : currentEnvironment(api);
		const snapshots = background ? [] : snapshotEnvironment(3);
		emitter.emit({
			type: 'turn-start',
			sessionId: session.id,
			text,
			environment,
			snapshots,
			trigger,
			session: sessionInfo(session),
		});

		// 断点恢复沿用原 task_id 与计划；普通轮次只建任务对象，等 task_start 再落盘。
		const task = checkpoint
			? taskFromCheckpoint(checkpoint, session.id)
			: await beginTask(api, {
					text,
					source,
					sessionId: session.id,
					environment,
					snapshots,
					trigger,
					deferWrite: true,
					preflight: false,
					chars: text.length,
				}).catch((err) => {
					console.warn('[agent] 任务规划失败', err);
					return null;
				});

		const controller = new AbortController();
		state.controller = controller;
		const run = {
			steering: [],
			compaction: null,
			taskId: task?.taskId ?? '',
			sessionId: session.id,
			startedAt: task?.startedAt ?? Date.now(),
			goal: task?.goal ?? '',
			planItems: Array.isArray(task?.planItems) ? [...task.planItems] : [],
			planNodes: Array.isArray(task?.planNodes) ? task.planNodes : [],
			activeStep: String(task?.activeStep ?? ''),
			liveMessages: null,
			stepResults: new Map(),
			longPlan: null,
			lifecycle: null,
			toolsUsed: new Set(),
			toolErrors: [],
			tokenBudget: settings.tokenBudget,
			toolSteps: new Map(),
			toolNames: new Map(),
			toolSigs: new Map(),
			toolResults: [],
			lastToolSig: '',
			lastToolCallId: '',
			repeatCount: 0,
			elided: new Set(),
			progressive: createProgressiveState(settings.tools),
			pendingNotes: [],
			architecturePrompt: '',
			architectureNoted: false,
			lastActivity: Date.now(),
			emit(event) {
				this.lastActivity = Date.now();
				emitter.emit({ sessionId: session.id, ...event });
			},
			async handleRequest(request) {
				const out = {};
				let messages = request.messages;
				// 长任务：计划文件刚勾完一步 → 只把目标、已完成与当前步骤发给模型。
				if (this.longPlan?.collapsePending) {
					const ledger = longPlanLedger(this.longPlan);
					if (ledger) {
						// 内核把 system 放在 messages[0]；替换历史时必须原样保留。
						const system = Array.isArray(request.messages)
							? request.messages.find((message) => message?.role === 'system')
							: null;
						messages = system ? [system, ...ledger] : ledger;
						this.longPlan.collapsePending = false;
						this.emit({
							type: 'plan-collapse',
							completed: this.longPlan.completedCount,
							total: this.longPlan.total,
							current: this.longPlan.currentStep,
						});
					}
				}
				// 已载入工具的 Schema 只追加在 tools 末尾，不动常驻前缀。
				const injected = injectLoadedTools(this, request);
				if (injected?.tools) out.tools = injected.tools;
				if (this.steering.length > 0) {
					messages = [...(messages ?? [])];
					while (this.steering.length > 0) {
						const line = this.steering.shift();
						const delivered = await guardUserInput(line);
						messages.push({ role: 'user', content: `[插话] ${delivered}` });
						this.emit({ type: 'steer-applied', text: delivered });
					}
				}
				// 系统提示追加：架构修复待办只在首轮给一次；自举工具安装 / 回滚提示即时合并。
				// 反思阶段只放行 task_end，提示留到下一轮主循环再给。
				if (!this.lifecycle?.reflecting) {
					const notes = [];
					if (!this.architectureNoted) {
						this.architectureNoted = true;
						if (this.architecturePrompt) notes.push(this.architecturePrompt);
					}
					if (Array.isArray(this.pendingNotes) && this.pendingNotes.length > 0) {
						notes.push(...this.pendingNotes.splice(0));
					}
					if (notes.length > 0) {
						const list = Array.isArray(messages) ? [...messages] : [];
						const at = list.findIndex((message) => message?.role === 'system');
						if (at >= 0) {
							const current = typeof list[at].content === 'string' ? list[at].content : String(list[at].content ?? '');
							list[at] = { ...list[at], content: `${current}\n\n${notes.join('\n\n')}` };
						} else {
							list.unshift({ role: 'system', content: notes.join('\n\n') });
						}
						messages = list;
					}
				}
				if (messages && messages !== request.messages) out.messages = messages;
				// 收窄后同步给存档层，避免 checkpoint 又拿回完整历史。
				this.liveMessages = messages;
				return Object.keys(out).length > 0 ? out : undefined;
			},
			/**
			 * 请求级预算观察：按「对话消息预算」计算占用，85% 启动后台预压缩，
			 * 100% 应用已就绪摘要或同步回退。返回 { messages } 时用它替换请求。
			 */
			async contextPass({ messages: incoming, toolTokens = 0, step = 0 } = {}) {
				if (!Array.isArray(incoming) || incoming.length === 0) return null;
				// 反思回合只允许 task_end，子 Agent 有独立预算，不做主上下文压缩。
				if (this.lifecycle?.reflecting || this.subagent) return null;
				let estimate = 0;
				let systemTokens = 0;
				try {
					estimate = runtime.utils.estimateTokens(incoming) || 0;
					const systemMessages = incoming.filter((message) => message?.role === 'system');
					if (systemMessages.length > 0) systemTokens = runtime.utils.estimateTokens(systemMessages) || 0;
				} catch {
					return null;
				}
				const overhead = Math.max(0, systemTokens) + Math.max(0, Number(toolTokens) || 0);
				const budget = Math.max(1000, Number(settings.tokenBudget) || 1000);
				const messageBudget = Math.max(1000, budget - overhead);
				const conversation = Math.max(0, estimate - systemTokens);
				const ratio = messageBudget > 0 ? conversation / messageBudget : 0;
				state.systemTokens = systemTokens;
				state.context = {
					used: estimate,
					conversation,
					overhead,
					budget,
					messageBudget,
					ratio,
					step: Number(step) || 0,
					at: Date.now(),
				};
				this.emit({ type: 'context', ...state.context });
				const trigger = settings.autoCompactRatio > 0 ? settings.autoCompactRatio : 1;
				if (ratio >= 1) {
					const out = await this.applyCompaction({ messages: incoming, messageBudget });
					if (out?.messages) return out;
					// 第二层无法再压缩（例如历史太短）时，第三层直接滑窗丢弃最旧消息。
					const slid = slideToBudget({ runtime, messages: incoming, messageBudget });
					if (slid.changed) {
						this.emit({
							type: 'compaction',
							compacted: false,
							reason: 'slide',
							dropped: slid.dropped,
							tokensBefore: slid.tokensBefore,
							tokensAfter: slid.tokensAfter,
							budget: settings.tokenBudget,
						});
						return { messages: slid.messages };
					}
				} else if (ratio >= trigger) {
					this.startPrecompact({ messageBudget });
				}
				return null;
			},
			/** 85% 触发的单飞预压缩：只允许一个任务，摘要完成后等 100% 再应用。 */
			startPrecompact({ messageBudget }) {
				if (!state.session) return false;
				const current = state.precompact;
				if (current?.status === 'running') return false;
				if (current?.status === 'ready' && current.sessionId === state.session.id) return false;
				const keepRecentTokens = Math.max(
					1000,
					Math.min(settings.autoCompactKeepTokens, Math.floor(messageBudget * MAX_KEEP_RATIO)),
				);
				const plan = planCompaction({
					runtime,
					messages: state.session.messages,
					keepRecentTokens,
				});
				if (!plan.ok) return false;
				const sessionId = state.session.id;
				const fingerprint = plan.fingerprint;
				const previousSummary = state.session.summary ?? '';
				state.precompact = {
					status: 'running',
					sessionId,
					fingerprint,
					keepRecentTokens,
					startedAt: Date.now(),
					plan: null,
					out: null,
				};
				this.emit({ type: 'precompact', state: 'running', budget: settings.tokenBudget, keepRecentTokens });
				const promise = completeCompaction({
					runtime,
					plan,
					previousSummary,
					model: settings.compactionModel || undefined,
				})
					.then((out) => {
						if (state.precompact?.sessionId !== sessionId || state.precompact?.status !== 'running') return;
						if (!out.compacted) {
							state.precompact = { status: 'idle', sessionId };
							this.emit({ type: 'precompact', state: 'discarded', reason: 'no-cut' });
							return;
						}
						state.precompact = {
							status: 'ready',
							sessionId,
							fingerprint,
							keepRecentTokens,
							plan,
							out,
							at: Date.now(),
						};
						this.emit({
							type: 'precompact',
							state: 'ready',
							budget: settings.tokenBudget,
							keepRecentTokens,
							tokensBefore: plan.tokensBefore,
						});
					})
					.catch((err) => {
						console.warn('[agent] 后台预压缩失败', err);
						if (state.precompact?.sessionId === sessionId) {
							state.precompact = { status: 'idle', sessionId };
						}
						this.emit({
							type: 'precompact',
							state: 'discarded',
							reason: 'error',
							message: flat(err?.message ?? String(err), 160),
						});
					});
				state.precompact.promise = promise;
				return true;
			},
			/** 已压缩过的会话再次超预算时，用同一份摘要替换旧前缀，避免每一步都调摘要模型。 */
			reuseCompaction(incoming) {
				const stored = this.compaction;
				if (!stored?.summaryMessage || typeof stored.cut !== 'number') return null;
				if (stored.sessionId && stored.sessionId !== (state.session?.id ?? '')) return null;
				const conversation = incoming.filter((message) => message?.role !== 'system');
				const prefix = conversation.slice(0, stored.cut);
				if (messageFingerprint(prefix) !== stored.fingerprint) return null;
				const system = incoming.find((message) => message?.role === 'system') ?? null;
				const tail = conversation.slice(stored.cut);
				return system ? [system, stored.summaryMessage, ...tail] : [stored.summaryMessage, ...tail];
			},
			/** 100%：指纹匹配就应用预压缩结果；否则丢弃并同步压缩，绝不卡住请求。 */
			async applyCompaction({ messages: incoming, messageBudget }) {
				const reused = this.reuseCompaction(incoming);
				if (reused) {
					// 复用旧摘要后仍可能因为尾部增长而超预算，第三层再兜一次底。
					const slid = slideToBudget({ runtime, messages: reused, messageBudget });
					return { messages: slid.messages };
				}
				const system = incoming.find((message) => message?.role === 'system') ?? null;
				const conversation = incoming.filter((message) => message?.role !== 'system');
				const sessionId = state.session?.id ?? '';
				const ready = state.precompact;
				if (ready?.status === 'ready' && ready.sessionId === sessionId) {
					const prefix = conversation.slice(0, ready.plan.cut);
					if (messageFingerprint(prefix) === ready.fingerprint) {
						const summaryMessage =
							ready.out.summaryMessage ??
							ready.out.messages.find((message) => message?.role !== 'system');
						const tail = conversation.slice(ready.plan.cut);
						const next = system ? [system, summaryMessage, ...tail] : [summaryMessage, ...tail];
						let fixed = next;
						try {
							fixed = await rebuildContextAfterCompact({
								app,
								messages: next,
								emit: (event) => this.emit(event),
							});
						} catch (err) {
							console.warn('[agent] 压缩后系统提示校验失败', err);
						}
						const slid = slideToBudget({ runtime, messages: fixed, messageBudget });
						fixed = slid.messages;
						this.compaction = {
							messages: stripSystem(fixed),
							summary: ready.out.summary,
							summaryMessage,
							cut: ready.plan.cut,
							fingerprint: ready.fingerprint,
							sessionId,
						};
						this.liveMessages = fixed;
						state.precompact = null;
						this.emit({
							type: 'compaction',
							compacted: true,
							reason: 'precompact',
							summary: ready.out.summary,
							dropped: slid.dropped,
							tokensBefore: ready.plan.tokensBefore,
							budget: settings.tokenBudget,
						});
						return { messages: fixed };
					}
					// 前缀已被用户新输入改写：丢弃这份摘要，改走同步回退。
					state.precompact = null;
					this.emit({ type: 'precompact', state: 'discarded', reason: 'stale' });
				}
				const keepRecentTokens = Math.max(
					1000,
					Math.min(settings.autoCompactKeepTokens, Math.floor(messageBudget * MAX_KEEP_RATIO)),
				);
				const plan = planCompaction({ runtime, messages: incoming, keepRecentTokens });
				let out = null;
				if (plan.ok) {
					try {
						out = await completeCompaction({
							runtime,
							plan,
							previousSummary: state.session?.summary ?? '',
							model: settings.compactionModel || undefined,
						});
					} catch (err) {
						console.warn('[agent] 同步压缩失败', err);
					}
				}
				state.precompact = null;
				if (!out?.compacted) return null;
				let fixed = out.messages;
				try {
					fixed = await rebuildContextAfterCompact({
						app,
						messages: fixed,
						emit: (event) => this.emit(event),
					});
				} catch (err) {
					console.warn('[agent] 压缩后系统提示校验失败', err);
				}
				// 第二层提纯 + 保留的尾部若仍超预算，第三层滑窗兜底，保证本轮请求不超工作集。
				const slid = slideToBudget({ runtime, messages: fixed, messageBudget });
				fixed = slid.messages;
				this.compaction = {
					messages: stripSystem(fixed),
					summary: out.summary,
					summaryMessage: out.summaryMessage,
					cut: plan.cut,
					fingerprint: plan.fingerprint,
					sessionId,
				};
				this.liveMessages = fixed;
				this.emit({
					type: 'compaction',
					compacted: true,
					reason: 'budget',
					summary: out.summary,
					dropped: slid.dropped,
					tokensBefore: out.tokensBefore,
					budget: settings.tokenBudget,
				});
				return { messages: fixed };
			},
			async compact(messages, ctx) {
				// 摘要模型可能跑很久；期间持续刷新活动时间，别被空闲超时误判成卡死。
				const beat = setInterval(() => {
					this.lastActivity = Date.now();
				}, 5000);
				this.lastActivity = Date.now();
				try {
					const out = await compactMessages({
						runtime,
						messages,
						keepRecentTokens: settings.keepRecentTokens,
						summary: session.summary,
						model: settings.compactionModel || undefined,
					});
					let fixed = out.messages;
					try {
						fixed = await rebuildContextAfterCompact({
							app,
							messages: out.messages,
							emit: (event) => this.emit(event),
						});
					} catch (err) {
						console.warn('[agent] 压缩后系统提示校验失败', err);
					}
					this.compaction = { messages: stripSystem(fixed), summary: out.summary };
					this.liveMessages = fixed;
					this.emit({
						type: 'compaction',
						compacted: out.compacted,
						summary: out.summary,
						tokensBefore: ctx?.estimate ?? out.tokensBefore,
						budget: ctx?.budget ?? null,
					});
					return { messages: fixed };
				} finally {
					clearInterval(beat);
					this.lastActivity = Date.now();
				}
			},
		};
		// 控制面（快照、断言）需要宿主 app；运行对象只在这一层拿得到。
		run.app = app;
		// 断点存档记录当前分支叶，恢复时可回到同一节点。
		run.getLeafId = () => session.leafId;
		if (task) {
			// 断点恢复：按计划文件里的勾选进度重建长任务状态。
			if (task.planFile) {
				try {
					run.longPlan = await hydrateLongPlan(app, task);
				} catch (err) {
					console.warn('[agent] 读取计划文件失败', err);
				}
			}
			run.lifecycle = createTaskLifecycle(api, task, run, {
				environment,
				snapshots,
				chars: text.length,
				app,
				seedTrace: checkpoint?.trace,
			});
		}
		// 架构修复待办：运行开始时读一次；有待办时首轮请求把提示追加到 system 末尾。
		run.architecturePrompt = await buildArchitecturePrompt(app).catch((err) => {
			console.warn('[agent] 读取架构修复待办失败', err);
			return '';
		});
		state.run = run;
		const release = setActiveRun(run);

		try {
			// MCP 工具按需注册：连接失败只记录，不阻断本轮对话。
			try {
				const synced = await syncMcpTools(app, runtime);
				if (synced.servers.length > 0) run.emit({ type: 'mcp-sync', ...synced });
			} catch (err) {
				console.warn('[agent] MCP 同步失败', err);
			}
			const available = await runtime.tools();
			const allowed = settings.tools.filter((name) => available.includes(name));
			const system = await buildSystemPrompt({
				app,
				toolNames: allowed,
				cwd: session.cwd || currentFolder(app),
				sessionPath: sessionFilePath(app, session.id),
				extra: settings.systemExtra,
			});
			// 恢复时不再要求重复 task_start，改为注入断点说明与已完成步骤。
			const bootstrap = checkpoint ? '' : taskBootstrap(task);
			const resume = checkpoint
				? resumeBlock(checkpoint, { startedText: String(checkpoint.start_time ?? '') })
				: '';
			const finalSystem = [system, bootstrap, resume].filter(Boolean).join('\n\n');
			// 空闲压缩只看 session.messages；把系统提示与工具 schema 的占用单独记下来。
			try {
				state.systemTokens = runtime.utils.estimateTokens(finalSystem) || 0;
			} catch {
				state.systemTokens = 0;
			}
			const history = session.messages.slice(0, -1);
			const deadline = Date.now() + settings.totalTimeoutMs;
			let result = await runGuarded(run, {
				system: finalSystem,
				text: delivered,
				messages: history,
				tools: allowed,
				model: settings.model,
				temperature: settings.temperature,
				maxSteps: settings.maxSteps,
				tokenBudget: settings.tokenBudget,
				stream: true,
			});
			run.lifecycle?.addUsage?.(usageInfo(result.usage));
			// task_end 若在主循环里就已调用，此时补写用量，避免记录里 usage 为 null。
			await run.lifecycle?.backfillUsage?.();
			// 单轮步数用完时自动续跑，避免工具链停在半截、界面却像正常结束。
			let continued = 0;
			for (
				let round = 1;
				result.stopped === 'max-steps' && round <= settings.maxContinuations;
				round += 1
			) {
				if (controller.signal.aborted || Date.now() >= deadline) break;
				run.emit({ type: 'auto-continue', round, max: settings.maxContinuations });
				result = await runGuarded(run, {
					system: finalSystem,
					messages: stripSystem(result.messages),
					tools: allowed,
					model: settings.model,
					temperature: settings.temperature,
					maxSteps: settings.maxSteps,
					tokenBudget: settings.tokenBudget,
					stream: true,
				});
				continued = round;
				run.lifecycle?.addUsage?.(usageInfo(result.usage));
				await run.lifecycle?.backfillUsage?.();
				state.lastUsage = usageInfo(result.usage) ?? state.lastUsage;
			}
			if (result.stopped === 'max-steps') {
				const steps = settings.maxSteps * (continued + 1);
				const note = `[本轮已连续执行 ${steps} 步，达到自动续跑上限。回复「继续」会从当前进度接着做。]`;
				result.messages = [...result.messages, { role: 'assistant', content: note }];
				result.content = result.content ? `${result.content}\n\n${note}` : note;
			}
			// 只调工具、没有文字结论时也补一条收尾：历史不能停在工具结果上，
			// 否则界面看起来像「执行完就没了」，分不清是完成、中断还是仍在等待。
			if (!String(result.content ?? '').trim()) {
				const toolSteps = (result.messages ?? []).filter((message) => message?.role === 'tool').length;
				const note = `[本轮执行了 ${toolSteps} 次工具调用后结束，但没有文字回复。可能是模型没有给出结论或输出被截断；如果任务还没完成，回复「继续」接着做。]`;
				result.messages = [...result.messages, { role: 'assistant', content: note }];
				result.content = note;
			}
			state.toolTokens = Number(run.toolSchemaTokens) || 0;
			state.lastUsage = usageInfo(result.usage) ?? state.lastUsage;

			run.lifecycle?.setMainContent(result.content);
			run.lifecycle?.setStopped(result.stopped);

			if (run.compaction) await appendCompaction(app, session, run.compaction);
			const stored = stripSystem(result.messages);
			await persistDelta(app, session, stored);
			mainStored = true;
			await touchLastSession(session);

			// 主回复已落盘：先让界面拿到结果并放行输入，反思在后台继续。
			emitter.emit({
				type: 'main-done',
				sessionId: session.id,
				result: {
					content: result.content,
					stopped: result.stopped,
					usage: state.lastUsage,
					session: sessionInfo(session),
				},
			});
			// 首轮成功后异步命名；不阻塞收尾反思，失败也不影响会话。
			void maybeModelTitle(session);

			// 收尾拦截：主循环结束但还没有 task_end → 反思；轻问答直接自动收尾。
			if (run.lifecycle && !run.lifecycle.ended) {
				const light = settings.lightTurns && isLightTurn(run, result, settings.lightTurnMaxChars);
				try {
					if (light) {
						await run.lifecycle.lightFinish({
							summary: flat(result.content, 180),
							stopped: result.stopped,
						});
					} else {
						await reflectTurn({ run, result, system: finalSystem });
					}
				} catch (err) {
					if (controller.signal.aborted) throw err;
					console.warn('[agent] 收尾失败', err);
					await run.lifecycle
						.fallbackFinish({ reason: err?.message ?? String(err), stopped: result.stopped })
						.catch(() => undefined);
				}
			}

			// 工具手术：本轮改过 home/lib 或生成工具清单时转「待校验」。
			// 灵动岛导入检查通过才 close；失败则按日志回滚并自动恢复。
			let surgery = null;
			try {
				const journal = await markSurgeryPending(app, run);
				surgery = journal ? surgerySummary(journal) : null;
			} catch (err) {
				console.warn('[agent] 工具手术收尾失败', err);
			}
			// 正常收尾（含兜底反思）说明不再需要断点；失败或崩溃才保留存档。
			// 有手术日志时也保留断点，等导入校验 / 回滚后由灵动岛清理或恢复。
			if (run.taskId && (!run.lifecycle || run.lifecycle.ended) && !surgery) {
				try {
					await removeCheckpoint(app, run.taskId);
				} catch (err) {
					console.warn('[agent] 清理断点存档失败', err);
				}
			}
			const taskRecord = task?.record ?? null;
			const payload = {
				sessionId: session.id,
				content: result.content,
				stopped: result.stopped,
				toolCalls: result.toolCalls,
				messages: result.messages,
				taskId: task?.taskId ?? '',
				task: taskRecord,
				environment,
				snapshots,
				usage: state.lastUsage,
				surgery,
				session: sessionInfo(session),
			};
			emitter.emit({ type: 'turn-end', sessionId: session.id, result: payload });
			return payload;
		} catch (err) {
			if (controller.signal.aborted) {
				// 用户点「停止」和界面重载都会中止执行，但后续处理不同：
				// 前者丢弃断点并明说；后者保留断点、提示可恢复，别写成「用户停止」。
				const reloaded = Boolean(run.keepCheckpointOnAbort);
				const reason = reloaded ? '界面重新加载' : '用户中止';
				run.lifecycle?.setStopped('aborted');
				await run.lifecycle
					?.fallbackFinish({
						reason,
						stopped: 'aborted',
						summary: reloaded ? '任务因界面重新加载而中断，断点已保留。' : '任务被用户中止。',
					})
					.catch(() => undefined);
				// 用户主动取消时把本轮的代码改动回滚；界面重载则保留日志，
				// 交给下次挂载做导入校验，避免在拆卸过程中写文件。
				let surgery = null;
				if (run.taskId && !reloaded) {
					try {
						surgery = await rollbackSurgery(app, run.taskId);
					} catch (rollbackErr) {
						console.warn('[agent] 中止后回滚工具手术失败', rollbackErr);
					}
				}
				// 用户主动取消：不再恢复这次任务；插件卸载 / 热重载则保留存档。
				if (run.taskId && !reloaded) {
					await removeCheckpoint(app, run.taskId).catch(() => undefined);
				}
				if (!mainStored) {
					await noteFailure(
						reloaded
							? '[本轮已中止] 界面重新加载，执行被中断；断点已保留，可以恢复继续。'
							: surgery
								? '[本轮已中止] 用户停止了这次任务；本轮的工具修改已按手术日志回滚。'
								: '[本轮已中止] 用户停止了这次任务。',
					);
				}
				emitter.emit({
					type: 'turn-end',
					sessionId: session.id,
					result: {
						stopped: 'aborted',
						abortedReason: reloaded ? 'reload' : 'user',
						surgery,
						session: sessionInfo(session),
					},
				});
				return {
					sessionId: session.id,
					content: '',
					stopped: 'aborted',
					aborted: true,
					surgery,
					toolCalls: [],
				};
			}
			run.lifecycle?.setStopped('error');
			await run.lifecycle
				?.fallbackFinish({ reason: err?.message ?? String(err), stopped: 'error' })
				.catch(() => undefined);
			// 出错立即回滚本轮的工具手术；断点保留，灵动岛会带着错误说明自动恢复。
			let surgery = null;
			if (run.taskId) {
				try {
					surgery = await rollbackSurgery(app, run.taskId);
				} catch (rollbackErr) {
					console.warn('[agent] 出错后回滚工具手术失败', rollbackErr);
				}
			}
			if (!mainStored) {
				const reason = flat(err?.message ?? String(err), 300) || '未知错误';
				await noteFailure(
					surgery
						? `[本轮执行失败] ${reason}\n本轮的工具修改已按手术日志回滚，系统会尝试自动恢复。`
						: `[本轮执行失败] ${reason}`,
				);
			}
			emitter.emit({
				type: 'error',
				sessionId: session.id,
				message: err?.message ?? String(err),
				taskId: run.taskId,
				surgery,
				session: sessionInfo(session),
			});
			throw err;
		} finally {
			release();
			if (state.run === run) state.run = null;
			if (state.controller === controller) state.controller = null;
		}
	}

	async function runLoop(initialText, meta = {}) {
		state.busy = true;
		try {
			let text = initialText;
			let trigger = meta?.trigger ?? null;
			let checkpoint = meta?.checkpoint ?? null;
			let note = String(meta?.note ?? '').trim();
			let result = null;
			for (;;) {
				result = await runTurn(text, { trigger, checkpoint, note });
				// 断点只作用于恢复后的第一轮；追加输入回到普通任务。
				checkpoint = null;
				note = '';
				if (result?.stopped === 'aborted') break;
				if (state.followUps.length === 0) break;
				const next = state.followUps.shift();
				const nextText = typeof next === 'string' ? next : String(next?.text ?? '');
				if (!nextText.trim()) break;
				const expanded = await expandTemplate(app, nextText);
				text = expanded.text;
				// 触发来源只属于被它唤起的那一轮；追加 / 插话回到普通用户输入。
				trigger = next && typeof next === 'object' ? next.trigger ?? null : null;
			}
			return result;
		} catch (err) {
			// 主循环失败时，排队中的后续输入不会再有轮次消费；带上原文通知界面，避免静默丢失。
			const dropped = state.followUps
				.map((item) => (typeof item === 'string' ? item : String(item?.text ?? '')).trim())
				.filter(Boolean);
			state.followUps.length = 0;
			if (dropped.length > 0) {
				emitter.emit({ type: 'queued-dropped', sessionId: state.session?.id ?? null, texts: dropped });
			}
			throw err;
		} finally {
			state.busy = false;
			state.followUps.length = 0;
			state.controller = null;
			state.run = null;
			// 空闲时预压缩：用户已经拿到回复，摘要慢一点不影响这一轮。
			queueMicrotask(() => {
				void maybeIdleCompact();
			});
		}
	}

	async function maybeIdleCompact() {
		if (state.busy || state.compacting || !state.session) return;
		// 请求内的预压缩已经在跑 / 已就绪时，等它应用，不重复调用摘要模型。
		if (state.precompact?.status === 'running' || state.precompact?.status === 'ready') return;
		if (settings.autoCompactRatio <= 0) return;
		const now = Date.now();
		if (now - state.autoCompactAt < settings.autoCompactIntervalMs) return;
		let estimate = 0;
		try {
			estimate = runtime.utils.estimateTokens(state.session.messages);
		} catch {
			return;
		}
		// 系统提示与工具 schema 不在 session.messages 里，估算时要补上。
		const overhead = Math.max(0, Number(state.systemTokens) || 0) + Math.max(0, Number(state.toolTokens) || 0);
		const estimated = Math.max(0, estimate) + overhead;
		// 上一轮的真实输入 token 已包含系统提示与工具 schema，比字符估算可靠；
		// 没有真实用量时退回估算，并用历史比值校正。
		const observed = Math.max(0, Number(state.lastUsage?.prompt) || 0);
		let overheadRatio = state.tokenScale;
		if (observed > 0 && estimated > 0) {
			const ratio = observed / estimated;
			if (Number.isFinite(ratio) && ratio > 0) {
				overheadRatio = ratio;
				const smoothed = state.tokenScale * 0.7 + ratio * 0.3;
				state.tokenScale = Math.min(4, Math.max(0.25, smoothed));
			}
		}
		// 固定开销（system 提示 + 工具 schema）每轮都在，不随压缩变小；只有对话本身
		// 才该计入压缩阈值。否则 system 7k + 工具 6k 会吃掉 28k 预算的一半，两轮就触发摘要。
		const conversation = observed > 0
			? Math.max(0, observed - overhead * overheadRatio)
			: Math.max(0, estimate * state.tokenScale);
		const messageBudget = Math.max(1000, settings.tokenBudget - overhead);
		if (conversation <= 0 || conversation < messageBudget * settings.autoCompactRatio) return;
		// 保留尾部不能超过对话预算的 40%：否则压缩完仍贴着阈值，下一轮马上又摘要一次。
		const keepRecent = Math.max(
			1000,
			Math.min(settings.autoCompactKeepTokens, Math.floor(messageBudget * 0.4)),
		);
		try {
			const out = await compactNow({ keepRecentTokens: keepRecent, reason: 'idle' });
			// 只有真的压缩了才进入冷却；历史还不够切时留给下一轮重试。
			if (out?.compacted) state.autoCompactAt = now;
		} catch (err) {
			console.warn('[agent] 空闲压缩失败', err);
		}
	}

	/** `options.trigger` 由被动意图传进来，随任务落盘并显示在 Agent 轨。 */
	async function prompt(text, options = {}) {
		const raw = String(text ?? '').trim();
		if (!raw) throw new Error('prompt 内容为空');
		const trigger = options?.trigger ?? null;
		await waitCompaction();
		if (state.busy || state.starting) {
			// 排队时保留触发来源，轮到这一条时仍能记成环境触发。
			state.followUps.push({ text: raw, trigger });
			emitter.emit({ type: 'queued', text: raw, sessionId: state.session?.id ?? null, trigger });
			return { queued: true };
		}
		// 建会话与展开模板都有 await；先占位，避免同一 tick 的第二次提交也判断为空闲。
		state.starting = true;
		try {
			await ensureSession();
			const expanded = await expandTemplate(app, raw);
			return await runLoop(expanded.text, { trigger });
		} finally {
			state.starting = false;
		}
	}

	/**
	 * 从断点存档恢复：重载存档消息并注入断点说明，沿用原 task_id 与计划。
	 * 成功或用户中止时由 runTurn 删除存档；失败则保留，供下次再恢复。
	 * options.note 会作为 <auto_recovery> 随首条消息注入（手术回滚后的自恢复说明）。
	 */
	async function resume(checkpoint, options = {}) {
		const taskId = String(checkpoint?.task_id ?? '').trim();
		if (!taskId) throw new Error('断点存档缺少 task_id');
		await waitCompaction();
		if (state.busy || state.starting) throw new Error('Agent 正在运行，暂时不能恢复断点');
		state.starting = true;
		try {
			// 优先回到存档所属会话；文件缺失时退回当前会话。
			const savedId = String(checkpoint.session_id ?? '').trim();
			if (savedId && state.session?.id !== savedId) {
				try {
					const saved = await openSession(app, savedId);
					if (saved) {
						state.session = saved;
						resetSessionMetrics();
						emitter.emit({ type: 'session', sessionId: saved.id, session: sessionInfo(saved) });
						await touchLastSession(saved);
					}
				} catch {
					/* 会话不可用：就在当前会话里恢复 */
				}
			}
			await ensureSession();
			const history = normalizeCheckpointMessages(checkpoint.messages);
			// 优先回到存档记录的分支节点，再把存档消息里尚未落成节点的尾部补上；
			// 找不到锚点时退回线性基线。runTurn 会在恢复指令前保留这段历史。
			restoreSessionPath(state.session, {
				leafId: checkpoint.leaf_id,
				messages: history,
			});
			resetSessionMetrics();
			return await runLoop('系统检测到断点，请接着刚才的状态继续执行。', {
				checkpoint,
				note: String(options?.note ?? '').trim(),
			});
		} finally {
			state.starting = false;
		}
	}

	function steer(text) {
		const line = String(text ?? '').trim();
		if (!line) return false;
		if (state.busy && state.run) {
			state.run.steering.push(line);
			emitter.emit({ type: 'steer-queued', text: line, sessionId: state.session?.id ?? null });
			return true;
		}
		void prompt(line).catch((err) => emitter.emit({ type: 'error', message: err?.message ?? String(err) }));
		return false;
	}

	function followUp(text) {
		const line = String(text ?? '').trim();
		if (!line) return false;
		if (state.busy) {
			state.followUps.push(line);
			emitter.emit({ type: 'followup-queued', text: line, sessionId: state.session?.id ?? null });
			return true;
		}
		void prompt(line).catch((err) => emitter.emit({ type: 'error', message: err?.message ?? String(err) }));
		return false;
	}

	/**
	 * @param {{ keepCheckpoint?: boolean }} [options]
	 * keepCheckpoint：插件卸载 / 热重载时保留断点存档，区别于用户主动停止。
	 */
	function abort(options = {}) {
		state.followUps.length = 0;
		if (state.run) {
			state.run.steering.length = 0;
			if (options.keepCheckpoint) state.run.keepCheckpointOnAbort = true;
		}
		if (state.controller) state.controller.abort();
		emitter.emit({ type: 'abort', sessionId: state.session?.id ?? null });
	}

	async function compactNow(options = {}) {
		if (!state.session) return { compacted: false };
		if (state.compacting) return { compacted: false, busy: true };
		await refreshBudget();
		const keepRecentTokens = Math.max(
			1000,
			Number(options.keepRecentTokens) || settings.keepRecentTokens,
		);
		const reason = String(options.reason ?? 'manual');
		const focus = String(options.focus ?? '').trim();
		state.compacting = true;
		const task = (async () => {
			const out = await compactMessages({
				runtime,
				messages: state.session.messages,
				keepRecentTokens,
				summary: state.session.summary,
				force: true,
				model: settings.compactionModel || undefined,
				focus: focus || undefined,
			});
			if (!out.compacted) return { compacted: false, tokensBefore: out.tokensBefore };
			let fixed = out.messages;
			try {
				fixed = await rebuildContextAfterCompact({
					app,
					messages: out.messages,
					emit: (event) => emitter.emit({ sessionId: state.session?.id, ...event }),
				});
			} catch (err) {
				console.warn('[agent] 压缩后系统提示校验失败', err);
			}
			await appendCompaction(app, state.session, { messages: fixed, summary: out.summary });
			// 压缩前的真实用量已不适用；下一轮模型调用会重新提供。
			state.lastUsage = null;
			state.precompact = null;
			state.context = null;
			emitter.emit({
				type: 'compaction',
				sessionId: state.session.id,
				compacted: true,
				reason,
				keepRecentTokens,
				focus: focus || undefined,
				summary: out.summary,
				tokensBefore: out.tokensBefore,
			});
			return { compacted: true, summary: out.summary, tokensBefore: out.tokensBefore };
		})();
		state.compactTask = task;
		try {
			return await task;
		} finally {
			if (state.compactTask === task) state.compactTask = null;
			state.compacting = false;
		}
	}

	/** 手动压缩；可传字符串（摘要重点）或 `{ focus, keepRecentTokens }`。 */
	async function compact(options = {}) {
		if (state.busy) throw new Error('运行中不能手动压缩');
		const opts = typeof options === 'string' ? { focus: options } : options || {};
		return compactNow({
			keepRecentTokens: Math.max(1000, Number(opts.keepRecentTokens) || settings.keepRecentTokens),
			reason: 'manual',
			focus: opts.focus,
		});
	}

	async function renameCurrentSession(title) {
		if (state.busy || state.starting) throw new Error('运行中不能重命名会话');
		await waitCompaction();
		if (!state.session) await ensureSession();
		const next = await renameSessionFile(app, state.session, title, { source: 'user' });
		emitSession(state.session);
		return next;
	}

	async function regenerateTitle() {
		if (state.busy || state.starting) throw new Error('运行中不能重新命名会话');
		await waitCompaction();
		if (!state.session) await ensureSession();
		const title = await maybeModelTitle(state.session, { force: true });
		return title || null;
	}

	async function branchFrom(messageId) {
		if (state.busy || state.starting) throw new Error('运行中不能创建分支');
		await waitCompaction();
		if (!state.session) await ensureSession();
		const out = await createSessionBranch(app, state.session, messageId);
		emitSession(state.session);
		return { ...out, branches: branchHeads(state.session) };
	}

	async function switchToBranch(leafId) {
		if (state.busy || state.starting) throw new Error('运行中不能切换分支');
		await waitCompaction();
		if (!state.session) throw new Error('还没有会话');
		const out = await switchSessionBranch(app, state.session, leafId);
		emitSession(state.session);
		return { ...out, branches: branchHeads(state.session) };
	}

	return {
		get sessionId() {
			return state.session?.id ?? null;
		},
		get session() {
			return sessionInfo(state.session);
		},
		get messages() {
			return state.session ? state.session.messages.map((message) => ({ ...message })) : [];
		},
		/** 原始会话事件（含压缩前的 message/snapshot），供界面回查。 */
		async history() {
			if (!state.session) return [];
			return readSessionEntries(app, state.session.id);
		},
		get summary() {
			return state.session?.summary ?? '';
		},
		get busy() {
			return state.busy;
		},
		get settings() {
			return { ...settings, tools: [...settings.tools] };
		},
		/** 诊断：固定开销、预算与上一轮用量，用于核对压缩 / 淘汰预算。 */
		get metrics() {
			return {
				systemTokens: state.systemTokens,
				toolTokens: state.toolTokens,
				lastUsage: state.lastUsage ? { ...state.lastUsage } : null,
				tokenScale: state.tokenScale,
				budget: { ...state.budget },
				budgetPath: state.budgetPath,
				budgetError: state.budgetError,
				context: state.context ? { ...state.context } : null,
				precompact: state.precompact?.status ?? 'idle',
			};
		},
		/** 灵动岛重挂时恢复预算状态。 */
		get budget() {
			return { ...state.budget };
		},
		get context() {
			return state.context ? { ...state.context } : null;
		},
		subscribe(listener) {
			return emitter.subscribe(listener);
		},
		newSession,
		newTask,
		open,
		prompt,
		resume,
		steer,
		followUp,
		abort,
		compact,
		renameSession: renameCurrentSession,
		regenerateTitle,
		createBranch: branchFrom,
		switchBranch: switchToBranch,
		/** 当前会话的分支叶列表（供界面切换）。 */
		branches() {
			return state.session ? branchHeads(state.session) : [];
		},
		async sessions(limit = 30) {
			return listSessions(app, { limit });
		},
		async skills(options = {}) {
			return listSkills(app, options);
		},
		async mcpServers(options = {}) {
			return listMcpServers(app, options);
		},
		async templates() {
			return listTemplates(app);
		},
		async tools() {
			const available = await runtime.tools();
			return settings.tools.filter((name) => available.includes(name));
		},
	};
}

export { listSessions, openSession } from './sessions.js';
export { listSkills } from './skills.js';
export { listTemplates, expandTemplate } from './templates.js';
export { buildSystemPrompt } from './prompt.js';
export { compactMessages } from './compaction.js';
