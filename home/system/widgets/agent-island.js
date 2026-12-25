// agent-island.js — 后台服务：持有 Vault Agent，把执行过程磁吸在窗口顶部中央。
// 视觉参考手机灵动岛：紧凑胶囊 + 展开详情，结束后短暂保留再隐去。
// 输入框（spaces/模板/widgets/agent-task.js）通过 plugin bus 提交任务、镜像状态。
// 被动意图（system/widgets/passive-intents.js）也在这里弹出提示与按钮。

import { AGENT_MODULE_STAMP, createVaultAgent } from 'lib/agent/index.js';
import { startEnvironmentWatcher } from 'lib/agent/env.js';
import { mcpSummary } from 'lib/agent/mcp.js';
import { listSkills } from 'lib/agent/skills.js';
import { INTERNAL_TOOLS, TOOL_LABELS } from 'lib/agent/tool-registry.js';
import {
	checkpointTitle,
	isCheckpointCandidate,
	listCheckpoints,
	removeCheckpoint,
} from 'lib/agent/checkpoint.js';
import { loadJobs } from 'lib/agent/jobs.js';
import { onMemoryEvent } from 'lib/memory/bus.js';
import { reconcileOrphanTasks } from 'lib/memory/tasks.js';
import { errorText } from 'lib/agent/text.js';
import {
	AUTO_VERIFY_LIMIT,
	buildVerifyPrompt,
	isVerifyableLibPath,
	normalizeVerifyFiles,
	shouldAutoVerify,
} from 'lib/agent/self-verify.js';
import {
	buildRecoveryPrompt,
	closeSurgery,
	listOpenSurgery,
	rollbackSurgery,
} from 'lib/agent/tool-surgery.js';

const CHANNEL = 'agent';
const ISLAND_BUS_KEY = Symbol.for('space-runtime.agent.island.bus');
// 后台 surface 重挂（热更新 / 视图重绘 / 插件重载）时用同一个 Agent 实例接续任务；
// 否则新实例挂载旧实例卸载会 abort 正在跑的一轮。
const ISLAND_AGENT_KEY = Symbol.for('space-runtime.agent.island.instance');
// 工具回滚后的自动恢复标记也跨重挂共享：重挂会重置实例内状态，
// 用全局集合保证同一个任务只续跑一次，避免两个实例各恢复一轮。
const ISLAND_RECOVERED_KEY = Symbol.for('space-runtime.agent.island.recovered');
const ORPHAN_ABORT_DELAY = 2000;
const PAINT_DELAY = 110;
// 预算数值每步都在变，重绘压到 300ms 一次，避免流式输出时 island 抖动。
const CONTEXT_PAINT_DELAY = 300;
const TEXT_CAP = 4000;
const INTENT_TICK = 250;

const PHASE_TEXT = {
	idle: '待命',
	thinking: '思考中',
	tool: '执行工具',
	writing: '写回复',
	reflection: '收尾反思',
	evolve: '演化',
	done: '完成',
	error: '出错',
	aborted: '已中止',
};

function node(doc, tag, cls, text) {
	const el = doc.createElement(tag);
	if (cls) el.className = cls;
	if (text !== undefined) el.textContent = text;
	return el;
}

