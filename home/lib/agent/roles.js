// 副角色运行器：管理者 / 审查者这类一次性角色的统一调用口。
// quick：单次 JSON 推理（chat()，可走独立认知端点）；agent：只读子 Agent（内核 runtime.run）。

import { chat, parseLooseJson } from '../memory/llm.js';
import { bindRunSignal, getAgentRuntime } from './events.js';

const DEFAULT_TIMEOUT = 120000;
const DEFAULT_MAX_STEPS = 4;
const DEFAULT_TOKEN_BUDGET = 16000;

function roleRuntime(api) {
	const direct = api?.agent;
	if (direct && typeof direct.run === 'function') return direct;
	return getAgentRuntime();
}

/** 独立认知端点（baseUrl + apiKey）只有 quick 能走；子 Agent 固定使用主 Agent 的模型端点。 */
function hasSeparateEndpoint(config) {
	const baseUrl = String(config?.cognition?.baseUrl ?? '').trim();
	const apiKey = String(config?.cognition?.apiKey ?? '').trim();
	return Boolean(baseUrl && apiKey);
}

function baseOptions(options) {
	return {
		system: String(options.system ?? ''),
		text: String(options.text ?? ''),
		model: String(options.model ?? '').trim(),
		timeoutMs: Math.max(500, Number(options.timeoutMs) || DEFAULT_TIMEOUT),
		started: Date.now(),
	};
}

async function runAgentMode(runtime, options, base) {
	const parent = options.signal ?? null;
	if (parent?.aborted) throw new Error('角色运行已取消');
	const tools = Array.isArray(options.tools) ? [...options.tools] : [];
	const controller = new AbortController();
	const onAbort = parent ? () => controller.abort() : null;
	if (onAbort) parent.addEventListener('abort', onAbort, { once: true });
	let timedOut = false;
	const timer = globalThis.setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, base.timeoutMs);
	const signal = controller.signal;
	const tokenBudget = Math.max(0, Number(options.tokenBudget) || DEFAULT_TOKEN_BUDGET);
	const childRun = { subagent: true, signal, tokenBudget, emit() {} };
	const unbind = bindRunSignal(childRun, signal);
	try {
		// 不传 model：子 Agent 走主 Agent 的端点，模型由内核用 settings.agentModel 决定；
		// 认知模型只属于 quick 直连（独立端点），硬塞给主端点会因模型不存在而整轮失败。
		const result = await runtime.run({
			system: base.system,
			text: base.text,
			tools,
			maxSteps: Math.max(1, Math.min(8, Number(options.maxSteps) || DEFAULT_MAX_STEPS)),
			tokenBudget,
			temperature: Number(options.temperature ?? 0),
			signal,
		});
		const content = String(result?.content ?? '');
		// 用满步数仍没给出最终结论时按失败处理，让调用方决定是否回退单次推理。
		if (!content.trim()) throw new Error('角色子 Agent 没有返回结论');
		return {
			content,
			parsed: parseLooseJson(content),
			model: 'agent',
			transport: 'agent',
			mode: 'agent',
			steps: (Array.isArray(result?.toolCalls) ? result.toolCalls.length : 0) + 1,
			tools,
			stopped: String(result?.stopped ?? ''),
			ms: Date.now() - base.started,
			fallback: '',
		};
	} catch (err) {
		if (timedOut) throw new Error('角色调用超时');
		throw err;
	} finally {
		globalThis.clearTimeout(timer);
		try {
			unbind();
		} catch {
			/* 子运行可能已结束 */
		}
		if (parent && onAbort) {
			try {
				parent.removeEventListener('abort', onAbort);
			} catch {
				/* 旧信号可能已失效 */
			}
		}
	}
}

async function runQuickMode(api, options, base) {
	const result = await chat(api, options.config ?? null, {
		system: base.system,
		text: base.text,
		...(base.model ? { model: base.model } : {}),
		baseUrl: options.baseUrl,
		apiKey: options.apiKey,
		maxTokens: options.maxTokens,
		temperature: Number(options.temperature ?? 0),
		timeoutMs: base.timeoutMs,
		json: options.json === true,
	});
	const content = String(result?.content ?? '');
	return {
		content,
		parsed: result?.parsed ?? parseLooseJson(content),
		model: result?.model ?? base.model,
		transport: result?.transport ?? '',
		mode: 'quick',
		steps: 0,
		tools: [],
		stopped: '',
		ms: Date.now() - base.started,
		fallback: '',
	};
}

/**
 * 调用一个副角色。
 * options: { mode, system, text, tools, maxSteps, tokenBudget, model, temperature,
 *            timeoutMs, json, maxTokens, baseUrl, apiKey, config, signal, fallbackOnError }
 * 返回 { content, parsed, model, transport, mode, steps, tools, stopped, ms, fallback, error? }。
 */
export async function runRole(api, options = {}) {
	const base = baseOptions(options);
	const mode = options.mode === 'agent' ? 'agent' : 'quick';
	if (mode === 'agent') {
		const separate = hasSeparateEndpoint(options.config);
		const runtime = separate ? null : roleRuntime(api);
		if (runtime) {
			try {
				return await runAgentMode(runtime, options, base);
			} catch (err) {
				if (options.fallbackOnError === false) throw err;
				const quick = await runQuickMode(api, options, base);
				return { ...quick, fallback: 'agent-error', error: String(err?.message ?? err) };
			}
		}
		const quick = await runQuickMode(api, options, base);
		return { ...quick, fallback: separate ? 'separate-endpoint' : 'no-runtime' };
	}
	return runQuickMode(api, options, base);
}
