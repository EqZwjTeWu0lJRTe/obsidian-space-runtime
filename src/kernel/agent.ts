// Agent 引擎：只做「请求 → 响应 → 工具 → 再请求」的标准循环。
// 不内置任何压缩 / 落盘 / 清洗策略；策略通过 registerHook 从 home/lib 注入。
import type { App } from 'obsidian';
import { requestUrl } from 'obsidian';
import { discoverAgentTools } from './agent-tools';

/* ------------------------------------------------------------------ */
/* 基础类型                                                            */
/* ------------------------------------------------------------------ */

export type AgentRole = 'system' | 'user' | 'assistant' | 'tool';

export interface AgentToolCall {
	id: string;
	type?: string;
	function: { name: string; arguments: string };
}

export interface AgentMessage {
	role: AgentRole;
	content: string | null;
	tool_calls?: AgentToolCall[];
	tool_call_id?: string;
	name?: string;
	[key: string]: unknown;
}

export interface AgentToolSchema {
	type: 'function';
	function: {
		name: string;
		description?: string;
		parameters: Record<string, unknown>;
	};
}

export interface AgentToolContext {
	step: number;
	call: AgentToolCall;
	messages: AgentMessage[];
	signal?: AbortSignal;
}

export interface AgentToolDefinition {
	name: string;
	description?: string;
	/** OpenAI function.parameters（JSON Schema）；缺省为空对象 schema。 */
	parameters?: Record<string, unknown>;
	/** 可选：归入某个技能组，供渐进式加载。 */
	group?: string;
	run(app: App, args: Record<string, unknown>, ctx: AgentToolContext): unknown;
}

export interface AgentSkillGroup {
	name: string;
	description?: string;
	tools: Array<AgentToolDefinition | string>;
}

export interface AgentSkillGroupInfo {
	name: string;
	description?: string;
	tools: string[];
}

/* ------------------------------------------------------------------ */
/* Provider（模型接口）                                                */
/* ------------------------------------------------------------------ */

export interface AgentProviderRequest {
	model: string;
	temperature: number;
	messages: AgentMessage[];
	tools: AgentToolSchema[];
	json: boolean;
	stream: boolean;
	signal?: AbortSignal;
}

export interface AgentProviderResponse {
	content: string;
	/** 推理模型的思考文本（非流式响应）；不计入正文与会话历史。 */
	reasoning?: string;
	toolCalls?: AgentToolCall[];
	usage?: Record<string, unknown>;
	raw?: unknown;
}

export type AgentProviderChunk =
	| { type: 'text'; text: string }
	| { type: 'reasoning'; text: string }
	| { type: 'toolCall'; toolCall: AgentToolCall }
	| { type: 'done'; response?: AgentProviderResponse };

export interface AgentProvider {
	name: string;
	chat(
		request: AgentProviderRequest,
	): Promise<AgentProviderResponse> | AsyncIterable<AgentProviderChunk>;
}

/* ------------------------------------------------------------------ */
/* 生命周期切面                                                        */
/* ------------------------------------------------------------------ */

export type AgentHookName = 'onRequest' | 'onChunk' | 'onToolCall' | 'onToolResult' | 'onCompactNeeded';

export interface AgentHookContext {
	step: number;
	model: string;
	stream: boolean;
	signal?: AbortSignal;
	/** 当前已注册的技能组（不可变快照）。 */
	groups: AgentSkillGroupInfo[];
	/** 仅在 onCompactNeeded 中给出。 */
	estimate?: number;
	budget?: number;
}

export interface AgentRequestSnapshot {
	messages: AgentMessage[];
	tools: AgentToolSchema[];
	model: string;
	temperature: number;
	json: boolean;
}

export interface AgentChunkEvent {
	text: string;
	done: boolean;
	/** 推理模型的思考片段；消费方应把它与正文分开显示，且不得写入会话。 */
	reasoning?: boolean;
}

export interface AgentToolEvent {
	id: string;
	name: string;
	args: Record<string, unknown>;
	call: AgentToolCall;
}

export interface AgentHookMap {
	onRequest(
		request: AgentRequestSnapshot,
		ctx: AgentHookContext,
	):
		| void
		| { messages?: AgentMessage[]; tools?: AgentToolSchema[] }
		| Promise<void | { messages?: AgentMessage[]; tools?: AgentToolSchema[] }>;
	onChunk(chunk: AgentChunkEvent, ctx: AgentHookContext): void | Promise<void>;
	onToolCall(
		call: AgentToolEvent,
		ctx: AgentHookContext,
	): void | { block?: boolean; message?: string } | Promise<void | { block?: boolean; message?: string }>;
	onToolResult(call: AgentToolEvent, result: unknown, ctx: AgentHookContext): unknown;
	onCompactNeeded(
		messages: AgentMessage[],
		ctx: AgentHookContext,
	): void | AgentMessage[] | { messages: AgentMessage[] } | Promise<void | AgentMessage[] | { messages: AgentMessage[] }>;
}

/* ------------------------------------------------------------------ */
/* 运行结果与工具函数                                                  */
/* ------------------------------------------------------------------ */

export interface AgentQuickOptions {
	json?: boolean;
	model?: string;
	temperature?: number;
}

