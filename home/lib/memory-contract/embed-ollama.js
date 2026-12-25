// 本地 Ollama 嵌入客户端（Node hook 使用，不依赖 Obsidian 的 window）。
// 只负责一次批量 /api/embed 调用；缓存与降级由调用方处理。

/**
 * @param {{ endpoint?: string, model?: string, timeoutMs?: number, fetchImpl?: Function, keepAlive?: string }} options
 * @returns {(texts: string[]) => Promise<number[][]>}
 */
export function createOllamaEmbedder(options = {}) {
	const endpoint = String(options.endpoint ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
	const model = String(options.model ?? 'bge-m3:latest');
	const timeoutMs = Math.max(200, Number(options.timeoutMs) || 1500);
	const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;
	const keepAlive = String(options.keepAlive ?? '30m');

	if (typeof fetchImpl !== 'function') {
		throw new Error('当前环境没有 fetch，无法调用 Ollama');
	}

	return async function embed(texts) {
		const input = (Array.isArray(texts) ? texts : []).map((text) => String(text ?? ''));
		if (!input.length) return [];
		const response = await fetchImpl(`${endpoint}/api/embed`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ model, input, keep_alive: keepAlive }),
			signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
		});
		if (!response?.ok) throw new Error(`Ollama embed 失败：HTTP ${response?.status ?? 'unknown'}`);
		const data = await response.json();
		const vectors = Array.isArray(data?.embeddings) ? data.embeddings : [];
		if (vectors.length !== input.length) throw new Error('Ollama embed 返回数量不匹配');
		return vectors.map((vector) => (Array.isArray(vector) ? vector.map(Number) : []));
	};
}
