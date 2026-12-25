// 任务生命周期与执行卷宗：开工规划 → 实时意图笔录 → 收尾反思。
// 只做状态与文本整理，落盘交给 memory/tasks.js；界面通过 run.emit 消费摘要事件。

import { cap, errorText, flat } from './text.js';
import { compactTrace, endTask, updateTaskUsage, writeTaskStart } from '../memory/tasks.js';
import { INTERNAL_TOOLS } from './tool-registry.js';
import { readControl } from './control-plane.js';
import { PLAN_THRESHOLD, ensurePlanFile, updatePlanFile } from './checkpoint.js';
import { handleTaskEnd, normalizeMagnitude } from './evolve.js';
import {
	activeNode,
	blockedIds,
	graphFromItems,
	isPlanComplete,
	markDone,
	markSkip,
	normalizePlan,
	planNodeView,
	planProgressLine,
	readyIds,
	selectStep,
	toPlanItems,
	toPlanText,
	writeGate,
} from './plan-graph.js';

const WRITE_TOOLS = new Set(['writeFile', 'editFile', 'appendToNote']);
// 开工前的探查预算：允许少量只读调用确认路径与上下文，但不允许整轮任务绕开 task_start。
const RECON_TOOLS = new Set([
	'readFile',
	'listFiles',
	'searchFiles',
	'run_vault_shell',
	'readCurrentNote',
	'findBestMatch',
	'use_skill',
]);
const RECON_LIMIT = 2;
const PRE_TASK_FREE = new Set(['load_tools', 'askApproval']);
const TRACE_LIMIT = 30;
const DOSSIER_CHARS = 5200;

export const REFLECTION_SYSTEM = [
	'现在进入任务收尾反思阶段。主循环已经停止，除 task_end 外不允许调用任何工具。',
	'必须调用 task_end，并诚实填写：',
	'- magnitude：任务量级，四选一。micro=纯问答或零改动；minor=小步执行、没有报错；medium=多步骤、有返工或产生了新结论；major=架构/规则冲突、重大失败或大范围改动。',
	'- errors：对象数组 [{tag, detail}]，遇到的报错或异常；没有就填 []。tag 用错误标签 id：tool.reason_missing、tool.not_loaded、tool.schema_mismatch、tool.timeout、tool.permission、path.not_found、edit.anchor_mismatch、mcp.connect、task.no_end、context.overflow、logic.incomplete、rule.violation、env.platform；detail 写具体症状（哪个工具、什么输入、返回了什么），不能为空，不要只重复标签。没有合适标签时 tag 填 unknown，detail 必须写清具体经过（至少 6 个字，不要只写「无」「未知」「错误」）。',
	'- summary：一句话任务摘要（做了什么、结果如何）。',
	'- reflection：至少两点——哪里做得不全面/可以更好，以及是否违背了基础规则（.claude/CLAUDE.md；若存在 agent_self.md 也一并对照）。',
	'- evolution_feedback：工具与运行环境的改进建议（数组，必填）。这部分只进入工具待办与任务记录，不参与自我认知演化。请客观评价本次任务使用的工具是否顺手；如果觉得缺少某种工具，请给出具体的工具名、参数和用途说明；如果当前运行环境、权限或上下文有局限，请给出建议。若无建议，可填空数组。',
	'  每项格式：{"type":"tool_issue|suggested_tool|environment","tool":"现有工具名","name":"建议的新工具名","parameters":"建议参数","purpose":"用途","detail":"不足或建议"}；type=suggested_tool 时填 name 与 purpose。',
	'不要复述整个执行过程，不要编造未发生的事；卷宗里没有的细节就写「未验证」。',
].join('\n');

/** 演化在收尾后异步执行：失败只写日志，不打断主对话，也不阻塞界面。 */
function scheduleEvolution(api, record) {
	if (!record || record.disabled) return;
	Promise.resolve()
		.then(() => handleTaskEnd(api, record))
		.catch((err) => console.warn('[evolve] 触发演化失败', err));
}

function targetOf(args) {
	if (!args || typeof args !== 'object') return '';
	const value =
		args.path ??
		args.file ??
		args.query ??
		args.pattern ??
		args.name ??
		args.title ??
		args.message ??
		'';
	return cap(flat(String(value), 100), 100);
}

function sanitizeDiff(diff) {
	if (!diff || typeof diff !== 'object') return null;
	const added = Math.max(0, Number(diff.added) || 0);
	const removed = Math.max(0, Number(diff.removed) || 0);
	if (!added && !removed) return null;
	return {
		added,
		removed,
		snippet: cap(String(diff.snippet ?? ''), 400),
	};
}

