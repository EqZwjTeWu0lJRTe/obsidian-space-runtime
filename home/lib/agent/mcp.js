// MCP 客户端：把外部 MCP 服务器的工具接进 Vault Agent。
//
// 传输：
// - Streamable HTTP：POST JSON-RPC，响应可以是 JSON 或 SSE；优先走 Obsidian 的 requestUrl（无 CORS），
//   没有时退回 fetch。兼容旧式 SSE 配置里的 url（只发 POST，不保持长连接）。
// - stdio：一行一条 JSON-RPC。只在桌面端可用，通过 window.require 取 child_process；
//   移动端 / 没有 Node 能力时自动报「当前平台不支持 stdio」，不影响其它工具。
//
// 配置：Vault 根 .mcp.json（只读来源）+ home/system/data/agent-mcp.json（界面里改的覆盖层）。
// 工具按需注册：每轮开跑前连一次已启用的服务器，把 tools/list 注册成隐藏工具，
// 模型再用 load_tools 按需载入，常驻工具前缀不变。

import { ensureFolder } from './vault-io.js';
import { homeDir } from '../memory/paths.js';
import { flat } from './text.js';

const BUILTIN_CONFIG = '.mcp.json';
const USER_CONFIG_NAME = 'agent-mcp.json';
const STATE_KEY = Symbol.for('space-runtime.agent.mcp.state');
const PROTOCOL_VERSIONS = ['2025-06-18', '2024-11-05'];
const CONNECT_TIMEOUT = 6000;
const CALL_TIMEOUT = 30000;
const ERROR_COOLDOWN = 30000;
const MAX_PAGES = 10;
const MAX_TOOLS = 200;
const MAX_DESCRIPTION = 800;

function mcpState() {
	let state = globalThis[STATE_KEY];
	if (!state || typeof state !== 'object') {
		state = {
			clients: new Map(),
			pending: new Map(),
			errors: new Map(),
			registered: new Map(),
			nextId: 1,
			disposed: false,
		};
		globalThis[STATE_KEY] = state;
	}
	if (!(state.registered instanceof Map)) state.registered = new Map();
	if (!(state.errors instanceof Map)) state.errors = new Map();
	if (!(state.pending instanceof Map)) state.pending = new Map();
	if (!(state.clients instanceof Map)) state.clients = new Map();
	return state;
}

const UNLOAD_KEY = Symbol.for('space-runtime.agent.mcp.unload');
try {
	const win = globalThis.window;
	if (win && typeof win.addEventListener === 'function' && !globalThis[UNLOAD_KEY]) {
		globalThis[UNLOAD_KEY] = true;
		win.addEventListener('pagehide', () => disposeMcp(), { once: true });
	}
} catch {
	/* 非浏览器环境忽略 */
}

export function mcpConfigPath(app) {
	return `${homeDir(app)}/system/data/${USER_CONFIG_NAME}`;
}

function normalizeTransport(value, raw) {
	const kind = String(value ?? '').trim().toLowerCase();
	if (kind === 'http' || kind === 'sse' || kind === 'streamable-http') return 'http';
	if (kind === 'stdio') return 'stdio';
	if (raw?.url) return 'http';
	if (raw?.command) return 'stdio';
	return '';
}

function numberIn(value, fallback, min, max) {
	const num = Number(value);
	if (!Number.isFinite(num)) return fallback;
	return Math.min(max, Math.max(min, Math.round(num)));
}

function stringMap(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	const out = {};
	for (const [key, item] of Object.entries(value)) {
		if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
			out[String(key)] = String(item);
		}
	}
	return out;
}

function stringList(value) {
	if (Array.isArray(value)) return value.map((item) => String(item));
	if (typeof value === 'string' && value.trim()) return splitArgs(value);
	return [];
}

/** 工具名清单：数组或「逗号 / 空格 / 中文逗号」分隔的字符串。 */
function toolNameList(value) {
	if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
	return String(value ?? '')
		.split(/[,，\s]+/)
		.map((item) => item.trim())
		.filter(Boolean);
}

/** 解析命令行参数：支持双引号与单引号，忽略空白。 */
export function splitArgs(text) {
	const source = String(text ?? '');
	const out = [];
	let current = '';
	let quote = '';
	let escaped = false;
	for (const char of source) {
		if (escaped) {
			current += char;
			escaped = false;
			continue;
		}
		if (char === '\\') {
			escaped = true;
			continue;
		}
		if (quote) {
			if (char === quote) quote = '';
			else current += char;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}
		if (/\s/.test(char)) {
			if (current) {
				out.push(current);
				current = '';
			}
			continue;
		}
		current += char;
	}
	if (current) out.push(current);
	return out;
}

