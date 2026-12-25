// 上下文压缩：三层管道。
// 第一层在 hooks.js（工具结果落盘 / 历史结果截断 / 写操作只留 Diff）。
// 第二层在这里：便宜模型把较早的消息提纯成 ≤300 字的「核心记忆」，替换被清掉的部分。
// 第三层是滑动窗口：提纯后仍超预算时，从最旧的消息开始丢弃，绝不拆开 tool 调用与结果。

import { cap, flat } from './text.js';

const SUMMARY_PREFIX = '[上下文摘要';
// 提纯输入里的单条工具结果最多带 700 字符，与第一层的历史截断阈值一致。
const TOOL_RESULT_MAX_CHARS = 700;
// 第二层硬上限：只写目标、进度、易错点、关键路径。
const DISTILL_MAX_CHARS = 300;
// 提纯输入只带最近 24000 字符；更早的内容已经在前一次核心记忆里，不必整段重喂便宜模型。
const DISTILL_INPUT_MAX_CHARS = 24000;
const WRITE_TOOLS = new Set(['writeFile', 'editFile', 'appendToNote']);

const DISTILLER_SYSTEM = [
	'你是上下文提纯器。把较早的对话压缩成一段不超过 300 字的核心记忆，供另一个模型继续工作。',
	'只写四项：目标、进度、易错点、关键路径。不要寒暄，不要复述原文，不要继续对话。',
	'路径、命令、版本号、标识符、数字与错误信息必须原样保留，不要改写或翻译；没有信息的项写「无」。',
	'使用与对话相同的语言：对话是中文就用中文。',
].join('\n');

const DISTILL_FORMAT = ['目标：……', '进度：……', '易错：……', '路径：……'].join('\n');

function estimateMessage(runtime, message) {
	try {
		return runtime.utils.estimateTokens([message]);
	} catch {
		return Math.ceil(String(message?.content ?? '').length / 4);
	}
}

function contentText(value) {
	if (typeof value === 'string') return value;
	if (value === null || value === undefined) return '';
	if (typeof value === 'object') {
		try {
			return JSON.stringify(value);
		} catch {
			return '[object]';
		}
	}
	return String(value);
}

function truncateForSummary(text, maxChars = TOOL_RESULT_MAX_CHARS) {
	const value = String(text ?? '');
	if (value.length <= maxChars) return value;
	return `${value.slice(0, maxChars)}\n\n[已截断 ${value.length - maxChars} 字符]`;
}

function argsText(raw) {
	const text = typeof raw === 'string' ? raw : contentText(raw);
	return truncateForSummary(text, 400);
}

function toolCallArgs(call) {
	const raw = call?.function?.arguments;
	if (!raw) return {};
	if (typeof raw === 'object') return raw;
	try {
		return JSON.parse(String(raw));
	} catch {
		return {};
	}
}

