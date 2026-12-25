// 上下文剖析：每次模型请求发出前，把 messages / tools 拆成四段 token。
// 只观察，不改请求；记录追加到 home/system/memory/context-profile.jsonl，
// 面板按任务读回，画堆叠柱状图与单步快照。
//
// 四段口径：
//   system        system 消息（系统提示、核心认知切片、技能索引）
//   tools         本轮 tools schema 的 JSON 定义
//   history_convo 历史 user / assistant 消息
//   tool_results  历史 role: tool 结果

import { appendJsonLine, contextProfilePath, readJsonLines } from '../memory/paths.js';

const STORE = Symbol.for('space-runtime.agent.context-profiles');
const TOOL_SPIKE_TOKENS = 5000;
const LOAD_TAIL_CHARS = 900000;
const DETAIL_TOOL_LIMIT = 10;
const DETAIL_PREVIEW_CHARS = 120;
const DETAIL_PATH_CHARS = 160;
const DETAIL_GOAL_CHARS = 120;
const DETAIL_TOOL_NAMES = 60;
const DETAIL_SYSTEM_PARTS = 14;
const CHAIN_LIMIT = 100;

/** system 里固定区块的中文名；未登记的直接显示标签名。 */
const SYSTEM_LABELS = {
	tools: '工具说明',
	rules: '规则',
	project_context: '项目上下文',
	memory_anchor: '记忆锚点',
	cognition_slice: '认知切片',
	skills: '技能索引',
	available_skills: '技能索引',
	environment: '环境',
	addendum: '补充说明',
	task_plan: '任务计划',
	architecture_repairs: '架构修复',
};

function store() {
	if (!globalThis[STORE]) {
		globalThis[STORE] = {
			last: new Map(),
			listeners: new Set(),
			baseline: new Map(),
			chains: new Map(),
		};
	}
	return globalThis[STORE];
}

/** 测试用：清空内存中的基线、订阅与串行队列。 */
export function resetContextProfiler() {
	const s = store();
	s.last.clear();
	s.listeners.clear();
	s.baseline.clear();
	s.chains.clear();
}

/** 新记录落盘后通知面板；返回取消订阅函数。 */
export function subscribeContextProfiles(listener) {
	if (typeof listener !== 'function') return () => {};
	const s = store();
	s.listeners.add(listener);
	return () => s.listeners.delete(listener);
}

function notify(record) {
	for (const listener of store().listeners) {
		try {
			listener(record);
		} catch (err) {
			console.warn('[agent] 上下文剖析订阅回调失败', err);
		}
	}
}

function fnv(text) {
	let hash = 2166136261;
	const value = String(text ?? '');
	for (let i = 0; i < value.length; i += 1) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(16);
}

function contentOf(message) {
	const content = message?.content;
	if (typeof content === 'string') return content;
	if (content === null || content === undefined) return '';
	try {
		return JSON.stringify(content) ?? '';
	} catch {
		return '';
	}
}