function normalizeServer(name, raw, options = {}) {
	const config = raw && typeof raw === 'object' ? raw : {};
	const transport = normalizeTransport(config.transport ?? config.type, config);
	return {
		name,
		transport,
		enabled: options.enabled !== false && config.enabled !== false,
		source: options.source || 'user',
		description: flat(config.description ?? '', 200),
		url: String(config.url ?? '').trim(),
		headers: stringMap(config.headers),
		command: String(config.command ?? '').trim(),
		args: stringList(config.args),
		env: stringMap(config.env),
		cwd: String(config.cwd ?? '').trim(),
		timeoutMs: numberIn(config.timeoutMs, 20000, 3000, 120000),
		allowTools: toolNameList(config.allowTools),
		denyTools: toolNameList(config.denyTools),
	};
}

/** 工具级策略：deny 优先于 allow；allow 为空表示全部允许；支持 `*`。 */
function matchesToolList(list, serverName, toolName) {
	if (!Array.isArray(list) || list.length === 0) return false;
	const lower = String(toolName ?? '').toLowerCase();
	const prefix = `mcp_${serverName}_`.toLowerCase();
	const short = lower.startsWith(prefix) ? lower.slice(prefix.length) : lower;
	return list.some((item) => {
		const value = String(item ?? '').trim().toLowerCase();
		return value === '*' || value === lower || value === short;
	});
}

function toolAllowed(server, toolName) {
	if (matchesToolList(server.denyTools, server.name, toolName)) return false;
	const allow = server.allowTools ?? [];
	if (allow.length === 0) return true;
	return matchesToolList(allow, server.name, toolName);
}

function signatureOf(server) {
	return JSON.stringify({
		transport: server.transport,
		url: server.url,
		headers: server.headers,
		command: server.command,
		args: server.args,
		env: server.env,
		cwd: server.cwd,
	});
}

// 配置缓存：每轮开跑前都要合并 .mcp.json 与用户层，文件没改就不重复读。
// 缓存 JSON 文本而不是对象，避免调用方改到共享引用。
const CONFIG_CACHE = new WeakMap();

function configCacheFor(app) {
	let cache = CONFIG_CACHE.get(app);
	if (!cache) {
		cache = new Map();
		CONFIG_CACHE.set(app, cache);
	}
	return cache;
}

async function readJson(app, path, fallback) {
	const adapter = app.vault.adapter;
	const cache = configCacheFor(app);
	let stamp = '';
	try {
		const stat = await adapter.stat(path);
		if (!stat || stat.type === 'folder') {
			cache.delete(path);
			return fallback;
		}
		stamp = `${stat.mtime ?? 0}:${stat.size ?? 0}`;
	} catch {
		cache.delete(path);
		return fallback;
	}
	const cached = stamp ? cache.get(path) : null;
	if (cached && cached.stamp === stamp) {
		try {
			const data = JSON.parse(cached.text);
			return data && typeof data === 'object' ? data : fallback;
		} catch {
			cache.delete(path);
		}
	}
	try {
		const text = await adapter.read(path);
		const data = JSON.parse(text);
		if (stamp) cache.set(path, { stamp, text });
		return data && typeof data === 'object' ? data : fallback;
	} catch {
		cache.delete(path);
		return fallback;
	}
}

async function readUserConfig(app) {
	const data = await readJson(app, mcpConfigPath(app), {});
	return {
		mcpServers: data.mcpServers && typeof data.mcpServers === 'object' ? data.mcpServers : {},
		disabled: Array.isArray(data.disabled) ? data.disabled.map(String) : [],
	};
}

async function writeUserConfig(app, data) {
	await ensureFolder(app, `${homeDir(app)}/system/data`);
	await app.vault.adapter.write(mcpConfigPath(app), `${JSON.stringify(data, null, '\t')}\n`);
	configCacheFor(app).delete(mcpConfigPath(app));
}