/** 从写类工具调用里提取最近改动过的文件路径（去重，按时间先后）。 */
export function recentEditedPaths(messages, limit = 5) {
	const order = [];
	const push = (path) => {
		const value = String(path ?? '').trim();
		if (!value) return;
		const index = order.indexOf(value);
		if (index >= 0) order.splice(index, 1);
		order.push(value);
	};
	for (const message of messages) {
		// 上一次压缩留下的清单是更早的基线，先读进来，再叠本次工具调用里的写入。
		if (message?.role === 'user' && String(message.content ?? '').startsWith(SUMMARY_PREFIX)) {
			const block = String(message.content ?? '').match(/## 最近改动文件\n([\s\S]*?)(?:\n\n## |$)/);
			if (block) {
				for (const line of block[1].split('\n')) push(line.replace(/^\s*-\s*/, ''));
			}
			continue;
		}
		if (message?.role !== 'assistant') continue;
		const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
		for (const call of calls) {
			if (!WRITE_TOOLS.has(call?.function?.name)) continue;
			const args = toolCallArgs(call);
			push(args?.path ?? args?.file);
		}
	}
	return order.slice(-Math.max(1, limit));
}

/** 把消息序列化成纯文本，避免总结模型把它当成要继续的对话。 */
export function serializeConversation(messages) {
	const parts = [];
	for (const message of messages) {
		if (!message) continue;
		if (message.role === 'user') {
			const text = contentText(message.content).trim();
			if (text) parts.push(`[用户]: ${text}`);
		} else if (message.role === 'assistant') {
			const text = contentText(message.content).trim();
			if (text) parts.push(`[助手]: ${text}`);
			const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
			if (calls.length > 0) {
				const list = calls
					.map((call) => `${call?.function?.name ?? 'tool'}(${argsText(call?.function?.arguments)})`)
					.join('; ');
				parts.push(`[工具调用]: ${list}`);
			}
		} else if (message.role === 'tool') {
			const text = contentText(message.content).trim();
			if (text) parts.push(`[工具结果]: ${truncateForSummary(text)}`);
		}
	}
	return parts.join('\n\n');
}

/**
 * 前缀指纹：用于后台预压缩完成时确认「被摘要的那段历史」没有被用户新输入改写。
 * 只覆盖会被替换的前缀；尾部追加新消息不会让指纹失效。
 */
export function messageFingerprint(messages) {
	let hash = 2166136261;
	const feed = (value) => {
		const text = String(value ?? '');
		for (let i = 0; i < text.length; i += 1) {
			hash ^= text.charCodeAt(i);
			hash = Math.imul(hash, 16777619);
		}
		hash ^= 0x1f;
		hash = Math.imul(hash, 16777619);
	};
	const list = Array.isArray(messages) ? messages : [];
	for (const message of list) {
		feed(message?.role);
		feed(contentText(message?.content));
		feed(message?.tool_call_id);
		const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
		for (const call of calls) {
			feed(call?.id);
			feed(call?.function?.name);
			feed(call?.function?.arguments);
		}
	}
	return `${list.length}:${hash >>> 0}`;
}

/** 找到尾部起点：从后往前累计到 keepTokens，绝不切在 tool 消息上。 */
export function findCutIndex(runtime, messages, keepTokens) {
	let accumulated = 0;
	let cut = -1;
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		accumulated += estimateMessage(runtime, messages[i]);
		if (accumulated >= keepTokens) {
			cut = i;
			break;
		}
	}
	if (cut < 0) return -1;
	while (cut > 0 && messages[cut]?.role === 'tool') cut -= 1;
	if (messages[cut]?.role === 'tool') return -1;
	return cut;
}

/** 硬上限 300 字：优先切在句末，避免留下半句话。 */
export function clipDistill(text, maxChars = DISTILL_MAX_CHARS) {
	const value = String(text ?? '').trim();
	const max = Math.max(1, Number(maxChars) || DISTILL_MAX_CHARS);
	if (value.length <= max) return value;
	const slice = value.slice(0, max);
	const boundary = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('。'), slice.lastIndexOf('；'));
	if (boundary >= Math.floor(max * 0.6)) return slice.slice(0, boundary + 1).trim();
	return slice.trim();
}

function lastTextOf(older, role) {
	for (let i = older.length - 1; i >= 0; i -= 1) {
		const message = older[i];
		if (message?.role !== role) continue;
		const text = contentText(message.content).trim();
		if (!text || text.startsWith(SUMMARY_PREFIX)) continue;
		return text;
	}
	return '';
}

/**
 * 第三层：提纯后仍超预算时，从最旧的消息开始丢弃，直到对话部分低于预算。
 * 保留 system 与提纯摘要；切点绝不停在 tool 结果上，避免留下没有调用的孤儿结果。
 */
