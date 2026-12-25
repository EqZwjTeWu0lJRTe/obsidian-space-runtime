// 全局切面：把内核的五个 Hook 接到「当前活动运行」上，并兜底工具结果落盘与上下文压缩。
// 同一 runtime 只安装一次；热重载后旧切面会被注销，避免重复触发。

import { getActiveRun } from './events.js';
import { compactMessages } from './compaction.js';
import { inspectToolCall } from './sandbox.js';
import { assertToolResult, planSnapshot, readControl } from './control-plane.js';
import { queueDirectToolLoad } from './progressive-tools.js';
import { CHECKPOINT_SKIP_TOOLS, notePlanOutcome, saveCheckpoint } from './checkpoint.js';
import { isGeneratedToolName, noteGeneratedToolOutcome } from './generated-tools.js';
import { beginToolSurgery, noteRuntimeWrite } from './tool-surgery.js';
import { profileRequest } from './context-profiler.js';
import { applyMemoryPack } from './memory-pack.js';

const HOOK_STORE = Symbol.for('space-runtime.agent.vault-hooks');
const OWNER = {};
// 第一层（本地、零成本）：readFile 主动预览上限约 1900 字符，低于落盘阈值；
// 其余工具结果超过 8000 字符才落盘换指针。load_tools / verify_lib / run_vault_check 这类
// 摘要型结果常在 2–7K 之间，阈值过低会让每次调用都变成「落盘 + readFile 回读」的嵌套链。
// 旧结果仍由 pruneToolResults 按预算折叠，不会长期占用上下文。
const DEFAULT_TOOL_RESULT_CAP = 8000;
const DEFAULT_KEEP_TOKENS = 12000;
const DEFAULT_TOKEN_BUDGET = 28000;

// 本地淘汰只动 tool 消息：按「对话消息预算」判断，不把 system 与工具 schema 算成对话内容。
const SOFT_RATIO = 0.55;
const HARD_RATIO = 0.72;
// 历史结果超过 700 字符就值得换成路径指针；太小的结果换指针省不下多少上下文，反而让模型二次回读。
const MIN_ELIDE_CHARS = 700;
// 淘汰时保留头尾摘录（合计约 440 字符），避免模型只拿到一个路径、看不到任何结论。
const ELIDE_PREVIEW_HEAD = 320;
const ELIDE_PREVIEW_TAIL = 120;
const MIN_ELIDE_SAVING = 100;
// 最近 2 步完全不动；最近 6 步内的读取保留头尾，写操作始终保留 chars / lines / diff；
// 更早的结果统一折叠成指针，需要时按路径回读。
const PROTECT_STEPS = 2;
const RECENT_STEPS = 6;
// 按步龄折叠：超过 8 步的工具结果每轮都要重发，哪怕没到预算阈值也换成可回读的指针。
const AGE_FOLD_STEPS = 8;
const WRITE_TOOLS = new Set(['writeFile', 'editFile', 'appendToNote', 'trashFile', 'move']);
// 写参数折叠：成功后旧的 content / oldText / newText 不再每轮随 assistant 消息重发。
const WRITE_ARG_FIELDS = ['content', 'oldText', 'newText', 'text'];
const WRITE_ARG_MIN_CHARS = 700;
// 折叠占位保留一小段头尾，模型确认「写了什么」时不必立刻回读整篇。
const WRITE_ARG_PREVIEW_HEAD = 120;
const WRITE_ARG_PREVIEW_TAIL = 80;
const PREVIEW_CHARS = 700;
const REPEAT_NUDGE_AT = 3;

function safeString(value) {
	if (typeof value === 'string') return value;
	if (value === null) return 'null';
	if (value === undefined) return 'undefined';
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return '[无法序列化的结果]';
	}
}

function contentOf(message) {
	return typeof message?.content === 'string' ? message.content : safeString(message?.content);
}

// 只认我们自己写的标记前缀，不能看内容里是否出现 /agent-cache/：
// 用户完全可能让 agent 读取讨论这套机制的文档，正文里就带着这个路径。
const COMPACT_MARKERS = [
	'[已省略工具结果]',
	'[工具结果过大，已落盘]',
	'[与上次相同]',
	'[已被后续同参数调用取代]',
	'[已被后续写入取代]',
	'[结果已折叠]',
	'[写操作结果]',
];

function alreadyCompact(content) {
	return COMPACT_MARKERS.some((prefix) => content.startsWith(prefix));
}

function stableValue(value, depth = 0) {
	if (depth > 6) return '"[…]"';
	if (Array.isArray(value)) return `[${value.map((item) => stableValue(item, depth + 1)).join(',')}]`;
	if (value && typeof value === 'object') {
		const keys = Object.keys(value).sort();
		return `{${keys.map((key) => `${JSON.stringify(key)}:${stableValue(value[key], depth + 1)}`).join(',')}}`;
	}
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return '[无法序列化]';
	}
}

/** 工具名 + 规范化参数；参数键顺序不同也视为同一调用。 */
function signatureOf(name, args) {
	return `${name ?? 'tool'}|${stableValue(args ?? null)}`;
}