export interface AgentRunInput {
	messages?: AgentMessage[];
	system?: string;
	text?: string;
	/** 本次启用的工具名；省略 = 全部已注册工具。 */
	tools?: string[];
	model?: string;
	temperature?: number;
	json?: boolean;
	stream?: boolean;
	maxSteps?: number;
	/** 预估 token 超过该值时触发 onCompactNeeded。 */
	tokenBudget?: number;
	signal?: AbortSignal;
}

export interface AgentToolTrace {
	id: string;
	name: string;
	args: Record<string, unknown>;
	result: unknown;
	blocked?: boolean;
}

export interface AgentRunResult {
	content: string;
	messages: AgentMessage[];
	toolCalls: AgentToolTrace[];
	usage?: Record<string, unknown>;
	stopped: 'done' | 'max-steps';
}

export interface AgentFilePointer {
	path: string;
	preview: string;
	chars: number;
}

export interface AgentUtils {
	/** 粗略 token 预估：CJK 约 1.2 字/token，其他约 4 字/token。 */
	estimateTokens(value: string | AgentMessage[] | null | undefined): number;
	/** 保留头尾、省略中间若干行；输出不超过 maxLines 行。 */
	trimText(text: string, maxLines: number, options?: { headRatio?: number; marker?: string }): string;
	/** 落到 home/system/data/agent-cache/ 并返回路径、预览与字符数。 */
	toFilePointer(
		text: string,
		options?: { name?: string; previewLines?: number; dir?: string },
	): Promise<AgentFilePointer>;
}