function elapsedText(ms) {
	const value = Math.max(0, Number(ms) || 0);
	if (value < 1000) return `${Math.round(value)}ms`;
	return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)}s`;
}

const VAGUE_ERROR = /^(无|未知|错误|失败|异常|不知道|未归类|none|unknown|n\/?a)$/i;

/** task_end 的错误契约：对象数组 {tag, detail}；unknown 必须写清具体症状。 */
function normalizeFinishErrors(value) {
	if (!Array.isArray(value)) {
		throw new Error('task_end 需要 errors 数组：每项形如 {tag, detail}；没有报错就填 []。');
	}
	const out = [];
	const seen = new Set();
	for (const item of value) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			throw new Error('task_end 的 errors 必须是对象数组 [{tag, detail}]；不能只传字符串标签。');
		}
		const tag = flat(String(item.tag ?? '').trim(), 60);
		const detail = flat(String(item.detail ?? '').trim(), 240);
		if (!tag || !detail) {
			throw new Error('task_end 的每个 errors 项都必须同时提供 tag 与 detail：tag 用标签 id，detail 写具体症状。');
		}
		if (tag === 'unknown' && (detail.length < 6 || VAGUE_ERROR.test(detail))) {
			throw new Error(
				'errors 中 tag=unknown 时必须写清具体症状（至少 6 个字，不能只写「无」「未知」「错误」），例如「读取 x.md 时返回 ENOENT」。',
			);
		}
		const key = `${tag}|${detail}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ tag, detail });
	}
	return out;
}

/**
 * @param {object} api 宿主 api（需要 api.app）
 * @param {object} task beginTask 返回的任务对象
 * @param {object} run createVaultAgent 的运行对象（提供 emit）
 */
function seedTraceEntry(raw) {
	return {
		callId: '',
		at: String(raw?.at ?? ''),
		reason: cap(flat(String(raw?.reason ?? '断点前已完成'), 120), 120) || '断点前已完成',
		tool: String(raw?.tool ?? 'tool'),
		target: cap(flat(String(raw?.target ?? ''), 100), 100),
		ok: raw?.ok !== false,
		status: raw?.ok === false ? 'error' : 'done',
		ms: Math.max(0, Number(raw?.ms) || 0),
		step: 0,
		t0: Date.now(),
		diff: null,
		expectedOutput: '',
		confidence: null,
		reversible: null,
		asserted: false,
		assertMessage: '',
		snapshot: null,
	};
}

