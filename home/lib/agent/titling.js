// 会话命名：用记忆引擎的硅基流动端点（OpenAI 兼容）根据对话上下文生成短标题。
// 没配 apiKey 时 chat() 会退回内核 api.agent.quick，行为与记忆引擎一致。

import { loadConfig } from '../memory/config.js';
import { chat } from '../memory/llm.js';
import { flat } from './text.js';

const MAX_TITLE = 24;
const MAX_CONTEXT = 1800;

const SYSTEM = [
	'你是会话命名助手。根据用户与 Agent 的对话，给这个会话起一个简短、具体的标题。',
	'要求：',
	'- 6–14 个汉字（英文项目名可保留），概括「主题 + 动作」，不要写成完整句子。',
	'- 不要出现「会话」「新会话」「对话」等空泛词，不要引号、书名号、句号、emoji。',
	'- 只输出 JSON：{"title":"..."}，不要解释。',
].join('\n');

function contentOf(content) {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return content
			.map((block) => (typeof block === 'string' ? block : block?.type === 'text' ? String(block.text ?? '') : ''))
			.filter(Boolean)
			.join('\n');
	}
	return '';
}

export function sanitizeTitle(raw) {
	let text = String(raw ?? '').trim();
	if (!text) return '';
	if (text.startsWith('{')) {
		try {
			const parsed = JSON.parse(text);
			text = String(parsed?.title ?? parsed?.name ?? text).trim();
		} catch {
			/* 非 JSON 时按原文清理 */
		}
	}
	text = text
		.replace(/^```(?:json)?\s*/i, '')
		.replace(/```\s*$/i, '')
		.replace(/^["'“”‘’#\s]+|["'“”‘’\s]+$/g, '')
		.replace(/\s+/g, ' ')
		.replace(/[。．.!！?？；;：:，,、]+$/g, '')
		.trim();
	if (!text || text === '新会话') return '';
	return text.length > MAX_TITLE ? text.slice(0, MAX_TITLE).trim() : text;
}

/** 取首条用户消息 + 最近几轮，控制总字数，避免命名请求本身消耗大量 token。 */
export function namingContext(messages) {
	const rows = [];
	for (const message of Array.isArray(messages) ? messages : []) {
		const role = String(message?.role ?? '');
		if (role !== 'user' && role !== 'assistant') continue;
		const text = flat(contentOf(message?.content), 500);
		if (!text || text.startsWith('[上下文摘要')) continue;
		rows.push(`${role === 'user' ? '用户' : 'Agent'}：${text}`);
	}
	if (rows.length === 0) return '';
	const picked = rows.length > 6 ? [rows[0], ...rows.slice(-5)] : rows;
	return picked.join('\n---\n').slice(0, MAX_CONTEXT);
}

/**
 * 生成会话标题；失败或未配置时返回空串，不抛给调用方。
 * @param {object} api 宿主 api（需带 app / agent）
 * @param {Array} messages 当前分支的消息
 */
export async function generateSessionTitle(api, messages, options = {}) {
	// 单测/Node 环境没有 window，直接跳过，避免命名失败污染主流程。
	if (typeof window === 'undefined') return '';
	const context = namingContext(messages);
	if (!context) return '';
	const app = api?.app ?? api;
	let config = null;
	try {
		config = await loadConfig(app);
	} catch {
		/* 配置读取失败时让 chat() 走运行时快速通道 */
	}
	const model = config?.task?.model || config?.gatekeeper?.model || '';
	const result = await chat(api, config, {
		system: SYSTEM,
		text: context,
		model,
		temperature: 0.2,
		json: true,
		maxTokens: 80,
		timeoutMs: Math.max(1000, Number(options.timeoutMs) || 6000),
	});
	const title = sanitizeTitle(result?.parsed?.title ?? result?.parsed?.name ?? result?.content);
	return title;
}

export { MAX_TITLE };