export interface AgentRuntime {
	utils: AgentUtils;
	registerTool(tool: AgentToolDefinition): () => void;
	registerSkillGroup(group: AgentSkillGroup): () => void;
	registerProvider(provider: AgentProvider): () => void;
	registerHook<K extends AgentHookName>(name: K, cb: AgentHookMap[K]): () => void;
	getToolNames(): string[];
	getTools(): AgentToolDefinition[];
	getSkillGroups(): AgentSkillGroupInfo[];
	getProviderName(): string;
	run(input: AgentRunInput): Promise<AgentRunResult>;
	quick(systemPrompt: string, text: string, options?: AgentQuickOptions): Promise<unknown>;
	runTool(name: string, args?: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
	isConfigured(): boolean;
}

export interface AgentHttpResponse {
	status: number;
	text: string;
	json?: unknown;
}

export type AgentRequestFn = (params: {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
	throw?: boolean;
}) => Promise<AgentHttpResponse>;

export interface AgentRuntimeDeps {
	app: App;
	settings(): { agentBaseUrl?: string; agentModel?: string; agentApiKey?: string };
	request?: AgentRequestFn;
	homeDir?: () => string;
}

export interface AgentPluginHost {
	app: App;
	settings: { agentBaseUrl?: string; agentModel?: string; agentApiKey?: string };
	loader: {
		importModule(spec: string, realm?: unknown): Promise<unknown>;
		homeDir(): string;
	};
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const CJK_RE = /[㐀-鿿぀-ヿ가-힯＀-￯]/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function warn(scope: string, err: unknown): void {
	console.warn(`[space-runtime] Agent ${scope} 失败：`, err);
}

function sanitizeFileName(value: string): string {
	const cleaned = String(value)
		.replace(/[\\/:*?"<>|]/g, '-')
		.replace(/\s+/g, '-')
		.replace(/^-+|-+$/g, '');
	return cleaned || 'cache';
}

export function estimateTokens(value: string | AgentMessage[] | null | undefined): number {
	const text =
		typeof value === 'string'
			? value
			: Array.isArray(value)
				? value
						.map((message) => {
							const parts = [
								String(message.role ?? ''),
								typeof message.content === 'string' ? message.content : '',
							];
							if (Array.isArray(message.tool_calls)) {
								for (const call of message.tool_calls) {
									parts.push(String(call.function?.name ?? ''), String(call.function?.arguments ?? ''));
								}
							}
							return parts.join('\n');
						})
						.join('\n')
				: '';
	if (!text) return Array.isArray(value) ? value.length * 4 : 0;
	let cjk = 0;
	let other = 0;
	for (const char of text) {
		if (CJK_RE.test(char)) cjk += 1;
		else other += 1;
	}
	const overhead = Array.isArray(value) ? value.length * 4 : 0;
	return Math.ceil(cjk * 1.2 + other / 4) + overhead;
}

export function trimText(
	text: string,
	maxLines: number,
	options: { headRatio?: number; marker?: string } = {},
): string {
	const value = String(text ?? '');
	const limit = Math.max(1, Math.floor(maxLines));
	const lines = value.split('\n');
	if (lines.length <= limit) return value;
	const budget = Math.max(1, limit - 1);
	const ratio = Math.min(0.9, Math.max(0.1, options.headRatio ?? 0.6));
	const head = Math.max(1, Math.min(budget, Math.round(budget * ratio)));
	const tail = Math.max(0, budget - head);
	const removed = lines.length - head - tail;
	const marker = options.marker ?? `…（已省略 ${removed} 行）…`;
	const sliced = tail > 0 ? lines.slice(-tail) : [];
	return [...lines.slice(0, head), marker, ...sliced].join('\n');
}

function parseJsonContent(content: string): unknown {
	const cleaned = String(content ?? '')
		.trim()
		.replace(/^```json\s*/i, '')
		.replace(/^```\s*/, '')
		.replace(/```$/, '')
		.trim();
	return JSON.parse(cleaned);
}

function toText(value: unknown): string {
	if (typeof value === 'string') return value;
	if (value === null) return 'null';
	if (value === undefined) return 'undefined';
	if (typeof value === 'object' || typeof value === 'function') {
		try {
			return JSON.stringify(value) ?? '[object]';
		} catch {
			return '[object]';
		}
	}
	if (typeof value === 'number') return String(value);
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (typeof value === 'bigint') return value.toString();
	if (typeof value === 'symbol') return value.toString();
	return '';
}

function stringifyResult(value: unknown): string {
	if (value === undefined) return 'null';
	return toText(value);
}

function argsFromCall(call: AgentToolCall): Record<string, unknown> {
	const raw = String(call.function?.arguments ?? '').trim();
	if (!raw) return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		return isRecord(parsed) ? parsed : { value: parsed };
	} catch {
		return { _raw: raw };
	}
}

function normalizeToolCall(raw: unknown, index: number): AgentToolCall | null {
	if (!isRecord(raw)) return null;
	const fn = isRecord(raw.function) ? raw.function : {};
	const name = typeof fn.name === 'string' ? fn.name.trim() : '';
	if (!name) return null;
	const args =
		typeof fn.arguments === 'string'
			? fn.arguments
			: fn.arguments === undefined
				? '{}'
				: JSON.stringify(fn.arguments);
	const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `call-${index + 1}`;
	return { id, type: typeof raw.type === 'string' ? raw.type : 'function', function: { name, arguments: args } };
}

function toolSchema(tool: AgentToolDefinition): AgentToolSchema {
	return {
		type: 'function',
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters ?? { type: 'object', properties: {}, additionalProperties: false },
		},
	};
}

function isAsyncIterable(value: unknown): value is AsyncIterable<AgentProviderChunk> {
	if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false;
	return typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function';
}

function chatUrl(raw: string | undefined): string {
	let base = String(raw ?? '').trim().replace(/\/+$/, '');
	if (!base) base = 'https://api.deepseek.com/v1';
	if (base.endsWith('/chat/completions')) return base;
	return `${base}/chat/completions`;
}

function readProviderMessage(data: unknown): { content: string; reasoning: string; toolCalls: AgentToolCall[] } {
	const choices = isRecord(data) ? data.choices : undefined;
	const first: unknown = Array.isArray(choices) ? (choices as unknown[])[0] : undefined;
	const message = isRecord(first) && isRecord(first.message) ? first.message : {};
	const content = typeof message.content === 'string' ? message.content : '';
	const reasoning =
		typeof message.reasoning_content === 'string'
			? message.reasoning_content
			: typeof message.reasoning === 'string'
				? message.reasoning
				: '';
	const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
	const toolCalls = rawCalls.map(normalizeToolCall).filter((call): call is AgentToolCall => Boolean(call));
	return { content, reasoning, toolCalls };
}

function requestFn(deps: AgentRuntimeDeps): AgentRequestFn {
	return (
		deps.request ??
		(async (params) => {
			const response = await requestUrl(params);
			return { status: response.status, text: response.text, json: response.json as unknown };
		})
	);
}

function buildChatBody(
	input: AgentProviderRequest,
	stream: boolean,
	includeUsage: boolean,
): Record<string, unknown> {
	const body: Record<string, unknown> = {
		model: input.model,
		stream,
		temperature: input.temperature,
		messages: input.messages,
	};
	if (stream && includeUsage) body.stream_options = { include_usage: true };
	if (input.tools.length > 0) {
		body.tools = input.tools;
		body.tool_choice = 'auto';
	}
	if (input.json) body.response_format = { type: 'json_object' };
	return body;
}

async function plainChat(
	request: AgentRequestFn,
	settings: { agentBaseUrl?: string; agentApiKey?: string },
	input: AgentProviderRequest,
): Promise<AgentProviderResponse> {
	const key = String(settings.agentApiKey ?? '').trim();
	if (!key) throw new Error('未配置 AI API Key（设置 → 空间运行时 → AI）');
	const response = await request({
		url: chatUrl(settings.agentBaseUrl),
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
		body: JSON.stringify(buildChatBody(input, false, false)),
		throw: false,
	});
	if (response.status < 200 || response.status >= 300) {
		throw new Error(`AI 请求失败（${response.status}）：${String(response.text ?? '').slice(0, 300)}`);
	}
	let data: unknown;
	try {
		data = JSON.parse(response.text);
	} catch {
		throw new Error('AI 响应不是 JSON');
	}
	const message = readProviderMessage(data);
	const usage = isRecord(data) && isRecord(data.usage) ? data.usage : undefined;
	return { content: message.content, reasoning: message.reasoning, toolCalls: message.toolCalls, usage, raw: data };
}

/* ---------------- 流式传输：SSE / fetch / Node ---------------- */

interface OpenedStream {
	status: number;
	contentType: string;
	chunks: AsyncIterable<string>;
}

class StreamUnsupportedError extends Error {}

type NodeRequire = (id: string) => unknown;
interface NodeRequestHandle {
	on(event: string, callback: (err?: Error) => void): void;
	write(chunk: string): void;
	end(): void;
	destroy(error?: Error): void;
}
interface NodeResponseLike extends AsyncIterable<unknown> {
	statusCode?: number;
	headers?: Record<string, string | string[] | undefined>;
}

function nodeRequire(): NodeRequire | null {
	const scope = globalThis as unknown as {
		require?: unknown;
		window?: { require?: unknown };
	};
	const fn = scope.window?.require ?? scope.require;
	return typeof fn === 'function' ? (fn as NodeRequire) : null;
}

async function* readWebStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (value) yield decoder.decode(value, { stream: true });
		}
		const tail = decoder.decode();
		if (tail) yield tail;
	} finally {
		try {
			reader.releaseLock();
		} catch {
			/* 已释放 */
		}
	}
}

async function* singleChunk(text: string): AsyncGenerator<string> {
	if (text) yield text;
}

async function openFetchStream(
	url: string,
	headers: Record<string, string>,
	body: string,
	signal?: AbortSignal,
): Promise<OpenedStream> {
	const response = await fetch(url, { method: 'POST', headers, body, signal });
	const contentType = response.headers.get('content-type') ?? '';
	if (!response.ok || !response.body) {
		const text = await response.text().catch(() => '');
		return { status: response.status, contentType, chunks: singleChunk(text) };
	}
	return { status: response.status, contentType, chunks: readWebStream(response.body) };
}

async function openNodeStream(
	url: string,
	headers: Record<string, string>,
	body: string,
	signal?: AbortSignal,
): Promise<OpenedStream> {
	const require = nodeRequire();
	if (!require) throw new StreamUnsupportedError('当前环境没有 Node 网络能力');
	const parsed = new URL(url);
	const moduleId = parsed.protocol === 'http:' ? 'http' : 'https';
	const mod = require(moduleId) as {
		request?: (options: Record<string, unknown>, callback: (res: NodeResponseLike) => void) => NodeRequestHandle;
	} | null;
	if (!mod || typeof mod.request !== 'function') {
		throw new StreamUnsupportedError(`Node 模块 ${moduleId} 不可用`);
	}
	const length = new TextEncoder().encode(body).length;
	return await new Promise<OpenedStream>((resolve, reject) => {
		const request = mod.request!(
			{
				method: 'POST',
				protocol: parsed.protocol,
				hostname: parsed.hostname,
				port: parsed.port || undefined,
				path: `${parsed.pathname}${parsed.search}`,
				headers: { ...headers, 'Content-Length': String(length) },
			},
			(res) => {
				const status = Number(res.statusCode) || 0;
				const rawType = res.headers?.['content-type'];
				const contentType = Array.isArray(rawType) ? rawType.join(', ') : String(rawType ?? '');
				resolve({ status, contentType, chunks: readNodeStream(res) });
			},
		);
		request.on('error', reject);
		if (signal) {
			const abort = () => request.destroy(new Error('已取消'));
			if (signal.aborted) abort();
			else signal.addEventListener('abort', abort, { once: true });
		}
		request.write(body);
		request.end();
	});
}

async function* readNodeStream(stream: NodeResponseLike): AsyncGenerator<string> {
	const decoder = new TextDecoder();
	for await (const chunk of stream) {
		if (typeof chunk === 'string') yield chunk;
		else if (chunk instanceof Uint8Array) yield decoder.decode(chunk, { stream: true });
		else yield String(chunk);
	}
	const tail = decoder.decode();
	if (tail) yield tail;
}

async function openStream(
	url: string,
	headers: Record<string, string>,
	body: string,
	signal?: AbortSignal,
): Promise<OpenedStream> {
	const notes: string[] = [];
	if (typeof fetch === 'function') {
		try {
			return await openFetchStream(url, headers, body, signal);
		} catch (err) {
			if (signal?.aborted) throw err;
			notes.push(`fetch：${errorText(err)}`);
		}
	}
	try {
		return await openNodeStream(url, headers, body, signal);
	} catch (err) {
		if (signal?.aborted) throw err;
		if (!(err instanceof StreamUnsupportedError)) notes.push(`node：${errorText(err)}`);
	}
	throw new StreamUnsupportedError(notes.join('；') || '当前环境不支持流式连接');
}

async function readAll(chunks: AsyncIterable<string>): Promise<string> {
	let out = '';
	for await (const chunk of chunks) out += chunk;
	return out;
}

interface SseState {
	content: string;
	usage?: Record<string, unknown>;
	partials: Array<{ id: string; type: string; name: string; arguments: string }>;
}

function mergeToolCallDelta(raw: unknown, partials: SseState['partials']): void {
	if (!isRecord(raw)) return;
	const index = Number.isInteger(raw.index) ? Number(raw.index) : partials.length;
	while (partials.length <= index) partials.push({ id: '', type: '', name: '', arguments: '' });
	const slot = partials[index];
	if (!slot) return;
	if (typeof raw.id === 'string' && raw.id) slot.id = raw.id;
	if (typeof raw.type === 'string' && raw.type) slot.type = raw.type;
	const fn = isRecord(raw.function) ? raw.function : undefined;
	if (fn) {
		if (typeof fn.name === 'string' && fn.name) slot.name = fn.name;
		if (typeof fn.arguments === 'string') slot.arguments += fn.arguments;
	}
}

function readSseLine(line: string, state: SseState): AgentProviderChunk[] {
	const trimmed = line.trim();
	if (!trimmed.startsWith('data:')) return [];
	const payload = trimmed.slice(5).trim();
	if (!payload) return [];
	if (payload === '[DONE]') return [{ type: 'done' }];
	let data: unknown;
	try {
		data = JSON.parse(payload);
	} catch {
		return [];
	}
	if (isRecord(data) && isRecord(data.usage)) state.usage = data.usage;
	const choices = isRecord(data) ? data.choices : undefined;
	const first: unknown = Array.isArray(choices) ? (choices as unknown[])[0] : undefined;
	const delta = isRecord(first) ? first.delta : undefined;
	if (!isRecord(delta)) return [];
	const out: AgentProviderChunk[] = [];
	const reasoning =
		typeof delta.reasoning_content === 'string'
			? delta.reasoning_content
			: typeof delta.reasoning === 'string'
				? delta.reasoning
				: '';
	if (reasoning) out.push({ type: 'reasoning', text: reasoning });
	if (typeof delta.content === 'string' && delta.content) {
		state.content += delta.content;
		out.push({ type: 'text', text: delta.content });
	}
	const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
	for (const raw of calls) mergeToolCallDelta(raw, state.partials);
	return out;
}

async function* readSse(chunks: AsyncIterable<string>, signal?: AbortSignal): AsyncGenerator<AgentProviderChunk> {
	const state: SseState = { content: '', partials: [] };
	let buffer = '';
	let finished = false;
	outer: for await (const chunk of chunks) {
		if (signal?.aborted) throw new Error('已取消');
		buffer += chunk;
		let index = buffer.indexOf('\n');
		while (index >= 0) {
			const line = buffer.slice(0, index).replace(/\r$/, '');
			buffer = buffer.slice(index + 1);
			for (const out of readSseLine(line, state)) {
				if (out.type === 'done') {
					finished = true;
					break;
				}
				yield out;
			}
			if (finished) break outer;
			index = buffer.indexOf('\n');
		}
	}
	if (!finished && buffer.trim()) {
		for (const out of readSseLine(buffer, state)) {
			if (out.type === 'done') {
				finished = true;
				break;
			}
			yield out;
		}
	}
	const toolCalls: AgentToolCall[] = state.partials
		.filter((call) => call.name)
		.map((call, index) => ({
			id: call.id || `call-${index + 1}`,
			type: call.type || 'function',
			function: { name: call.name, arguments: call.arguments || '{}' },
		}));
	yield { type: 'done', response: { content: state.content, toolCalls, usage: state.usage } };
}

async function* responseChunks(response: AgentProviderResponse): AsyncGenerator<AgentProviderChunk> {
	if (response.reasoning) yield { type: 'reasoning', text: response.reasoning };
	if (response.content) yield { type: 'text', text: response.content };
	yield { type: 'done', response };
}

async function* streamChat(
	request: AgentRequestFn,
	settings: { agentBaseUrl?: string; agentApiKey?: string },
	input: AgentProviderRequest,
): AsyncGenerator<AgentProviderChunk> {
	const key = String(settings.agentApiKey ?? '').trim();
	if (!key) throw new Error('未配置 AI API Key（设置 → 空间运行时 → AI）');
	const url = chatUrl(settings.agentBaseUrl);
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Accept: 'text/event-stream',
		Authorization: `Bearer ${key}`,
	};
	// 先请求带 usage 的流；个别兼容端点不认 stream_options，再退回不带 usage 的流。
	let includeUsage = true;
	let opened: OpenedStream | null = null;
	for (let attempt = 0; !opened; attempt += 1) {
		const body = JSON.stringify(buildChatBody(input, true, includeUsage));
		try {
			opened = await openStream(url, headers, body, input.signal);
		} catch (err) {
			if (!(err instanceof StreamUnsupportedError)) throw err;
			// 移动端 / 无 Node 且 fetch 不可用时退回整段响应，不阻断对话。
			yield* responseChunks(await plainChat(request, settings, input));
			return;
		}
		if (opened.status >= 200 && opened.status < 300) break;
		const text = await readAll(opened.chunks);
		if (includeUsage && attempt === 0 && (opened.status === 400 || opened.status === 422)) {
			includeUsage = false;
			opened = null;
			continue;
		}
		throw new Error(`AI 请求失败（${opened.status}）：${text.slice(0, 300)}`);
	}
	if (!/text\/event-stream/i.test(opened.contentType)) {
		// 有些服务端忽略 stream 标志，直接返回一整段 JSON。
		const text = await readAll(opened.chunks);
		try {
			const data: unknown = JSON.parse(text);
			const message = readProviderMessage(data);
			const usage = isRecord(data) && isRecord(data.usage) ? data.usage : undefined;
			yield* responseChunks({
				content: message.content,
				reasoning: message.reasoning,
				toolCalls: message.toolCalls,
				usage,
				raw: data,
			});
			return;
		} catch {
			throw new Error(`AI 流式响应格式无法识别：${text.slice(0, 300)}`);
		}
	}
	yield* readSse(opened.chunks, input.signal);
}

function defaultProvider(deps: AgentRuntimeDeps): AgentProvider {
	const request = requestFn(deps);
	return {
		name: 'openai-compatible',
		chat(input) {
			const settings = deps.settings();
			if (!String(settings.agentApiKey ?? '').trim()) {
				throw new Error('未配置 AI API Key（设置 → 空间运行时 → AI）');
			}
			if (!input.stream) return plainChat(request, settings, input);
			return streamChat(request, settings, input);
		},
	};
}

async function consumeProvider(
	provider: AgentProvider,
	request: AgentProviderRequest,
	onText?: (text: string) => void | Promise<void>,
	onReasoning?: (text: string) => void | Promise<void>,
): Promise<AgentProviderResponse> {
	const output = provider.chat(request);
	if (!isAsyncIterable(output)) {
		const response = await output;
		const content = typeof response.content === 'string' ? response.content : '';
		if (response.reasoning && onReasoning) await onReasoning(response.reasoning);
		if (content && onText) await onText(content);
		return { ...response, content };
	}
	let content = '';
	let toolCalls: AgentToolCall[] = [];
	let usage: Record<string, unknown> | undefined;
	let final: AgentProviderResponse | undefined;
	for await (const chunk of output) {
		if (chunk.type === 'text') {
			if (chunk.text) {
				content += chunk.text;
				if (onText) await onText(chunk.text);
			}
			continue;
		}
		if (chunk.type === 'reasoning') {
			if (chunk.text && onReasoning) await onReasoning(chunk.text);
			continue;
		}
		if (chunk.type === 'toolCall') {
			toolCalls.push(chunk.toolCall);
			continue;
		}
		if (chunk.type === 'done' && chunk.response) {
			final = chunk.response;
			if (!content && chunk.response.content) {
				content = chunk.response.content;
				if (onText) await onText(content);
			}
			if (chunk.response.toolCalls?.length) toolCalls = chunk.response.toolCalls;
			usage = chunk.response.usage;
		}
	}
	return final ?? { content, toolCalls, usage };
}

function cloneMessages(messages: AgentMessage[] | undefined): AgentMessage[] {
	return (messages ?? []).map((message) => ({ ...message }));
}

/* ------------------------------------------------------------------ */
/* Runtime                                                            */
/* ------------------------------------------------------------------ */

export function createAgentRuntime(deps: AgentRuntimeDeps): AgentRuntime {
	const tools = new Map<string, AgentToolDefinition>();
	const skillGroups = new Map<string, AgentSkillGroupInfo>();
	const hooks: { [K in AgentHookName]: Set<AgentHookMap[K]> } = {
		onRequest: new Set(),
		onChunk: new Set(),
		onToolCall: new Set(),
		onToolResult: new Set(),
		onCompactNeeded: new Set(),
	};
	let provider = defaultProvider(deps);

	const groupSnapshot = (): AgentSkillGroupInfo[] =>
		[...skillGroups.values()].map((group) => ({ ...group, tools: [...group.tools] }));

	const hookContext = (step: number, model: string, stream: boolean, signal?: AbortSignal): AgentHookContext => ({
		step,
		model,
		stream,
		signal,
		groups: groupSnapshot(),
	});

	const registerTool = (tool: AgentToolDefinition): (() => void) => {
		if (!tool || typeof tool !== 'object') throw new Error('registerTool 需要工具对象');
		const name = typeof tool.name === 'string' ? tool.name.trim() : '';
		if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
			throw new Error(`registerTool：工具名不合法「${String(tool.name ?? '')}」`);
		}
		if (typeof tool.run !== 'function') throw new Error(`registerTool：${name} 缺少 run`);
		const normalized: AgentToolDefinition = { ...tool, name };
		tools.set(name, normalized);
		return () => {
			if (tools.get(name) === normalized) tools.delete(name);
		};
	};

	const registerSkillGroup = (group: AgentSkillGroup): (() => void) => {
		const name = typeof group?.name === 'string' ? group.name.trim() : '';
		if (!name) throw new Error('registerSkillGroup 需要 name');
		const names: string[] = [];
		for (const item of Array.isArray(group.tools) ? group.tools : []) {
			if (typeof item === 'string') {
				const toolName = item.trim();
				if (toolName) names.push(toolName);
			} else if (item && typeof item === 'object') {
				registerTool(item);
				names.push(item.name.trim());
			}
		}
		const existing = skillGroups.get(name);
		if (existing) {
			existing.tools = [...new Set([...existing.tools, ...names])];
			if (group.description) existing.description = group.description;
		} else {
			skillGroups.set(name, { name, description: group.description, tools: [...new Set(names)] });
		}
		return () => {
			skillGroups.delete(name);
		};
	};

	const registerProvider = (next: AgentProvider): (() => void) => {
		if (!next || typeof next.name !== 'string' || typeof next.chat !== 'function') {
			throw new Error('registerProvider 需要 { name, chat }');
		}
		const previous = provider;
		provider = next;
		return () => {
			if (provider === next) provider = previous;
		};
	};

	const registerHook = <K extends AgentHookName>(name: K, callback: AgentHookMap[K]): (() => void) => {
		const set = hooks[name] as Set<AgentHookMap[K]> | undefined;
		if (!set) throw new Error(`registerHook：未知切面「${String(name)}」`);
		if (typeof callback !== 'function') throw new Error('registerHook 需要回调函数');
		set.add(callback);
		return () => {
			set.delete(callback);
		};
	};

	const emitChunk = async (
		text: string,
		done: boolean,
		ctx: AgentHookContext,
		reasoning = false,
	): Promise<void> => {
		for (const callback of [...hooks.onChunk]) {
			try {
				await callback(reasoning ? { text, done, reasoning: true } : { text, done }, ctx);
			} catch (err) {
				warn('onChunk', err);
			}
		}
	};

	const callProvider = async (
		request: AgentProviderRequest,
		ctx: AgentHookContext,
	): Promise<AgentProviderResponse> => {
		const response = await consumeProvider(
			provider,
			request,
			(text) => emitChunk(text, false, ctx),
			(text) => emitChunk(text, false, ctx, true),
		);
		await emitChunk('', true, ctx);
		return response;
	};

	const compactIfNeeded = async (
		messages: AgentMessage[],
		ctx: AgentHookContext,
		budget: number,
	): Promise<AgentMessage[]> => {
		const estimate = estimateTokens(messages);
		if (estimate <= budget) return messages;
		ctx.estimate = estimate;
		ctx.budget = budget;
		for (const callback of [...hooks.onCompactNeeded]) {
			try {
				const out = await callback(messages, ctx);
				let next: AgentMessage[] | null = null;
				if (Array.isArray(out)) next = out;
				else if (out && typeof out === 'object' && Array.isArray(out.messages)) next = out.messages;
				if (next) return next;
			} catch (err) {
				warn('onCompactNeeded', err);
			}
		}
		console.warn(
			`[space-runtime] Agent 上下文约 ${estimate} tokens，超过预算 ${budget}，但没有 onCompactNeeded 处理器接管。`,
		);
		return messages;
	};

	const quick = async (systemPrompt: string, text: string, options: AgentQuickOptions = {}): Promise<unknown> => {
		const settings = deps.settings();
		const model = String(options.model || settings.agentModel || 'deepseek-chat').trim();
		const response = await consumeProvider(provider, {
			model,
			temperature: typeof options.temperature === 'number' ? options.temperature : 0.2,
			messages: [
				{ role: 'system', content: String(systemPrompt ?? '') },
				{ role: 'user', content: String(text ?? '') },
			],
			tools: [],
			json: options.json === true,
			stream: false,
		});
		const content = typeof response.content === 'string' ? response.content : '';
		if (options.json) {
			try {
				return parseJsonContent(content);
			} catch {
				throw new Error(`AI 未返回合法 JSON：${content.slice(0, 300)}`);
			}
		}
		return content;
	};

	const runTool = async (
		name: string,
		args: Record<string, unknown> = {},
		options: { signal?: AbortSignal } = {},
	): Promise<unknown> => {
		const tool = tools.get(name);
		if (!tool) throw new Error(`未知工具：${name}`);
		return tool.run(deps.app, args, {
			step: 0,
			call: { id: `direct-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } },
			messages: [],
			signal: options.signal,
		});
	};