function shorten(value, limit) {
	const text = String(value ?? '').replace(/\s+/g, ' ').trim();
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function firstLine(value) {
	const text = String(value ?? '').trim();
	const line = text.split('\n').find((item) => item.trim()) ?? text;
	return shorten(line, 64);
}

function targetOf(args) {
	if (!args || typeof args !== 'object') return '';
	const value =
		args.path ??
		args.file ??
		args.query ??
		args.pattern ??
		args.name ??
		args.message ??
		'';
	return shorten(value, 56);
}

function toolLabel(name) {
	return TOOL_LABELS[name] ?? String(name ?? '工具');
}

const EVOLUTION_LABELS = {
	tool_issue: '工具不足',
	suggested_tool: '新工具建议',
	environment: '环境限制',
};

function evolutionView(raw) {
	if (!raw || typeof raw !== 'object') return null;
	const type = EVOLUTION_LABELS[raw.type] ? raw.type : 'tool_issue';
	const name = shorten(raw.name, 80);
	const tool = shorten(raw.tool, 80);
	const purpose = String(raw.purpose ?? '').trim();
	const parameters = shorten(raw.parameters, 240);
	const detail = String(raw.detail ?? '').trim();
	if (!name && !tool && !purpose && !detail) return null;
	return { type, label: EVOLUTION_LABELS[type], title: name || tool, purpose, parameters, detail };
}

// 认知 / 架构演化事件：把「为什么触发」与「最后做了什么」压成岛上一条卡片。
const EVOLVE_META = {
	'evolve-start': { tone: 'is-running', title: '认知演化 · 审查中' },
	'evolve-dry-run': { tone: 'is-dry', title: '认知演化 · 演练完成（未写入）' },
	evolved: { tone: 'is-live', title: '认知演化 · 已写入' },
	'evolve-rejected': { tone: 'is-error', title: '认知演化 · 审查打回' },
	'evolve-skip': { tone: 'is-skip', title: '认知演化 · 未触发' },
	'evolve-error': { tone: 'is-error', title: '演化出错' },
	'evolve-rollback': { tone: 'is-warn', title: '认知演化 · 自动回滚' },
	'evolve-rollback-done': { tone: 'is-warn', title: '认知演化 · 已回滚' },
	'architecture-triggered': { tone: 'is-warn', title: '架构演化 · 修复待办' },
	'architecture-repaired': { tone: 'is-live', title: '架构演化 · 已修复' },
	'architecture-rolled-back': { tone: 'is-error', title: '架构演化 · 工具回滚' },
};

function evolveSignalsOf(event) {
	if (Array.isArray(event?.signals) && event.signals.length) {
		return event.signals
			.map((item) => ({
				tag: String(item?.tag ?? ''),
				message: shorten(item?.message || item?.label, 160),
			}))
			.filter((item) => item.message);
	}
	if (Array.isArray(event?.repairs) && event.repairs.length) {
		return event.repairs
			.map((item) => ({
				tag: String(item?.target ?? item?.category ?? ''),
				message: shorten(
					item?.detail || `${item?.label ?? item?.target ?? '问题'}（连续 ${item?.streak ?? 0} 次）`,
					160,
				),
			}))
			.filter((item) => item.message);
	}
	return [];
}

function evolveNoticeOf(event) {
	const type = String(event?.type ?? '');
	const meta = EVOLVE_META[type];
	if (!meta) return null;
	const tags = Array.isArray(event.tags) ? event.tags.map((tag) => String(tag ?? '')).filter(Boolean) : [];
	// 没有认知标签的 skip 每轮都有，弹出来只会淹没真正的触发。
	if (type === 'evolve-skip' && tags.length === 0) return null;
	const counts = event.counts && typeof event.counts === 'object' ? event.counts : {};
	const tagText = tags
		.map((tag) => `${tag}${Number(counts[tag]) > 0 ? `×${Number(counts[tag])}` : ''}`)
		.join('、');
	const bits = [];
	if (event.taskId) bits.push(`#${shorten(String(event.taskId).replace(/^task-/, ''), 10)}`);
	if (event.goal) bits.push(`「${shorten(event.goal, 46)}」`);
	if (event.magnitude) bits.push(String(event.magnitude));
	if (tagText) bits.push(`标签 ${tagText}`);
	if (event.reason) bits.push(`原因：${shorten(event.reason, 90)}`);
	const cause = bits.join(' · ');
	const draft = event.draft && typeof event.draft === 'object' ? event.draft : null;
	let effect = '';
	let title = meta.title;
	switch (type) {
		case 'evolve-start':
			effect = `正在起草与复核${event.dryRun ? '（演练模式，不写入）' : ''}…`;
			break;
		case 'evolve-dry-run': {
			if (event.valid === false) {
				effect = `草案未写入：${String(event.errors?.[0] ?? '校验未通过')}`;
			} else if (draft) {
				effect = `草案：${draft.actionLabel || draft.action || '修改认知'} · ${shorten(draft.summary, 140)}`;
			} else {
				effect = '演练结束，本轮没有可直接写入的认知草案。';
			}
			break;
		}
		case 'evolved': {
			if (event.version) title = `${meta.title} v${event.version}`;
			const nodes = Array.isArray(event.nodes) ? event.nodes.map((item) => item?.title).filter(Boolean) : [];
			effect = [shorten(event.summary, 120), nodes.length ? `节点：${nodes.slice(0, 4).join('、')}` : '']
				.filter(Boolean)
				.join(' · ');
			break;
		}
		case 'evolve-rejected': {
			effect = `审查打回：${shorten(event.error || '未通过', 140)}`;
			if (draft?.summary) effect += ` · 草案：${shorten(draft.summary, 80)}`;
			break;
		}
		case 'evolve-skip':
			effect = '本轮未进入审查，只记累计。';
			break;
		case 'evolve-error':
			effect = `演化链异常：${shorten(event.error || '未知错误', 160)}`;
			break;
		case 'evolve-rollback':
		case 'evolve-rollback-done':
			effect = `已恢复到 v${event.restoredTo ?? '—'}。`;
			break;
		case 'architecture-triggered': {
			const repairs = Array.isArray(event.repairs) ? event.repairs : [];
			effect = `已登记 ${repairs.length} 项修复待办，下一轮 Agent 会收到修复清单。`;
			break;
		}
		case 'architecture-repaired':
			effect = event.toolName ? `已安装工具 ${event.toolName}。` : '已标记修复，连续计数清零。';
			break;
		case 'architecture-rolled-back':
			effect = `连续崩溃已回滚：${shorten(event.error || '未记录原因', 140)}`;
			break;
		default:
			effect = '';
	}
	return { tone: meta.tone, title, cause, effect, signals: evolveSignalsOf(event), at: Date.now() };
}

function elapsedText(ms) {
	const total = Math.max(0, Math.floor(ms / 1000));
	if (total < 60) return `${total}s`;
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function stepDuration(ms) {
	const value = Math.max(0, Number(ms) || 0);
	if (value < 100) return '';
	if (value < 1000) return `${(value / 1000).toFixed(1)}s`;
	return elapsedText(value);
}

function clockText(ts) {
	const date = new Date(Number(ts) || Date.now());
	const pad = (n) => String(n).padStart(2, '0');
	return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function planItemsOf(value) {
	if (Array.isArray(value)) {
		return value
			.map((item) => (item && typeof item === 'object' ? String(item.text ?? item.title ?? '') : String(item)))
			.filter(Boolean);
	}
	const text = String(value ?? '').trim();
	if (!text) return [];
	return text
		.split(/[；;\n]/)
		.map((item) => item.trim())
		.filter(Boolean);
}

/** 计划节点显示：状态符号 + 文本；依赖放在 title 里，避免行太长。 */
function planNodeLabel(node) {
	if (!node || typeof node !== 'object') return String(node ?? '');
	if (node.label) return String(node.label);
	const glyph = node.status === 'done' ? '✓' : node.status === 'skipped' ? '–' : node.status === 'active' ? '▶' : '○';
	return `${glyph} ${String(node.text ?? '')}`;
}

function planNodeTitle(node) {
	if (!node || typeof node !== 'object') return '';
	const deps = Array.isArray(node.dependsOn) ? node.dependsOn : Array.isArray(node.deps) ? node.deps : [];
	const parts = [node.status === 'done' ? '已完成' : node.status === 'skipped' ? '已跳过' : node.status === 'active' ? '当前步骤' : '待执行'];
	if (deps.length) parts.push(`依赖：${deps.join('、')}`);
	if (node.skipReason) parts.push(`跳过原因：${node.skipReason}`);
	return parts.join(' · ');
}

export default {
	id: 'agent-island',
	meta: { system: true, name: 'Agent 灵动岛' },
	name: 'Agent 灵动岛',
	icon: 'sparkles',
	chrome: false,
	surfaces: { background: true },
	mount(el, api) {
		// 固定在主窗口顶部；背景服务可能在其他 popout 激活时挂载，别跟着跑。
		const doc = api.app?.workspace?.containerEl?.ownerDocument ?? el.ownerDocument ?? document;
		return start(api, doc);
	},
};

async function start(api, doc) {
	const plugin = api.getPlugin('space-runtime');
	if (!plugin?.busOn || !plugin?.busEmit) {
		console.warn('[agent-island] 缺少插件 bus，灵动岛未启动');
		return;
	}

	// 同一个插件实例下的重挂直接接管旧实例的 Agent：正在跑的一轮不会因为界面重绘而中断。
	// 插件真的被重载时 plugin 对象会变，旧实例作废，由旧实例卸载后延迟中止并保留断点。
	const previousShared = globalThis[ISLAND_AGENT_KEY];
	let shared =
		previousShared && previousShared.plugin === plugin && previousShared.agent ? previousShared : null;
	let agent;
	let agentFactory;
	let agentStamp = '';
	if (shared) {
		agent = shared.agent;
		agentFactory = shared.factory;
		agentStamp = shared.stamp ?? '';
		// 新实例已经接管，取消旧实例排好的「无人接管再中止」。
		if (shared.pendingAbort) {
			window.clearTimeout(shared.pendingAbort);
			shared.pendingAbort = 0;
		}
	} else {
		// 初始实例也从 api.import 取模块：与之后的热更新检查共用同一份缓存，
		// 避免 widget import 图与 importModule 缓存两份求值导致「每次提交都换实例」。
		let mod = null;
		try {
			mod = await api.import('lib/agent/index.js');
		} catch (err) {
			console.warn('[agent-island] 加载 Agent 模块失败', err);
		}
		agentFactory = typeof mod?.createVaultAgent === 'function' ? mod.createVaultAgent : createVaultAgent;
		agentStamp = mod?.AGENT_MODULE_STAMP ?? AGENT_MODULE_STAMP ?? '';
		agent = agentFactory(api, { maxSteps: 16 });
		shared = { plugin, agent, factory: agentFactory, stamp: agentStamp, pendingAbort: 0 };
		globalThis[ISLAND_AGENT_KEY] = shared;
	}
	/** 换 Agent 实例时同步全局引用，重挂后还能接管同一个任务。 */
	const adopt = (next, factory = agentFactory, stamp = agentStamp) => {
		agent = next;
		agentFactory = factory;
		agentStamp = stamp;
		shared.agent = next;
		shared.factory = factory;
		shared.stamp = stamp;
	};

	// 崩溃/强退留下的孤儿任务在后台补一条 task_end；不阻塞灵动岛挂载。
	void reconcileOrphanTasks(api)
		.then((count) => {
			if (count > 0) console.warn(`[agent-island] 补写 ${count} 条未收尾的任务记录`);
		})
		.catch((err) => console.warn('[agent-island] 孤儿任务对账失败', err));

	// 上一次进程里仍在 running 的后台作业不会自己恢复，读回时统一标成 interrupted。
	void loadJobs(api.app).catch((err) => console.warn('[agent-island] 读取后台作业失败', err));

	const state = {
		visible: false,
		expanded: false,
		panelOpen: false,
		phase: 'idle',
		title: '',
		startedAt: 0,
		endedAt: 0,
		steps: [],
		// 本轮已经收尾的「正文段 / 工具行」，按发生顺序排列；面板据此边跑边画成消息。
		liveItems: [],
		text: '',
		reasoning: '',
		result: '',
		error: '',
		queued: 0,
		goal: '',
		planItems: [],
		planNodes: [],
		difficulty: '',
		environment: null,
		snapshots: [],
		taskRecord: null,
		intent: null,
		intentLeft: 0,
		session: null,
		usage: null,
		mainDone: false,
		retry: '',
		capabilities: null,
		// 请求级预算：context 每步刷新，precompact 记录后台摘要的四个阶段
		// ''（Idle）→ running（Compacting）→ ready（Ready）→ compacted（Compacted）。
		context: null,
		precompact: '',
		// 自改闭环：本轮改了 home/lib 的哪些文件、轮末能否重新导入。
		selfUpdate: null,
		// 最近一条认知 / 架构演化事件：触发前因与最终结果，任务收尾后仍留在岛上。
		evolve: null,
	};

	// 自改工具的验证闭环：运行实例在轮末仍是旧模块，先做「能否重新导入」；
	// 导入通过后等 Agent 真正空闲，再自动开一轮，让新实例对改动做行为验证。
	// 改动文件从写工具的参数里收集。
	const LIB_EDIT_TOOLS = new Set(['writeFile', 'editFile']);
	const libEdits = new Map();
	let selfCheckToken = 0;
	let autoVerifyTimer = 0;
	let autoVerifyDepth = 0;
	let surgeryRetryTimer = 0;
	// 同一个任务只自动恢复一次，避免回滚后的改动再次崩掉时无限重启。
	// 用全局集合而不是实例变量：热重挂会换一个新实例，实例变量挡不住重复恢复。
	const recoveredTasks =
		globalThis[ISLAND_RECOVERED_KEY] instanceof Set
			? globalThis[ISLAND_RECOVERED_KEY]
			: (globalThis[ISLAND_RECOVERED_KEY] = new Set());
	const AUTO_VERIFY_WAIT_MS = 60000;

	const noteLibEdit = (tool, args) => {
		if (!LIB_EDIT_TOOLS.has(tool)) return;
		const raw = args && typeof args === 'object' ? args.path ?? args.file ?? '' : '';
		const path = String(raw ?? '').trim().replace(/^\/+/, '');
		if (!isVerifyableLibPath(path)) return;
		libEdits.set(path, Date.now());
	};

	const importWithTimeout = (path, ms) =>
		new Promise((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new Error(`导入超时（${ms}ms）`)), ms);
			api.import(path).then(
				(mod) => {
					window.clearTimeout(timer);
					resolve(mod);
				},
				(err) => {
					window.clearTimeout(timer);
					reject(err);
				},
			);
		});

	const waitIdle = async (timeoutMs = 15000) => {
		const startedAt = Date.now();
		while (agent.busy && Date.now() - startedAt < timeoutMs) {
			await new Promise((resolve) => window.setTimeout(resolve, 150));
		}
	};

	const findCheckpointByTask = async (taskId) => {
		const id = String(taskId ?? '').trim();
		if (!id) return null;
		try {
			const rows = await listCheckpoints(api.app);
			return rows.find((row) => String(row.task_id ?? '') === id) ?? null;
		} catch {
			return null;
		}
	};

	/** 手术回滚后把错误推回 Agent 并续跑：优先恢复原断点，没有断点就用恢复说明新起一轮。 */
	const recoverAfterSurgery = async ({ taskId, surgery, error = '' } = {}) => {
		const key = String(taskId ?? '').trim();
		if (key && recoveredTasks.has(key)) return false;
		if (key) recoveredTasks.add(key);
		if (typeof api.agent?.isConfigured === 'function' && !api.agent.isConfigured()) return false;
		const note = buildRecoveryPrompt(surgery, error);
		if (!note) return false;
		state.phase = 'thinking';
		state.error = '';
		state.title = '自动恢复 · 工具回滚';
		state.startedAt = Date.now();
		state.endedAt = 0;
		state.result = '';
		state.retry = '';
		state.visible = true;
		state.expanded = false;
		clearHide();
		paint();
		await waitIdle();
		const checkpoint = await findCheckpointByTask(key);
		if (checkpoint) {
			resumeFromCheckpoint(checkpoint, { note });
			return true;
		}
		void submit({ text: note, auto: true, title: '自动恢复 · 工具回滚' });
		return true;
	};

	/**
	 * 导入校验本轮改过的 home/lib，并结清工具手术日志：
	 * 全部能加载 → close；任一失败 → 回滚并（可选）自动恢复。
	 * taskId 为空时只做传统的自改导入检查。
	 */
	const runSelfUpdateCheck = async (sessionId, options = {}) => {
		const extra = Array.isArray(options.files) ? options.files : [];
		const files = normalizeVerifyFiles([...libEdits.keys(), ...extra]);
		libEdits.clear();
		const taskId = String(options.taskId ?? '').trim();
		if (files.length === 0) {
			if (taskId) await closeSurgery(api.app, taskId).catch(() => undefined);
			return null;
		}
		const token = ++selfCheckToken;
		const base = { sessionId: sessionId ?? '', files, taskId, at: Date.now() };
		state.selfUpdate = { ...base, checking: true, ok: true, error: '', rolledBack: false };
		paint();
		// watcher 通常已经 invalidateAll；这里再清一次，保证读到磁盘上的新文件。
		try {
			plugin.loader?.invalidateAll?.();
		} catch {
			/* 旧内核没有 invalidateAll */
		}
		const failed = [];
		for (const vaultPath of files) {
			// 主动删除的生成工具文件不存在，不该当成导入失败；存在才校验。
			try {
				if (!(await api.app.vault.adapter.exists(vaultPath))) continue;
			} catch {
				/* 存在性检查失败时仍尝试导入 */
			}
			try {
				await importWithTimeout(vaultPath.slice('home/'.length), 8000);
			} catch (err) {
				failed.push({ path: vaultPath, error: String(err?.message ?? err).slice(0, 300) });
			}
		}
		if (token !== selfCheckToken) return null;
		let surgery = null;
		if (failed.length > 0 && taskId) {
			try {
				surgery = await rollbackSurgery(api.app, taskId);
			} catch (err) {
				console.warn('[agent-island] 工具手术回滚失败', err);
			}
		} else if (failed.length === 0 && taskId) {
			await closeSurgery(api.app, taskId).catch((err) => {
				console.warn('[agent-island] 关闭工具手术日志失败', err);
			});
		}
		state.selfUpdate = {
			...base,
			at: Date.now(),
			checking: false,
			ok: failed.length === 0,
			rolledBack: Boolean(surgery),
			error: failed
				.map((item) => `${item.path}: ${item.error}`)
				.join('\n')
				.slice(0, 600),
		};
		if (failed.length > 0) console.error('[agent-island] 自更新导入校验失败', state.selfUpdate.error);
		paint();
		if (failed.length > 0 && surgery && options.recover !== false) {
			void recoverAfterSurgery({ taskId, surgery, error: state.selfUpdate.error });
		}
		return failed.length === 0;
	};

	/** 启动补做：上次进程在改工具时崩溃 / 重载，日志还开着就导入校验或回滚。 */
	const recoverOpenSurgery = async () => {
		if (agent.busy || state.intent) {
			if (surgeryRetryTimer) window.clearTimeout(surgeryRetryTimer);
			surgeryRetryTimer = window.setTimeout(() => {
				surgeryRetryTimer = 0;
				void recoverOpenSurgery();
			}, 4000);
			return;
		}
		let rows = [];
		try {
			rows = await listOpenSurgery(api.app);
		} catch {
			return;
		}
		for (const journal of rows) {
			if (agent.busy) break;
			const taskId = String(journal.taskId ?? '').trim();
			if (!taskId) continue;
			const ok = await runSelfUpdateCheck(journal.sessionId, {
				taskId,
				files: (journal.entries ?? []).map((entry) => entry.path),
			});
			// 回滚已触发自动恢复：后面还没结清的日志等恢复轮结束后再处理。
			if (ok === false && agent.busy) break;
		}
	};

	const cancelAutoVerify = () => {
		if (autoVerifyTimer) {
			window.clearTimeout(autoVerifyTimer);
			autoVerifyTimer = 0;
		}
	};

	/**
	 * 导入校验通过后，等 agent.busy 落下（收尾反思结束）再自动提交一轮。
	 * 必须等空闲：refreshAgent 在 busy 时会直接跳过，提前提交等于继续跑旧模块。
	 */
	const scheduleAutoVerify = (sessionId, files, stopped) => {
		if (!shouldAutoVerify({ files, depth: autoVerifyDepth, stopped })) return;
		const prompt = buildVerifyPrompt(files);
		if (!prompt) return;
		cancelAutoVerify();
		const startedAt = Date.now();
		const tick = () => {
			autoVerifyTimer = 0;
			if (state.phase === 'aborted' || state.phase === 'error') return;
			if (state.queued > 0) return;
			if (sessionId && agent.sessionId && sessionId !== agent.sessionId) return;
			if (agent.busy) {
				if (Date.now() - startedAt < AUTO_VERIFY_WAIT_MS) {
					autoVerifyTimer = window.setTimeout(tick, 400);
				}
				return;
			}
			autoVerifyDepth += 1;
			void submit({ text: prompt, auto: true });
		};
		autoVerifyTimer = window.setTimeout(tick, 400);
	};

	// 接管一个正在跑的实例时先把「执行中」显示出来，重挂后界面不至于像空转。
	if (agent.busy) {
		state.visible = true;
		state.phase = 'thinking';
		state.startedAt = Date.now();
		try {
			state.session = agent.session ?? null;
		} catch {
			/* 会话还没建立 */
		}
	}

	// 能力概览：只读配置，不拉起 MCP 进程；每次提交任务前刷新一次。
	const loadCapabilities = async () => {
		try {
			const [mcp, skills] = await Promise.all([mcpSummary(api.app), listSkills(api.app)]);
			state.capabilities = { mcp, skills: skills.length };
			paintSoon();
		} catch (err) {
			console.warn('[agent-island] 读取能力概览失败', err);
		}
	};

	// 环境观察：空间 / 文件 / 光标变化，供任务卷宗的外层快照使用。
	// 只由灵动岛安装一次；重复挂载会先卸掉旧监听。
	try {
		api.effect(startEnvironmentWatcher(api));
	} catch (err) {
		console.warn('[agent-island] 环境观察器启动失败', err);
	}

	// ---- DOM ----
	doc.querySelectorAll('.sr-island-layer').forEach((old) => old.remove());

	const layer = node(doc, 'div', 'sr-island-layer');
	const island = node(doc, 'section', 'sr-island is-hidden');
	island.setAttribute('role', 'status');
	island.setAttribute('aria-live', 'polite');

	const compact = node(doc, 'button', 'sr-island-compact');
	compact.type = 'button';
	compact.setAttribute('aria-expanded', 'false');
	const led = node(doc, 'span', 'sr-island-led');
	const phaseEl = node(doc, 'span', 'sr-island-phase', '');
	const elapsedEl = node(doc, 'span', 'sr-island-elapsed', '');
	const budgetEl = node(doc, 'span', 'sr-island-budget is-hidden', '');
	const chevron = node(doc, 'span', 'sr-island-chevron', '›');
	compact.append(led, phaseEl, elapsedEl, budgetEl, chevron);

	const panel = node(doc, 'div', 'sr-island-panel');
	const panelInner = node(doc, 'div', 'sr-island-panel-inner');
	const panelBody = node(doc, 'div', 'sr-island-panel-body');

	// 被动意图：消息 + 按钮 + 倒计时。
	const intentBox = node(doc, 'div', 'sr-island-intent is-hidden');
	const intentHead = node(doc, 'div', 'sr-island-intent-head');
	const intentBadge = node(doc, 'span', 'sr-island-intent-badge', '');
	const intentCountdown = node(doc, 'span', 'sr-island-intent-countdown', '');
	intentHead.append(intentBadge, intentCountdown);
	const intentMessage = node(doc, 'p', 'sr-island-intent-message', '');
	const intentMeta = node(doc, 'div', 'sr-island-intent-meta', '');
	const intentActions = node(doc, 'div', 'sr-island-intent-actions');
	intentBox.append(intentHead, intentMessage, intentMeta, intentActions);

	const head = node(doc, 'header', 'sr-island-head');
	const titleEl = node(doc, 'span', 'sr-island-title', '');
	const countEl = node(doc, 'span', 'sr-island-count', '');
	head.append(titleEl, countEl);
	const metaEl = node(doc, 'div', 'sr-island-meta');

	// 中层：目标与计划。
	const taskBox = node(doc, 'div', 'sr-island-task is-hidden');
	const goalEl = node(doc, 'p', 'sr-island-goal', '');
	const planEl = node(doc, 'ol', 'sr-island-plan');
	taskBox.append(goalEl, planEl);

	// 执行轨迹：可折叠；每行是「意图 → 工具 → 状态」，改动带 diff 片段。
	const traceBox = node(doc, 'details', 'sr-island-trace is-hidden');
	const traceSummary = node(doc, 'summary', 'sr-island-trace-summary', '执行轨迹');
	const stepList = node(doc, 'ol', 'sr-island-steps');
	traceBox.append(traceSummary, stepList);

	const streamEl = node(doc, 'p', 'sr-island-stream', '');

	// 收尾反思：摘要 / 反思 / 报错 / 工具与环境改进建议（可折叠，不参与认知演化）。
	const reflectionBox = node(doc, 'section', 'sr-island-reflection is-hidden');
	const reflectionTitle = node(doc, 'div', 'sr-island-reflection-title', '收尾反思');
	const reflectionSummary = node(doc, 'p', 'sr-island-reflection-summary', '');
	const reflectionText = node(doc, 'p', 'sr-island-reflection-text', '');
	const reflectionErrors = node(doc, 'p', 'sr-island-reflection-errors', '');
	const reflectionEvolution = node(doc, 'details', 'sr-island-evolution is-hidden');
	const reflectionEvolutionSummary = node(
		doc,
		'summary',
		'sr-island-evolution-summary',
		'💡 工具与环境改进建议',
	);
	const reflectionEvolutionList = node(doc, 'ul', 'sr-island-evolution-list');
	reflectionEvolution.append(reflectionEvolutionSummary, reflectionEvolutionList);
	reflectionBox.append(
		reflectionTitle,
		reflectionSummary,
		reflectionText,
		reflectionErrors,
		reflectionEvolution,
	);

	// 演化卡片：认知线「触发 → 审查 → 写入/演练/打回」与架构线「修复待办 → 已修复」。
	const evolveBox = node(doc, 'section', 'sr-island-evolve is-hidden');
	const evolveHead = node(doc, 'div', 'sr-island-evolve-head');
	const evolveTitle = node(doc, 'span', 'sr-island-evolve-title', '');
	const evolveWhen = node(doc, 'span', 'sr-island-evolve-when', '');
	evolveHead.append(evolveTitle, evolveWhen);
	const evolveCause = node(doc, 'p', 'sr-island-evolve-cause', '');
	const evolveEffect = node(doc, 'p', 'sr-island-evolve-effect', '');
	const evolveSignals = node(doc, 'ul', 'sr-island-evolve-signals');
	evolveBox.append(evolveHead, evolveCause, evolveEffect, evolveSignals);

	const foot = node(doc, 'footer', 'sr-island-foot');
	const noteEl = node(doc, 'span', 'sr-island-note', '');
	const stopBtn = node(doc, 'button', 'sr-island-stop', '停止');
	stopBtn.type = 'button';
	const closeBtn = node(doc, 'button', 'sr-island-close', '收起');
	closeBtn.type = 'button';
	foot.append(noteEl, stopBtn, closeBtn);

	panelBody.append(intentBox, head, metaEl, taskBox, traceBox, streamEl, reflectionBox, evolveBox, foot);
	panelInner.append(panelBody);
	panel.append(panelInner);
	island.append(compact, panel);
	layer.append(island);
	doc.body.append(layer);

	// ---- 渲染 ----
	let paintTimer = 0;
	let hideTimer = 0;
	let intentTimer = 0;
	let stepSignature = '';
	let metaSignature = '';

	const isBusy = () =>
		state.phase === 'thinking' ||
		state.phase === 'tool' ||
		state.phase === 'writing' ||
		state.phase === 'reflection';

	const runningStep = () => {
		for (let i = state.steps.length - 1; i >= 0; i -= 1) {
			if (state.steps[i].status === 'running') return state.steps[i];
		}
		return null;
	};

	const phaseLabel = () => {
		if (state.intent) return `待确认 · ${shorten(state.intent.name || '提示', 16)}`;
		if (state.phase === 'tool') {
			const step = runningStep();
			return step ? `正在${step.label}` : '执行工具';
		}
		if (state.phase === 'writing') return '正在写回复';
		if (state.phase === 'thinking') return '思考中…';
		if (state.phase === 'reflection') return '收尾反思…';
		return PHASE_TEXT[state.phase] ?? '';
	};

	const elapsed = () => {
		if (state.intent) return `${Math.ceil(Math.max(0, state.intentLeft) / 1000)}s`;
		if (!state.startedAt) return '';
		const end = state.endedAt || Date.now();
		return elapsedText(end - state.startedAt);
	};

	const bodyText = () => {
		if (state.phase === 'error') return state.error || '执行失败';
		if (state.phase === 'aborted') return '已停止这次执行。';
		if (state.phase === 'done' || state.mainDone) {
			return state.result || state.taskRecord?.summary || '任务结束，没有文字回复。';
		}
		if (state.retry) return state.retry;
		const tail = state.text.slice(-280).trim();
		if (tail) return tail;
		// 推理模型在正文前只有思考片段时，让岛上也能看到进展，而不是停在「正在准备…」。
		const thought = state.reasoning.slice(-280).trim();
		if (thought) return thought;
		if (state.phase === 'thinking') {
			return state.steps.length ? `已完成 ${state.steps.length} 步，继续下一步…` : '正在准备…';
		}
		if (state.phase === 'reflection') return '主循环已结束，正在整理执行卷宗与反思。';
		return '正在处理…';
	};

	const noteText = () => {
		if (state.intent) return `${Math.ceil(Math.max(0, state.intentLeft) / 1000)} 秒后自动忽略`;
		if (state.queued > 0) return `${state.queued} 条等待处理`;
		if (state.phase === 'error') return '可在输入框重新交代';
		if (state.phase === 'done' || state.phase === 'aborted') return '自动隐去，点击可收起';
		if (state.retry) return '正在自动处理，可随时停止';
		if (isBusy()) return state.mainDone ? '正在整理卷宗，可继续交代' : '可随时停止';
		return '';
	};

	const compactTok = (value) => {
		const n = Math.max(0, Math.round(Number(value) || 0));
		if (n >= 10000) return `${Math.round(n / 1000)}k`;
		if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
		return String(n);
	};

	// 预算状态机：< 85% 显示占用；达到 85% 后台摘要 → 摘要就绪 → 100% 应用。
	// 压缩后占用回落到 85% 以下时，下一次 context 事件会把状态送回 Idle。
	const contextView = () => {
		const ctx = state.context;
		const stage = state.precompact;
		if (!ctx && stage !== 'compacted') return null;
		const pct = ctx ? Math.max(0, Math.round((Number(ctx.ratio) || 0) * 100)) : 0;
		let text = `上下文 ${pct}%`;
		let cls = 'sr-island-meta-tag sr-island-meta-context';
		let stateCls = 'is-idle';
		if (stage === 'running') {
			text = '压缩中…';
			stateCls = 'is-running';
			cls += ' is-warn';
		} else if (stage === 'ready') {
			text = '摘要就绪';
			stateCls = 'is-ready';
			cls += ' is-warn';
		} else if (stage === 'compacted') {
			text = '已压缩';
			stateCls = 'is-compacted';
			cls += ' is-success';
		} else if (pct >= 85) {
			cls += ' is-warn';
			stateCls = 'is-hot';
		}
		const title = ctx
			? `已用 ${compactTok(ctx.used)} / 工作集 ${compactTok(ctx.budget)} tok（按对话预算 ${pct}%）· 对话 ${compactTok(ctx.conversation)} · system+工具 ${compactTok(ctx.overhead)}；85% 后台摘要，100% 应用或同步回退`
			: '上下文已压缩，占用将在下一轮模型调用后刷新';
		const compactText =
			stage === 'running' ? '压缩中…' : stage === 'ready' ? '摘要就绪' : stage === 'compacted' ? '已压缩' : `${pct}%`;
		return { text, cls, stateCls, title, compactText };
	};

	const renderMeta = () => {
		const env = state.environment ?? state.taskRecord?.environment ?? null;
		const items = [];
		if (state.startedAt) items.push({ cls: 'sr-island-meta-time', text: clockText(state.startedAt) });
		if (env?.file) items.push({ cls: 'sr-island-meta-file', text: `📄 ${env.fileTitle || env.file}` });
		if (env?.space) items.push({ cls: 'sr-island-meta-space', text: `🗂 ${env.space}` });
		if (state.difficulty && state.difficulty !== '未知') {
			items.push({ cls: 'sr-island-meta-tag', text: `难度 ${state.difficulty}` });
		}
		if (state.taskRecord?.status) {
			const label = state.taskRecord.status === 'success' ? '完成' : state.taskRecord.status === 'aborted' ? '中止' : '失败';
			items.push({ cls: `sr-island-meta-tag is-${state.taskRecord.status}`, text: label });
		}
		if (state.usage?.total > 0) {
			const total = state.usage.total;
			const text = total >= 1000 ? `${(total / 1000).toFixed(1)}k tok` : `${total} tok`;
			items.push({
				cls: 'sr-island-meta-tag sr-island-meta-usage',
				text,
				title: `输入 ${state.usage.prompt} · 输出 ${state.usage.completion} tokens`,
			});
		}
		const ctxView = contextView();
		if (ctxView) items.push({ cls: ctxView.cls, text: ctxView.text, title: ctxView.title });
		const caps = state.capabilities;
		if (caps) {
			items.push({
				cls: 'sr-island-meta-tag sr-island-meta-caps',
				text: `MCP ${caps.mcp.enabled}/${caps.mcp.total} · 技能 ${caps.skills}`,
				title: `MCP 服务器 ${caps.mcp.enabled}/${caps.mcp.total} 启用（stdio ${caps.mcp.stdio} · HTTP ${caps.mcp.http}）· 技能 ${caps.skills} 个可用`,
			});
		}
		const signature = items.map((item) => `${item.cls}:${item.text}:${item.title ?? ''}`).join('|');
		if (signature === metaSignature) return;
		metaSignature = signature;
		metaEl.textContent = '';
		for (const item of items) {
			const span = node(doc, 'span', item.cls, item.text);
			if (item.title) span.setAttribute('title', item.title);
			else if (env?.file && item.cls === 'sr-island-meta-file') span.setAttribute('title', env.file);
			metaEl.append(span);
		}
		metaEl.classList.toggle('is-hidden', items.length === 0);
	};

	const renderTask = () => {
		const goal = state.goal || state.title;
		const nodes = state.planNodes.length ? state.planNodes : null;
		const items = nodes
			? nodes.map((item) => planNodeLabel(item))
			: state.planItems.length
				? state.planItems
				: planItemsOf(state.taskRecord?.plan);
		const hasGoal = Boolean(goal);
		taskBox.classList.toggle('is-hidden', !hasGoal && items.length === 0);
		goalEl.textContent = hasGoal ? goal : '';
		goalEl.classList.toggle('is-hidden', !hasGoal);
		planEl.textContent = '';
		(nodes ?? items).slice(0, 6).forEach((item, index) => {
			const text = nodes ? planNodeLabel(item) : items[index];
			const li = node(doc, 'li', 'sr-island-plan-item', text);
			const title = nodes ? planNodeTitle(item) : '';
			if (title) li.setAttribute('title', title);
			planEl.append(li);
		});
		planEl.classList.toggle('is-hidden', items.length === 0);
	};

	const renderDiff = (parent, diff) => {
		if (!diff || (!diff.added && !diff.removed)) return;
		const pre = node(doc, 'pre', 'sr-island-diff');
		const lines = String(diff.snippet ?? '').split('\n').filter((line) => line !== '');
		for (const line of lines.slice(0, 10)) {
			const cls = line.startsWith('+') ? 'is-add' : line.startsWith('-') ? 'is-del' : 'is-ctx';
			pre.append(node(doc, 'span', `sr-island-diff-line ${cls}`, line));
		}
		const stat = node(doc, 'span', 'sr-island-diff-stat', `+${diff.added} / -${diff.removed}`);
		parent.append(pre, stat);
	};

	const renderSteps = () => {
		const steps = state.steps.slice(-8);
		const signature = steps
			.map(
				(step) =>
					`${step.id}:${step.status}:${step.ms}:${step.reason}:${step.diff?.snippet ?? ''}:${step.confidence ?? ''}:${step.reversible ?? ''}:${step.asserted ? 'a' : ''}:${step.snapshot?.path ?? ''}`,
			)
			.join('|');
		traceSummary.textContent = `执行轨迹 · ${state.steps.length} 步`;
		traceBox.classList.toggle('is-hidden', steps.length === 0);
		if (signature === stepSignature) return;
		stepSignature = signature;
		stepList.textContent = '';
		for (const step of steps) {
			const row = node(doc, 'li', `sr-island-step is-${step.status}`);
			const mark = node(doc, 'span', 'sr-island-step-mark');
			if (step.status === 'running') mark.append(node(doc, 'span', 'sr-island-spinner'));
			else if (step.status === 'error') mark.textContent = '✕';
			else if (step.status === 'blocked') mark.textContent = '⊘';
			else mark.textContent = '✓';
			const main = node(doc, 'div', 'sr-island-step-main');
			const line = node(doc, 'div', 'sr-island-step-line');
			if (step.reason) line.append(node(doc, 'span', 'sr-island-step-reason', `[${shorten(step.reason, 32)}]`));
			line.append(node(doc, 'span', 'sr-island-step-arrow', '→'));
			line.append(node(doc, 'span', 'sr-island-step-label', step.label));
			if (step.target) {
				const target = node(doc, 'span', 'sr-island-step-target', step.target);
				target.setAttribute('title', step.target);
				line.append(target);
			}
			const flags = [];
			if (step.asserted) flags.push(['断言失败', 'is-bad', step.assertMessage || '结果与预期不符']);
			if (step.reversible === false) flags.push(['不可逆', 'is-bad', '该操作难以撤销']);
			if (typeof step.confidence === 'number' && step.confidence < 0.6) {
				flags.push([`置信 ${Math.round(step.confidence * 100)}%`, 'is-warn', '模型对该操作的置信度低于 0.6']);
			}
			if (step.snapshot?.path) flags.push(['已备份', 'is-muted', step.snapshot.path]);
			if (flags.length) {
				const box = node(doc, 'span', 'sr-island-step-flags');
				for (const [text, cls, title] of flags) {
					const badge = node(doc, 'span', `sr-island-step-flag ${cls}`, text);
					if (title) badge.setAttribute('title', title);
					box.append(badge);
				}
				line.append(box);
			}
			line.append(
				node(
					doc,
					'span',
					'sr-island-step-ms',
					step.status === 'running' || step.status === 'blocked' ? '' : stepDuration(step.ms),
				),
			);
			main.append(line);
			renderDiff(main, step.diff);
			row.append(mark, main);
			stepList.append(row);
		}
	};

	const renderReflection = () => {
		const record = state.taskRecord;
		const summary = String(record?.summary ?? '').trim();
		const reflection = String(record?.reflection ?? '').trim();
		const errors = errorText(record?.errors ?? record?.errorText).trim();
		const evolution = (Array.isArray(record?.evolutionFeedback) ? record.evolutionFeedback : [])
			.map(evolutionView)
			.filter(Boolean);
		const show = Boolean(summary || reflection || errors || evolution.length);
		reflectionBox.classList.toggle('is-hidden', !show);
		if (!show) return;
		const status = record?.status;
		reflectionTitle.textContent =
			status === 'failed' ? '收尾反思 · 失败' : status === 'aborted' ? '收尾反思 · 中止' : '收尾反思 · 完成';
		reflectionTitle.className = `sr-island-reflection-title${status === 'failed' ? ' is-bad' : status === 'aborted' ? ' is-muted' : ''}`;
		reflectionSummary.textContent = summary;
		reflectionSummary.classList.toggle('is-hidden', !summary);
		reflectionText.textContent = reflection;
		reflectionText.classList.toggle('is-hidden', !reflection);
		reflectionErrors.textContent = errors;
		reflectionErrors.classList.toggle('is-hidden', !errors);
		reflectionEvolutionList.textContent = '';
		reflectionEvolution.classList.toggle('is-hidden', !evolution.length);
		for (const item of evolution) {
			const row = node(doc, 'li', 'sr-island-evolution-item');
			const head = node(doc, 'div', 'sr-island-evolution-head');
			head.append(node(doc, 'span', `sr-island-evolution-badge is-${item.type}`, item.label));
			if (item.title) head.append(node(doc, 'span', 'sr-island-evolution-name', item.title));
			row.append(head);
			if (item.purpose) row.append(node(doc, 'p', 'sr-island-evolution-text', item.purpose));
			if (item.parameters) row.append(node(doc, 'code', 'sr-island-evolution-params', item.parameters));
			if (item.detail) row.append(node(doc, 'p', 'sr-island-evolution-text', item.detail));
			reflectionEvolutionList.append(row);
		}
	};

	const renderEvolve = () => {
		const view = state.intent ? null : state.evolve;
		evolveBox.classList.toggle('is-hidden', !view);
		if (!view) {
			evolveSignals.textContent = '';
			return;
		}
		evolveBox.dataset.tone = view.tone || 'is-skip';
		evolveTitle.textContent = view.title;
		evolveWhen.textContent = view.at ? clockText(view.at) : '';
		evolveCause.textContent = view.cause;
		evolveCause.classList.toggle('is-hidden', !view.cause);
		evolveEffect.textContent = view.effect;
		evolveEffect.classList.toggle('is-hidden', !view.effect);
		evolveSignals.textContent = '';
		const signals = Array.isArray(view.signals) ? view.signals.slice(0, 4) : [];
		evolveSignals.classList.toggle('is-hidden', signals.length === 0);
		for (const signal of signals) {
			evolveSignals.append(
				node(
					doc,
					'li',
					'sr-island-evolve-signal',
					`${signal.tag ? `[${signal.tag}] ` : ''}${signal.message}`,
				),
			);
		}
	};

	const renderIntent = () => {
		const intent = state.intent;
		intentBox.classList.toggle('is-hidden', !intent);
		if (!intent) {
			intentActions.textContent = '';
			return;
		}
		intentBadge.textContent = intent.name || '提示';
		intentCountdown.textContent = `${Math.ceil(Math.max(0, state.intentLeft) / 1000)}s`;
		intentMessage.textContent = intent.message || '';
		const parts = [];
		if (intent.title) parts.push(`📄 ${intent.title}`);
		if (intent.folder) parts.push(`🗂 ${intent.folder}`);
		if (intent.selectionLength) parts.push(`已选 ${intent.selectionLength} 字`);
		else if (intent.wordCount) parts.push(`${intent.wordCount} 字`);
		intentMeta.textContent = parts.join(' · ');
		intentMeta.classList.toggle('is-hidden', parts.length === 0);
		intentActions.textContent = '';
		for (const button of intent.buttons ?? []) {
			const ghost = button.ignore || button.ghost;
			const btn = node(doc, 'button', `sr-island-intent-btn${ghost ? ' is-ghost' : ' is-primary'}`, button.label);
			btn.type = 'button';
			btn.addEventListener('click', () => chooseIntent(button));
			intentActions.append(btn);
		}
	};

	const snapshot = () => ({
		// 以岛内相位为准：turn-end 时 harness 的 busy 还是 true，等到下一次广播已经太晚。
		// main-done 之后只剩收尾反思，输入卡可以先放行；新提交仍会由 harness 排队。
		busy: isBusy() && !state.mainDone,
		phase: state.phase,
		title: state.title,
		startedAt: state.startedAt,
		elapsedMs: state.startedAt ? (state.endedAt || Date.now()) - state.startedAt : 0,
		queued: state.queued,
		goal: state.goal,
		plan: state.planItems.join('；'),
		environment: state.environment,
		steps: state.steps.slice(-6).map((step) => ({
			id: step.id,
			name: step.name,
			label: step.label,
			reason: step.reason,
			target: step.target,
			status: step.status,
			ms: step.ms,
		})),
		text: state.text.slice(-600),
		result: state.result.slice(0, 600),
		error: state.error.slice(0, 600),
		// 会话前台用：完整的流式正文、计划与工具轨迹，让回复在对话里逐字出现。
		live: {
			sessionId: state.session?.id ?? '',
			phase: state.phase,
			title: state.title,
			goal: state.goal,
			plan: (state.planNodes.length ? state.planNodes.map((node) => planNodeLabel(node)) : state.planItems).slice(0, 16),
			steps: state.steps.slice(-40).map((step) => ({
				id: step.id,
				name: step.name,
				label: step.label,
				reason: step.reason,
				target: step.target,
				status: step.status,
				ms: step.ms,
				error: step.error ? String(step.error).slice(0, 240) : '',
			})),
			// 本轮按顺序收下的正文段与工具行：面板边跑边续画，轮末再被落盘消息替换。
			items: state.liveItems.slice(-40).map((item) => {
				if (item.kind === 'text') return { kind: 'text', text: item.text, at: item.at };
				const step = state.steps.find((candidate) => candidate.id === item.id);
				return {
					kind: 'step',
					id: item.id,
					name: item.name,
					label: item.label,
					target: item.target,
					status: step?.status ?? 'done',
					error: step?.error ? String(step.error).slice(0, 240) : '',
				};
			}),
			text: state.text,
			reasoning: state.reasoning,
			retry: state.retry,
			startedAt: state.startedAt,
			endedAt: state.endedAt,
			mainDone: state.mainDone,
			result: state.result.slice(0, 1200),
			error: state.error.slice(0, 600),
			usage: state.usage,
			context: state.context
				? {
						used: state.context.used,
						conversation: state.context.conversation,
						overhead: state.context.overhead,
						budget: state.context.budget,
						messageBudget: state.context.messageBudget,
						ratio: state.context.ratio,
						step: state.context.step,
						at: state.context.at,
					}
				: null,
			precompact: state.precompact,
		},
		task: state.taskRecord
			? {
					status: state.taskRecord.status,
					summary: String(state.taskRecord.summary ?? '').slice(0, 300),
					reflection: String(state.taskRecord.reflection ?? '').slice(0, 600),
					errors: errorText(state.taskRecord.errors ?? state.taskRecord.errorText).slice(0, 300),
				}
			: null,
		intent: state.intent ? { name: state.intent.name, message: state.intent.message } : null,
		selfUpdate: state.selfUpdate
			? {
					sessionId: state.selfUpdate.sessionId,
					files: state.selfUpdate.files.slice(0, 12),
					at: state.selfUpdate.at,
					checking: state.selfUpdate.checking,
					ok: state.selfUpdate.ok,
					rolledBack: state.selfUpdate.rolledBack === true,
					error: String(state.selfUpdate.error ?? '').slice(0, 600),
				}
			: null,
		session: state.session
			? {
					id: state.session.id,
					title: state.session.title,
					titleSource: state.session.titleSource,
					createdAt: state.session.createdAt,
					updatedAt: state.session.updatedAt,
					messageCount: state.session.messageCount,
					leafId: state.session.leafId,
					branches: (state.session.branches ?? []).map((branch) => ({
						id: branch.id,
						leafId: branch.leafId,
						label: branch.label,
						messageCount: branch.messageCount,
						at: branch.at,
						current: branch.current,
						pending: branch.pending,
					})),
					tree: state.session.tree
						? {
								leaves: state.session.tree.leaves ?? 0,
								currentLeafId: state.session.tree.currentLeafId ?? '',
								rows: (state.session.tree.rows ?? []).map((row) => ({
									id: row.id,
									parentId: row.parentId,
									kind: row.kind,
									depth: row.depth,
									prefix: row.prefix,
									leafId: row.leafId,
									leaf: row.leaf,
									current: row.current,
									pending: row.pending,
									role: row.role,
									label: row.label,
									messageCount: row.messageCount,
									children: row.children,
									at: row.at,
								})),
							}
						: null,
				}
			: null,
	});

	const broadcast = () => {
		try {
			plugin.busEmit(CHANNEL, 'task:state', snapshot());
		} catch (err) {
			console.warn('[agent-island] 广播状态失败', err);
		}
	};

	const chatPanelOpen = () => {
		try {
			return Boolean(doc.querySelector('.agent-chat-overlay.is-open'));
		} catch {
			return false;
		}
	};

	const paint = () => {
		paintTimer = 0;
		// 会话面板在前台时，过程直接显示在对话流里，灵动岛不再抢占视线。
		island.classList.toggle('is-hidden', !state.visible || state.panelOpen || chatPanelOpen());
		island.classList.toggle('is-open', state.expanded);
		island.dataset.phase = state.phase;
		island.classList.toggle('has-intent', Boolean(state.intent));
		compact.setAttribute('aria-expanded', String(state.expanded));
		phaseEl.textContent = phaseLabel();
		elapsedEl.textContent = state.intent ? `${Math.ceil(Math.max(0, state.intentLeft) / 1000)}s` : elapsed();
		if (state.intent) {
			titleEl.textContent = intentTitle();
			titleEl.setAttribute('title', state.intent.message || '');
			countEl.textContent = `${state.intent.buttons.length} 个选项`;
		} else if (state.phase === 'evolve' && state.evolve) {
			titleEl.textContent = state.evolve.title;
			titleEl.setAttribute('title', state.evolve.cause || state.evolve.title);
			countEl.textContent = state.evolve.at ? clockText(state.evolve.at) : '';
		} else {
			titleEl.textContent = state.goal || state.title || 'Agent 任务';
			titleEl.setAttribute('title', state.goal || state.title);
			countEl.textContent = `${state.steps.length} 步 · ${elapsed() || '0s'}`;
		}
		renderMeta();
		renderTask();
		renderIntent();
		renderSteps();
		renderReflection();
		renderEvolve();
		if (state.intent) {
			// 意图是独立的一层，不把上一轮任务的目标、轨迹、反思混在下面。
			taskBox.classList.add('is-hidden');
			traceBox.classList.add('is-hidden');
			reflectionBox.classList.add('is-hidden');
		}
		streamEl.textContent = state.intent ? '' : bodyText();
		streamEl.classList.toggle('is-hidden', Boolean(state.intent));
		streamEl.classList.toggle('is-error', state.phase === 'error');
		noteEl.textContent = noteText();
		stopBtn.classList.toggle('is-hidden', Boolean(state.intent) || !isBusy());
		closeBtn.classList.toggle('is-hidden', Boolean(state.intent));
		head.classList.toggle('is-hidden', Boolean(state.intent));
		metaEl.classList.toggle('is-hidden', Boolean(state.intent) || metaEl.childElementCount === 0);
		const ctxView = state.intent ? null : contextView();
		budgetEl.textContent = ctxView?.compactText ?? '';
		budgetEl.className = `sr-island-budget${ctxView ? ` ${ctxView.stateCls}` : ''}`;
		budgetEl.classList.toggle('is-hidden', !ctxView);
		if (ctxView) budgetEl.setAttribute('title', ctxView.title);
		island.classList.toggle('is-compacting', state.precompact === 'running');
		broadcast();
	};

	const intentTitle = () => (state.intent ? shorten(state.intent.message || state.intent.name || '提示', 28) : '');

	const paintSoon = () => {
		if (paintTimer) return;
		paintTimer = setTimeout(paint, PAINT_DELAY);
	};

	// 预算事件按 300ms 合并：同一步里的 context / precompact 只触发一次重绘。
	const paintContextSoon = () => {
		if (paintTimer) return;
		paintTimer = setTimeout(paint, CONTEXT_PAINT_DELAY);
	};

	void loadCapabilities();

	const clearHide = () => {
		window.clearTimeout(hideTimer);
		hideTimer = 0;
	};

	const scheduleHide = (ms) => {
		clearHide();
		hideTimer = window.setTimeout(() => {
			hideTimer = 0;
			state.visible = false;
			state.expanded = false;
			paint();
		}, ms);
	};

	const findStep = (id) => {
		for (let i = state.steps.length - 1; i >= 0; i -= 1) {
			if (state.steps[i].id === id) return state.steps[i];
		}
		return null;
	};

	const trimLiveItems = () => {
		if (state.liveItems.length > 80) state.liveItems = state.liveItems.slice(-80);
	};

	// 正文遇到下一次工具调用才算一段落：先收进轨迹再清空，下一段从零开始流式追加。
	// 这样面板能把本轮逐步画成「Agent 正文 → 执行步骤 → 正文 …」，而不是一整团合并文本。
	const closeLiveText = () => {
		const text = String(state.text ?? '');
		if (!text.trim()) return;
		state.liveItems.push({ kind: 'text', text, at: new Date().toISOString() });
		trimLiveItems();
		state.text = '';
	};

	const pushLiveStep = (step) => {
		if (!step) return;
		state.liveItems.push({
			kind: 'step',
			id: step.id,
			name: step.name,
			label: step.label,
			target: step.target || '',
			at: new Date().toISOString(),
		});
		trimLiveItems();
	};

	const resetTask = () => {
		state.steps = [];
		state.liveItems = [];
		state.text = '';
		state.reasoning = '';
		state.result = '';
		state.error = '';
		state.goal = '';
		state.planItems = [];
		state.planNodes = [];
		state.difficulty = '';
		state.taskRecord = null;
		state.evolve = null;
		stepSignature = '';
	};

	const applyTaskRecord = (record) => {
		if (!record || typeof record !== 'object') return;
		state.taskRecord = record;
		if (record.goal) state.goal = String(record.goal);
		if (Array.isArray(record.planNodes) && record.planNodes.length && !state.planNodes.length) {
			state.planNodes = record.planNodes;
		}
		const items = planItemsOf(record.planItems ?? record.plan ?? record.planNodes);
		if (items.length && !state.planItems.length) state.planItems = items;
		if (record.difficulty && record.difficulty !== '未知') state.difficulty = record.difficulty;
		if (record.environment) state.environment = record.environment;
		if (Array.isArray(record.snapshots) && record.snapshots.length) state.snapshots = record.snapshots;
		if (Array.isArray(record.trace) && record.trace.length && !state.steps.length) {
			state.steps = record.trace.map((entry, index) => ({
				id: `record-${index}`,
				name: entry.tool,
				label: toolLabel(entry.tool),
				target: entry.target || '',
				reason: entry.reason || '',
				status: entry.ok === false ? 'error' : 'done',
				ms: Number(entry.ms) || 0,
				diff: entry.diff || null,
				confidence: typeof entry.confidence === 'number' ? entry.confidence : null,
				reversible: entry.reversible === true || entry.reversible === false ? entry.reversible : null,
				asserted: entry.asserted === true,
				assertMessage: String(entry.assertMessage ?? ''),
				snapshot: entry.snapshot || null,
			}));
			stepSignature = '';
		}
	};

	// ---- 被动意图 ----
	const stopIntentTimer = () => {
		window.clearInterval(intentTimer);
		intentTimer = 0;
	};

	const tickIntent = () => {
		if (!state.intent) return;
		state.intentLeft -= INTENT_TICK;
		if (state.intentLeft <= 0) {
			dismissIntent('timeout', true);
			return;
		}
		intentCountdown.textContent = `${Math.ceil(state.intentLeft / 1000)}s`;
		noteEl.textContent = noteText();
		elapsedEl.textContent = `${Math.ceil(state.intentLeft / 1000)}s`;
	};

	const clearIntentState = () => {
		stopIntentTimer();
		state.intent = null;
		state.intentLeft = 0;
	};

	const dismissIntent = (reason, notify) => {
		if (!state.intent) return;
		const key = state.intent.key;
		clearIntentState();
		if (notify) {
			try {
				plugin.busEmit(CHANNEL, 'intent:dismiss', { key, reason });
			} catch (err) {
				console.warn('[agent-island] 意图回执失败', err);
			}
		}
		if (!isBusy()) {
			state.expanded = false;
			scheduleHide(1600);
		}
		paint();
	};

	/** 断点恢复：沿用存档里的 task_id、计划与消息，注入恢复说明后继续执行。 */
	const resumeFromCheckpoint = (checkpoint, options = {}) => {
		if (!checkpoint) return;
		if (typeof api.agent?.isConfigured === 'function' && !api.agent.isConfigured()) {
			state.phase = 'error';
			state.error = '还没有配置模型。先在设置里填好 Agent 接口，再恢复断点。';
			state.visible = true;
			state.expanded = true;
			scheduleHide(24000);
			paint();
			return;
		}
		state.phase = 'thinking';
		state.title = `恢复：${checkpointTitle(checkpoint)}`;
		state.startedAt = Date.now();
		state.endedAt = 0;
		state.result = '';
		state.error = '';
		state.retry = '';
		resetTask();
		state.goal = String(checkpoint.goal ?? '');
		state.planItems = Array.isArray(checkpoint.current_plan)
			? checkpoint.current_plan.map((item) => String(item)).filter(Boolean)
			: [];
		state.planNodes = Array.isArray(checkpoint.plan_nodes) ? checkpoint.plan_nodes : [];
		state.visible = true;
		state.expanded = false;
		clearHide();
		paint();
		void refreshAgent()
			.then((active) => active.resume(checkpoint, { note: String(options?.note ?? '').trim() }))
			.catch((err) => {
				if (state.phase === 'error') return;
				state.phase = 'error';
				state.error = String(err?.message ?? err);
				state.visible = true;
				state.expanded = true;
				scheduleHide(24000);
				paint();
			});
	};

	const chooseIntent = (button) => {
		if (!state.intent || !button) return;
		const intent = state.intent;
		if (button.ignore) {
			dismissIntent('ignore', true);
			return;
		}
		if (button.resume) {
			const checkpoint = intent.checkpoint;
			dismissIntent('checkpoint-resume', true);
			resumeFromCheckpoint(checkpoint);
			return;
		}
		if (button.discard) {
			const checkpoint = intent.checkpoint;
			dismissIntent('checkpoint-discard', true);
			if (checkpoint?.task_id) {
				void removeCheckpoint(api.app, checkpoint.task_id).catch((err) => {
					console.warn('[agent-island] 删除断点存档失败', err);
				});
			}
			return;
		}
		// 触发来源要一路带到任务记录：入口（打开文件 / 切换标签 / 选中文字）、
		// 规则、按钮和文件缺一不可，否则 Agent 轨里与用户指令无从区分。
		const trigger = {
			kind: 'passive-intent',
			ruleId: intent.ruleId ?? '',
			ruleName: intent.name ?? '',
			entry: intent.source ?? '',
			action: button.label ?? '',
			path: intent.path ?? '',
			message: intent.message ?? '',
		};
		try {
			plugin.busEmit(CHANNEL, 'intent:action', { key: intent.key, label: button.label });
		} catch (err) {
			console.warn('[agent-island] 意图回执失败', err);
		}
		clearIntentState();
		paint();
		submit({ text: button.prompt, trigger });
	};

	const showIntent = (payload) => {
		if (!payload || !payload.message) return;
		if (isBusy()) {
			try {
				plugin.busEmit(CHANNEL, 'intent:dismiss', { key: payload.key, reason: 'busy' });
			} catch {
				/* 忙时不打扰 */
			}
			return;
		}
		const countdown = Math.max(3000, Math.min(300000, Number(payload.countdownMs) || 10000));
		state.intent = {
			...payload,
			buttons: Array.isArray(payload.buttons) && payload.buttons.length
				? payload.buttons
				: [{ label: '忽略', ignore: true }],
		};
		state.intentLeft = countdown;
		state.visible = true;
		state.expanded = true;
		clearHide();
		stopIntentTimer();
		intentTimer = window.setInterval(tickIntent, INTENT_TICK);
		paint();
	};

	// 启动扫描断点：刚写入的存档视为活跃任务，冷却期内不重复打扰。
	const PROMPTED_KEY = Symbol.for('space-runtime.agent.checkpoint.prompted');
	const PROMPT_COOLDOWN = 10 * 60 * 1000;
	const scanCheckpoints = async () => {
		if (agent.busy || state.intent || isBusy()) return;
		let rows = [];
		try {
			rows = await listCheckpoints(api.app);
		} catch {
			return;
		}
		const now = Date.now();
		const checkpoint = rows.find((row) => isCheckpointCandidate(row, { now }));
		if (!checkpoint || agent.busy || state.intent) return;
		let prompted = globalThis[PROMPTED_KEY];
		if (!(prompted instanceof Map)) {
			prompted = new Map();
			globalThis[PROMPTED_KEY] = prompted;
		}
		if (now - (Number(prompted.get(checkpoint.task_id)) || 0) < PROMPT_COOLDOWN) return;
		prompted.set(checkpoint.task_id, now);
		showIntent({
			key: `checkpoint:${checkpoint.task_id}`,
			name: '断点续传',
			message: `恢复中断的任务：【${checkpointTitle(checkpoint)}】`,
			countdownMs: 120000,
			checkpoint,
			buttons: [
				{ label: '恢复', resume: true },
				{ label: '放弃', discard: true, ghost: true },
			],
		});
	};

	// ---- Agent 事件 ----
	const onAgentEvent = (event) => {
		switch (event?.type) {
			case 'session': {
				state.session = event.session ?? null;
				paintSoon();
				return;
			}
			case 'context': {
				state.context = {
					used: Number(event.used) || 0,
					conversation: Number(event.conversation) || 0,
					overhead: Number(event.overhead) || 0,
					budget: Number(event.budget) || 0,
					messageBudget: Number(event.messageBudget) || 0,
					ratio: Number(event.ratio) || 0,
					step: Number(event.step) || 0,
					at: Number(event.at) || Date.now(),
				};
				// 压缩落地后占用回落，下一轮重新回到 Idle；摘要就绪先保留，等 100% 应用或丢弃。
				if (state.precompact === 'compacted' && state.context.ratio < 0.85) state.precompact = '';
				paintContextSoon();
				return;
			}
			case 'precompact': {
				const stage = String(event.state ?? '');
				if (stage === 'running') state.precompact = 'running';
				else if (stage === 'ready') state.precompact = 'ready';
				else if (stage === 'discarded' && state.precompact !== 'compacted') state.precompact = '';
				paintContextSoon();
				return;
			}
			case 'compaction': {
				if (event.compacted === false) {
					if (state.precompact === 'running' || state.precompact === 'ready') state.precompact = '';
				} else {
					state.precompact = 'compacted';
				}
				paintContextSoon();
				return;
			}
			case 'turn-start': {
				if (event.session) state.session = event.session;
				state.title = firstLine(event.text);
				state.phase = 'thinking';
				state.startedAt = Date.now();
				state.endedAt = 0;
				state.usage = null;
				state.mainDone = false;
				state.retry = '';
				state.result = '';
				state.error = '';
				state.environment = event.environment ?? null;
				state.snapshots = Array.isArray(event.snapshots) ? event.snapshots : [];
				resetTask();
				traceBox.open = false;
				state.queued = Math.max(0, state.queued - 1);
				state.visible = true;
				clearHide();
				paint();
				return;
			}
			case 'task-start': {
				if (event.goal) state.goal = String(event.goal);
				if (Array.isArray(event.planNodes) && event.planNodes.length) state.planNodes = event.planNodes;
				if (Array.isArray(event.planItems)) state.planItems = [...event.planItems];
				else if (event.plan) state.planItems = planItemsOf(event.plan);
				if (event.difficulty && event.difficulty !== '未知') state.difficulty = String(event.difficulty);
				if (event.environment) state.environment = event.environment;
				if (Array.isArray(event.snapshots) && event.snapshots.length) state.snapshots = event.snapshots;
				paintSoon();
				return;
			}
			case 'plan-file': {
				if (Array.isArray(event.items) && event.items.length) {
					state.planItems = event.items.map((item) => String(item));
				}
				if (Array.isArray(event.planNodes) && event.planNodes.length) state.planNodes = event.planNodes;
				paintSoon();
				return;
			}
			case 'plan-init':
			case 'plan-graph':
			case 'plan-step-start':
			case 'plan-step-done':
			case 'plan-step-skip':
			case 'plan-blocked':
			case 'plan-complete': {
				if (Array.isArray(event.planNodes) && event.planNodes.length) {
					state.planNodes = event.planNodes;
					state.planItems = event.planNodes.map((item) => String(item.text ?? '')).filter(Boolean);
				}
				paintSoon();
				return;
			}
			case 'main-done': {
				const result = event.result ?? {};
				if (result.session) state.session = result.session;
				state.endedAt = Date.now();
				const content = String(result.content ?? '').trim();
				state.result =
					content || (result.stopped === 'aborted' ? '任务已中止。' : '本轮已结束，但没有文字回复。');
				state.usage = result.usage ?? state.usage;
				state.mainDone = true;
				state.retry = '';
				paint();
				return;
			}
			case 'retrying': {
				state.retry = `网络或服务异常，正在重试（${event.attempt ?? 1}/${event.max ?? 1}）…`;
				state.phase = 'thinking';
				state.text = '';
				state.reasoning = '';
				paint();
				return;
			}
			case 'auto-continue': {
				// 单轮步数用完后自动续跑，别让任务停在半截。
				state.retry = `单轮步数已满，自动续跑（第 ${event.round ?? 1} 轮）…`;
				state.phase = 'thinking';
				state.mainDone = false;
				paint();
				return;
			}
			case 'reflection-start': {
				state.phase = 'reflection';
				state.expanded = true;
				traceBox.open = true;
				clearHide();
				paint();
				return;
			}
			case 'tool-start': {
				if (INTERNAL_TOOLS.has(event.name)) return;
				// 写 home/lib 的模块先记下来，轮末做一次导入自检。
				noteLibEdit(event.name, event.args);
				state.retry = '';
				state.phase = 'tool';
				closeLiveText();
				const startedStep = {
					id: event.id,
					name: event.name,
					label: toolLabel(event.name),
					reason: String(event.reason ?? ''),
					target: targetOf(event.args),
					status: 'running',
					t0: Date.now(),
					ms: 0,
					diff: null,
					confidence: typeof event.control?.confidence === 'number' ? event.control.confidence : null,
					reversible:
						event.control?.reversible === true || event.control?.reversible === false
							? event.control.reversible
							: null,
					asserted: false,
					assertMessage: '',
					snapshot: event.snapshot || null,
				};
				state.steps.push(startedStep);
				pushLiveStep(startedStep);
				paintSoon();
				return;
			}
			case 'tool-blocked': {
				if (INTERNAL_TOOLS.has(event.name)) return;
				closeLiveText();
				const blockedStep = {
					id: `${event.id || Date.now()}-blocked`,
					name: event.name,
					label: toolLabel(event.name),
					reason: String(event.message ?? '被拦截'),
					target: targetOf(event.args),
					status: 'blocked',
					t0: Date.now(),
					ms: 0,
					diff: null,
				};
				state.steps.push(blockedStep);
				pushLiveStep(blockedStep);
				paintSoon();
				return;
			}
			case 'tool-end': {
				if (INTERNAL_TOOLS.has(event.name)) return;
				const step = findStep(event.id);
				if (step) {
					step.status = event.ok === false ? 'error' : 'done';
					step.ms = Number(event.ms) || Date.now() - step.t0;
					step.diff = event.diff ?? null;
					if (event.error) step.error = event.error;
					if (typeof event.control?.confidence === 'number') step.confidence = event.control.confidence;
					if (event.control?.reversible === true || event.control?.reversible === false) {
						step.reversible = event.control.reversible;
					}
					if (event.asserted) {
						step.asserted = true;
						step.assertMessage = String(event.assertMessage ?? '');
					}
				}
				state.phase = 'thinking';
				paintSoon();
				return;
			}
			case 'chunk': {
				// 收尾反思是内部流程，不让它的文字混进主回复。
				if (state.phase === 'reflection') return;
				if (event.text) {
					state.retry = '';
					if (event.reasoning) {
						state.reasoning += event.text;
						if (state.reasoning.length > TEXT_CAP) {
							state.reasoning = state.reasoning.slice(-TEXT_CAP);
						}
						if (state.phase === 'writing') state.phase = 'thinking';
					} else {
						state.text += event.text;
						if (state.text.length > TEXT_CAP) state.text = state.text.slice(-TEXT_CAP);
						if (state.phase === 'thinking') state.phase = 'writing';
					}
				}
				paintSoon();
				return;
			}
			case 'task-end': {
				applyTaskRecord(event.record);
				state.phase = 'done';
				state.expanded = true;
				traceBox.open = true;
				clearHide();
				scheduleHide(12000);
				paint();
				return;
			}
			case 'turn-end': {
				const result = event.result ?? {};
				if (result.session) state.session = result.session;
				const finishedSessionId = state.session?.id ?? '';
				const stopped = String(result.stopped ?? '');
				const surgery = result.surgery && typeof result.surgery === 'object' ? result.surgery : null;
				// runSelfUpdateCheck 会清空 libEdits，先留一份给自动验证轮。
				// 手术日志里的文件也一并校验：生成工具文件 / 清单改动不一定经过 writeFile。
				const pendingVerifyFiles = normalizeVerifyFiles([
					...libEdits.keys(),
					...(Array.isArray(surgery?.files) ? surgery.files : []),
				]);
				state.endedAt = Date.now();
				const content = String(result.content ?? '').trim();
				state.result =
					content || (result.stopped === 'aborted' ? '任务已中止。' : '本轮已结束，但没有文字回复。');
				state.usage = result.usage ?? null;
				if (result.task) applyTaskRecord(result.task);
				if (result.stopped === 'aborted') {
					state.phase = 'aborted';
					state.expanded = false;
					scheduleHide(4000);
				} else if (state.queued > 0) {
					state.phase = 'thinking';
					resetTask();
					state.startedAt = Date.now();
					state.endedAt = 0;
				} else {
					state.phase = 'done';
					state.expanded = true;
					traceBox.open = true;
					scheduleHide(12000);
				}
				paint();
				// 中止轮不校验：用户停止时 index 已回滚（重载则把日志留给下次挂载）。
				if (stopped === 'aborted') {
					libEdits.clear();
					return;
				}
				// 轮末先校验本轮改过的 home/lib 模块；能加载才自动进入验证轮。
				// 有手术日志时同步 close / rollback，失败会自动回滚并续跑。
				void runSelfUpdateCheck(finishedSessionId, {
					taskId: surgery?.taskId,
					files: pendingVerifyFiles,
				}).then((ok) => {
					if (ok === false) return;
					// 已回滚的任务不再自动验证：被回滚的文件已恢复旧版（新建文件被删除），
					// 校验轮只会读到不存在的路径，白白多跑一轮。
					const rolledBack = surgery?.status === 'rolled-back';
					// 导入通过或任务已回滚：为恢复保留的断点可以清理。
					if (surgery?.taskId && (ok === true || rolledBack)) {
						void removeCheckpoint(api.app, surgery.taskId).catch((err) => {
							console.warn('[agent-island] 清理手术断点失败', err);
						});
					}
					if (ok === true && !rolledBack) scheduleAutoVerify(finishedSessionId, pendingVerifyFiles, stopped);
				});
				return;
			}
			case 'queued-dropped': {
				state.queued = 0;
				const texts = Array.isArray(event.texts)
					? event.texts.map((text) => String(text ?? '').trim()).filter(Boolean)
					: [];
				if (texts.length > 0) {
					const preview = texts.slice(0, 3).map((text) => `· ${shorten(firstLine(text), 40)}`).join(' ');
					const line = `排队未执行 ${texts.length} 条${preview ? `：${preview}` : ''}`;
					state.error = state.error ? `${state.error}\n${line}` : line;
					state.phase = 'error';
					state.visible = true;
					state.expanded = true;
					scheduleHide(24000);
				}
				paint();
				return;
			}
			case 'error': {
				if (event.session) state.session = event.session;
				state.phase = 'error';
				state.queued = 0;
				const surgery = event.surgery && typeof event.surgery === 'object' ? event.surgery : null;
				const message = String(event.message ?? '执行失败');
				state.error = surgery
					? `工具修改已按手术日志回滚${Array.isArray(surgery.files) && surgery.files.length ? `：${surgery.files.join('、')}` : ''}。\n${message}`
					: message;
				state.endedAt = Date.now();
				state.visible = true;
				state.expanded = true;
				scheduleHide(24000);
				paint();
				// 回滚已完成：把错误与恢复提示推回 Agent，恢复原断点继续任务（同一任务只试一次）。
				const taskId = String(event.taskId ?? surgery?.taskId ?? '').trim();
				if (surgery && taskId) {
					window.setTimeout(() => {
						void recoverAfterSurgery({ taskId, surgery, error: message });
					}, 900);
				}
				return;
			}
			case 'abort': {
				state.queued = 0;
				if (state.phase !== 'error') state.phase = 'aborted';
				paintSoon();
				return;
			}
			case 'queued':
			case 'followup-queued':
			case 'steer-queued': {
				state.queued += 1;
				paintSoon();
				return;
			}
			case 'steer-applied': {
				state.queued = Math.max(0, state.queued - 1);
				paintSoon();
				return;
			}
			default:
		}
	};

	// ---- 演化事件：认知线 / 架构线的触发前因与结果 ----
	const onEvolutionEvent = (event) => {
		const view = evolveNoticeOf(event);
		if (!view) return;
		// 「未触发」只是解释，不主动打断：岛还在收尾卡片上时补一行，已经隐藏就不再亮。
		const quiet = String(event?.type ?? '') === 'evolve-skip';
		if (quiet && !state.visible) return;
		state.evolve = view;
		// 任务还在跑时不抢焦点，等收尾后卡片自然出现；空闲或已收尾时直接亮岛。
		if (!isBusy() && !state.intent) {
			state.phase = 'evolve';
			state.visible = true;
			state.expanded = true;
			clearHide();
			scheduleHide(view.tone === 'is-error' ? 30000 : quiet ? 12000 : 20000);
		}
		paint();
	};

	// ---- 交互 ----
	compact.addEventListener('click', () => {
		state.expanded = !state.expanded;
		clearHide();
		paintSoon();
	});

	closeBtn.addEventListener('click', () => {
		state.expanded = false;
		if (!isBusy()) scheduleHide(4000);
		paintSoon();
	});

	stopBtn.addEventListener('click', () => {
		state.queued = 0;
		cancelAutoVerify();
		autoVerifyDepth = 0;
		agent.abort();
	});

	const onKeydown = (event) => {
		if (event.key === 'Escape' && state.expanded) {
			state.expanded = false;
			paintSoon();
		}
	};
	doc.addEventListener('keydown', onKeydown);

	// ---- 输入框请求 ----
	const submit = async (payload) => {
		const text = String(payload?.text ?? '').trim();
		const trigger = payload?.trigger ?? null;
		if (!text) return;
		// 用户自己提交时，上一轮的自改验证链到此为止；自动轮不重置深度。
		if (!payload?.auto) {
			cancelAutoVerify();
			autoVerifyDepth = 0;
		}
		if (typeof api.agent?.isConfigured === 'function' && !api.agent.isConfigured()) {
			state.phase = 'error';
			state.error = '还没有配置模型。先在设置里填好 Agent 接口，再交代任务。';
			state.visible = true;
			state.expanded = true;
			scheduleHide(24000);
			paint();
			return;
		}
		if (state.intent) dismissIntent('superseded', true);
		void loadCapabilities();
		if (!state.visible || !isBusy()) {
			state.phase = 'thinking';
			state.title = String(payload?.title ?? '').trim() || (payload?.auto ? '自改验证' : firstLine(text));
			state.startedAt = Date.now();
			state.endedAt = 0;
			resetTask();
			state.visible = true;
			state.expanded = false;
			clearHide();
		}
		paint();
		const active = await refreshAgent();
		void active.prompt(text, { trigger }).catch((err) => {
			if (state.phase === 'error') return;
			state.phase = 'error';
			state.error = String(err?.message ?? err);
			state.visible = true;
			state.expanded = true;
			scheduleHide(24000);
			paint();
		});
	};

	const resetSessionView = () => {
		state.visible = false;
		state.expanded = false;
		state.phase = 'idle';
		state.title = '';
		state.environment = null;
		state.snapshots = [];
		resetTask();
		state.queued = 0;
		state.startedAt = 0;
		state.endedAt = 0;
		state.usage = null;
		state.mainDone = false;
		state.retry = '';
		state.context = null;
		state.precompact = '';
		state.evolve = null;
		clearHide();
		paint();
	};

	const showSessionError = (err) => {
		state.phase = 'error';
		state.error = String(err?.message ?? err);
		state.visible = true;
		state.expanded = true;
		scheduleHide(24000);
		paint();
	};

	const newSession = async () => {
		if (agent.busy) return;
		cancelAutoVerify();
		autoVerifyDepth = 0;
		try {
			await agent.newSession();
		} catch (err) {
			showSessionError(err);
			return;
		}
		resetSessionView();
	};

	/** 新任务：换新会话，但把上一任务的 task_end 摘要带进第一条消息。 */
	const newTask = async () => {
		if (agent.busy) return;
		cancelAutoVerify();
		autoVerifyDepth = 0;
		try {
			await agent.newTask();
		} catch (err) {
			showSessionError(err);
			return;
		}
		resetSessionView();
	};

	const openSessionById = async (id) => {
		const target = String(id ?? '').trim();
		if (!target || agent.busy) return;
		if (agent.sessionId === target) {
			// 已经是这个会话也要回一次快照：会话面板刚打开时可能在等这次确认，
			// 静默返回会让「切换并继续」一直挂着，前台也拿不到 live 状态。
			try {
				state.session = agent.session ?? state.session;
			} catch {
				/* 会话还没建立 */
			}
			resetSessionView();
			return;
		}
		try {
			await agent.open(target);
		} catch (err) {
			showSessionError(err);
			return;
		}
		resetSessionView();
	};

	/** 改名 / 重新命名都允许从历史会话发起：先切到该会话，再改当前会话。 */
	const renameSession = async (payload) => {
		if (agent.busy) return;
		const title = typeof payload === 'string' ? payload : payload?.title;
		const sessionId = typeof payload === 'string' ? '' : String(payload?.sessionId ?? '');
		if (!String(title ?? '').trim()) return;
		try {
			if (sessionId && sessionId !== agent.sessionId) await agent.open(sessionId);
			await agent.renameSession(title);
		} catch (err) {
			showSessionError(err);
		}
	};

	const retitleSession = async (payload) => {
		if (agent.busy) return;
		const sessionId = String(payload?.sessionId ?? '');
		try {
			if (sessionId && sessionId !== agent.sessionId) await agent.open(sessionId);
			const title = await agent.regenerateTitle();
			if (!title) showSessionError(new Error('未能生成新标题，请检查模型配置或稍后重试'));
		} catch (err) {
			showSessionError(err);
		}
	};

	/** 分支可能来自历史会话：先切过去，再在对应节点分叉。 */
	const createBranch = async (payload) => {
		if (agent.busy) {
			showSessionError(new Error('Agent 执行中，结束后再分支'));
			return;
		}
		const sessionId = String(payload?.sessionId ?? '').trim();
		const messageId = String(payload?.messageId ?? '').trim();
		if (!messageId) return;
		try {
			if (sessionId && sessionId !== agent.sessionId) await agent.open(sessionId);
			await agent.createBranch(messageId);
		} catch (err) {
			showSessionError(err);
		}
	};

	const switchBranch = async (leafId) => {
		if (agent.busy) {
			showSessionError(new Error('Agent 执行中，结束后再切换分支'));
			return;
		}
		try {
			await agent.switchBranch(leafId);
		} catch (err) {
			showSessionError(err);
		}
	};

	// ---- 生命周期 ----
	let unsubscribe = agent.subscribe(onAgentEvent);
	api.effect(() => unsubscribe?.());

	/**
	 * 热更新兜底：后台灵动岛不会随 home/lib/* 重新挂载，旧实例会一直跑旧代码。
	 * 每次空闲提交前重新取模块；模块真的重新求值过（stamp 变了）才换实例。
	 * 不能比较工厂函数引用：widget 自带的 import 图与 api.import 缓存是两份模块求值。
	 */
	let refreshingAgent = null;
	const refreshAgent = () => {
		if (refreshingAgent) return refreshingAgent;
		refreshingAgent = (async () => {
			if (agent.busy) return agent;
			let mod = null;
			try {
				mod = await api.import('lib/agent/index.js');
			} catch (err) {
				console.warn('[agent-island] 重新加载 Agent 模块失败', err);
				return agent;
			}
			const factory = mod?.createVaultAgent;
			const stamp = mod?.AGENT_MODULE_STAMP ?? '';
			if (typeof factory !== 'function') return agent;
			if (stamp ? stamp === agentStamp : factory === agentFactory) return agent;
			const currentId = agent.sessionId;
			try {
				unsubscribe?.();
			} catch {
				/* 旧实例可能已随 scope 释放 */
			}
			adopt(factory(api, { maxSteps: 16 }), factory, stamp);
			unsubscribe = agent.subscribe(onAgentEvent);
			if (currentId) {
				try {
					await agent.open(currentId);
				} catch {
					/* 会话不可用就在下次提交时重新建 */
				}
			}
			console.warn('[agent-island] 检测到 lib 热更新，已换用新的 Agent 实例');
			return agent;
		})().finally(() => {
			refreshingAgent = null;
		});
		return refreshingAgent;
	};

	// bus 订阅全局只保留一份：热重载可能在同一 scope 里重复 mount，
	// 旧订阅不释放就会让一次提交跑出两个 Agent 实例（任务串线）。
	// 这里只停旧订阅，不再 abort：Agent 由全局 shared 接管，任务继续跑。
	const previousBus = globalThis[ISLAND_BUS_KEY];
	if (typeof previousBus === 'function') {
		try {
			previousBus();
		} catch {
			/* 旧实例可能已随旧 realm 释放 */
		}
	}
	const busStops = [];
	const busOn = (event, handler) => {
		const stop = plugin.busOn(CHANNEL, event, handler);
		if (typeof stop === 'function') busStops.push(stop);
	};
	const disposeBus = () => {
		for (const stop of busStops.splice(0)) {
			try {
				stop();
			} catch {
				/* 已释放 */
			}
		}
		if (globalThis[ISLAND_BUS_KEY] === disposeBus) delete globalThis[ISLAND_BUS_KEY];
	};
	globalThis[ISLAND_BUS_KEY] = disposeBus;
	api.effect(disposeBus);

	// 演化在任务收尾后异步跑，结果只能走记忆总线；订阅一次即可，热重载由 effect 释放。
	let stopMemoryEvents = () => {};
	try {
		stopMemoryEvents = onMemoryEvent(onEvolutionEvent);
	} catch (err) {
		console.warn('[agent-island] 订阅演化事件失败', err);
	}
	api.effect(() => stopMemoryEvents());

	busOn('task:submit', submit);
	busOn('task:abort', () => {
		state.queued = 0;
		cancelAutoVerify();
		autoVerifyDepth = 0;
		agent.abort();
	});
	busOn('task:new', () => void newSession());
	busOn('task:newtask', () => void newTask());
	busOn('task:open', (payload) => void openSessionById(payload?.id));
	busOn('task:ping', () => broadcast());
	busOn('panel:open', () => {
		state.panelOpen = true;
		paint();
	});
	busOn('panel:close', () => {
		state.panelOpen = false;
		paint();
	});
	busOn('session:rename', (payload) => void renameSession(payload));
	busOn('session:retitle', (payload) => void retitleSession(payload));
	busOn('branch:create', (payload) => void createBranch(payload));
	busOn('branch:switch', (payload) => void switchBranch(payload?.leafId));

	// 被动意图：显示、清除、回执。
	busOn('intent:show', showIntent);
	busOn('intent:clear', (payload) => {
		if (!state.intent) return;
		if (payload?.key && payload.key !== state.intent.key) return;
		clearIntentState();
		if (!isBusy()) {
			state.expanded = false;
			scheduleHide(1200);
		}
		paint();
	});

	const tick = window.setInterval(() => {
		if (!state.visible) return;
		if (state.phase === 'evolve') return;
		if (state.intent) {
			elapsedEl.textContent = `${Math.ceil(Math.max(0, state.intentLeft) / 1000)}s`;
			return;
		}
		if (state.startedAt) {
			elapsedEl.textContent = elapsed();
			countEl.textContent = `${state.steps.length} 步 · ${elapsed() || '0s'}`;
		}
	}, 1000);

	api.effect(() => {
		try {
			unsubscribe();
		} catch {
			/* 已随 scope 释放 */
		}
		// 后台 surface 重挂不该杀任务：先给新实例 2 秒接管窗口。
		// 真没人接管（插件卸载 / 长期离线）才按重载中止，保留断点。
		if (agent.busy && shared.agent === agent && !shared.pendingAbort) {
			shared.pendingAbort = window.setTimeout(() => {
				shared.pendingAbort = 0;
				if (shared.agent === agent && agent.busy) agent.abort({ keepCheckpoint: true });
			}, ORPHAN_ABORT_DELAY);
		}
		if (state.intent) {
			try {
				plugin.busEmit(CHANNEL, 'intent:dismiss', { key: state.intent.key, reason: 'island-stop' });
			} catch {
				/* 卸载时忽略 */
			}
		}
		clearIntentState();
		doc.removeEventListener('keydown', onKeydown);
		window.clearInterval(tick);
		window.clearTimeout(hideTimer);
		window.clearTimeout(paintTimer);
		layer.remove();
	});

	// 挂载后先补做上次没收尾的工具手术（导入校验 / 回滚 / 自动恢复），再扫描断点。
	void recoverOpenSurgery().finally(() => {
		void scanCheckpoints();
	});

	paint();
	// 重挂时接管了正在跑的会话：主动推一次状态，让对话面板立刻接上。
	if (agent.busy) broadcast();
}