/** 合并 .mcp.json 与用户覆盖层；返回 { servers, disabled, path }。 */
export async function loadMcpConfig(app) {
	const builtin = await readJson(app, BUILTIN_CONFIG, {});
	const user = await readUserConfig(app);
	const disabled = new Set(user.disabled);
	const servers = {};
	const builtinServers = builtin?.mcpServers && typeof builtin.mcpServers === 'object' ? builtin.mcpServers : {};
	const userServers = user.mcpServers;
	for (const [name, raw] of Object.entries(builtinServers)) {
		servers[name] = normalizeServer(name, raw, {
			source: 'builtin',
			enabled: !disabled.has(name),
		});
	}
	for (const [name, raw] of Object.entries(userServers)) {
		const base = servers[name];
		servers[name] = normalizeServer(name, { ...(base || {}), ...(raw || {}) }, {
			source: base?.source || 'user',
			enabled: !disabled.has(name) && raw?.enabled !== false,
		});
	}
	return { servers, disabled, path: mcpConfigPath(app) };
}

/* ------------------------------------------------------------------ */
/* 传输                                                                */
/* ------------------------------------------------------------------ */

function nextId() {
	const state = mcpState();
	const id = state.nextId;
	state.nextId += 1;
	return id;
}

function withTimeout(promise, timeoutMs, label) {
	let timer = 0;
	const timeout = new Promise((_, reject) => {
		const win = globalThis.window;
		timer = (win?.setTimeout ?? setTimeout)(() => reject(new Error(`${label} 超时`)), timeoutMs);
	});
	return Promise.race([promise, timeout]).finally(() => {
		const win = globalThis.window;
		(win?.clearTimeout ?? clearTimeout)(timer);
	});
}

function headerValue(headers, name) {
	if (!headers || typeof headers !== 'object') return '';
	const lower = String(name).toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (String(key).toLowerCase() === lower) return String(value ?? '');
	}
	return '';
}

function parseSseMessages(text) {
	const out = [];
	let data = [];
	const flush = () => {
		if (data.length === 0) return;
		const raw = data.join('\n').trim();
		data = [];
		if (!raw) return;
		try {
			out.push(JSON.parse(raw));
		} catch {
			/* 非 JSON 事件忽略 */
		}
	};
	for (const line of String(text ?? '').split(/\r?\n/)) {
		if (!line) {
			flush();
			continue;
		}
		if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
	}
	flush();
	return out;
}

function pickResponse(payload, id) {
	const rows = Array.isArray(payload) ? payload : [payload];
	for (const row of rows) {
		if (row && typeof row === 'object' && row.id === id) return row;
	}
	for (const row of rows) {
		if (row && typeof row === 'object' && (row.error || row.result !== undefined)) return row;
	}
	return null;
}

function createHttpTransport(server, options = {}) {
	const win = options.win ?? globalThis.window ?? globalThis;
	let sessionId = '';
	const send = async (message, timeoutMs) => {
		const headers = {
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			...server.headers,
		};
		if (sessionId) headers['Mcp-Session-Id'] = sessionId;
		const body = JSON.stringify(message);
		let response;
		if (typeof win?.requestUrl === 'function') {
			response = await win.requestUrl({ url: server.url, method: 'POST', headers, body, throw: false });
		} else if (typeof win?.fetch === 'function') {
			const controller = new AbortController();
			const timer = (win.setTimeout ?? setTimeout)(() => controller.abort(), timeoutMs);
			try {
				const res = await win.fetch(server.url, { method: 'POST', headers, body, signal: controller.signal });
				response = { status: res.status, text: await res.text(), headers: Object.fromEntries(res.headers.entries()) };
			} finally {
				(win.clearTimeout ?? clearTimeout)(timer);
			}
		} else {
			throw new Error('当前环境没有可用的网络请求能力');
		}
		const status = Number(response?.status) || 0;
		const text = String(response?.text ?? '');
		const sid = headerValue(response?.headers, 'mcp-session-id');
		if (sid) sessionId = sid;
		if (status >= 400) throw new Error(`HTTP ${status}${text ? `：${flat(text, 160)}` : ''}`);
		if (!text.trim()) return { result: undefined };
		const parsed = parseSseMessages(text);
		const payload = parsed.length ? parsed : (() => {
			try {
				return JSON.parse(text);
			} catch {
				return null;
			}
		})();
		if (!payload) throw new Error('MCP 响应不是合法 JSON');
		const row = pickResponse(payload, message.id);
		if (!row) {
			if (message.id === undefined) return { result: undefined };
			throw new Error('MCP 响应缺少对应的 id');
		}
		if (row.error) throw new Error(row.error.message || JSON.stringify(row.error));
		return { result: row.result };
	};
	return {
		kind: 'http',
		request(method, params, timeoutMs) {
			return withTimeout(
				send({ jsonrpc: '2.0', id: nextId(), method, params }, timeoutMs).then((out) => out.result),
				timeoutMs,
				method,
			);
		},
		async notify(method, params, timeoutMs = CONNECT_TIMEOUT) {
			try {
				await withTimeout(send({ jsonrpc: '2.0', method, params }, timeoutMs), timeoutMs, method);
			} catch {
				/* 通知没有响应，失败不阻塞主流程 */
			}
		},
		close() {},
	};
}