	const run = async (input: AgentRunInput): Promise<AgentRunResult> => {
		const settings = deps.settings();
		const model = String(input.model || settings.agentModel || 'deepseek-chat').trim();
		const temperature = typeof input.temperature === 'number' ? input.temperature : 0.2;
		const stream = input.stream === true;
		const json = input.json === true;
		const budget = Math.max(1, Number(input.tokenBudget) || 28000);
		const maxSteps = Math.max(1, Math.min(32, Number(input.maxSteps) || 8));
		const signal = input.signal;
		const allowed = Array.isArray(input.tools) && input.tools.length > 0 ? new Set(input.tools) : null;
		const toolDefs = [...tools.values()].filter((tool) => !allowed || allowed.has(tool.name));

		let messages = cloneMessages(input.messages);
		if (input.system) messages.unshift({ role: 'system', content: String(input.system) });
		if (typeof input.text === 'string' && input.text.length > 0) {
			messages.push({ role: 'user', content: input.text });
		}

		const trace: AgentToolTrace[] = [];
		let usage: Record<string, unknown> | undefined;
		let content = '';
		let stopped: 'done' | 'max-steps' = 'max-steps';

		for (let step = 0; step < maxSteps; step += 1) {
			if (signal?.aborted) throw new Error('已取消');
			const ctx = hookContext(step, model, stream, signal);
			const request: AgentRequestSnapshot = {
				messages,
				tools: toolDefs.map(toolSchema),
				model,
				temperature,
				json,
			};

			for (const callback of [...hooks.onRequest]) {
				try {
					const out = await callback(request, ctx);
					if (!out) continue;
					if (Array.isArray(out.messages)) messages = out.messages;
					if (Array.isArray(out.tools)) request.tools = out.tools;
				} catch (err) {
					warn('onRequest', err);
				}
			}

			messages = await compactIfNeeded(messages, ctx, budget);

			const response = await callProvider(
				{
					model,
					temperature,
					messages,
					tools: request.tools,
					json,
					stream,
					signal,
				},
				ctx,
			);
			usage = response.usage ?? usage;
			const responseContent = typeof response.content === 'string' ? response.content : '';
			content = responseContent;
			const toolCalls = response.toolCalls ?? [];
			const assistant: AgentMessage = { role: 'assistant', content: responseContent };
			if (toolCalls.length > 0) {
				assistant.tool_calls = toolCalls.map((call) => ({
					...call,
					type: call.type ?? 'function',
				}));
			}
			messages.push(assistant);
			if (toolCalls.length === 0) {
				stopped = 'done';
				break;
			}

			for (const call of toolCalls) {
				const name = call.function.name;
				const args = argsFromCall(call);
				const event: AgentToolEvent = { id: call.id, name, args, call };
				let blocked: string | null = null;
				for (const callback of [...hooks.onToolCall]) {
					try {
						const out = await callback(event, ctx);
						if (out?.block) {
							blocked = String(out.message ?? '工具调用被拦截');
							break;
						}
					} catch (err) {
						blocked = errorText(err);
						break;
					}
				}

				let result: unknown;
				if (blocked) {
					result = { error: blocked, blocked: true };
				} else {
					const tool = tools.get(name);
					if (!tool) {
						result = { error: `未知工具：${name}` };
					} else {
						try {
							result = await tool.run(deps.app, args, { step, call, messages, signal });
						} catch (err) {
							result = { error: errorText(err) };
						}
					}
				}

				for (const callback of [...hooks.onToolResult]) {
					try {
						const out = await callback(event, result, ctx);
						if (out !== undefined) result = out;
					} catch (err) {
						warn('onToolResult', err);
					}
				}

				trace.push({ id: call.id, name, args, result, ...(blocked ? { blocked: true } : {}) });
				messages.push({ role: 'tool', tool_call_id: call.id, content: stringifyResult(result) });
			}
		}

		return { content, messages, toolCalls: trace, usage, stopped };
	};

