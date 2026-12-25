// 渐进式工具注入：首轮只挂常驻工具，其余工具的 Schema 只在 load_tools 请求后
// 追加到请求末尾。常驻前缀（system prompt + tools 前半段）因此在整个任务生命周期内不变，
// 保护 KV cache；新工具只影响追加后的尾部。
//
// 隐藏工具的 Schema 不依赖内核暴露 getTools：registerAgent 会包住 runtime.registerTool，
// 记录本插件此后注册的每个工具定义（内置 DEFS + agent-tools 自动发现）。

import { TOOL_HINTS, RESIDENT_TOOL_NAMES } from './tool-registry.js';
import { getAgentRuntime } from './events.js';
import { isRoleTool } from './role-tools.js';

const CATALOG_KEY = Symbol.for('space-runtime.agent.tool-catalog');
const CAPTURED_KEY = Symbol.for('space-runtime.agent.tool-catalog.captured');
const RESIDENT = new Set(RESIDENT_TOOL_NAMES);
// load_tools 自身始终常驻，但不出现在可载入清单里。
const META_TOOLS = new Set(['load_tools']);
const EMPTY_PARAMS = { type: 'object', properties: {}, additionalProperties: false };

function catalog() {
	let map = globalThis[CATALOG_KEY];
	if (!(map instanceof Map)) {
		map = new Map();
		globalThis[CATALOG_KEY] = map;
	}
	return map;
}

function remember(def) {
	if (!def || typeof def !== 'object') return;
	const name = typeof def.name === 'string' ? def.name.trim() : '';
	if (!name) return;
	catalog().set(name, {
		name,
		description: typeof def.description === 'string' ? def.description : '',
		parameters: def.parameters && typeof def.parameters === 'object' ? def.parameters : null,
	});
}

/**
 * 由 registerAgent 在注册内置工具前调用一次。包住 registerTool 后，
 * 内核随后自动发现的 home/lib/agent-tools/*.js 也会被记录。
 * @param {object} runtime 内核 AgentRuntime
 */
export function captureToolCatalog(runtime) {
	if (!runtime || typeof runtime !== 'object') return;
	// 新内核若暴露 getTools，先把现状抄一份（热重载后仍可用）。
	if (typeof runtime.getTools === 'function') {
		try {
			for (const def of runtime.getTools() ?? []) remember(def);
		} catch {
			/* 忽略 */
		}
	}
	if (runtime[CAPTURED_KEY]) return;
	if (typeof runtime.registerTool !== 'function') return;
	const original = runtime.registerTool;
	const wrapper = function registerToolCaptured(def) {
		remember(def);
		return original.call(this, def);
	};
	try {
		runtime.registerTool = wrapper;
		runtime[CAPTURED_KEY] = true;
	} catch {
		// runtime 被冻结时只能依赖 getTools 快照；隐藏工具会退化为清单为空。
	}
}

export function isResidentTool(name) {
	const key = String(name ?? '');
	return RESIDENT.has(key) || META_TOOLS.has(key);
}

/** 运行时仍注册的工具名；目录可能残留已删除文件的旧定义。 */
function liveToolNames() {
	const runtime = getAgentRuntime();
	if (!runtime || typeof runtime.getToolNames !== 'function') return null;
	try {
		return new Set(runtime.getToolNames());
	} catch {
		return null;
	}
}

/**
 * 当前可载入的隐藏工具（按名称排序，附一句话说明）。
 * @param {string[]} [residentNames] 调用方自定义的常驻名单（默认取注册表）
 */