export function slideToBudget(options = {}) {
	const { runtime } = options;
	const messages = Array.isArray(options.messages) ? options.messages : [];
	const budget = Math.max(0, Number(options.messageBudget) || 0);
	const estimate = (list) => {
		try {
			return Math.max(0, runtime?.utils?.estimateTokens?.(list) || 0);
		} catch {
			return 0;
		}
	};
	if (messages.length === 0 || budget <= 0 || typeof runtime?.utils?.estimateTokens !== 'function') {
		return { messages, dropped: 0, changed: false, tokensBefore: 0, tokensAfter: 0 };
	}
	const system = messages.filter((message) => message?.role === 'system');
	const conversation = messages.filter((message) => message?.role !== 'system');
	const summary = conversation.find(
		(message) => message?.role === 'user' && String(message.content ?? '').startsWith(SUMMARY_PREFIX),
	);
	const rest = summary ? conversation.filter((message) => message !== summary) : conversation;
	if (rest.length === 0) {
		return { messages, dropped: 0, changed: false, tokensBefore: estimate(conversation), tokensAfter: estimate(conversation) };
	}
	const tokensBefore = estimate(conversation);
	const keptConversation = () => [...(summary ? [summary] : []), ...rest.slice(cut)];
	let cut = 0;
	let used = tokensBefore;
	// 至少保留最新一条消息：它是本轮真正要回答的内容。
	while (used > budget && cut < rest.length - 1) {
		let step = 1;
		// 下一条若是 tool 结果，说明它的调用也在被丢弃的这一段里，需要一并跨过。
		while (cut + step < rest.length && rest[cut + step]?.role === 'tool') step += 1;
		step = Math.min(step, rest.length - 1 - cut);
		cut += step;
		// 每轮按真实消息序列重算，避免估算的逐条相减在边界上失真。
		used = estimate(keptConversation());
	}
	if (cut === 0) {
		return { messages, dropped: 0, changed: false, tokensBefore, tokensAfter: tokensBefore };
	}
	const next = [...system, ...keptConversation()];
	return {
		messages: next,
		dropped: cut,
		changed: true,
		tokensBefore,
		tokensAfter: used,
	};
}

/** 提纯模型不可用时的机械回退：只保留最近的用户目标与助手进展，同样压在 300 字内。 */
function mechanicalDistill(older, previous) {
	const target = flat(lastTextOf(older, 'user'), 90);
	const progress = flat(lastTextOf(older, 'assistant'), 90);
	const parts = [];
	if (previous) parts.push(previous);
	if (target) parts.push(`目标：${target}`);
	if (progress) parts.push(`进度：${progress}`);
	if (parts.length === 0) return '目标：提纯模型不可用\n进度：请根据最近消息继续\n易错：无\n路径：无';
	return clipDistill(parts.join('\n'), DISTILL_MAX_CHARS);
}

function tailCap(text, maxChars) {
	const value = String(text ?? '');
	if (value.length <= maxChars) return value;
	return `[更早内容已省略 ${value.length - maxChars} 字符]\n${value.slice(-maxChars)}`;
}

async function distill(runtime, older, previous, transcript, model, focus) {
	const focusLine = focus ? `本次提纯重点：${focus}\n` : '';
	const recentTranscript = tailCap(transcript, DISTILL_INPUT_MAX_CHARS);
	const prompt = [
		focusLine,
		previous ? `已有核心记忆（保留其中仍有效的信息）：\n${previous}\n` : '',
		'新增的对话记录：',
		recentTranscript,
		'',
		`请输出更新后的核心记忆，硬上限 ${DISTILL_MAX_CHARS} 字，严格使用下面的格式：`,
		DISTILL_FORMAT,
	].join('\n');
	try {
		const text = await runtime.quick(DISTILLER_SYSTEM, prompt, {
			temperature: 0.1,
			...(model ? { model } : {}),
		});
		const value = String(text ?? '').trim();
		if (value) return clipDistill(value, DISTILL_MAX_CHARS);
	} catch {
		/* 提纯模型不可用时走机械提取 */
	}
	return clipDistill(mechanicalDistill(older, previous), DISTILL_MAX_CHARS);
}

function lastUserText(conversation) {
	for (let i = conversation.length - 1; i >= 0; i -= 1) {
		const message = conversation[i];
		if (message?.role !== 'user') continue;
		const text = contentText(message.content).trim();
		if (!text || text.startsWith(SUMMARY_PREFIX)) continue;
		return cap(text, 1200);
	}
	return '';
}

/**
 * 规划压缩切点：只做确定性的拆分与序列化，不调模型。
 * 后台预压缩先用它算出前缀指纹，摘要完成后再由 completeCompaction 落成新消息。
 */