	const ensureFolder = async (folder: string): Promise<void> => {
		const adapter = deps.app.vault.adapter;
		let current = '';
		for (const part of folder.split('/').filter(Boolean)) {
			current = current ? `${current}/${part}` : part;
			if (!(await adapter.exists(current))) {
				try {
					await adapter.mkdir(current);
				} catch {
					/* 并发创建 / 已存在 */
				}
			}
		}
	};

	const toFilePointer = async (
		text: string,
		options: { name?: string; previewLines?: number; dir?: string } = {},
	): Promise<AgentFilePointer> => {
		const value = String(text ?? '');
		const home = String(deps.homeDir?.() ?? 'home').replace(/\/+$/, '');
		const dir = String(options.dir ?? `${home}/system/data/agent-cache`).replace(/\/+$/, '');
		const stamp = new Date().toISOString().replace(/[:.]/g, '-');
		const suffix = Math.random().toString(36).slice(2, 8);
		const base = options.name ? sanitizeFileName(options.name) : `cache-${stamp}-${suffix}`;
		const fileName = base.endsWith('.md') ? base : `${base}.md`;
		const path = `${dir}/${fileName}`;
		await ensureFolder(dir);
		await deps.app.vault.adapter.write(path, value);
		return {
			path,
			preview: trimText(value, Math.max(1, Number(options.previewLines) || 12)),
			chars: value.length,
		};
	};

