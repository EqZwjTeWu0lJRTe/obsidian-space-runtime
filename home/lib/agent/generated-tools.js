// Agent 自举工具：校验、包装、安装、健康计数与自动回滚。
// 生成的工具写在 home/lib/agent-tools/<name>.js，下一次 prepareAgentRuntime 会自动发现；
// 当前运行则直接 registerTool 更新 toolRegistry，不重启插件。
// 连续 3 次执行失败会被隔离：注销运行时工具、删除文件，并恢复安装前的备份。

import { getAgentRuntime } from './events.js';
import { queueDirectToolLoad } from './progressive-tools.js';
import { recordArchitectureRollback } from './evolve/architecture.js';
import { homeDir } from '../memory/paths.js';
import { appendText, ensureFolder, writeText } from './vault-io.js';

const REGISTRY_FILE = 'agent-tools.json';
const BACKUP_DIR = 'agent-tool-backups';
const MAX_CODE = 12000;
const MAX_CRASHES = 3;
const TOOL_TIMEOUT_MS = 15000;
const disposers = new Map();
// 生成工具的函数体运行在 async 上下文：顶层 await 合法，api.readText 等 Promise 可以直接 await。
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

const TOOL_NAME = /^[a-z][a-z0-9_]{2,47}$/;
const FORBIDDEN = [
	/\brequire\s*\(/,
	/\bimport\s*\(/,
	/\bimport\s+['"]/,
	/\bfrom\s+['"]/,
	/\beval\s*\(/,
	/\bFunction\s*\(/,
	/\bnew\s+Function\b/,
	/\bWebAssembly\b/,
	/\bchild_process\b/,
	/\bapp\.plugins\b/,
	/\bglobalThis\b/,
	/\bwindow\b/,
	/\bdocument\b/,
];

function registryPath(app) {
	return `${homeDir(app)}/system/data/${REGISTRY_FILE}`;
}

function backupDir(app) {
	return `${homeDir(app)}/system/data/${BACKUP_DIR}`;
}

export function generatedToolPath(app, name) {
	return `${homeDir(app)}/lib/agent-tools/${name}.js`;
}

function emptyRegistry() {
	return { version: 1, tools: {} };
}

async function readRegistry(app) {
	const adapter = app?.vault?.adapter;
	if (!adapter) return emptyRegistry();
	try {
		if (!(await adapter.exists(registryPath(app)))) return emptyRegistry();
		const parsed = JSON.parse(await adapter.read(registryPath(app)));
		if (!parsed || typeof parsed !== 'object' || typeof parsed.tools !== 'object') return emptyRegistry();
		return { version: Math.max(1, Number(parsed.version) || 1), tools: { ...parsed.tools } };
	} catch {
		return emptyRegistry();
	}
}

async function writeRegistry(app, value) {
	await writeText(app, registryPath(app), `${JSON.stringify(value, null, '\t')}\n`);
}

/**
 * 工具文件写在 home/lib/ 下，插件的文件监听会 invalidateAll + requestRender，
 * 重挂 widget 会中止正在跑的 Agent（安装 / 自动回滚都发生在运行中）。
 * 把这些写入登记为「插件自己写的」，让监听跳过重挂；模块缓存仍手动失效，
 * 保证覆盖旧工具后下一次导入拿到新代码。
 */
function markToolFileWrite(app, path) {
	const key = String(path ?? '').trim();
	if (!key) return;
	try {
		const plugin = app?.plugins?.plugins?.['space-runtime'];
		const writes = plugin?.recentWrites;
		if (writes && typeof writes.set === 'function') writes.set(key, Date.now());
		plugin?.loader?.invalidateAll?.();
	} catch {
		/* 插件接口不可用时退回默认重挂行为 */
	}
}

// 工具结果的健康计数在一次运行里很频繁；清单只在安装或首次判断时读一次。
let knownGenerated = null;

/** 判断某个工具是否由 create_agent_tool 生成（失败计数只对它们生效）。 */
export async function isGeneratedToolName(app, name) {
	const key = String(name ?? '').trim();
	if (!key) return false;
	if (!knownGenerated) {
		const registry = await readRegistry(app);
		knownGenerated = new Set(Object.keys(registry.tools ?? {}));
	}
	return knownGenerated.has(key);
}

let healthChain = Promise.resolve();
function serial(fn) {
	const next = healthChain.catch(() => undefined).then(fn);
	healthChain = next;
	return next;
}

/**
 * 名称必须是稳定标识符，且不能与内置 / 已有工具冲突。
 * allowExisting: 修正已有生成工具时跳过「运行时已注册」的拒绝；调用方仍需确认它确实是生成工具。
 */
export function validateToolName(name, options = {}) {
	const value = String(name ?? '').trim();
	if (!TOOL_NAME.test(value)) {
		throw new Error('tool_name 只能是 3–48 位小写字母、数字、下划线，并以字母开头');
	}
	if (['task_start', 'task_end', 'load_tools'].includes(value)) {
		throw new Error(`tool_name 不能使用内部工具名：${value}`);
	}
	const runtime = getAgentRuntime();
	if (options?.allowExisting !== true && runtime?.getToolNames) {
		const live = new Set(runtime.getToolNames());
		if (live.has(value)) throw new Error(`工具名已存在：${value}；请换一个名字，或只修正已有生成工具`);
	}
	return value;
}

/** 静态拦截：生成工具只能做纯 JS，不得触碰 Node、插件内部与全局对象。 */
export function sanitizeToolCode(code) {
	const text = String(code ?? '');
	if (!text.trim()) throw new Error('js_code 不能为空');
	if (text.length > MAX_CODE) throw new Error(`js_code 超过 ${MAX_CODE} 字符`);
	if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) throw new Error('js_code 包含控制字符');
	for (const pattern of FORBIDDEN) {
		const match = pattern.exec(text);
		if (match) throw new Error(`js_code 含被禁止的写法：${match[0]}`);
	}
	return text;
}

/** 括号 / 引号平衡扫描：V8 的 Function 构造器不报销号，用它给一个大致位置。 */
function imbalanceHint(text) {
	const lines = String(text ?? '').split('\n');
	const stack = [];
	let quote = '';
	let escaped = false;
	let inBlock = false;
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		for (let j = 0; j < line.length; j += 1) {
			const ch = line[j];
			const next = line[j + 1];
			if (inBlock) {
				if (ch === '*' && next === '/') {
					inBlock = false;
					j += 1;
				}
				continue;
			}
			if (quote) {
				if (escaped) {
					escaped = false;
					continue;
				}
				if (ch === '\\') {
					escaped = true;
					continue;
				}
				if (ch === quote) quote = '';
				continue;
			}
			if (ch === '/' && next === '/') break;
			if (ch === '/' && next === '*') {
				inBlock = true;
				j += 1;
				continue;
			}
			if (ch === '"' || ch === "'" || ch === '`') {
				quote = ch;
				continue;
			}
			if (ch === '(' || ch === '[' || ch === '{') {
				stack.push({ ch, line: i + 1 });
				continue;
			}
			if (ch === ')' || ch === ']' || ch === '}') {
				const open = stack.pop();
				const pairs = { ')': '(', ']': '[', '}': '{' };
				if (!open || open.ch !== pairs[ch]) {
					return { line: i + 1, reason: `第 ${i + 1} 行出现多余的 ${ch}` };
				}
			}
		}
	}
	if (quote) return { line: lines.length, reason: '字符串引号可能没有闭合' };
	if (inBlock) return { line: lines.length, reason: '块注释没有闭合' };
	if (stack.length > 0) {
		const open = stack[stack.length - 1];
		return { line: open.line, reason: `第 ${open.line} 行的 ${open.ch} 没有闭合` };
	}
	return null;
}

/** 从 V8 的 “Unexpected token ';'” 里找最可疑的一行。 */
function tokenHint(text, message) {
	const match = /Unexpected token '(.+?)'/.exec(String(message ?? ''));
	if (!match) return null;
	const token = match[1];
	const lines = String(text ?? '').split('\n');
	const suspect = /[=(,]\s*$/.test(token) ? null : new RegExp(`[=(,:\\[]\\s*${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		if (suspect && suspect.test(lines[i])) return i + 1;
	}
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		if (lines[i].includes(token)) return i + 1;
	}
	return null;
}

/** 行号附近的 5 行摘录，行号用 `>` 标出可疑行。 */
function numberedExcerpt(text, line) {
	const lines = String(text ?? '').split('\n');
	const from = Math.max(1, line - 2);
	const to = Math.min(lines.length, line + 2);
	return lines
		.slice(from - 1, to)
		.map((value, index) => {
			const number = from + index;
			const clipped = value.length > 160 ? `${value.slice(0, 160)}…` : value;
			return `${number === line ? '>' : ' '} ${number}| ${clipped}`;
		})
		.join('\n');
}

/** 语法自测：只编译不执行，避免写坏文件。函数体是 async，顶层 await 合法。 */
export function compileToolCode(code) {
	const text = sanitizeToolCode(code);
	try {
		new AsyncFunction('api', 'args', text);
	} catch (err) {
		const message = err?.message ?? String(err);
		const hint = imbalanceHint(text);
		const line = hint?.line ?? tokenHint(text, message) ?? null;
		const where = line
			? `第 ${line} 行${hint?.reason ? `（${hint.reason}）` : ''}`
			: 'V8 未给出行号，请检查括号、引号与逗号';
		const excerpt = line ? `\n${numberedExcerpt(text, line)}` : '';
		throw new Error(`js_code 语法检查未通过：${message}；${where}${excerpt}`);
	}
	return text;
}

export function normalizeToolSchema(schema) {
	if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
		throw new Error('parameters_schema 必须是 JSON Schema 对象');
	}
	const value = JSON.parse(JSON.stringify(schema));
	if (!value.type) value.type = 'object';
	if (value.type !== 'object') throw new Error('parameters_schema.type 必须是 object');
	if (!value.properties || typeof value.properties !== 'object') value.properties = {};
	const required = Array.isArray(value.required) ? value.required.map(String) : [];
	// 所有工具都必须带 reason，生成工具也不例外；模型忘了写时由 schema 提醒。
	if (!value.properties.reason) {
		value.properties.reason = { type: 'string', description: '调用意图：为什么使用这个工具。必填。' };
	}
	if (!required.includes('reason')) required.push('reason');
	value.required = required;
	return value;
}

function jsonLiteral(value) {
	return JSON.stringify(value);
}

function moduleSource({ name, description, parameters, code, createdAt }) {
	return `// 由 create_agent_tool 于 ${createdAt} 生成；连续失败会被自动回滚。
// 只使用注入的 api（app / vault / adapter / requestUrl 等），不要访问插件内部。
const TOOL = {
	name: ${jsonLiteral(name)},
	description: ${jsonLiteral(description)},
	parameters: ${jsonLiteral(parameters)},
	createdAt: ${jsonLiteral(createdAt)},
};
const CODE = ${jsonLiteral(code)};
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function failPath(input) {
	const path = String(input ?? '').replace(/\\\\/g, '/').replace(/^\\/+/, '').trim();
	if (!path || path.split('/').includes('..')) throw new Error('路径不安全：' + path);
	if (/^(\\.obsidian|\\.trash)(\\/|$)/.test(path)) throw new Error('受保护目录：' + path);
	return path;
}

function buildApi(app) {
	const vault = app?.vault ?? null;
	const adapter = vault?.adapter ?? null;
	const need = () => {
		if (!adapter) throw new Error('当前宿主没有 vault.adapter');
		return adapter;
	};
	const readText = (path) => {
		const target = failPath(path);
		const task = need().read(target).catch((err) => {
			const msg = String(err?.message || err);
			if (/ENOENT|no such file/i.test(msg)) throw new Error('文件不存在：' + target);
			throw new Error('读取失败：' + target + '：' + msg.slice(0, 160));
		});
		try {
			Object.defineProperty(task, Symbol.toPrimitive, {
				value: () => {
					throw new Error('api.readText 是异步的，请写成 await api.readText(path)');
				},
			});
		} catch (err) {}
		return task;
	};
	return {
		app,
		vault,
		adapter,
		readText,
		writeText: async (path, text) => {
			const target = failPath(path);
			const folder = target.slice(0, target.lastIndexOf('/'));
			if (folder) await need().mkdir(folder).catch(() => {});
			await need().write(target, String(text ?? ''));
			return { path: target, chars: String(text ?? '').length };
		},
		appendText: (path, text) => need().append(failPath(path), String(text ?? '')),
		exists: (path) => need().exists(failPath(path)),
		list: (dir) => need().list(failPath(dir)),
		remove: (path) => need().remove(failPath(path)),
		requestUrl: globalThis.requestUrl,
		normalizePath: globalThis.normalizePath,
		moment: globalThis.moment,
		now: () => new Date().toISOString(),
		log: (...args) => console.log('[agent-tool]', TOOL.name, ...args),
	};
}

let compiled = null;
function compile() {
	if (!compiled) compiled = new AsyncFunction('api', 'args', CODE);
	return compiled;
}

async function execute(app, args) {
	let timer = null;
	const run = Promise.resolve().then(() => compile()(buildApi(app), args ?? {}));
	const timeout = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error('执行超时（${Math.round(TOOL_TIMEOUT_MS / 1000)} 秒）')), ${TOOL_TIMEOUT_MS});
	});
	try {
		return await Promise.race([run, timeout]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export default {
	name: TOOL.name,
	description: TOOL.description,
	group: 'generated',
	parameters: TOOL.parameters,
	async run(app, args) {
		try {
			return await execute(app, args);
		} catch (err) {
			return { error: TOOL.name + ' 执行失败：' + (err?.message ?? String(err)) };
		}
	},
};
`;
}

function safeGeneratedPath(input) {
	const path = String(input ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
	if (!path || path.split('/').includes('..')) throw new Error(`路径不安全：${path}`);
	if (/^(\.obsidian|\.trash)(\/|$)/.test(path)) throw new Error(`受保护目录：${path}`);
	return path;
}

function runtimeDefinition({ name, description, parameters, code }) {
	let compiled = null;
	return {
		name,
		description,
		group: 'generated',
		parameters,
		async run(app, args) {
			try {
				if (!compiled) compiled = new AsyncFunction('api', 'args', code);
				let timer = null;
				const buildApi = (host) => {
					const readText = (path) => {
						const target = safeGeneratedPath(path);
						const task = host.vault.adapter.read(target).catch((err) => {
							const message = String(err?.message || err);
							if (/ENOENT|no such file/i.test(message)) throw new Error(`文件不存在：${target}`);
							throw new Error(`读取失败：${target}：${message.slice(0, 160)}`);
						});
						try {
							Object.defineProperty(task, Symbol.toPrimitive, {
								value: () => {
									throw new Error('api.readText 是异步的，请写成 await api.readText(path)');
								},
							});
						} catch {
							/* 某些 Promise 实现不可扩展时退回普通 Promise */
						}
						return task;
					};
					return {
					app: host,
					vault: host?.vault ?? null,
					adapter: host?.vault?.adapter ?? null,
					readText,
					writeText: async (path, text) => {
						const adapter = host?.vault?.adapter;
						if (!adapter) throw new Error('当前宿主没有 vault.adapter');
						const target = safeGeneratedPath(path);
						const folder = target.slice(0, target.lastIndexOf('/'));
						if (folder) await ensureFolder(host, folder);
						await adapter.write(target, String(text ?? ''));
						return { path: target, chars: String(text ?? '').length };
					},
					appendText: (path, text) => appendText(host, safeGeneratedPath(path), String(text ?? '')),
					exists: (path) => host.vault.adapter.exists(safeGeneratedPath(path)),
					list: (dir) => host.vault.adapter.list(safeGeneratedPath(dir)),
					remove: (path) => host.vault.adapter.remove(safeGeneratedPath(path)),
					requestUrl: globalThis.requestUrl,
					normalizePath: globalThis.normalizePath,
					moment: globalThis.moment,
					now: () => new Date().toISOString(),
					log: (...values) => console.log('[agent-tool]', name, ...values),
					};
				};
				const task = Promise.resolve().then(() => compiled(buildApi(app), args ?? {}));
				const timeout = new Promise((_, reject) => {
					timer = setTimeout(() => reject(new Error(`执行超时（${Math.round(TOOL_TIMEOUT_MS / 1000)} 秒）`)), TOOL_TIMEOUT_MS);
				});
				try {
					return await Promise.race([task, timeout]);
				} finally {
					if (timer) clearTimeout(timer);
				}
			} catch (err) {
				return { error: `${name} 执行失败：${err?.message ?? String(err)}` };
			}
		},
	};
}

/**
 * 安装或覆盖一个生成工具：备份 → 写文件 → 注册运行时 → 记录清单。
 * @returns {{ file: string, backup: string, registered: boolean }}
 */
export async function installGeneratedTool(app, {
	name,
	description,
	parameters,
	code,
	overwrite = false,
	repairId = '',
	run = null,
} = {}) {
	const registry = await readRegistry(app);
	const known = registry.tools?.[name];
	const file = generatedToolPath(app, name);
	const adapter = app?.vault?.adapter;
	if (!adapter) throw new Error('缺少 vault.adapter');
	const exists = await adapter.exists(file).catch(() => false);

	if (exists && !known) throw new Error(`home/lib/agent-tools/${name}.js 已存在，且不是 create_agent_tool 生成的；拒绝覆盖`);
	if (exists && known && overwrite !== true) throw new Error(`工具 ${name} 已存在；需要修正时把 overwrite 设为 true`);

	let backup = '';
	if (exists) {
		const stamp = new Date().toISOString().replace(/[:.]/g, '-');
		backup = `${backupDir(app)}/${name}-${stamp}.js`;
		await ensureFolder(app, backupDir(app));
		await writeText(app, backup, await adapter.read(file));
	}

	const createdAt = new Date().toISOString();
	const source = moduleSource({ name, description, parameters, code, createdAt });
	markToolFileWrite(app, file);
	await writeText(app, file, source);

	// 当前运行立即生效；下一次 prepareAgentRuntime 会从文件重新发现。
	const runtime = getAgentRuntime();
	let registered = false;
	if (runtime && typeof runtime.registerTool === 'function') {
		const previous = disposers.get(name);
		if (previous) {
			try {
				previous();
			} catch {
				/* 旧注册可能已随 runtime 失效 */
			}
		}
		const dispose = runtime.registerTool(runtimeDefinition({ name, description, parameters, code }));
		if (typeof dispose === 'function') disposers.set(name, dispose);
		registered = true;
	}
	if (run) {
		try {
			queueDirectToolLoad(run, name);
		} catch {
			/* 渐进式注入不可用时仍可直接调用 */
		}
	}

	registry.tools[name] = {
		file,
		description,
		parameters,
		createdAt,
		updatedAt: createdAt,
		status: 'active',
		crashes: 0,
		lastError: '',
		backup,
		...(repairId || known?.repairId ? { repairId: repairId || known.repairId } : {}),
	};
	await writeRegistry(app, registry);
	if (!knownGenerated) knownGenerated = new Set();
	knownGenerated.add(name);
	return { file, backup, registered };
}

/**
 * 删除一个生成工具：注销运行时、删文件、从清单移除；内置 / 手写工具一律拒绝。
 * 备份目录保留，方便需要时人工恢复。
 */
export async function removeGeneratedTool(app, { name, run = null } = {}) {
	const toolName = String(name ?? '').trim();
	if (!toolName) throw new Error('删除生成工具需要 name');
	const registry = await readRegistry(app);
	const item = registry.tools?.[toolName];
	if (!item) throw new Error(`不是生成工具，拒绝删除：${toolName}`);
	const adapter = app?.vault?.adapter;
	if (!adapter) throw new Error('缺少 vault.adapter');

	const dispose = disposers.get(toolName);
	disposers.delete(toolName);
	if (dispose) {
		try {
			dispose();
		} catch {
			/* 旧注册可能已随 runtime 失效 */
		}
	} else {
		// 当前 runtime 里没有我们的注销凭证时覆盖成墓碑，避免本轮继续调用已删除的工具。
		const runtime = getAgentRuntime();
		if (runtime?.registerTool) {
			try {
				runtime.registerTool({
					name: toolName,
					description: `${toolName} 已被删除`,
					group: 'generated',
					parameters: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
					run() {
						return { error: `工具 ${toolName} 已被删除；请改用其他工具或重新创建。` };
					},
				});
			} catch {
				/* 注册失败时文件与清单仍会删除，重启后不会回来 */
			}
		}
	}

	const file = item.file || generatedToolPath(app, toolName);
	try {
		markToolFileWrite(app, file);
		if (await adapter.exists(file)) await adapter.remove(file);
	} catch (err) {
		console.warn('[agent-tools] 删除生成工具文件失败', toolName, err);
	}
	delete registry.tools[toolName];
	await writeRegistry(app, registry);
	if (knownGenerated) knownGenerated.delete(toolName);
	run?.emit?.({ type: 'tool-removed', name: toolName, file });
	return { name: toolName, file, removed: true };
}

export async function listGeneratedTools(app) {
	const registry = await readRegistry(app);
	return Object.entries(registry.tools ?? {}).map(([name, value]) => ({ name, ...value }));
}

/** 注销运行时注册（工具手术回滚用）；没有注册凭证时返回 false。 */
export function unregisterGeneratedTool(name) {
	const key = String(name ?? '').trim();
	if (!key) return false;
	const dispose = disposers.get(key);
	disposers.delete(key);
	if (typeof dispose === 'function') {
		try {
			dispose();
		} catch {
			/* 旧注册可能已随 runtime 失效 */
		}
		return true;
	}
	return false;
}

/** 清单 / 文件可能已被手术回滚改写；清掉缓存，下一次判断重新读磁盘。 */
export function resetGeneratedToolCache() {
	knownGenerated = null;
}

/**
 * 连续失败计数；第 3 次失败时隔离工具并恢复备份。
 * @param {object} run 当前运行（用于事件与日志）
 */
export async function noteGeneratedToolOutcome(app, name, { failed = false, error = '', run = null } = {}) {
	const toolName = String(name ?? '').trim();
	if (!toolName) return null;
	return serial(async () => {
		const registry = await readRegistry(app);
		const item = registry.tools?.[toolName];
		if (!item || item.status !== 'active') return null;
		if (failed) {
			item.crashes = Math.max(0, Number(item.crashes) || 0) + 1;
			item.lastError = String(error ?? '').slice(0, 240);
		} else {
			item.crashes = 0;
			item.lastError = '';
		}
		item.lastAt = new Date().toISOString();
		if (item.crashes >= MAX_CRASHES) {
			await quarantine(app, toolName, registry, item, run);
			return { quarantined: true, crashes: MAX_CRASHES };
		}
		await writeRegistry(app, registry);
		return { crashes: item.crashes };
	});
}

async function quarantine(app, name, registry, item, run) {
	const adapter = app?.vault?.adapter;
	item.status = 'rolled-back';
	item.quarantinedAt = new Date().toISOString();
	item.crashes = 0;
	const file = item.file || generatedToolPath(app, name);

	// 先撤掉运行时实现；没有注册凭证时用墓碑覆盖旧函数，避免本轮继续触发崩溃。
	const dispose = disposers.get(name);
	disposers.delete(name);
	if (dispose) {
		try {
			dispose();
		} catch {
			/* 忽略 */
		}
	} else {
		const runtime = getAgentRuntime();
		if (runtime?.registerTool) {
			try {
				runtime.registerTool({
					name,
					description: `${name} 因连续失败已被自动移除`,
					group: 'generated',
					parameters: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
					run() {
						return { error: `工具 ${name} 连续失败 ${MAX_CRASHES} 次，已被自动移除；请重新创建或换一种做法。` };
					},
				});
			} catch {
				/* 注册失败时至少文件已被删除，重启后不会再出现 */
			}
		}
	}

	const backup = String(item.backup ?? '');
	let restored = false;
	try {
		markToolFileWrite(app, file);
		if (backup && (await adapter.exists(backup))) {
			await writeText(app, file, await adapter.read(backup));
			restored = true;
		} else if (await adapter.exists(file)) {
			await adapter.remove(file);
		}
	} catch (err) {
		console.warn('[agent-tools] 回滚文件失败', name, err);
	}
	item.restoredFrom = restored ? backup : '';
	await writeRegistry(app, registry);
	await recordArchitectureRollback(app, {
		toolName: name,
		error: item.lastError || '',
		repairId: item.repairId || '',
	}).catch(() => undefined);
	run?.emit?.({
		type: 'tool-quarantined',
		name,
		restored,
		crashes: MAX_CRASHES,
		error: item.lastError || '',
	});
	console.warn(`[agent-tools] ${name} 连续失败 ${MAX_CRASHES} 次，已${restored ? '恢复备份' : '删除文件'}`);
}

export { MAX_CRASHES, TOOL_TIMEOUT_MS };