function ensureRunState(run) {
	if (!run) return;
	if (!(run.toolSigs instanceof Map)) run.toolSigs = new Map();
	if (!(run.callSnapshots instanceof Map)) run.callSnapshots = new Map();
	if (!Array.isArray(run.toolResults)) run.toolResults = [];
	if (!(run.elided instanceof Set)) run.elided = new Set();
	if (typeof run.lastToolSig !== 'string') run.lastToolSig = '';
	if (typeof run.lastToolCallId !== 'string') run.lastToolCallId = '';
	if (typeof run.repeatCount !== 'number') run.repeatCount = 0;
}

/** FNV-1a；只用于判断两次结果是否逐字相同，不落盘。 */
function hashText(text) {
	let hash = 2166136261;
	for (let i = 0; i < text.length; i += 1) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

// 去重只跳过本机制或压缩层已经换过标记的结果；落盘指针仍可去重（重复大文件读取正是大头）。
const DEDUPE_SKIP = ['[与上次相同]', '[已被后续同参数调用取代]', '[结果已折叠]', '[已省略工具结果]', '[写操作结果]'];

/** 落盘指针里的原文路径；不是落盘结果时返回空串。 */
function spillPathOf(content) {
	const match = /完整内容保存到\s*([^。\n]+)。/.exec(String(content ?? ''));
	return match ? match[1].trim() : '';
}

/**
 * 同签名调用只保留最新一次结果：旧的换成指向最新结果的短标记。
 * 结果内容不同时先保留旧结果原文路径（必要时落盘），保证信息不丢；放在 onRequest 里做，
 * onToolResult 仍把真实结果交给记忆引擎记录。
 */
export async function dedupeToolResults({ runtime, messages, run } = {}) {
	if (!Array.isArray(messages) || !run || !Array.isArray(run.toolResults) || run.toolResults.length === 0) {
		return { count: 0, chars: 0, spilled: 0 };
	}
	const byCallId = new Map();
	for (const message of messages) {
		if (message?.role === 'tool' && message.tool_call_id) byCallId.set(String(message.tool_call_id), message);
	}
	// 每个签名只认最后一次调用；旧结果全部指向它。
	const latest = new Map();
	for (const record of run.toolResults) {
		if (byCallId.has(record.callId)) latest.set(record.sig, record);
	}
	let count = 0;
	let saved = 0;
	let spilled = 0;
	for (const record of run.toolResults) {
		const winner = latest.get(record.sig);
		if (!winner || winner === record) continue;
		const message = byCallId.get(record.callId);
		if (!message) continue;
		const content = contentOf(message);
		// 已经换过标记的结果不要再改一次，否则每次 onRequest 都会重复发 dedupe 事件。
		if (!content || DEDUPE_SKIP.some((prefix) => content.startsWith(prefix)) || run.elided?.has(record.callId)) continue;
		const same = winner.hash === record.hash && winner.length === record.length;
		let originalPath = '';
		let wrote = false;
		if (!same) {
			// 内容不同：先拿到旧结果原文路径（落盘指针可直接取），再用标记换掉，避免丢信息。
			originalPath = spillPathOf(content);
			if (!originalPath) {
				if (!runtime?.utils?.toFilePointer) continue;
				try {
					const pointer = await runtime.utils.toFilePointer(content, {
						name: `${record.name}-${record.callId || 'result'}`,
						previewLines: 1,
					});
					originalPath = pointer.path;
					wrote = true;
				} catch {
					continue;
				}
			}
		}
		const marker = same
			? `[与上次相同] ${record.name} 用相同参数得到相同结果（${record.length} 字符）。直接参考后续调用 ${winner.callId} 的结果。`
			: `[已被后续同参数调用取代] ${record.name} 原结果 ${record.length} 字符；最新结果见后续调用 ${winner.callId}（${winner.length} 字符）。旧结果原文：${originalPath}`;
		if (marker.length + MIN_ELIDE_SAVING > content.length) continue;
		message.content = marker;
		run.elided?.add?.(record.callId);
		count += 1;
		saved += content.length - marker.length;
		if (wrote) spilled += 1;
		run.emit?.({
			type: 'dedupe',
			name: record.name,
			id: record.callId,
			previous: winner.callId,
			replaced: true,
			spilled: wrote,
		});
	}
	return { count, chars: saved, spilled };
}

/** 写结果是否成功：标准摘要或带 path 且无 error 的结构化返回。 */
function writeSucceeded(content) {
	const text = String(content ?? '');
	if (!text) return false;
	if (text.startsWith('[写操作结果]')) return true;
	const data = resultObject(text);
	return Boolean(data && data.path && !('error' in data));
}

/** 写参数折叠标记：保留头尾各一小段，完整正文仍在磁盘上。 */
function writeArgMarker(value) {
	const head = Math.min(WRITE_ARG_PREVIEW_HEAD, value.length);
	const tail = Math.min(WRITE_ARG_PREVIEW_TAIL, Math.max(0, value.length - head));
	const headText = value.slice(0, head);
	const tailText = tail > 0 ? value.slice(-tail) : '';
	return `[已折叠 ${value.length} 字符：已写入文件]\n开头：${headText}\n…\n结尾：${tailText}\n（完整正文用 readFile 回看）`;
}

/**
 * 写参数折叠：成功写入且已过保护期的调用，把 assistant 消息里的整段
 * content / oldText / newText 换成带少量头尾的短标记；文件正文已在磁盘上。
 */
export function foldWriteArguments({ messages, run, step = 0 } = {}) {
	if (!Array.isArray(messages) || !run || messages.length === 0) return { count: 0, chars: 0 };
	const currentStep = Number(step) || 0;
	const steps = run.toolSteps;
	const byCallId = new Map();
	for (const message of messages) {
		if (message?.role === 'tool' && message.tool_call_id) byCallId.set(String(message.tool_call_id), message);
	}
	let count = 0;
	let saved = 0;
	for (const message of messages) {
		if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
		for (const call of message.tool_calls) {
			const name = String(call?.function?.name ?? '');
			if (!WRITE_TOOLS.has(name)) continue;
			const callId = String(call?.id ?? '');
			if (!callId) continue;
			const toolStep = steps?.get(callId);
			// 最近两步的写参数可能还在被引用（Diff / 续写）；步龄未知时也保守保留。
			if (typeof toolStep !== 'number' || currentStep - toolStep <= PROTECT_STEPS) continue;
			const result = byCallId.get(callId);
			if (!result || !writeSucceeded(contentOf(result))) continue;
			const raw = call?.function?.arguments;
			let args = null;
			let serialized = false;
			if (typeof raw === 'string') {
				try {
					args = JSON.parse(raw);
					serialized = true;
				} catch {
					continue;
				}
			} else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
				args = { ...raw };
			}
			if (!args || typeof args !== 'object' || Array.isArray(args)) continue;
			let changed = 0;
			for (const key of WRITE_ARG_FIELDS) {
				const value = args[key];
				if (typeof value !== 'string' || value.length < WRITE_ARG_MIN_CHARS) continue;
				const marker = writeArgMarker(value);
				args[key] = marker;
				changed += value.length - marker.length;
			}
			if (changed <= MIN_ELIDE_SAVING) continue;
			call.function.arguments = serialized ? JSON.stringify(args) : args;
			count += 1;
			saved += changed;
		}
	}
	if (count > 0) run.emit?.({ type: 'write-args-fold', count, chars: saved });
	return { count, chars: saved };
}

