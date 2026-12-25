// 记忆引擎的轻量模型调用。
// 优先走配置里的 OpenAI 兼容端点（SiliconFlow 等，fetch 已验证可从 Obsidian 直达）；
// 没配 baseUrl/apiKey 时退回内核的 api.agent.quick，复用主 Agent 的密钥与端点。

function chatUrl(raw) {
	const base = String(raw ?? '').trim().replace(/\/+$/, '');
	if (!base) return '';
	if (/\/chat\/completions$/i.test(base)) return base;
	return `${base}/chat/completions`;
}

export function parseLooseJson(text) {
	const raw = String(text ?? '').trim();
	if (!raw) return null;
	const cleaned = raw
		.replace(/^```(?:json|JSON)?\s*/i, '')
		.replace(/\s*```$/i, '')
		.trim();
	try {
		return JSON.parse(cleaned);
	} catch {
		const start = cleaned.indexOf('{');
		const end = cleaned.lastIndexOf('}');
		if (start < 0 || end <= start) return null;
		try {
			return JSON.parse(cleaned.slice(start, end + 1));
		} catch {
			return null;
		}
	}
}

async function fetchChat(options) {
	const controller = new AbortController();
	const timer = window.setTimeout(() => controller.abort(), options.timeoutMs);
	try {
		const body = {
			model: options.model,
			temperature: options.temperature,
			messages: [
				{ role: 'system', content: options.system },
				{ role: 'user', content: options.text },
			],
		};
		if (options.json === true) body.response_format = { type: 'json_object' };
		const maxTokens = Number(options.maxTokens);
		if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.floor(maxTokens);
		const res = await fetch(chatUrl(options.baseUrl), {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${options.apiKey}`,
			},
			body: JSON.stringify(body),
			signal: controller.signal,
		});
		if (!res.ok) {
			const detail = await res.text().catch(() => '');
			throw new Error(`HTTP ${res.status} ${detail.slice(0, 200)}`);
		}
		const data = await res.json();
		const content = data?.choices?.[0]?.message?.content;
		return typeof content === 'string' ? content : '';
	} finally {
		window.clearTimeout(timer);
	}
}

function isRetryable(err) {
	if (!err || err.name === 'AbortError') return false;
	const message = String(err.message ?? err);
	if (/^HTTP 429\b/.test(message) || /^HTTP 5\d\d\b/.test(message)) return true;
	return /failed to fetch|fetch failed|network|load failed/i.test(message);
}

async function wait(ms) {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** 网络抖动或 429/5xx 重试一次；超时不重试，避免把 120 秒等成 240 秒。 */
async function fetchChatWithRetry(options) {
	let last = null;
	for (let attempt = 1; attempt <= 2; attempt += 1) {
		try {
			return await fetchChat(options);
		} catch (err) {
			last = err;
			if (attempt >= 2 || !isRetryable(err)) throw err;
			await wait(600 * attempt);
		}
	}
	throw last;
}

/**
 * 单次推理。返回 { content, parsed, model, transport }。
 * transport: 'direct' | 'agent'。
 */
export async function chat(api, config, options) {
	// 认知端点常常只配了模型名、baseUrl/apiKey 留空；空字符串不能用 ?? 回退，
	// 否则会跳过直连、直接落到 api.agent.quick，在后台评测时表现为「主 Agent 不可用」。
	const baseUrl = String(options.baseUrl || config?.gatekeeper?.baseUrl || '').trim();
	const apiKey = String(options.apiKey || config?.gatekeeper?.apiKey || '').trim();
	const timeoutMs = Math.max(500, Number(options.timeoutMs) || 3000);
	if (baseUrl && apiKey) {
		const content = await fetchChatWithRetry({
			baseUrl,
			apiKey,
			model: options.model || config.gatekeeper.model,
			system: options.system,
			text: options.text,
			temperature: options.temperature ?? 0,
			json: options.json === true,
			maxTokens: options.maxTokens,
			timeoutMs,
		});
		return {
			content,
			parsed: parseLooseJson(content),
			model: options.model || config.gatekeeper.model,
			transport: 'direct',
		};
	}

	const app = api?.app;
	const runtime = api?.agent;
	if (!runtime?.quick) throw new Error('主 Agent 不可用');
	const result = await withTimeout(
		runtime.quick(options.system, options.text, {
			json: options.json === true,
			temperature: options.temperature ?? 0,
		}),
		timeoutMs,
	);
	if (result && typeof result === 'object') {
		return { content: JSON.stringify(result), parsed: result, model: 'agent', transport: 'agent' };
	}
	return { content: String(result ?? ''), parsed: parseLooseJson(result), model: 'agent', transport: 'agent' };
}

function withTimeout(promise, ms) {
	return new Promise((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error('请求超时')), ms);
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