function compact(text, limit) {
	const value = String(text ?? '').replace(/\s+/g, ' ').trim();
	return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/** 单段估算：消息走数组口径，字符串走文本口径；失败退回字符近似。 */
function tokenize(runtime, value) {
	if (Array.isArray(value)) {
		try {
			const tokens = runtime?.utils?.estimateTokens?.(value);
			if (Number.isFinite(tokens) && tokens >= 0) return Math.round(tokens);
		} catch {
			/* 估算失败时用 JSON 字符近似 */
		}
		try {
			return Math.ceil(JSON.stringify(value).length / 1.2);
		} catch {
			return 0;
		}
	}
	const text = typeof value === 'string' ? value : String(value ?? '');
	try {
		const tokens = runtime?.utils?.estimateTokens?.(text);
		if (Number.isFinite(tokens) && tokens >= 0) return Math.round(tokens);
	} catch {
		/* 估算失败时用字符近似 */
	}
	return Math.ceil(text.length / 1.2);
}

function collectCalls(messages) {
	const map = new Map();
	if (!Array.isArray(messages)) return map;
	for (const message of messages) {
		if (!message || message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
		for (const call of message.tool_calls) {
			const id = String(call?.id ?? call?.tool_call_id ?? '');
			if (!id) continue;
			let path = '';
			const raw = call?.function?.arguments;
			if (typeof raw === 'string' && raw) {
				try {
					const parsed = JSON.parse(raw);
					path = parsed?.path ?? parsed?.file ?? parsed?.target ?? '';
				} catch {
					/* 参数不是 JSON 时只保留工具名 */
				}
			} else if (raw && typeof raw === 'object') {
				path = raw.path ?? raw.file ?? raw.target ?? '';
			}
			map.set(id, {
				name: String(call?.function?.name ?? ''),
				path: compact(path, DETAIL_PATH_CHARS),
			});
		}
	}
	return map;
}

function toolNamesOf(tools) {
	if (!Array.isArray(tools)) return [];
	const names = [];
	for (const tool of tools) {
		const name = String(tool?.function?.name ?? tool?.name ?? '');
		if (name) names.push(name);
		if (names.length >= DETAIL_TOOL_NAMES) break;
	}
	return names;
}

/**
 * 按行首顶层标签把 system 切成若干块；preamble 单独一块。
 * 只认行首顶格标签：`<project_context>` 里紧贴的 `<project_instructions>` 也算一块，
 * 而 `<available_skills>` 内缩进的 `<skill>` / `<name>` 不会被切开。
 */
function splitSystemSections(text) {
	const value = String(text ?? '');
	const sections = [];
	const re = /\n(?=<([a-z_]+)[\s>])/g;
	let last = 0;
	let tag = '';
	let match;
	while ((match = re.exec(value))) {
		sections.push({ tag: tag || 'preamble', text: value.slice(last, match.index) });
		last = match.index + 1;
		tag = match[1];
	}
	sections.push({ tag: tag || 'preamble', text: value.slice(last) });
	return sections;
}

function systemPathLabel(text) {
	const match = /^<project_instructions path="([^"]+)"/.exec(String(text ?? ''));
	if (!match) return '';
	const path = match[1];
	return `项目上下文 · ${path.length > 44 ? `${path.slice(0, 43)}…` : path}`;
}

/** system 各区块的 token 归因：回答「固定开销到底花在哪」。 */
function attributeSystem(runtime, text) {
	if (!text) return [];
	const items = [];
	for (const section of splitSystemSections(text)) {
		// 只被切开、没有正文的包装标签（如 <project_context> 独占一行）不单独计数。
		if (/^<[a-z_]+>\s*$/.test(section.text.trim())) continue;
		const tokens = tokenize(runtime, section.text);
		if (tokens <= 0) continue;
		const label =
			systemPathLabel(section.text) || SYSTEM_LABELS[section.tag] || section.tag || 'system';
		const existing = items.find((item) => item.label === label);
		if (existing) {
			existing.tokens += tokens;
			existing.chars += section.text.length;
		} else {
			items.push({ label, tokens, chars: section.text.length });
		}
	}
	return items.sort((a, b) => b.tokens - a.tokens).slice(0, DETAIL_SYSTEM_PARTS);
}

/** 每个工具 schema 各占多少 token，找出最肥的那几个。 */
function attributeTools(runtime, tools) {
	if (!Array.isArray(tools)) return [];
	const items = [];
	for (const tool of tools) {
		const name = String(tool?.function?.name ?? tool?.name ?? 'tool');
		let text = '';
		try {
			text = JSON.stringify(tool) ?? '';
		} catch {
			text = '';
		}
		const tokens = text ? tokenize(runtime, text) : 0;
		if (tokens <= 0) continue;
		items.push({ name, tokens, chars: text.length });
	}
	return items.sort((a, b) => b.tokens - a.tokens);
}

