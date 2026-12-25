// 语义层小请求：任务规划/收尾走主 Agent 的 quick，聚类走可配置端点。
// 所有调用都返回 { parsed, error, ms, model, transport }，不向上抛错。

import { chat, parseLooseJson } from './llm.js';

function endpointFor(config, scope) {
	if (scope === 'cluster') {
		const cluster = config?.cluster ?? {};
		if (cluster.baseUrl || cluster.apiKey) {
			return { baseUrl: cluster.baseUrl, apiKey: cluster.apiKey };
		}
	}
	return { baseUrl: undefined, apiKey: undefined };
}

function errorText(err) {
	return String(err?.message ?? err).slice(0, 300);
}

/** 直接走 OpenAI 兼容端点的 JSON 请求（聚类用），失败静默返回 null。 */
export async function askJson(api, config, options = {}) {
	const started = Date.now();
	const scope = options.scope ?? 'cluster';
	const endpoint = endpointFor(config, scope);
	const model = String(options.model ?? (scope === 'cluster' ? config?.cluster?.model : '') ?? '').trim();
	try {
		const result = await chat(api, config, {
			system: options.system,
			text: options.text,
			model: model || undefined,
			temperature: 0,
			timeoutMs: Math.max(500, Number(options.timeoutMs) || config?.cluster?.timeoutMs || 2500),
			baseUrl: endpoint.baseUrl,
			apiKey: endpoint.apiKey,
		});
		return {
			parsed: result.parsed,
			content: result.content,
			model: result.model || model,
			transport: result.transport,
			ms: Date.now() - started,
			error: result.parsed ? '' : 'JSON 解析失败',
		};
	} catch (err) {
		return {
			parsed: null,
			content: '',
			model,
			transport: endpoint.baseUrl ? 'direct' : 'agent',
			ms: Date.now() - started,
			error: errorText(err),
		};
	}
}

function withTimeout(promise, ms) {
	return new Promise((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error('请求超时')), Math.max(200, ms));
		Promise.resolve(promise)
			.then((value) => {
				window.clearTimeout(timer);
				resolve(value);
			})
			.catch((err) => {
				window.clearTimeout(timer);
				reject(err);
			});
	});
}

/** 主 Agent 的单次 JSON 推理；任务规划/收尾用，失败返回 null。 */
export async function quickJson(api, options = {}) {
	const started = Date.now();
	const runner = api?.agent?.quick;
	if (typeof runner !== 'function') {
		return { parsed: null, content: '', ms: 0, error: '主 Agent 不可用' };
	}
	try {
		const out = await withTimeout(
			runner(options.system, options.text, {
				json: options.json !== false,
				model: options.model || undefined,
				temperature: 0,
			}),
			Math.max(200, Number(options.timeoutMs) || 5000),
		);
		const parsed =
			out && typeof out === 'object' ? out : parseLooseJson(String(out ?? ''));
		return {
			parsed: parsed && typeof parsed === 'object' ? parsed : null,
			content: typeof out === 'string' ? out : '',
			ms: Date.now() - started,
			error: parsed && typeof parsed === 'object' ? '' : 'JSON 解析失败',
		};
	} catch (err) {
		return { parsed: null, content: '', ms: Date.now() - started, error: errorText(err) };
	}
}