/** 从工具调用参数里取 path；参数不是 JSON 或没有 path 时返回空串。 */
function callPathOf(call) {
	let args = call?.function?.arguments;
	if (typeof args === 'string') {
		try {
			args = JSON.parse(args);
		} catch {
			return '';
		}
	}
	if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
	return String(args.path ?? '').trim();
}

/**
 * 写后失效：同一路径先读后写，旧的读取结果已经过时，换成指向原文的指针。
 * 模型需要旧版可比对时回读指针；需要当前内容时重新 readFile。
 */
export async function foldStaleReads({ runtime, messages, run, step = 0 } = {}) {
	if (!Array.isArray(messages) || !run || messages.length === 0) return { count: 0, chars: 0 };
	const currentStep = Number(step) || 0;
	const steps = run.toolSteps;
	const byCallId = new Map();
	for (const message of messages) {
		if (message?.role === 'tool' && message.tool_call_id) byCallId.set(String(message.tool_call_id), message);
	}
	// 每个路径最后一次成功写入的调用与步号。
	const lastWrite = new Map();
	for (const message of messages) {
		if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
		for (const call of message.tool_calls) {
			const name = String(call?.function?.name ?? '');
			if (!WRITE_TOOLS.has(name)) continue;
			const callId = String(call?.id ?? '');
			const result = byCallId.get(callId);
			if (!result || !writeSucceeded(contentOf(result))) continue;
			const path = callPathOf(call);
			const toolStep = steps?.get(callId);
			if (!path || typeof toolStep !== 'number') continue;
			const previous = lastWrite.get(path);
			if (!previous || toolStep >= previous.step) lastWrite.set(path, { id: callId, step: toolStep });
		}
	}
	if (lastWrite.size === 0) return { count: 0, chars: 0 };

	let count = 0;
	let saved = 0;
	for (const message of messages) {
		if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
		for (const call of message.tool_calls) {
			if (String(call?.function?.name ?? '') !== 'readFile') continue;
			const callId = String(call?.id ?? '');
			const path = callPathOf(call);
			const write = path ? lastWrite.get(path) : null;
			if (!write || write.id === callId) continue;
			const readStep = steps?.get(callId);
			if (typeof readStep !== 'number' || write.step <= readStep) continue;
			// 最近两步的读取可能还在被引用，先不动。
			if (currentStep - readStep <= PROTECT_STEPS) continue;
			const resultMessage = byCallId.get(callId);
			if (!resultMessage) continue;
			const content = contentOf(resultMessage);
			if (!content || content.length < MIN_ELIDE_CHARS || alreadyCompact(content)) continue;
			let pointer;
			try {
				pointer = await runtime.utils.toFilePointer(content, {
					name: `readFile-${callId || 'stale'}`,
					previewLines: 1,
				});
			} catch {
				continue;
			}
			const marker = `[已被后续写入取代] ${path} 已在后续调用 ${write.id} 中写入；原读取结果 ${content.length} 字符已落盘：${pointer.path}。当前内容请重新 readFile。`;
			if (marker.length + MIN_ELIDE_SAVING > content.length) continue;
			resultMessage.content = marker;
			run.elided?.add?.(callId);
			count += 1;
			saved += content.length - marker.length;
			run.emit?.({ type: 'stale-read', path, id: callId, write: write.id });
		}
	}
	return { count, chars: saved };
}