function buildBreakdown({ runtime, messages, tools }) {
	const breakdown = { system: 0, tools: 0, history_convo: 0, tool_results: 0 };
	const calls = collectCalls(messages);
	const systemParts = [];
	const toolItems = [];
	let systemChars = 0;
	let historyCount = 0;
	let toolResultCount = 0;
	let cognition = false;
	let skills = false;

	for (const message of messages) {
		if (!message || typeof message !== 'object') continue;
		const role = String(message.role ?? '');
		if (role === 'system') {
			const text = contentOf(message);
			systemParts.push(text);
			systemChars += text.length;
			if (text.includes('<cognition_slice>')) cognition = true;
			if (text.includes('<skills>')) skills = true;
			breakdown.system += tokenize(runtime, [message]);
		} else if (role === 'tool') {
			const text = contentOf(message);
			const info = calls.get(String(message.tool_call_id ?? '')) ?? {};
			const tokens = tokenize(runtime, [message]);
			breakdown.tool_results += tokens;
			toolResultCount += 1;
			toolItems.push({
				name: info.name || 'tool',
				tokens,
				chars: text.length,
				path: info.path || '',
				preview: compact(text, DETAIL_PREVIEW_CHARS),
			});
		} else {
			breakdown.history_convo += tokenize(runtime, [message]);
			historyCount += 1;
		}
	}

	const toolText = Array.isArray(tools) && tools.length > 0 ? JSON.stringify(tools) : '';
	breakdown.tools = toolText ? tokenize(runtime, toolText) : 0;
	toolItems.sort((a, b) => b.tokens - a.tokens);
	const systemText = systemParts.join('\n\n');

	return {
		breakdown,
		systemText,
		toolsText: toolText,
		detail: {
			system_chars: systemChars,
			system_flags: [cognition ? 'cognition' : '', skills ? 'skills' : ''].filter(Boolean),
			system_parts: attributeSystem(runtime, systemText),
			tool_count: Array.isArray(tools) ? tools.length : 0,
			tool_names: toolNamesOf(tools),
			tool_schema_parts: attributeTools(runtime, tools),
			history_count: historyCount,
			tool_result_count: toolResultCount,
			tool_results: toolItems.slice(0, DETAIL_TOOL_LIMIT),
		},
	};
}

function resolveTaskId(run) {
	return String(run?.taskId || run?.lifecycle?.task?.taskId || run?.sessionId || 'adhoc');
}

function diffBreakdown(current, previous) {
	if (!previous) return { ...current, total: current.system + current.tools + current.history_convo + current.tool_results };
	const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
	return {
		system: num(current.system) - num(previous.system),
		tools: num(current.tools) - num(previous.tools),
		history_convo: num(current.history_convo) - num(previous.history_convo),
		tool_results: num(current.tool_results) - num(previous.tool_results),
		total:
			num(current.system) +
			num(current.tools) +
			num(current.history_convo) +
			num(current.tool_results) -
			(num(previous.total) ||
				num(previous.system) + num(previous.tools) + num(previous.history_convo) + num(previous.tool_results)),
	};
}

async function baselineFor(app, taskId) {
	const s = store();
	if (s.last.has(taskId)) return s.last.get(taskId);
	if (s.baseline.has(taskId)) return s.baseline.get(taskId);
	const promise = (async () => {
		try {
			const rows = await readJsonLines(app, contextProfilePath(app), 300000);
			for (let i = rows.length - 1; i >= 0; i -= 1) {
				if (String(rows[i]?.task_id ?? '') === taskId) return rows[i];
			}
		} catch {
			/* 文件缺失或损坏时按首步处理 */
		}
		return null;
	})();
	s.baseline.set(taskId, promise);
	const row = await promise;
	s.baseline.delete(taskId);
	if (row) s.last.set(taskId, row);
	return row;
}

function warningsOf(previous, delta, prefix) {
	const warnings = [];
	// 首步没有上一步可比：历史里本来就有的工具结果不是「单步暴涨」。
	if (previous && Number(delta.tool_results) >= TOOL_SPIKE_TOKENS) warnings.push('tool-results-spike');
	if (previous?.prefix?.system && previous.prefix.system !== prefix.system) warnings.push('prefix-system-change');
	if (previous?.prefix?.tools && previous.prefix.tools !== prefix.tools) warnings.push('prefix-tools-change');
	return warnings;
}

