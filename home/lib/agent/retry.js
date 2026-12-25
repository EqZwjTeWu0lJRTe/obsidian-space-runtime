// 模型调用的超时与重试原语。
// 超时用「没有新进展」判定，而不是一刀切的总时长：工具还在跑、模型还在流式输出时不算卡住。

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_TEXT =
	/econnreset|econnrefused|etimedout|enotfound|eai_again|epipe|socket hang up|fetch failed|network error|networkerror|timed? ?out|rate limit|too many requests|overloaded|temporarily unavailable|service unavailable|bad gateway|gateway timeout/;

/** 只重试「请求还没产生副作用」的瞬时错误；鉴权/参数错误不重试。 */
export function isRetryableError(err) {
	if (!err) return false;
	const status = Number(err.status ?? err.statusCode);
	if (RETRYABLE_STATUS.has(status)) return true;
	const text = `${err.code ?? ''} ${err.name ?? ''} ${err.message ?? err}`.toLowerCase();
	if (RETRYABLE_TEXT.test(text)) return true;
	return /\b(429|500|502|503|504)\b/.test(text);
}

/**
 * 给一轮模型调用加超时。`lastActivity()` 返回最后一次有新进展的时间；
 * 超过 idleTimeoutMs 没有进展，或总时长超过 totalTimeoutMs，就 abort。
 */
export function createRunGuard({
	parentSignal,
	idleTimeoutMs = 180000,
	totalTimeoutMs = 900000,
	lastActivity = () => Date.now(),
} = {}) {
	const controller = new AbortController();
	let reason = '';
	const stop = (why) => {
		if (reason) return;
		reason = why;
		try {
			controller.abort();
		} catch {
			/* 旧环境不支持 abort reason */
		}
	};
	const onParentAbort = () => stop('user');
	if (parentSignal) {
		if (parentSignal.aborted) stop('user');
		else parentSignal.addEventListener('abort', onParentAbort, { once: true });
	}
	const idleRaw = Number(idleTimeoutMs);
	const idle = Number.isFinite(idleRaw) && idleRaw > 0 ? idleRaw : 180000;
	const totalRaw = Number(totalTimeoutMs);
	const total = Number.isFinite(totalRaw) && totalRaw >= idle ? totalRaw : Math.max(idle, 900000);
	const startedAt = Date.now();
	const timer = setInterval(() => {
		const now = Date.now();
		if (now - Number(lastActivity() || now) >= idle) stop('idle');
		else if (now - startedAt >= total) stop('total');
	}, Math.min(5000, Math.max(50, Math.floor(idle / 3))));
	return {
		signal: controller.signal,
		reason: () => reason,
		dispose() {
			clearInterval(timer);
			parentSignal?.removeEventListener?.('abort', onParentAbort);
		},
	};
}

/** 可被用户中止的等待；重试退避期间也不该让停止按钮失效。 */
export function sleepWithSignal(ms, signal) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error('已中止'));
			return;
		}
		const cleanup = () => {
			clearTimeout(timer);
			signal?.removeEventListener?.('abort', onAbort);
		};
		const onAbort = () => {
			cleanup();
			reject(new Error('已中止'));
		};
		const timer = setTimeout(() => {
			cleanup();
			resolve();
		}, Math.max(0, Number(ms) || 0));
		signal?.addEventListener?.('abort', onAbort, { once: true });
	});
}