function createStdioTransport(server, options = {}) {
	const win = options.win ?? globalThis.window ?? globalThis;
	const requireFn = options.require ?? win?.require ?? globalThis.require;
	if (typeof requireFn !== 'function') throw new Error('当前平台不支持 stdio：没有可用的子进程接口');
	let child;
	try {
		const cp = requireFn('child_process');
		const processObj = win?.process ?? globalThis.process;
		child = cp.spawn(server.command, server.args, {
			cwd: server.cwd || undefined,
			env: { ...(processObj?.env ?? {}), ...server.env },
			stdio: ['pipe', 'pipe', 'pipe'],
		});
	} catch (err) {
		throw new Error(`无法启动 MCP 进程：${err?.message ?? String(err)}`);
	}
	const state = { pending: new Map(), buffer: '', stderr: '', closed: false };
	const failAll = (error) => {
		state.closed = true;
		for (const [, entry] of state.pending) {
			clearTimeout(entry.timer);
			entry.reject(error);
		}
		state.pending.clear();
	};
	child.stdout?.setEncoding?.('utf8');
	child.stderr?.setEncoding?.('utf8');
	child.stdout?.on('data', (chunk) => {
		state.buffer += String(chunk ?? '');
		let index = state.buffer.indexOf('\n');
		while (index >= 0) {
			const line = state.buffer.slice(0, index).trim();
			state.buffer = state.buffer.slice(index + 1);
			index = state.buffer.indexOf('\n');
			if (!line) continue;
			let message;
			try {
				message = JSON.parse(line);
			} catch {
				continue;
			}
			if (message?.id === undefined || message?.id === null) continue;
			const entry = state.pending.get(message.id);
			if (!entry) continue;
			state.pending.delete(message.id);
			clearTimeout(entry.timer);
			if (message.error) entry.reject(new Error(message.error.message || JSON.stringify(message.error)));
			else entry.resolve(message.result);
		}
	});
	child.stderr?.on('data', (chunk) => {
		state.stderr = (state.stderr + String(chunk ?? '')).slice(-2000);
	});
	child.on?.('error', (err) => failAll(new Error(`MCP 进程错误：${err?.message ?? String(err)}`)));
	child.on?.('close', (code) => {
		const tail = flat(state.stderr, 300);
		failAll(new Error(`MCP 进程退出（${code ?? '?'}）${tail ? `：${tail}` : ''}`));
	});
	const write = (message) => {
		if (state.closed) throw new Error('MCP 进程已经退出');
		child.stdin?.write(`${JSON.stringify(message)}\n`);
	};
	return {
		kind: 'stdio',
		request(method, params, timeoutMs) {
			return new Promise((resolve, reject) => {
				let id;
				try {
					id = nextId();
					write({ jsonrpc: '2.0', id, method, params });
				} catch (err) {
					reject(err);
					return;
				}
				const win2 = globalThis.window;
				const timer = (win2?.setTimeout ?? setTimeout)(() => {
					state.pending.delete(id);
					reject(new Error(`${method} 超时`));
				}, timeoutMs);
				state.pending.set(id, { resolve, reject, timer });
			});
		},
		async notify(method, params) {
			try {
				write({ jsonrpc: '2.0', method, params });
			} catch {
				/* 进程已退出 */
			}
		},
		close() {
			try {
				child.stdin?.end?.();
				child.kill?.();
			} catch {
				/* 忽略 */
			}
			failAll(new Error('MCP 连接已关闭'));
		},
	};
}

/* ------------------------------------------------------------------ */
/* 连接与工具                                                          */
/* ------------------------------------------------------------------ */

function closeClient(client) {
	try {
		client.transport?.close?.();
	} catch {
		/* 忽略 */
	}
	if (client) client.closed = true;
}

function closeServer(name) {
	const state = mcpState();
	const client = state.clients.get(name);
	if (client) closeClient(client);
	state.clients.delete(name);
	state.pending.delete(name);
}