/** 连续同签名调用达到阈值时，给最后一条工具结果补一句行为提示。 */
function maybeNudge({ messages, run } = {}) {
	if (!run || run.repeatCount < REPEAT_NUDGE_AT) return false;
	const callId = run.lastToolCallId;
	if (!callId) return false;
	let last = null;
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		if (messages[i]?.role === 'tool' && String(messages[i].tool_call_id ?? '') === callId) {
			last = messages[i];
			break;
		}
	}
	if (!last) return false;
	const content = contentOf(last);
	if (content.startsWith('[已省略工具结果]') || content.includes('用相同参数已连续调用')) return false;
	const notice = repeatNudge(run.toolNames?.get(callId) || 'tool', run.repeatCount);
	last.content = `${content}\n\n${notice}`;
	run.emit?.({ type: 'nudge', name: run.toolNames?.get(callId) || 'tool', id: callId, count: run.repeatCount });
	return true;
}

function repeatNudge(name, count) {
	return `[提示] ${name} 用相同参数已连续调用 ${count} 次；如果结果没有变化，请换一种方法，或说明卡在哪里。`;
}

/** `toFilePointer` 只按行截断；单行超长（JSON 一行）时再按字符留头尾。 */
function previewOf(pointer) {
	const text = String(pointer?.preview ?? '');
	if (text.length <= PREVIEW_CHARS) return text;
	const head = Math.ceil(PREVIEW_CHARS * 0.7);
	const tail = PREVIEW_CHARS - head;
	return `${text.slice(0, head)}\n…（预览过长，已省略中间 ${text.length - PREVIEW_CHARS} 字符）…\n${text.slice(-tail)}`;
}

/** 淘汰时内联的头尾摘录：模型至少能看到命中数、开头结论与末尾汇总。 */
function elidePreview(text) {
	const value = String(text ?? '');
	const head = Math.min(ELIDE_PREVIEW_HEAD, value.length);
	const tail = Math.min(ELIDE_PREVIEW_TAIL, Math.max(0, value.length - head));
	if (value.length <= head + tail) return value;
	const middle = value.length - head - tail;
	return `${value.slice(0, head)}\n…（中间省略 ${middle} 字符；原文可用 readFile 回读）…\n${tail > 0 ? value.slice(-tail) : ''}`;
}