export function createTaskLifecycle(api, task, run, options = {}) {
	const seeded = (Array.isArray(options.seedTrace) ? options.seedTrace : []).map(seedTraceEntry);
	const state = {
		// 断点恢复的任务在存档里已经开工，不能再要求模型重复 task_start。
		started: Boolean(task?.started),
		ended: Boolean(task?.ended),
		reflecting: false,
		recon: 0,
		trace: seeded.slice(-TRACE_LIMIT),
		pending: new Map(),
		mainContent: '',
		stopped: 'done',
		usage: null,
	};
	if (!task) throw new Error('createTaskLifecycle 需要任务对象');

	// 断点恢复或旧任务：优先用 planDag / planNodes，退回旧 planItems 的线性链。
	let initialGraph = null;
	if (task.planDag?.nodes?.length) {
		initialGraph = normalizePlan(task.planDag, { mode: task.planDag.mode, active: task.planDag.active });
	} else if (Array.isArray(task.planNodes) && task.planNodes.length) {
		initialGraph = normalizePlan({ nodes: task.planNodes }, { active: task.activeStep ?? task.active_step });
	} else if (Array.isArray(task.planItems) && task.planItems.length) {
		initialGraph = graphFromItems(task.planItems, { active: task.activeStep ?? task.active_step });
	}
	if (initialGraph && !initialGraph.ok) initialGraph = graphFromItems(task.planItems ?? []);
	state.planGraph = initialGraph?.nodes?.length ? initialGraph : null;
	if (state.planGraph) syncTaskPlanFromGraph();

	function emit(payload) {
		try {
			run?.emit?.(payload);
		} catch (err) {
			console.warn('[task] 发送生命周期事件失败', err);
		}
	}

	/** 计划图是权威状态：同步回 task，供记录、存档和界面读取。 */
	function syncTaskPlanFromGraph() {
		const graph = state.planGraph;
		if (!graph?.nodes?.length) return;
		task.planDag = graph;
		task.planNodes = graph.nodes;
		task.planItems = toPlanItems(graph);
		task.plan = toPlanText(graph);
		task.activeStep = graph.active;
	}

	function planView() {
		const graph = state.planGraph;
		return {
			planNodes: graph?.nodes?.length ? planNodeView(graph) : [],
			activeStep: graph?.active ?? '',
			readySteps: graph?.nodes?.length ? readyIds(graph) : [],
			blockedSteps: graph?.nodes?.length ? blockedIds(graph) : [],
			complete: graph?.nodes?.length ? isPlanComplete(graph) : false,
			progress: graph?.nodes?.length ? planProgressLine(graph) : '',
		};
	}

	function emitPlan(type, extra = {}) {
		emit({ type, taskId: task.taskId, ...planView(), ...extra });
	}

	async function persistPlanFile() {
		if (!state.planGraph?.nodes?.length) return '';
		const app = options.app ?? api?.app;
		try {
			return await updatePlanFile(app, task, state.planGraph);
		} catch (err) {
			console.warn('[task] 更新计划文件失败', err);
			return '';
		}
	}

	function requireGraph() {
		if (!state.started) throw new Error('任务还没开工；先调用 task_start 登记计划。');
		if (!state.planGraph?.nodes?.length) throw new Error('当前任务没有计划图；task_start 时请提供 plan 或 steps。');
		return state.planGraph;
	}

	/** 累加主循环各轮的 token 用量；自动续跑会调用多次。 */
	function addUsage(usage) {
		if (!usage || typeof usage !== 'object') return;
		const prompt = Math.max(0, Number(usage.prompt) || 0);
		const completion = Math.max(0, Number(usage.completion) || 0);
		const total = Math.max(0, Number(usage.total) || prompt + completion);
		if (!prompt && !completion && !total) return;
		const current = state.usage ?? { prompt: 0, completion: 0, total: 0 };
		state.usage = {
			prompt: current.prompt + prompt,
			completion: current.completion + completion,
			total: current.total + total,
		};
	}

	/**
	 * 模型在主循环里提前调用 task_end 时，记录先写盘、usage 要等 run 返回才知道。
	 * 这里把同一条 task_end 的用量补回去；反思回合收尾时 usage 已就绪，不会重复写。
	 */
	async function backfillUsage() {
		if (!state.ended || !state.usage) return false;
		if (task.record && task.record.usage) return false;
		if (task.record) task.record.usage = { ...state.usage };
		const changed = await updateTaskUsage(api, task.taskId, state.usage);
		if (changed) emit({ type: 'task-usage', taskId: task.taskId, usage: { ...state.usage } });
		return changed;
	}

	function snapshot() {
		return {
			taskId: task.taskId,
			goal: task.goal,
			plan: task.plan,
			planItems: task.planItems,
			planNodes: state.planGraph?.nodes ?? [],
			activeStep: state.planGraph?.active ?? '',
			difficulty: task.difficulty,
			environment: task.environment,
			snapshots: task.snapshots,
			trace: state.trace.map((item) => ({ ...item })),
		};
	}

	async function start(args = {}) {
		if (state.ended) throw new Error('任务已结束，不能再开工');
		if (state.started) {
			return { ok: true, already: true, taskId: task.taskId, goal: task.goal, plan: task.plan, ...planView() };
		}
		const goal = cap(flat(String(args.goal ?? task.goal ?? ''), 120), 120) || task.goal;
		const mode = args.plan_mode === 'linear' ? 'linear' : args.plan_mode === 'dag' ? 'dag' : undefined;
		const graph = normalizePlan(args.steps ?? args.plan, { mode });
		if (!graph.ok) throw new Error(graph.error);
		if (!graph.nodes.length) {
			throw new Error('task_start 需要 plan 或 steps：至少写一个可执行步骤；顺序步骤可用 plan，带依赖用 steps。');
		}
		state.planGraph = graph;
		syncTaskPlanFromGraph();
		const items = task.planItems;
		const difficulty = String(args.difficulty ?? task.difficulty ?? '').trim();
		const threadId = cap(flat(String(args.thread ?? args.threadId ?? '').trim(), 120), 120);
		if (threadId) task.threadId = threadId;
		// 计划超过 5 步：把步骤落到计划文件，后续按勾选进度逐步收窄上下文。
		let planFile = '';
		const app = options.app ?? api?.app;
		const active = activeNode(graph);
		if (items.length > PLAN_THRESHOLD && app) {
			try {
				planFile = await ensurePlanFile(app, { ...task, goal }, items, { graph });
				task.planFile = planFile;
				run.longPlan = {
					path: planFile,
					goal,
					graph,
					items: [...items],
					completed: [],
					completedCount: 0,
					currentStep: active?.text ?? '',
					total: items.length,
					collapsePending: false,
				};
				emit({
					type: 'plan-file',
					taskId: task.taskId,
					path: planFile,
					items: [...items],
					planNodes: planNodeView(graph),
					activeStep: graph.active,
				});
			} catch (err) {
				console.warn('[task] 计划文件创建失败', err);
			}
		}
		const record = await writeTaskStart(api, task, {
			goal,
			plan: items,
			planNodes: graph.nodes,
			activeStep: graph.active,
			difficulty: difficulty || undefined,
			threadId: task.threadId || undefined,
			environment: options.environment ?? task.environment,
			snapshots: options.snapshots ?? task.snapshots,
			chars: options.chars,
			planFile: planFile || undefined,
		});
		syncTaskPlanFromGraph();
		state.started = true;
		emit({
			type: 'task-start',
			taskId: task.taskId,
			threadId: task.threadId,
			goal: task.goal,
			plan: task.plan,
			planItems: task.planItems,
			...planView(),
			difficulty: task.difficulty,
			environment: task.environment,
			snapshots: task.snapshots,
			recorded: Boolean(record),
		});
		emitPlan('plan-init');
		const threadHint =
			task.threadId && task.threadId !== task.sessionId ? `本次任务归入线程 ${task.threadId}。` : '';
		const ready = readyIds(graph);
		const readyHint = ready.length > 1
			? `当前有多个可执行步骤（${ready.join('、')}），写操作前先用 plan_select 选定当前步骤。`
			: '';
		const baseHint = planFile
			? `已登记目标与计划（${items.length} 步，DAG 长任务）。计划文件：${planFile}；它只是镜像，推进用 plan_done / plan_skip。当前步骤：${active?.text ?? '无'}。`
			: `已登记目标与计划图（${items.length} 步）。当前步骤：${active?.text ?? '无'}；完成一步用 plan_done（step_id 填步骤 id），顺序不对用 plan_skip。每调用一个工具都要写 reason。`;
		const hint = [baseHint, readyHint].filter(Boolean).join(' ');
		return {
			ok: true,
			taskId: task.taskId,
			threadId: task.threadId,
			goal: task.goal,
			plan: task.plan,
			planFile: planFile || undefined,
			...planView(),
			hint: threadHint ? `${hint}${threadHint}` : hint,
		};
	}

	/** 返回拦截原因（非空即阻止本次工具调用）。 */
	function checkTool(event) {
		const name = String(event?.name ?? '');
		if (!name) return null;
		if (state.reflecting && name !== 'task_end') {
			return '现在处于收尾反思阶段，只能调用 task_end。请直接填写总结、报错与反思。';
		}
		if (name === 'task_start') {
			if (state.started) return '任务已经开工，不要重复调用 task_start；请继续执行计划。';
			return null;
		}
		if (name === 'task_end') {
			if (!state.reflecting && state.started && state.planGraph?.nodes?.length && !isPlanComplete(state.planGraph)) {
				const pending = state.planGraph.nodes
					.filter((node) => node.status === 'pending' || node.status === 'active')
					.map((node) => `${node.id}（${node.text}）`)
					.join('、');
				return `计划图还没走完：${pending || '还有未完成步骤'}。先用 plan_done 标记完成，或 plan_skip 说明跳过原因，再调用 task_end。`;
			}
			return null;
		}
		if (PRE_TASK_FREE.has(name) || INTERNAL_TOOLS.has(name)) return null;
		if (!state.started) {
			if (!RECON_TOOLS.has(name)) {
				return '开工前先调用 task_start，填写 goal 与 plan；只有 readFile / listFiles / searchFiles / run_vault_shell 可以先探查。';
			}
			if (state.recon >= RECON_LIMIT) {
				return `已经探查 ${state.recon} 次；请先调用 task_start 登记 goal 与 plan，再继续调用 ${name}。`;
			}
			state.recon += 1;
		}
		if (state.started && WRITE_TOOLS.has(name) && state.planGraph?.nodes?.length) {
			const before = state.planGraph.active;
			const blocked = writeGate(state.planGraph);
			syncTaskPlanFromGraph();
			if (blocked) {
				emitPlan('plan-blocked', { tool: name });
				return blocked;
			}
			if (state.planGraph.active && state.planGraph.active !== before) {
				emitPlan('plan-step-start', { stepId: state.planGraph.active });
			}
		}
		return null;
	}

	function recordCall(event, ctx) {
		const name = String(event?.name ?? 'tool');
		const reason = cap(flat(String(event?.args?.reason ?? ''), 120), 120) || '未注明意图';
		if (INTERNAL_TOOLS.has(name)) return { reason, internal: true };
		const control = readControl(event?.args);
		const entry = {
			callId: String(event?.id ?? ''),
			at: new Date().toISOString(),
			reason,
			tool: name,
			target: targetOf(event?.args),
			ok: true,
			status: 'running',
			ms: 0,
			step: Number(ctx?.step) || 0,
			stepId: state.planGraph?.active ?? '',
			t0: Date.now(),
			diff: null,
			expectedOutput: control.expectedOutput || '',
			confidence: control.confidence,
			reversible: control.reversible,
			asserted: false,
			assertMessage: '',
			snapshot: null,
		};
		state.trace.push(entry);
		if (state.trace.length > TRACE_LIMIT) state.trace.splice(0, state.trace.length - TRACE_LIMIT);
		if (entry.callId) state.pending.set(entry.callId, entry);
		return { reason, entry };
	}

	function recordResult(event, result) {
		const id = String(event?.id ?? '');
		const name = String(event?.name ?? 'tool');
		if (INTERNAL_TOOLS.has(name)) return { reason: '', internal: true };
		let entry = id ? state.pending.get(id) : null;
		if (!entry) {
			const control = readControl(event?.args);
			entry = {
				callId: id,
				at: new Date().toISOString(),
				reason: cap(flat(String(event?.args?.reason ?? ''), 120), 120) || '未注明意图',
				tool: name,
				target: targetOf(event?.args),
				ok: true,
				status: 'done',
				ms: 0,
				step: 0,
				t0: Date.now(),
				diff: null,
				expectedOutput: control.expectedOutput || '',
				confidence: control.confidence,
				reversible: control.reversible,
				asserted: false,
				assertMessage: '',
				snapshot: null,
			};
			state.trace.push(entry);
			if (state.trace.length > TRACE_LIMIT) state.trace.splice(0, state.trace.length - TRACE_LIMIT);
		}
		if (id) state.pending.delete(id);
		const failed = Boolean(result && typeof result === 'object' && 'error' in result);
		entry.ok = !failed && result?.blocked !== true;
		entry.status = entry.ok ? 'done' : 'error';
		entry.ms = Math.max(0, Date.now() - (entry.t0 || Date.now()));
		entry.diff = sanitizeDiff(result?.diff);
		if (failed) entry.error = cap(String(result.error), 240);
		return entry;
	}

	async function planSelect(args = {}) {
		const graph = requireGraph();
		const stepId = String(args.step_id ?? args.stepId ?? args.id ?? '').trim();
		const out = selectStep(graph, stepId);
		if (!out.ok) throw new Error(out.message);
		syncTaskPlanFromGraph();
		emitPlan('plan-step-start', { stepId: graph.active });
		await persistPlanFile();
		const node = graph.nodes.find((item) => item.id === graph.active);
		return {
			ok: true,
			stepId: graph.active,
			message: `已选择步骤 ${graph.active}${node ? `：${node.text}` : ''}。`,
			...planView(),
		};
	}

	async function planDone(args = {}) {
		const graph = requireGraph();
		const stepId = String(args.step_id ?? args.stepId ?? args.id ?? '').trim();
		const out = markDone(graph, stepId);
		if (!out.ok) throw new Error(out.message);
		syncTaskPlanFromGraph();
		emitPlan(out.already ? 'plan-step-done' : 'plan-step-done', { stepId, already: out.already === true });
		await persistPlanFile();
		if (isPlanComplete(graph)) emitPlan('plan-complete');
		return {
			ok: true,
			stepId,
			message: out.already ? `步骤 ${stepId} 之前已完成。` : `步骤 ${stepId} 已标记完成。`,
			...planView(),
		};
	}

	async function planSkip(args = {}) {
		const graph = requireGraph();
		const stepId = String(args.step_id ?? args.stepId ?? args.id ?? '').trim();
		const note = String(args.note ?? args.reason ?? '').trim();
		const out = markSkip(graph, stepId, note);
		if (!out.ok) throw new Error(out.message);
		syncTaskPlanFromGraph();
		emitPlan('plan-step-skip', { stepId, note, already: out.already === true });
		await persistPlanFile();
		if (isPlanComplete(graph)) emitPlan('plan-complete');
		return {
			ok: true,
			stepId,
			message: out.already ? `步骤 ${stepId} 之前已跳过。` : `步骤 ${stepId} 已跳过。`,
			...planView(),
		};
	}

	/** 模型可能一次工具都没调；补登记，保证 task_start / task_end 成对。 */
	async function ensureStarted() {
		if (state.started) return;
		await writeTaskStart(api, task, {
			goal: task.goal,
			plan: task.plan || '（未提交计划）',
			planNodes: task.planNodes,
			activeStep: task.activeStep,
			threadId: task.threadId || undefined,
			environment: options.environment ?? task.environment,
			snapshots: options.snapshots ?? task.snapshots,
			chars: options.chars,
		}).catch((err) => console.warn('[task] 补写 task_start 失败', err));
		state.started = true;
		if (state.planGraph?.nodes?.length) syncTaskPlanFromGraph();
		emit({
			type: 'task-start',
			taskId: task.taskId,
			threadId: task.threadId,
			goal: task.goal,
			plan: task.plan,
			planItems: task.planItems,
			...planView(),
			difficulty: task.difficulty,
			environment: task.environment,
			snapshots: task.snapshots,
			recorded: Boolean(task.record),
			auto: true,
		});
		if (state.planGraph?.nodes?.length) emitPlan('plan-init');
	}

	async function beginReflection() {
		if (state.ended || state.reflecting) return false;
		await ensureStarted();
		state.reflecting = true;
		emit({ type: 'reflection-start', taskId: task.taskId });
		return true;
	}

	function dossier(content = state.mainContent) {
		const finalText = flat(String(content ?? ''), 360);
		const env = task.environment ?? {};
		const snapshots = Array.isArray(task.snapshots) ? task.snapshots : [];
		const lines = ['<task_dossier>', `任务目标：${task.goal || '（未命名）'}`];
		if (task.threadId && task.threadId !== task.sessionId) lines.push(`线程：${task.threadId}`);
		const items = Array.isArray(task.planItems) ? task.planItems : [];
		if (items.length) {
			lines.push('初始计划：');
			for (const item of items.slice(0, 8)) lines.push(`- ${item}`);
		} else if (task.plan) {
			lines.push(`初始计划：${task.plan}`);
		}
		if (state.planGraph?.nodes?.length) {
			lines.push('计划图：');
			for (const node of planNodeView(state.planGraph)) {
				const deps = node.dependsOn.length ? `（依赖：${node.dependsOn.join('、')}）` : '';
				const skipped = node.status === 'skipped' && node.skipReason ? `（跳过：${node.skipReason}）` : '';
				lines.push(`- [${node.status === 'done' ? 'x' : ' '}] ${node.id} ${node.text}${deps}${skipped}`);
			}
			const progress = planProgressLine(state.planGraph);
			if (progress) lines.push(progress);
		}
		if (finalText) lines.push(`最终回复（节选）：${finalText}`);
		if (env.space || env.file) {
			lines.push(`环境：空间 ${env.space || '—'} · 文件 ${env.file || '—'}`);
		}
		if (snapshots.length) {
			lines.push(`最近环境变化：${snapshots.map((item) => item.label).filter(Boolean).join(' → ')}`);
		}
		const trace = state.trace.filter((item) => !INTERNAL_TOOLS.has(item.tool));
		lines.push(`执行轨迹（${trace.length} 步）：`);
		if (trace.length === 0) {
			lines.push('- （没有调用工具）');
		} else {
			trace.slice(-24).forEach((item, index) => {
				const status = item.ok ? '成功' : '失败';
				const diff = item.diff ? `，改动 +${item.diff.added}/-${item.diff.removed}` : '';
				const flags = [];
				if (item.asserted) flags.push('断言失败');
				if (item.reversible === false) flags.push('不可逆');
				if (typeof item.confidence === 'number' && item.confidence < 0.6) {
					flags.push(`置信度 ${Math.round(item.confidence * 100)}%`);
				}
				if (item.snapshot?.path) flags.push(`已备份 ${item.snapshot.path}`);
				const note = flags.length ? `；${flags.join('、')}` : '';
				lines.push(
					`${index + 1}. [${item.reason}] → ${item.tool}${item.target ? `(${item.target})` : ''} → ${status}（${elapsedText(item.ms)}${diff}${note}）`,
				);
			});
		}
		const risky = trace.filter(
			(item) =>
				item.asserted ||
				item.reversible === false ||
				(typeof item.confidence === 'number' && item.confidence < 0.6),
		);
		if (risky.length) {
			lines.push('控制面警告：');
			for (const item of risky.slice(-8)) {
				const tags = [];
				if (item.asserted) tags.push(`断言失败：${cap(item.assertMessage || '结果与预期不符', 120)}`);
				if (item.reversible === false) tags.push('不可逆');
				if (typeof item.confidence === 'number' && item.confidence < 0.6) {
					tags.push(`置信度 ${item.confidence.toFixed(2)}`);
				}
				lines.push(`- ${item.tool}${item.target ? `(${item.target})` : ''}：${tags.join('；')}`);
			}
		}
		const failed = trace.filter((item) => !item.ok);
		if (failed.length) {
			lines.push('工具报错：');
			for (const item of failed.slice(-6)) {
				lines.push(`- ${item.tool}: ${item.error || '未提供错误详情'}`);
			}
		}
		lines.push('</task_dossier>');
		return cap(lines.join('\n'), DOSSIER_CHARS);
	}

	function uiRecord(record, args = {}) {
		if (record) return record;
		// 任务记录被关闭时仍要给界面一份摘要，避免反思面板空白。
		const errorEntries = (Array.isArray(args.errors) ? args.errors : [])
			.map((item) => (item && typeof item === 'object' ? { tag: String(item.tag ?? ''), detail: String(item.detail ?? '') } : null))
			.filter(Boolean);
		return {
			taskId: task.taskId,
			threadId: task.threadId,
			status: args.status ?? (args.stopped === 'aborted' ? 'aborted' : 'success'),
			magnitude: normalizeMagnitude(args.magnitude),
			summary: cap(String(args.summary ?? ''), 300),
			reflection: cap(String(args.reflection ?? ''), 1400),
			errors: errorEntries,
			errorTags: errorEntries.map((item) => item.tag).filter(Boolean),
			errorText: cap(errorText(errorEntries), 400),
			evolutionFeedback: Array.isArray(args.evolutionFeedback) ? args.evolutionFeedback : [],
			toolsUsed: state.trace.filter((item) => !INTERNAL_TOOLS.has(item.tool)).map((item) => item.tool),
			trace: compactTrace(state.trace),
			goal: task.goal,
			plan: task.plan,
			environment: options.environment ?? task.environment,
			snapshots: options.snapshots ?? task.snapshots,
			usage: state.usage ? { ...state.usage } : null,
			disabled: true,
		};
	}

	async function finish(args = {}) {
		if (state.ended) return { ok: true, already: true, taskId: task.taskId, status: 'done' };
		const summary = String(args.summary ?? '').trim();
		const reflection = String(args.reflection ?? '').trim();
		if (!summary) throw new Error('task_end 需要 summary：用一句话概括做了什么、结果如何。');
		if (!reflection) throw new Error('task_end 需要 reflection：请诚实写出哪里不全面、是否违背基础规则。');
		if (!args.magnitude) {
			throw new Error('task_end 需要 magnitude：micro、minor、medium、major 四选一。');
		}
		if (!Array.isArray(args.evolution_feedback)) {
			throw new Error('task_end 需要 evolution_feedback：请给出工具/环境改进建议；没有建议就填 []。');
		}
		const magnitude = normalizeMagnitude(args.magnitude);
		const errors = normalizeFinishErrors(args.errors);
		const evolutionFeedback = args.evolution_feedback;
		const record = await endTask(api, task, {
			content: state.mainContent,
			summary,
			reflection,
			magnitude,
			errors,
			status: args.status,
			stopped: args.stopped ?? state.stopped,
			evolutionFeedback,
			toolsUsed: state.trace.filter((item) => !INTERNAL_TOOLS.has(item.tool)).map((item) => item.tool),
			trace: state.trace,
			environment: options.environment ?? task.environment,
			snapshots: options.snapshots ?? task.snapshots,
			usage: state.usage ? { ...state.usage } : null,
		});
		state.ended = true;
		state.reflecting = false;
		const view = uiRecord(record, {
			summary,
			reflection,
			magnitude,
			errors,
			status: args.status,
			stopped: args.stopped ?? state.stopped,
			evolutionFeedback,
		});
		if (record) task.record = record;
		emit({ type: 'task-end', taskId: task.taskId, record: view });
		scheduleEvolution(api, record);
		return { ok: true, taskId: task.taskId, status: view.status ?? 'done' };
	}

	async function fallbackFinish(options = {}) {
		if (state.ended) return null;
		const reason = flat(String(options.reason ?? ''), 200);
		const errors = state.trace
			.filter((item) => !item.ok)
			.map((item) => ({ tag: 'unknown', detail: `${item.tool}：${item.error || '失败'}` }));
		const reflection = [
			`自动收尾：模型未完成反思${reason ? `（${reason}）` : ''}。`,
			`本次共调用 ${state.trace.length} 个工具，其中 ${errors.length} 个失败。`,
			errors.length ? '需要重点复核报错工具，并在下一轮补上验证。' : '仍需人工复核结论是否覆盖了全部目标。',
		].join(' ');
		const magnitude = options.stopped === 'aborted' ? 'minor' : errors.length ? 'medium' : 'minor';
		const record = await endTask(api, task, {
			content: state.mainContent,
			summary: options.summary || flat(state.mainContent, 180),
			reflection,
			magnitude,
			errors,
			status: options.stopped === 'aborted' ? 'aborted' : undefined,
			stopped: options.stopped ?? state.stopped,
			evolutionFeedback: [],
			toolsUsed: state.trace.filter((item) => !INTERNAL_TOOLS.has(item.tool)).map((item) => item.tool),
			trace: state.trace,
			environment: options.environment ?? task.environment,
			snapshots: options.snapshots ?? task.snapshots,
			usage: state.usage ? { ...state.usage } : null,
		});
		state.ended = true;
		state.reflecting = false;
		const view = uiRecord(record, {
			summary: options.summary || flat(state.mainContent, 180),
			reflection,
			magnitude,
			errors,
			status: options.stopped === 'aborted' ? 'aborted' : undefined,
			stopped: options.stopped ?? state.stopped,
			evolutionFeedback: [],
		});
		if (record) task.record = record;
		emit({ type: 'task-end', taskId: task.taskId, record: view, auto: true });
		scheduleEvolution(api, record);
		return view;
	}

	/**
	 * 轻问答收尾：没有实质工具调用时跳过反思回合，但任务记录照常成对写入。
	 * evolution_feedback 留空，避免为了空数组再花一次模型调用。
	 */
	async function lightFinish(options = {}) {
		if (state.ended) return null;
		await ensureStarted();
		const summary = flat(String(options.summary ?? state.mainContent), 180);
		const reflection = '轻量问答：本轮没有调用实质工具，按轻量流程自动收尾，跳过反思回合。';
		const status = options.stopped === 'aborted' ? 'aborted' : undefined;
		const record = await endTask(api, task, {
			content: state.mainContent,
			summary,
			reflection,
			magnitude: 'micro',
			errors: [],
			status,
			stopped: options.stopped ?? state.stopped,
			evolutionFeedback: [],
			toolsUsed: [],
			trace: state.trace,
			environment: options.environment ?? task.environment,
			snapshots: options.snapshots ?? task.snapshots,
			usage: state.usage ? { ...state.usage } : null,
		});
		state.ended = true;
		state.reflecting = false;
		const view = uiRecord(record, {
			summary,
			reflection,
			magnitude: 'micro',
			errors: [],
			status,
			stopped: options.stopped ?? state.stopped,
			evolutionFeedback: [],
		});
		if (record) task.record = record;
		emit({ type: 'task-end', taskId: task.taskId, record: view, auto: true, light: true });
		scheduleEvolution(api, record);
		return view;
	}

	return {
		task,
		get started() {
			return state.started;
		},
		get ended() {
			return state.ended;
		},
		get reflecting() {
			return state.reflecting;
		},
		get trace() {
			return state.trace;
		},
		get usage() {
			return state.usage ? { ...state.usage } : null;
		},
		get planGraph() {
			return state.planGraph;
		},
		get planNodes() {
			return state.planGraph?.nodes ?? [];
		},
		get activeStep() {
			return state.planGraph?.active ?? '';
		},
		get environment() {
			return task.environment;
		},
		get snapshots() {
			return task.snapshots;
		},
		setMainContent(content) {
			state.mainContent = String(content ?? '');
		},
		setStopped(value) {
			state.stopped = String(value ?? 'done');
		},
		addUsage,
		backfillUsage,
		start,
		checkTool,
		planSelect,
		planDone,
		planSkip,
		recordCall,
		recordResult,
		beginReflection,
		finish,
		fallbackFinish,
		lightFinish,
		dossier,
		snapshot,
	};
}