function toolDisplayName(serverName, toolName, taken) {
	const clean = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
	const server = clean(serverName).slice(0, 18) || 'server';
	const tool = clean(toolName).slice(0, 32) || 'tool';
	const base = `mcp_${server}_${tool}`.slice(0, 64).replace(/_+$/g, '');
	let name = base || 'mcp_tool';
	let index = 2;
	while (taken.has(name)) {
		const suffix = `_${index}`;
		name = `${base.slice(0, 64 - suffix.length)}${suffix}`;
		index += 1;
	}
	taken.add(name);
	return name;
}

function normalizeTools(serverName, rawTools) {
	const taken = new Set();
	const out = [];
	for (const raw of Array.isArray(rawTools) ? rawTools : []) {
		const name = String(raw?.name ?? '').trim();
		if (!name) continue;
		const schema = raw?.inputSchema && typeof raw.inputSchema === 'object' ? raw.inputSchema : { type: 'object', properties: {} };
		out.push({
			name,
			mcpName: toolDisplayName(serverName, name, taken),
			description: flat(raw?.description ?? '', MAX_DESCRIPTION),
			inputSchema: schema,
		});
	}
	return out.slice(0, MAX_TOOLS);
}

async function listAllTools(transport, timeoutMs) {
	const tools = [];
	let cursor = '';
	for (let page = 0; page < MAX_PAGES; page += 1) {
		const result = await transport.request('tools/list', cursor ? { cursor } : {}, timeoutMs);
		for (const tool of Array.isArray(result?.tools) ? result.tools : []) tools.push(tool);
		cursor = String(result?.nextCursor ?? '').trim();
		if (!cursor) break;
	}
	return tools;
}

async function connectServer(server, options = {}) {
	const transport = server.transport === 'http'
		? createHttpTransport(server, options)
		: createStdioTransport(server, options);
	let initialized = null;
	let lastError = null;
	const timeoutMs = numberIn(server.timeoutMs, 20000, 3000, 120000);
	const connectTimeout = Math.min(timeoutMs, options.connectTimeout ?? CONNECT_TIMEOUT);
	for (const version of PROTOCOL_VERSIONS) {
		try {
			initialized = await transport.request(
				'initialize',
				{
					protocolVersion: version,
					capabilities: {},
					clientInfo: { name: 'space-runtime', version: '1.0.0' },
				},
				connectTimeout,
			);
			break;
		} catch (err) {
			lastError = err;
		}
	}
	if (!initialized) {
		closeClient({ transport });
		throw lastError ?? new Error('MCP 初始化失败');
	}
	await transport.notify('notifications/initialized', {});
	let rawTools = [];
	try {
		rawTools = await listAllTools(transport, connectTimeout);
	} catch (err) {
		closeClient({ transport });
		throw err instanceof Error ? err : new Error(String(err));
	}
	return {
		server,
		transport,
		tools: normalizeTools(server.name, rawTools),
		lastUsed: Date.now(),
		closed: false,
	};
}

async function ensureClient(app, server, options = {}) {
	const state = mcpState();
	const signature = signatureOf(server);
	const existing = state.clients.get(server.name);
	if (existing && !existing.closed && existing.signature === signature) {
		existing.lastUsed = Date.now();
		return existing;
	}
	if (existing) closeServer(server.name);
	const pending = state.pending.get(server.name);
	if (pending && pending.signature === signature) return pending.promise;
	const lastError = state.errors.get(server.name);
	if (lastError && lastError.signature === signature && Date.now() - lastError.at < ERROR_COOLDOWN) {
		throw new Error(lastError.message);
	}
	const promise = (async () => {
		const client = await connectServer(server, options);
		client.signature = signature;
		state.clients.set(server.name, client);
		state.errors.delete(server.name);
		return client;
	})();
	state.pending.set(server.name, { signature, promise });
	try {
		return await promise;
	} catch (err) {
		const message = err?.message ?? String(err);
		state.errors.set(server.name, { at: Date.now(), signature, message });
		throw err;
	} finally {
		if (state.pending.get(server.name)?.promise === promise) state.pending.delete(server.name);
	}
}

/** 把缓存里的工具转成内核工具定义；reason 必填，但不会转发给 MCP 服务器。 */
export function mcpToolDefinition(server, tool) {
	const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} };
	const properties = {
		...(schema.properties && typeof schema.properties === 'object' ? schema.properties : {}),
		reason: { type: 'string', description: '调用意图：为什么调用这个 MCP 工具。必填。' },
	};
	const required = [...new Set([...(Array.isArray(schema.required) ? schema.required : []), 'reason'])];
	const parameters = { ...schema, type: 'object', properties, required };
	return {
		name: tool.mcpName,
		description: `[MCP ${server.name}] ${tool.description || tool.name}`,
		parameters,
		async run(app, args) {
			const input = { ...(args && typeof args === 'object' ? args : {}) };
			delete input.reason;
			return callMcpTool(app, server.name, tool.name, input);
		},
	};
}