	const utils: AgentUtils = { estimateTokens, trimText, toFilePointer };

	return {
		utils,
		registerTool,
		registerSkillGroup,
		registerProvider,
		registerHook,
		getToolNames: () => [...tools.keys()],
		getTools: () => [...tools.values()],
		getSkillGroups: groupSnapshot,
		getProviderName: () => provider.name,
		run,
		quick,
		runTool,
		isConfigured: () => Boolean(String(deps.settings().agentApiKey ?? '').trim()),
	};
}

/* ------------------------------------------------------------------ */
/* 插件级单例 + home 侧自举                                            */
/* ------------------------------------------------------------------ */

const RUNTIMES = new WeakMap<object, AgentRuntime>();
const PREPARING = new WeakMap<object, Promise<void>>();

export function getAgentRuntime(plugin: AgentPluginHost): AgentRuntime {
	const key = plugin as unknown as object;
	let runtime = RUNTIMES.get(key);
	if (!runtime) {
		runtime = createAgentRuntime({
			app: plugin.app,
			settings: () => plugin.settings,
			homeDir: () => plugin.loader.homeDir(),
		});
		RUNTIMES.set(key, runtime);
	}
	return runtime;
}

/**
 * 加载 home 侧 Agent 定义并注册：
 * - `home/lib/agent.js` 的 `registerAgent(runtime)`
 * - `home/lib/agent-tools/*.js` 自动发现
 * 每次调用都会重新执行（模块本身由 loader 缓存），保证热重载后立即生效。
 */