export function planCompaction(options = {}) {
	const { runtime } = options;
	const messages = Array.isArray(options.messages) ? options.messages : [];
	const keepRecentTokens = Math.max(1000, Number(options.keepRecentTokens) || 12000);
	const tokensBefore = runtime?.utils?.estimateTokens ? runtime.utils.estimateTokens(messages) : 0;
	const system = messages.filter((message) => message?.role === 'system');
	const conversation = messages.filter((message) => message?.role !== 'system');

	if (conversation.length < 4) {
		return { ok: false, reason: 'short', messages, system, conversation, tokensBefore };
	}
	const cut = findCutIndex(runtime, conversation, keepRecentTokens);
	if (cut <= 0 || cut >= conversation.length) {
		return { ok: false, reason: 'no-cut', messages, system, conversation, tokensBefore };
	}
	const older = conversation.slice(0, cut);
	const tail = conversation.slice(cut);
	// 此前的摘要已经通过 previous 单独给出，序列化时跳过，避免重复占位。
	const rest = older.filter(
		(message, index) =>
			!(index === 0 && message?.role === 'user' && String(message.content ?? '').startsWith(SUMMARY_PREFIX)),
	);
	const transcript = serializeConversation(rest);
	if (!transcript.trim()) {
		return { ok: false, reason: 'empty', messages, system, conversation, older, tail, tokensBefore };
	}
	return {
		ok: true,
		messages,
		system,
		conversation,
		cut,
		older,
		tail,
		transcript,
		tokensBefore,
		fingerprint: messageFingerprint(older),
	};
}

/** 用提纯模型（或机械提取）完成一次已规划好的压缩。 */
export async function completeCompaction(options = {}) {
	const { runtime, plan } = options;
	if (!plan?.ok) {
		return { messages: plan?.messages ?? [], summary: String(options.previousSummary ?? '').trim(), compacted: false, tokensBefore: plan?.tokensBefore ?? 0 };
	}
	const previous = String(options.previousSummary ?? '').trim();
	const focus = cap(String(options.focus ?? '').trim(), 500);
	const summary = await distill(runtime, plan.older, previous, plan.transcript, options.model, focus);
	const editedPaths = recentEditedPaths(plan.conversation);
	const editedBlock = editedPaths.length
		? `\n\n## 最近改动文件\n${editedPaths.map((path) => `- ${path}`).join('\n')}`
		: '';
	let lastUserIndex = -1;
	for (let i = plan.conversation.length - 1; i >= 0; i -= 1) {
		const message = plan.conversation[i];
		if (message?.role === 'user' && !String(message.content ?? '').startsWith(SUMMARY_PREFIX)) {
			lastUserIndex = i;
			break;
		}
	}
	// 最后一条用户指令若被切进摘要区，就把原话附在摘要末尾，防止任务目标走样。
	const replay = lastUserIndex >= 0 && lastUserIndex < plan.cut ? lastUserText(plan.conversation) : '';
	const replayBlock = replay ? `\n\n## 最近用户指令（原文）\n${replay}` : '';
	const summaryMessage = {
		role: 'user',
		content: `${SUMMARY_PREFIX} · 早期对话已压缩]\n${summary}${editedBlock}${replayBlock}`,
	};
	const next = [
		...plan.system.map((message) => ({ ...message })),
		summaryMessage,
		...plan.tail.map((message) => ({ ...message })),
	];
	return {
		messages: next,
		summary,
		compacted: true,
		tokensBefore: plan.tokensBefore,
		summaryMessage,
	};
}

/**
 * 压缩消息（规划 + 摘要）。
 * @param {{ runtime: object, messages: object[], keepRecentTokens?: number, summary?: string, force?: boolean, model?: string, focus?: string }} options
 * @returns {Promise<{ messages: object[], summary: string, compacted: boolean, tokensBefore: number }>}
 */
export async function compactMessages(options = {}) {
	const { runtime } = options;
	const messages = Array.isArray(options.messages) ? options.messages : [];
	const previous = String(options.summary ?? '').trim();
	const keepRecentTokens = Math.max(1000, Number(options.keepRecentTokens) || 12000);
	const plan = planCompaction({ runtime, messages, keepRecentTokens });
	if (!plan.ok) {
		return { messages, summary: previous, compacted: false, tokensBefore: plan.tokensBefore };
	}
	return completeCompaction({
		runtime,
		plan,
		previousSummary: previous,
		model: options.model,
		focus: options.focus,
	});
}