function formatToolResult(result) {
	const content = Array.isArray(result?.content) ? result.content : [];
	const parts = [];
	for (const item of content) {
		if (!item || typeof item !== 'object') continue;
		if (item.type === 'text') parts.push(String(item.text ?? ''));
		else if (item.type === 'image') {
			const chars = String(item.data ?? '').length;
			parts.push(`[图片 ${item.mimeType || 'image'} · ${chars} base64 字符]`);
		} else if (item.type === 'resource') {
			parts.push(`[资源 ${item.resource?.uri || item.resource?.name || ''}]`);
		} else {
			parts.push(JSON.stringify(item));
		}
	}
	const text = parts.join('\n').trim();
	if (result?.isError) return { error: text || 'MCP 工具返回错误' };
	return text || '(MCP 工具没有返回内容)';
}

/** 直接调用某个 MCP 工具；server/tool 用原始名称，不是内核里的 mcp_ 前缀名。 */
export async function callMcpTool(app, serverName, toolName, args = {}, options = {}) {
	const config = await loadMcpConfig(app);
	const server = config.servers[serverName];
	if (!server) throw new Error(`没有找到 MCP 服务器「${serverName}」`);
	if (!server.enabled) throw new Error(`MCP 服务器「${serverName}」已停用`);
	if (!toolAllowed(server, toolName)) {
		throw new Error(`MCP 工具「${serverName}/${toolName}」已被工具策略禁用（allowTools / denyTools）`);
	}
	const client = await ensureClient(app, server, options);
	const tool = client.tools.find((item) => item.name === toolName);
	if (!tool) throw new Error(`MCP 服务器「${serverName}」没有工具「${toolName}」`);
	const result = await client.transport.request(
		'tools/call',
		{ name: toolName, arguments: args && typeof args === 'object' ? args : {} },
		Math.min(server.timeoutMs, CALL_TIMEOUT),
	);
	return formatToolResult(result);
}

function unregisterServer(runtime, serverName) {
	const state = mcpState();
	const entries = state.registered.get(serverName);
	if (!entries) return;
	for (const entry of entries.values()) {
		try {
			entry?.dispose?.();
		} catch {
			/* 忽略 */
		}
	}
	state.registered.delete(serverName);
}

/** runtime 上仍然存活的工具名；宿主 scope 卸载会悄悄注销工具，缓存必须对得上。 */
async function liveToolNames(runtime) {
	try {
		if (typeof runtime?.tools === 'function') return new Set(await runtime.tools());
		if (typeof runtime?.getToolNames === 'function') return new Set(runtime.getToolNames());
	} catch {
		/* 查询失败时按缓存处理 */
	}
	return null;
}

function registerServerTools(runtime, server, tools, live) {
	if (!runtime || typeof runtime.registerTool !== 'function') return 0;
	const state = mcpState();
	let entries = state.registered.get(server.name);
	// 插件热重载可能换掉 runtime；旧 disposer 属于旧 runtime，必须重新注册。
	if (entries instanceof Map && entries.runtime !== runtime) {
		for (const entry of entries.values()) {
			try {
				entry?.dispose?.();
			} catch {
				/* 旧 runtime 已释放 */
			}
		}
		entries = null;
	}
	if (!(entries instanceof Map)) {
		entries = new Map();
		entries.runtime = runtime;
		state.registered.set(server.name, entries);
	}
	const names = new Set();
	let count = 0;
	for (const tool of tools) {
		names.add(tool.mcpName);
		const def = mcpToolDefinition(server, tool);
		// 描述或 Schema 变化（服务器升级 / 配置覆盖）时重新注册，不能沿用旧定义。
		const signature = JSON.stringify({ d: def.description, p: def.parameters });
		const existing = entries.get(tool.mcpName);
		if (existing && existing.signature === signature && (!live || live.has(tool.mcpName))) {
			count += 1;
			continue;
		}
		if (existing) {
			try {
				existing.dispose?.();
			} catch {
				/* 忽略 */
			}
			entries.delete(tool.mcpName);
		}
		try {
			const dispose = runtime.registerTool(def);
			entries.set(tool.mcpName, {
				dispose: typeof dispose === 'function' ? dispose : () => {},
				signature,
			});
			count += 1;
		} catch (err) {
			console.warn(`[mcp] 注册工具失败 ${server.name}/${tool.name}`, err);
		}
	}
	for (const [name, entry] of [...entries]) {
		if (names.has(name)) continue;
		try {
			entry?.dispose?.();
		} catch {
			/* 忽略 */
		}
		entries.delete(name);
	}
	return count;
}

