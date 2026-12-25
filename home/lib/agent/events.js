// 运行事件总线与「当前活动运行」登记。
// 切面由内核在插件 realm 里调用，Agent 实例可能来自另一个模块图，
// 因此活动运行挂在 globalThis 的 Symbol.for 上，跨模块实例共享。

const ACTIVE_RUN = Symbol.for('space-runtime.agent.active-run');
const RUN_SIGNALS = Symbol.for('space-runtime.agent.run-signals');
const AGENT_RUNTIME = Symbol.for('space-runtime.agent.runtime');

/** 登记内核 AgentRuntime，供 agent-tools 里的工具（如 spawn_subagent）取用。 */
export function setAgentRuntime(runtime) {
	// 显式传 null 表示注销：测试或插件卸载后要能把全局位置清空，
	// 否则假 runtime 会一直留给同进程后面的调用方（曾导致测试文件互相污染）。
	if (runtime === null) {
		delete globalThis[AGENT_RUNTIME];
		return;
	}
	if (runtime && typeof runtime.run === 'function') globalThis[AGENT_RUNTIME] = runtime;
}

export function getAgentRuntime() {
	return globalThis[AGENT_RUNTIME] ?? null;
}

function signalMap() {
	let map = globalThis[RUN_SIGNALS];
	if (!(map instanceof Map)) {
		map = new Map();
		globalThis[RUN_SIGNALS] = map;
	}
	return map;
}

/**
 * 把一轮运行绑定到它实际使用的 AbortSignal。
 * 内核的 hook / 工具 ctx 里带 signal，并发运行时可据此找回自己的 run，
 * 而不是只能拿到「最后一个启动的 run」。
 */
export function bindRunSignal(run, signal) {
	if (!run || !signal) return () => {};
	const map = signalMap();
	map.set(signal, run);
	return () => {
		if (map.get(signal) === run) map.delete(signal);
	};
}

/** 登记活动运行；返回的函数会恢复上一个运行（只在仍指向自己时）。 */
export function setActiveRun(run) {
	const previous = globalThis[ACTIVE_RUN] ?? null;
	globalThis[ACTIVE_RUN] = run;
	const unbind = bindRunSignal(run, run?.signal);
	return () => {
		unbind();
		if (globalThis[ACTIVE_RUN] === run) globalThis[ACTIVE_RUN] = previous;
	};
}

/** 优先按 ctx.signal 取对应运行；没有 ctx 或未绑定时退回最近登记的运行。 */
export function getActiveRun(ctx) {
	const signal = ctx?.signal;
	if (signal) {
		const run = signalMap().get(signal);
		if (run) return run;
	}
	return globalThis[ACTIVE_RUN] ?? null;
}

/** 简单订阅器：监听器抛错不影响其它监听器。 */
export function createEmitter() {
	const listeners = new Set();
	return {
		subscribe(listener) {
			if (typeof listener !== 'function') throw new Error('subscribe 需要函数');
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		emit(event) {
			for (const listener of [...listeners]) {
				try {
					listener(event);
				} catch (err) {
					console.error('[space-runtime] Agent 事件监听器失败', err);
				}
			}
		},
		count() {
			return listeners.size;
		},
	};
}