export function hiddenTools(residentNames) {
	const live = liveToolNames();
	const extra = Array.isArray(residentNames) ? new Set(residentNames) : null;
	return [...catalog().values()]
		.filter(
			(def) =>
				!isResidentTool(def.name) &&
				!isRoleTool(def.name) &&
				(!extra || !extra.has(def.name)) &&
				(!live || live.has(def.name)),
		)
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** 与内核 toolSchema 同形；注入时追加在请求 tools 末尾。 */
export function toolSchema(def) {
	return {
		type: 'function',
		function: {
			name: def.name,
			description: def.description || `${def.name} 工具`,
			parameters: def.parameters ?? EMPTY_PARAMS,
		},
	};
}

/** 每轮运行独立的渐进加载状态；loaded 按载入顺序保留到本轮结束。 */
export function createProgressiveState(residentNames = RESIDENT_TOOL_NAMES) {
	return {
		resident: [...residentNames],
		loaded: new Map(),
		pending: [],
	};
}

function catalogText(state) {
	const hidden = hiddenTools(state?.resident);
	if (hidden.length === 0) return '当前没有可载入的隐藏工具；常驻工具已经够用。';
	const lines = hidden.map((def) => {
		const loaded = state?.loaded?.has(def.name) ? '（已载入）' : '';
		const hint = TOOL_HINTS[def.name] || def.description || '工具';
		return `- ${def.name}: ${hint}${loaded}`;
	});
	return [
		'可载入工具：',
		...lines,
		'',
		'调用 load_tools(tool_name="名称", reason="为什么需要它") 后，该工具的 Schema 会追加到下一轮请求。只在下一步确实要调用时再载入；只是浏览能力不需要登记。',
	].join('\n');
}

/**
 * load_tools 的实现：不带名称返回清单，带名称则登记 pending。
 * @returns {string} 给模型看的说明
 */
export function requestToolLoad(run, toolName) {
	const state = run?.progressive;
	if (!state) {
		return '当前运行没有启用渐进式工具加载；只能使用首轮已挂载的工具。';
	}
	const key = String(toolName ?? '').trim();
	if (!key) return catalogText(state);
	if (META_TOOLS.has(key) || isResidentTool(key) || state.resident?.includes(key)) {
		return `${key} 已是常驻工具，直接在工具列表里，不需要载入。`;
	}
	if (isRoleTool(key)) return `${key} 是副角色专用工具，主 Agent 不可调用。`;
	const def = catalog().get(key);
	const live = liveToolNames();
	if (!def || (live && !live.has(key))) {
		const names = hiddenTools(state.resident).map((item) => item.name);
		return `未找到工具「${key}」。${names.length ? `可载入：${names.join('、')}` : '当前没有隐藏工具。'}`;
	}
	if (state.loaded.has(key)) return `${key} 已载入，请直接在下一步调用；不要重复 load_tools。`;
	if (state.pending.includes(key)) {
		return `${key} 已在待注入队列，下一轮请求即可使用；下一步直接调用它，不要重复 load_tools。`;
	}
	state.pending.push(key);
	run.emit?.({ type: 'tool-load', name: key });
	return `已登记「${key}」：下一轮请求会把它的 JSON Schema 追加到工具列表末尾。下一步请直接调用它；如果并不打算用它，不要再登记。`;
}

/**
 * 直调隐藏工具时的兜底：不等 load_tools，也把 Schema 补进下一轮，
 * 避免模型「碰巧猜中工具名」后只能靠猜参数。不阻止本次执行。
 */
export function queueDirectToolLoad(run, toolName) {
	const state = run?.progressive;
	const key = String(toolName ?? '').trim();
	if (!state || !key || isRoleTool(key) || isResidentTool(key) || state.resident?.includes(key)) return false;
	if (state.loaded.has(key) || state.pending.includes(key)) return false;
	if (!catalog().has(key)) return false;
	state.pending.push(key);
	run.emit?.({ type: 'tool-load', name: key, auto: true });
	return true;
}

/**
 * onRequest 注入：消费 pending，把本轮已载入工具的 Schema 追加在 request.tools 末尾。
 * 反思回合与子 Agent 不注入（它们有自己的工具白名单）。
 * @returns {{ tools: object[] } | null}
 */
export function injectLoadedTools(run, request) {
	const state = run?.progressive;
	if (!state || !Array.isArray(request?.tools)) return null;
	if (run.lifecycle?.reflecting) return null;
	for (const name of state.pending.splice(0)) {
		const def = catalog().get(name);
		if (!def || state.loaded.has(name)) continue;
		state.loaded.set(name, def);
		run.emit?.({ type: 'tool-loaded', name });
	}
	// 热重载可能在任务中途替换 Schema；注入时以目录里的最新定义为准。
	for (const [name, cached] of state.loaded) {
		const latest = catalog().get(name);
		if (latest && latest !== cached) state.loaded.set(name, latest);
	}
	if (state.loaded.size === 0) return null;
	const present = new Set(
		request.tools.map((item) => item?.function?.name).filter((name) => typeof name === 'string'),
	);
	const live = liveToolNames();
	const tools = [...request.tools];
	for (const [name, def] of state.loaded) {
		if (present.has(name)) continue;
		if (live && !live.has(name)) continue;
		tools.push(toolSchema(def));
	}
	if (tools.length === request.tools.length) return null;
	return { tools };
}