/**
 * 每轮开跑前调用：连接已启用服务器并把工具注册成隐藏工具。
 * 单个服务器失败只记录错误，不影响其它工具与对话。
 * @returns {Promise<{ servers: object[], toolCount: number }>}
 */
export async function syncMcpTools(app, runtime, options = {}) {
	if (!app || !runtime) return { servers: [], toolCount: 0 };
	const config = await loadMcpConfig(app);
	const state = mcpState();
	// 长时间没用的连接释放掉，避免 Python 进程一直挂着。
	for (const [name, client] of [...state.clients]) {
		if (Date.now() - (Number(client.lastUsed) || 0) > 10 * 60 * 1000) closeServer(name);
	}
	const active = new Set();
	const servers = [];
	let toolCount = 0;
	const rows = Object.values(config.servers).filter((server) => server.enabled && server.transport);
	const live = await liveToolNames(runtime);
	await Promise.all(rows.map(async (server) => {
		try {
			const client = await ensureClient(app, server, options);
			active.add(server.name);
			const allowed = client.tools.filter((tool) => toolAllowed(server, tool.name));
			const count = registerServerTools(runtime, server, allowed, live);
			toolCount += count;
			servers.push({ name: server.name, status: 'ready', tools: count });
		} catch (err) {
			unregisterServer(runtime, server.name);
			servers.push({ name: server.name, status: 'error', tools: 0, error: err?.message ?? String(err) });
		}
	}));
	for (const name of [...state.registered.keys()]) {
		if (!active.has(name)) unregisterServer(runtime, name);
	}
	return { servers, toolCount };
}

/** 配置摘要：不连接服务器，给灵动岛 / 设置页快速显示。 */
export async function mcpSummary(app) {
	const config = await loadMcpConfig(app);
	const rows = Object.values(config.servers);
	return {
		total: rows.length,
		enabled: rows.filter((server) => server.enabled && server.transport).length,
		stdio: rows.filter((server) => server.enabled && server.transport === 'stdio').length,
		http: rows.filter((server) => server.enabled && server.transport === 'http').length,
	};
}