function resultObject(content) {
	try {
		const value = JSON.parse(content);
		return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}

/** 写操作不能只剩一个路径：保留 chars / lines / diff 摘要，模型才能确认写了什么。 */
function writeResultDigest(name, content, pointer) {
	const data = resultObject(content) || {};
	const parts = [`[写操作结果] ${name} 已执行`];
	const chars = Number(data.chars) || 0;
	const lines = Number(data.lines) || 0;
	const diff = data.diff && typeof data.diff === 'object' ? data.diff : null;
	const path = String(data.path ?? '').trim();
	if (path) parts.push(`文件 ${path}`);
	if (chars) parts.push(`字符 ${chars}`);
	if (lines) parts.push(`行 ${lines}`);
	if (diff && (diff.added || diff.removed)) parts.push(`+${diff.added ?? 0}/-${diff.removed ?? 0}`);
	const snippet = String(diff?.snippet ?? '')
		.split('\n')
		.filter(Boolean)
		.slice(0, 12)
		.join('\n');
	const original = pointer?.path ? `\n原文：${pointer.path}` : '';
	if (snippet) return `${parts.join(' · ')}\n${snippet}${original}`;
	// 非标准写工具（没有结构化返回）至少保留头尾摘录。
	return `${parts.join(' · ')}\n${elidePreview(content)}${original}`;
}

/** 估算一段文本占多少 token；失败时退回字符数近似。 */
function tokenOf(runtime, value) {
	try {
		const tokens = runtime?.utils?.estimateTokens?.(value);
		if (Number.isFinite(tokens) && tokens >= 0) return tokens;
	} catch {
		/* 估算失败时用字符近似 */
	}
	return Math.ceil(String(value ?? '').length / 1.2);
}

/**
 * 摘要前的本地淘汰：把旧工具结果换成指针，不调模型。
 * 只在有活动运行时按它的预算工作；最近两步永远不动。
 */
export async function pruneToolResults({ runtime, messages, run, step = 0, budget, overhead = 0 } = {}) {
	if (!Array.isArray(messages) || messages.length === 0) return { count: 0, chars: 0 };
	const totalBudget = Math.max(1000, Number(budget) || Number(run?.tokenBudget) || DEFAULT_TOKEN_BUDGET);
	const toolTokens = Math.max(0, Number(overhead) || 0);
	let estimate = 0;
	let systemTokens = 0;
	try {
		estimate = runtime.utils.estimateTokens(messages);
		const systemMessages = messages.filter((message) => message?.role === 'system');
		if (systemMessages.length > 0) systemTokens = runtime.utils.estimateTokens(systemMessages) || 0;
	} catch {
		return { count: 0, chars: 0 };
	}
	// 内核把 system 放在 messages[0]；它和工具 schema 都是固定开销，不该逼模型去删对话内容。
	const conversation = Math.max(0, estimate - systemTokens);
	const messageBudget = Math.max(1000, totalBudget - systemTokens - toolTokens);
	if (!estimate) {
		return { count: 0, chars: 0, estimate, systemTokens, conversation, overhead: toolTokens };
	}

	const currentStep = Number(step) || 0;
	const steps = run?.toolSteps;
	const names = run?.toolNames;
	let count = 0;
	let folded = 0;
	let saved = 0;
	let savedTokens = 0;

	// 步龄折叠：与预算无关。超过 8 步的结果每轮都要重发，先换成可回读的指针。
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const message = messages[i];
		if (!message || message.role !== 'tool') continue;
		const callId = String(message.tool_call_id ?? '');
		const toolStep = steps?.get(callId);
		if (typeof toolStep !== 'number' || currentStep - toolStep < AGE_FOLD_STEPS) continue;
		const content = contentOf(message);
		if (!content || content.length < MIN_ELIDE_CHARS || alreadyCompact(content)) continue;
		const name = names?.get(callId) || 'tool';
		const write = WRITE_TOOLS.has(name);
		let pointer;
		try {
			pointer = await runtime.utils.toFilePointer(content, {
				name: `${name}-${callId || 'result'}`,
				previewLines: 1,
			});
		} catch {
			continue;
		}
		const marker = write
			? writeResultDigest(name, content, pointer)
			: `[结果已折叠，原路径: ${pointer.path}] ${name} 原结果 ${content.length} 字符；需要时用 readFile 分段回读。`;
		if (marker.length + MIN_ELIDE_SAVING > content.length) continue;
		const gain = Math.max(1, tokenOf(runtime, content) - tokenOf(runtime, marker));
		message.content = marker;
		run?.elided?.add(callId);
		count += 1;
		if (!write) folded += 1;
		saved += content.length - marker.length;
		savedTokens += gain;
	}

	const trailing = conversation - savedTokens;
	if (trailing <= messageBudget * SOFT_RATIO) {
		if (count > 0) {
			run?.emit?.({
				type: 'prune',
				stage: 'age',
				count,
				folded,
				chars: saved,
				tokens: savedTokens,
				estimate,
				systemTokens,
				conversation,
				overhead: toolTokens,
				budget: totalBudget,
			});
		}
		return {
			count,
			folded,
			chars: saved,
			tokens: savedTokens,
			estimate,
			systemTokens,
			conversation,
			overhead: toolTokens,
			stage: 'age',
		};
	}

	const hard = trailing > messageBudget * HARD_RATIO;
	const target = Math.max(1000, messageBudget * (hard ? 0.42 : 0.5));
	let toolOrdinal = 0;

	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const message = messages[i];
		if (!message || message.role !== 'tool') continue;
		toolOrdinal += 1;
		if (conversation - savedTokens <= target) break;
		const content = contentOf(message);
		if (!content || content.length < MIN_ELIDE_CHARS || alreadyCompact(content)) continue;
		const callId = String(message.tool_call_id ?? '');
		const name = names?.get(callId) || 'tool';
		const toolStep = steps?.get(callId);
		// 最近两步完全不动：模型还在引用它们，换成摘要只会让它再读一遍。
		if (typeof toolStep === 'number') {
			if (toolStep >= currentStep - PROTECT_STEPS + 1) continue;
		} else if (toolOrdinal <= PROTECT_STEPS) {
			continue;
		}
		const recent = typeof toolStep === 'number'
			? toolStep >= currentStep - RECENT_STEPS + 1
			: toolOrdinal <= RECENT_STEPS;
		const write = WRITE_TOOLS.has(name);

		let pointer;
		try {
			pointer = await runtime.utils.toFilePointer(content, {
				name: `${name}-${callId || 'result'}`,
				previewLines: 1,
			});
		} catch {
			continue;
		}
		let marker;
		if (write) {
			// 写操作无论新旧都只交 Diff 摘要，不展开完整文件内容。
			marker = writeResultDigest(name, content, pointer);
		} else if (!recent) {
			// 较旧的结果只留可回读的指针，不再占正文。
			marker = `[结果已折叠，原路径: ${pointer.path}] ${name} 原结果 ${content.length} 字符；需要时用 readFile 分段回读。`;
			folded += 1;
		} else {
			marker = `[已省略工具结果] ${name} 约 ${content.length} 字符，以下只保留头尾摘录；原文：${pointer.path}（需要时用 readFile 分段回读）\n${elidePreview(content)}`;
		}
		if (marker.length + MIN_ELIDE_SAVING > content.length) continue;
		const gain = Math.max(1, tokenOf(runtime, content) - tokenOf(runtime, marker));
		message.content = marker;
		run?.elided?.add(callId);
		count += 1;
		saved += content.length - marker.length;
		savedTokens += gain;
	}

	if (count > 0) {
		run?.emit?.({
			type: 'prune',
			stage: hard ? 'hard' : 'soft',
			count,
			folded,
			chars: saved,
			tokens: savedTokens,
			estimate,
			systemTokens,
			conversation,
			overhead: toolTokens,
			budget: totalBudget,
		});
	}
	return {
		count,
		folded,
		chars: saved,
		tokens: savedTokens,
		estimate,
		systemTokens,
		conversation,
		overhead: toolTokens,
		stage: hard ? 'hard' : 'soft',
	};
}

/**
 * 安装切面。第一个参数是内核 AgentRuntime。
 * @param {object} runtime
 * @param {{ toolResultCap?: number, keepRecentTokens?: number }} [options]
 */