export function prepareAgentRuntime(plugin: AgentPluginHost): Promise<void> {
	const key = plugin as unknown as object;
	const pending = PREPARING.get(key);
	if (pending) return pending;
	const runtime = getAgentRuntime(plugin);
	const task = (async (): Promise<void> => {
		try {
			const mod = (await plugin.loader.importModule('lib/agent.js')) as {
				registerAgent?: (runtime: AgentRuntime) => void | Promise<void>;
			};
			if (typeof mod.registerAgent === 'function') await mod.registerAgent(runtime);
		} catch (err) {
			console.warn('[space-runtime] 加载 home/lib/agent.js 失败：', err);
		}
		const discovered = await discoverAgentTools(
			plugin.app,
			plugin.loader.homeDir(),
			plugin.loader as unknown as Parameters<typeof discoverAgentTools>[2],
		).catch(() => []);
		const grouped = new Map<string, string[]>();
		for (const tool of discovered) {
			runtime.registerTool(tool);
			if (tool.group) {
				const list = grouped.get(tool.group) ?? [];
				list.push(tool.name);
				grouped.set(tool.group, list);
			}
		}
		for (const [name, groupTools] of grouped) {
			runtime.registerSkillGroup({ name, description: `home/lib/agent-tools 自动分组：${name}`, tools: groupTools });
		}
	})().finally(() => {
		PREPARING.delete(key);
	});
	PREPARING.set(key, task);
	return task;
}