/** 设置页用：读取服务器状态；connect=false 时只读配置，不拉起进程。 */
export async function listMcpServers(app, options = {}) {
	const config = await loadMcpConfig(app);
	const connect = options.connect !== false;
	// 并行连接：多个 stdio / HTTP 服务器各自有超时，串行会让设置页明显卡顿。
	const rows = await Promise.all(
		Object.values(config.servers).map(async (server) => {
			const row = {
				name: server.name,
				transport: server.transport,
				enabled: server.enabled,
				source: server.source,
				description: server.description,
				url: server.url,
				command: server.command,
				args: [...server.args],
				status: server.enabled ? 'idle' : 'disabled',
				error: '',
				tools: [],
				toolCount: 0,
				filteredCount: 0,
				allowTools: [...server.allowTools],
				denyTools: [...server.denyTools],
			};
			if (server.enabled && server.transport && connect) {
				try {
					const client = await ensureClient(app, server, options);
					const allowed = client.tools.filter((tool) => toolAllowed(server, tool.name));
					row.status = 'ready';
					row.tools = allowed.map((tool) => ({
						name: tool.mcpName,
						original: tool.name,
						description: tool.description,
					}));
					row.toolCount = row.tools.length;
					row.filteredCount = client.tools.length - row.toolCount;
				} catch (err) {
					row.status = 'error';
					row.error = err?.message ?? String(err);
				}
			} else if (server.enabled && !server.transport) {
				row.status = 'error';
				row.error = '配置缺少 url 或 command';
			}
			return row;
		}),
	);
	return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------------ */
/* 配置写入                                                            */
/* ------------------------------------------------------------------ */

export async function upsertMcpServer(app, input = {}) {
	const name = String(input.name ?? '').trim().replace(/\s+/g, '-');
	if (!name) throw new Error('MCP 服务器需要名称');
	const user = await readUserConfig(app);
	const transport = normalizeTransport(input.transport, input);
	if (!transport) throw new Error('MCP 服务器需要 url 或 command');
	const raw = { ...(user.mcpServers[name] && typeof user.mcpServers[name] === 'object' ? user.mcpServers[name] : {}) };
	raw.transport = transport;
	raw.enabled = input.enabled !== false;
	raw.description = String(input.description ?? '').trim();
	if (transport === 'http') {
		raw.url = String(input.url ?? '').trim();
		if (!raw.url) throw new Error('HTTP MCP 服务器需要 url');
		delete raw.command;
		delete raw.args;
		delete raw.env;
		raw.headers = input.headers && typeof input.headers === 'object' ? input.headers : raw.headers;
	} else {
		raw.command = String(input.command ?? '').trim();
		if (!raw.command) throw new Error('stdio MCP 服务器需要 command');
		raw.args = Array.isArray(input.args) ? input.args.map(String) : splitArgs(input.args);
		raw.env = input.env && typeof input.env === 'object' ? input.env : raw.env;
		delete raw.url;
		delete raw.headers;
	}
	if (input.timeoutMs) raw.timeoutMs = numberIn(input.timeoutMs, 20000, 3000, 120000);
	if ('allowTools' in input) {
		const allow = toolNameList(input.allowTools);
		if (allow.length) raw.allowTools = allow;
		else delete raw.allowTools;
	}
	if ('denyTools' in input) {
		const deny = toolNameList(input.denyTools);
		if (deny.length) raw.denyTools = deny;
		else delete raw.denyTools;
	}
	user.mcpServers[name] = raw;
	user.disabled = user.disabled.filter((item) => item !== name);
	await writeUserConfig(app, user);
	closeServer(name);
	return name;
}

export async function setMcpEnabled(app, name, enabled) {
	const key = String(name ?? '').trim();
	if (!key) return;
	const user = await readUserConfig(app);
	const disabled = new Set(user.disabled);
	if (enabled) {
		disabled.delete(key);
		if (user.mcpServers[key]) user.mcpServers[key] = { ...user.mcpServers[key], enabled: true };
	} else {
		disabled.add(key);
		if (user.mcpServers[key]) user.mcpServers[key] = { ...user.mcpServers[key], enabled: false };
	}
	user.disabled = [...disabled];
	await writeUserConfig(app, user);
	closeServer(key);
}

/**
 * 只修改工具级策略，不动传输配置。内置服务器会写出一层用户覆盖；
 * 清空策略且没有其它覆盖时删除该条目，回退到 .mcp.json 原样。
 */
export async function setMcpToolPolicy(app, name, policy = {}) {
	const key = String(name ?? '').trim();
	if (!key) return { allowTools: [], denyTools: [] };
	const user = await readUserConfig(app);
	const raw = { ...(user.mcpServers[key] && typeof user.mcpServers[key] === 'object' ? user.mcpServers[key] : {}) };
	const allowTools = toolNameList(policy.allowTools);
	const denyTools = toolNameList(policy.denyTools);
	if (allowTools.length) raw.allowTools = allowTools;
	else delete raw.allowTools;
	if (denyTools.length) raw.denyTools = denyTools;
	else delete raw.denyTools;
	if (Object.keys(raw).length === 0) delete user.mcpServers[key];
	else user.mcpServers[key] = raw;
	await writeUserConfig(app, user);
	return { allowTools, denyTools };
}

export async function deleteMcpServer(app, name) {
	const key = String(name ?? '').trim();
	if (!key) return;
	const user = await readUserConfig(app);
	delete user.mcpServers[key];
	if (!user.disabled.includes(key)) user.disabled.push(key);
	await writeUserConfig(app, user);
	closeServer(key);
	unregisterServer(null, key);
}

/** 设置页「重新检测」前调用：丢掉缓存与进程，下一次连接重新初始化。 */
export function disconnectMcp(name) {
	if (name) closeServer(String(name));
	else {
		const state = mcpState();
		for (const key of [...state.clients.keys()]) closeServer(key);
		state.errors.clear();
	}
}

/** 插件卸载 / 页面关闭时释放子进程。 */
export function disposeMcp() {
	disconnectMcp();
	const state = mcpState();
	for (const name of [...state.registered.keys()]) unregisterServer(null, name);
	state.disposed = true;
}

/** 测试用：清空所有缓存。 */
export function resetMcpState() {
	disposeMcp();
	globalThis[STATE_KEY] = undefined;
}