export function installAgentHooks(runtime, options = {}) {
	if (!runtime || typeof runtime.registerHook !== 'function') {
		throw new Error('installAgentHooks 需要内核 AgentRuntime');
	}
	const store = (globalThis[HOOK_STORE] ??= { owner: null, runtime: null, disposers: [] });
	if (store.owner === OWNER && store.runtime === runtime) return;
	for (const dispose of store.disposers.splice(0)) {
		try {
			dispose();
		} catch {
			/* 旧切面可能已随旧 runtime 失效 */
		}
	}
	store.owner = OWNER;
	store.runtime = runtime;

	const cap = Math.max(2000, Number(options.toolResultCap) || DEFAULT_TOOL_RESULT_CAP);
	const keepRecentTokens = Math.max(1000, Number(options.keepRecentTokens) || DEFAULT_KEEP_TOKENS);
	const add = (name, callback) => {
		store.disposers.push(runtime.registerHook(name, callback));
	};

	add('onRequest', async (request, ctx) => {
		const run = getActiveRun(ctx);
		ensureRunState(run);
		if (run) {
			run.lastActivity = Date.now();
			// 存档层拿这份消息补上「本次工具结果」；每轮请求开始时重置本步结果表。
			run.liveMessages = request.messages;
			if (run.stepResults instanceof Map) run.stepResults.clear();
			else run.stepResults = new Map();
		}
		// 先让运行对象改请求（插话 + 把已载入工具追加到 tools 末尾），再按最终 tools 估算占用。
		let out;
		if (run && typeof run.handleRequest === 'function') {
			try {
				out = await run.handleRequest(request, ctx);
			} catch (err) {
				console.warn('[agent] 请求改写失败', err);
			}
		}
		const effectiveTools = Array.isArray(out?.tools) ? out.tools : request.tools;
		let toolTokens = 0;
		if (Array.isArray(effectiveTools) && effectiveTools.length > 0) {
			try {
				toolTokens = runtime.utils.estimateTokens(JSON.stringify(effectiveTools)) || 0;
			} catch {
				toolTokens = 0;
			}
		}
		if (run) run.toolSchemaTokens = toolTokens;
		if (run && Array.isArray(request.messages)) {
			// 写参数折叠放在去重之前：还要靠工具结果判断写入是否成功。
			try {
				foldWriteArguments({ messages: request.messages, run, step: ctx.step });
			} catch (err) {
				console.warn('[agent] 写参数折叠失败', err);
			}
			try {
				await dedupeToolResults({ runtime, messages: request.messages, run });
			} catch (err) {
				console.warn('[agent] 重复结果去重失败', err);
			}
			// 写后失效：同路径的旧读取已经过时，换成指针，避免模型拿旧正文推理。
			try {
				await foldStaleReads({ runtime, messages: request.messages, run, step: ctx.step });
			} catch (err) {
				console.warn('[agent] 写后失效折叠失败', err);
			}
			// 本地淘汰：只动旧的 tool 结果，能省下一次模型摘要。
			if (run.tokenBudget) {
				try {
					await pruneToolResults({
						runtime,
						messages: request.messages,
						run,
						step: ctx.step,
						budget: run.tokenBudget,
						overhead: toolTokens,
					});
				} catch (err) {
					console.warn('[agent] 本地淘汰失败', err);
				}
			}
			// 提示放在淘汰之后，避免刚补上的提示又被换成指针。
			try {
				maybeNudge({ messages: request.messages, run });
			} catch (err) {
				console.warn('[agent] 重复动作提示失败', err);
			}
		}
		// 记忆投喂：只在一轮的最后一条用户消息上做；shadow 只写路由日志，inject 才追加尾部 <memory_pack>。
		let effectiveMessages = out?.messages ?? request.messages;
		if (run && run.app) {
			try {
				const memory = await applyMemoryPack({
					app: run.app,
					run,
					messages: effectiveMessages,
					step: ctx.step,
				});
				if (memory?.injected && memory.messages) {
					out = { ...(out ?? {}), messages: memory.messages };
					effectiveMessages = memory.messages;
				}
			} catch (err) {
				console.warn('[agent] 记忆投喂失败', err);
			}
		}
		// 预算观察：85% 启动后台预压缩，100% 应用就绪摘要或同步回退；命中时替换请求消息。
		let pass = null;
		if (run && typeof run.contextPass === 'function') {
			try {
				pass = await run.contextPass({ messages: effectiveMessages, toolTokens, step: ctx.step });
			} catch (err) {
				console.warn('[agent] 上下文预算处理失败', err);
			}
		}
		// 请求定稿后再剖析：压缩 / 淘汰 / 插话 / 工具注入都已完成，记录的就是真正发出去的组成。
		const finalMessages = pass?.messages ?? effectiveMessages;
		const finalTools = Array.isArray(out?.tools) ? out.tools : request.tools;
		if (run) {
			void profileRequest({
				runtime,
				app: run.app,
				run,
				messages: finalMessages,
				tools: finalTools,
				step: ctx.step,
			}).catch((err) => console.warn('[agent] 上下文剖析失败', err));
		}
		if (pass?.messages) return { ...(out ?? {}), messages: pass.messages };
		return out;
	});

	add('onChunk', (chunk, ctx) => {
		const run = getActiveRun(ctx);
		if (!run) return;
		run.lastActivity = Date.now();
		run.emit?.({
			type: 'chunk',
			text: chunk.text,
			done: chunk.done,
			step: ctx.step,
			reasoning: chunk.reasoning === true,
		});
	});

	add('onToolCall', async (event, ctx) => {
		const run = getActiveRun(ctx);
		// 沙盒检查：路径穿越 / 绝对路径 / 脚本注入都在执行前拦截，内部异常按阻止处理。
		const verdict = inspectToolCall(event?.name, event?.args, { readOnly: run?.subagent === true });
		if (!verdict.ok) {
			run?.emit?.({
				type: 'tool-blocked',
				name: event?.name,
				args: event?.args,
				id: event?.id,
				step: ctx?.step,
				message: verdict.message,
			});
			return { block: true, message: verdict.message };
		}
		if (!run) return;
		run.lastActivity = Date.now();
		ensureRunState(run);
		if (run.toolsUsed && event?.name) run.toolsUsed.add(String(event.name));
		if (run.toolSteps && event?.id) run.toolSteps.set(event.id, ctx.step);
		if (run.toolNames && event?.id) run.toolNames.set(event.id, String(event.name));

		// 生命周期拦截：反思阶段只放行 task_end；未开工时禁止写文件。
		const lifecycle = run.lifecycle;
		if (lifecycle && typeof lifecycle.checkTool === 'function') {
			try {
				const blocked = lifecycle.checkTool(event);
				if (blocked) {
					run.emit?.({
						type: 'tool-blocked',
						name: event.name,
						args: event.args,
						id: event.id,
						step: ctx.step,
						message: blocked,
					});
					return { block: true, message: blocked };
				}
			} catch (err) {
				console.warn('[agent] 生命周期拦截失败', err);
			}
		}

		// 直调隐藏工具：不拦截本次执行，但补登记，让下一轮请求带上它的 Schema。
		try {
			queueDirectToolLoad(run, event?.name);
		} catch (err) {
			console.warn('[agent] 工具补载失败', err);
		}

		// 控制面：记录预期 / 置信度 / 可逆标记；写操作在执行前先留快照。
		const control = readControl(event?.args);
		if (event?.id) {
			if (!(run.controlCalls instanceof Map)) run.controlCalls = new Map();
			run.controlCalls.set(String(event.id), control);
		}
		// 工具手术：改 home/lib 或生成工具清单前先写持久快照。
		// 同一轮里先登记「插件自己写的」，避免文件监听在写代码后重挂界面把 Agent 掐断。
		let surgery = null;
		if (run.app && event?.name) {
			try {
				surgery = await beginToolSurgery(run.app, run, { tool: event.name, args: event.args });
				if (surgery?.targets?.length) noteRuntimeWrite(run.app, surgery.targets);
			} catch (err) {
				console.warn('[agent] 工具手术快照失败', err);
			}
		}
		// 工具代码由手术日志负责回滚；普通笔记仍走 control-plane 的快照。
		let snapshot = surgery?.snapshot ?? null;
		if (run.app && event?.name && !surgery?.targets?.length) {
			try {
				snapshot = await planSnapshot(run.app, event.name, event.args);
			} catch (err) {
				console.warn('[agent] 操作快照失败', err);
			}
		}
		// 快照回执在结果阶段附到结果上：成功写入时 agent 能直接拿到可回读的备份路径。
		if (snapshot && event?.id) run.callSnapshots.set(String(event.id), snapshot);

		let reason = '';
		if (lifecycle && typeof lifecycle.recordCall === 'function') {
			try {
				const meta = lifecycle.recordCall(event, ctx);
				reason = meta?.reason ?? '';
				if (snapshot && meta?.entry) meta.entry.snapshot = snapshot;
			} catch (err) {
				console.warn('[agent] 执行卷宗记录失败', err);
			}
		}

		if (event?.id) {
			const sig = signatureOf(event.name, event.args);
			run.toolSigs.set(event.id, sig);
			run.lastToolCallId = String(event.id);
			if (sig === run.lastToolSig) run.repeatCount += 1;
			else {
				run.lastToolSig = sig;
				run.repeatCount = 1;
			}
		}
		run.emit?.({
			type: 'tool-start',
			name: event.name,
			args: event.args,
			reason,
			id: event.id,
			step: ctx.step,
			control,
			snapshot,
		});
	});

	add('onToolResult', async (event, result, ctx) => {
		const run = getActiveRun(ctx);
		ensureRunState(run);
		if (run) run.lastActivity = Date.now();
		// 取出本调用的快照回执；失败 / 被拦截的结果不附，但同样清掉映射，避免残留。
		const callId = String(event?.id ?? '');
		const snapshot = run?.callSnapshots?.get(callId) || null;
		if (snapshot && run?.callSnapshots) run.callSnapshots.delete(callId);
		if (
			snapshot?.path &&
			result &&
			typeof result === 'object' &&
			!Array.isArray(result) &&
			!('error' in result) &&
			result.blocked !== true
		) {
			result.backup = snapshot.path;
		}
		// 字符串结果（例如 run_vault_shell 的 move）没有字段可挂，直接在末尾补一行快照回执。
		const originalText = safeString(result);
		let text = originalText;
		if (
			snapshot?.path &&
			typeof result === 'string' &&
			result.trim() &&
			!/^(run_vault_shell 失败|命令被拒绝|错误)/.test(text.trim())
		) {
			text = `${text}\n[快照] ${snapshot.path}`;
		}
		if (run?.toolErrors && result && typeof result === 'object' && 'error' in result) {
			run.toolErrors.push({ name: event.name, error: safeString(result.error).slice(0, 300) });
		}
		if (run?.toolSteps && event?.id && !run.toolSteps.has(event.id)) run.toolSteps.set(event.id, ctx.step);
		if (run?.toolNames && event?.id && !run.toolNames.has(event.id)) run.toolNames.set(event.id, String(event.name));

		let trace = null;
		if (run?.lifecycle && typeof run.lifecycle.recordResult === 'function') {
			try {
				trace = run.lifecycle.recordResult(event, result, ctx);
			} catch (err) {
				console.warn('[agent] 执行卷宗收尾失败', err);
			}
		}

		// 结果断言：预期与现实不符时，不让原结果进入上下文，改交 AssertionError。
		const id = String(event?.id ?? '');
		const control = run?.controlCalls?.get(id) || readControl(event?.args);
		if (run?.controlCalls) run.controlCalls.delete(id);
		let asserted = '';
		if (control.expectedOutput) {
			const check = assertToolResult(control.expectedOutput, result);
			if (!check.ok) {
				asserted = check.message;
				if (trace) {
					trace.asserted = true;
					trace.assertMessage = asserted;
				}
				run?.emit?.({
					type: 'tool-assert',
					name: event.name,
					id: event.id,
					step: ctx.step,
					expected: control.expectedOutput,
					message: asserted,
				});
			}
		}
		const finalText = asserted || text;

		if (run && event?.id) {
			const sig = run.toolSigs?.get(event.id) || signatureOf(event.name, event.args);
			run.toolResults.push({
				callId: String(event.id),
				sig,
				name: String(event.name ?? 'tool'),
				hash: hashText(finalText),
				length: finalText.length,
				pointer: '',
			});
		}
		run?.emit?.({
			type: 'tool-end',
			name: event.name,
			id: event.id,
			chars: finalText.length,
			step: ctx.step,
			ok: trace?.ok !== false,
			reason: trace?.reason ?? '',
			ms: trace?.ms ?? 0,
			diff: trace?.diff ?? null,
			control,
			asserted: Boolean(asserted),
			assertMessage: asserted,
			error: result && typeof result === 'object' && 'error' in result ? safeString(result.error).slice(0, 300) : '',
		});
		const toolName = String(event?.name ?? '');
		// 生成工具健康计数：只有真实报错才累计；连续 3 次失败由 generated-tools 自动隔离并恢复备份。
		if (run && toolName && (await isGeneratedToolName(run.app, toolName).catch(() => false))) {
			const outcomeFailed = Boolean(result && typeof result === 'object' && 'error' in result);
			try {
				const outcome = await noteGeneratedToolOutcome(run.app, toolName, {
					failed: outcomeFailed,
					error: outcomeFailed ? safeString(result.error).slice(0, 240) : '',
					run,
				});
				if (outcome?.quarantined) {
					if (!Array.isArray(run.pendingNotes)) run.pendingNotes = [];
					run.pendingNotes.push(
						`[系统] 工具 ${toolName} 连续失败 ${outcome.crashes} 次，已被自动回滚；不要再调用它，改用现有工具或重新创建。`,
					);
				}
			} catch (err) {
				console.warn('[agent] 生成工具健康计数失败', err);
			}
		}

		// 断点存档：只在工具成功后写；反思 / 收尾工具不写，失败留给下一轮重试。
		const failed = Boolean(result && typeof result === 'object' && 'error' in result) || result?.blocked === true;
		if (
			run &&
			!asserted &&
			!failed &&
			run.lifecycle?.started &&
			!run.lifecycle.ended &&
			!CHECKPOINT_SKIP_TOOLS.has(toolName)
		) {
			try {
				if (run.stepResults instanceof Map && event?.id) {
					run.stepResults.set(String(event.id), finalText);
				}
				await saveCheckpoint(run, { id: event?.id, text: finalText, step: ctx?.step });
				await notePlanOutcome(run, event);
			} catch (err) {
				console.warn('[agent] 断点存档失败', err);
			}
		}
		if (asserted) return asserted;
		// 钩子只有返回值才会替换内核里的结果；字符串补了快照回执时必须把改后的文本交回去。
		if (text.length <= cap) return text === originalText ? undefined : text;
		// 写操作只交 Diff：完整文件内容已落在磁盘上，结果里重复展开只会白占上下文。
		if (WRITE_TOOLS.has(toolName)) {
			const digest = writeResultDigest(toolName, text, null);
			return digest.length < text.length ? digest : undefined;
		}
		const name = `${event.name}-${event.id}`.replace(/[^A-Za-z0-9_.-]+/g, '-');
		const pointer = await runtime.utils.toFilePointer(text, { name, previewLines: 32 });
		const record = run?.toolResults?.[run.toolResults.length - 1];
		if (record && record.callId === String(event.id)) record.pointer = pointer.path;
		run?.emit?.({ type: 'tool-cache', name: event.name, path: pointer.path, chars: pointer.chars });
		return [
			`[工具结果过大，已落盘] ${event.name} 返回 ${pointer.chars} 字符，完整内容保存到 ${pointer.path}。`,
			`预览（头尾节选）：`,
			previewOf(pointer),
			'',
			'如需更多内容，用 readFile 指定 offset/limit 分段读取该路径。',
		].join('\n');
	});

	add('onCompactNeeded', async (messages, ctx) => {
		const run = getActiveRun(ctx);
		if (run && typeof run.compact === 'function') {
			return run.compact(messages, ctx);
		}
		const out = await compactMessages({ runtime, messages, keepRecentTokens });
		return { messages: out.messages };
	});
}