async function runProfile({ app, runtime, run, messages, tools, step, now }, taskId) {
	if (!app || !Array.isArray(messages) || messages.length === 0) return null;
	if (run?.subagent === true || run?.lifecycle?.reflecting) return null;

	// 先同步拆快照再等基线：首步要读文件，期间 messages 不能被下一轮改写。
	const built = buildBreakdown({ runtime, messages, tools });
	const previous = await baselineFor(app, taskId);
	const total =
		built.breakdown.system + built.breakdown.tools + built.breakdown.history_convo + built.breakdown.tool_results;
	const delta = diffBreakdown(built.breakdown, previous?.breakdown);
	const prefix = { system: fnv(built.systemText), tools: fnv(built.toolsText) };
	const warnings = warningsOf(previous, delta, prefix);
	// 步号只按同一任务的上一条记录递增，和内核 step 分开记。
	const stepNo = (Number(previous?.step) || 0) + 1;
	const at = Number(now) > 0 ? new Date(Number(now)) : new Date();

	const record = {
		task_id: taskId,
		session_id: String(run?.sessionId ?? ''),
		goal: compact(run?.goal, DETAIL_GOAL_CHARS),
		step: stepNo,
		kernel_step: Number(step) || 0,
		timestamp: at.toISOString(),
		total_tokens: total,
		budget: Number(run?.tokenBudget) || 0,
		breakdown: built.breakdown,
		delta,
		prefix,
		warnings,
		detail: built.detail,
	};

	store().last.set(taskId, record);
	await appendJsonLine(app, contextProfilePath(app), record);
	notify(record);
	return record;
}

/**
 * 记录一次模型请求前的 token 组成。
 * 同一任务的记录串行计算，保证步号连续、增量基线不串。
 * @param {{ app?: object, runtime?: object, run?: object, messages?: object[], tools?: object[], step?: number, now?: number }} options
 */
export function profileRequest(options = {}) {
	const run = options.run;
	const taskId = resolveTaskId(run);
	const s = store();
	const previous = s.chains.get(taskId) ?? Promise.resolve();
	const next = previous
		.catch(() => undefined)
		.then(() => runProfile({ ...options, app: options.app ?? run?.app }, taskId));
	s.chains.set(taskId, next);
	if (s.chains.size > CHAIN_LIMIT) {
		for (const key of s.chains.keys()) {
			if (key !== taskId) {
				s.chains.delete(key);
				break;
			}
		}
	}
	return next;
}

/** 读取某个任务的全部剖面；taskId 为空时返回尾部所有记录。 */
export async function loadContextProfile(app, taskId = '', options = {}) {
	const rows = await readJsonLines(
		app,
		contextProfilePath(app),
		Math.max(20000, Number(options.maxChars) || LOAD_TAIL_CHARS),
	);
	const id = String(taskId ?? '');
	return id ? rows.filter((row) => String(row?.task_id ?? '') === id) : rows;
}

/** 最近任务清单：按最后一条记录的时间倒序。 */
export async function listProfileTasks(app, options = {}) {
	const rows = await readJsonLines(
		app,
		contextProfilePath(app),
		Math.max(20000, Number(options.maxChars) || LOAD_TAIL_CHARS),
	);
	const tasks = new Map();
	for (const row of rows) {
		const taskId = String(row?.task_id ?? '');
		if (!taskId) continue;
		const current =
			tasks.get(taskId) ??
			{
				taskId,
				sessionId: String(row?.session_id ?? ''),
				goal: '',
				calls: 0,
				steps: 0,
				totalTokens: 0,
				maxTokens: 0,
				firstAt: '',
				lastAt: '',
			};
		current.calls += 1;
		current.steps = Math.max(current.steps, Number(row?.step) || 0);
		current.totalTokens = Number(row?.total_tokens) || current.totalTokens;
		current.maxTokens = Math.max(current.maxTokens, Number(row?.total_tokens) || 0);
		current.firstAt = current.firstAt || String(row?.timestamp ?? '');
		current.lastAt = String(row?.timestamp ?? '') || current.lastAt;
		if (!current.goal && row?.goal) current.goal = String(row.goal);
		tasks.set(taskId, current);
	}
	return [...tasks.values()].sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
}
