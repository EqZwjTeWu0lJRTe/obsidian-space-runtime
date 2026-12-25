// 记忆引擎的跨 widget 事件总线（后台服务 ↔ 设置页）。
// 用 globalThis + Symbol.for，避免热重载后模块实例不同导致订阅断开。

const KEY = Symbol.for('space-runtime.memory.bus');

function store() {
	if (!globalThis[KEY]) {
		const listeners = new Set();
		globalThis[KEY] = {
			emit(event) {
				for (const listener of [...listeners]) {
					try {
						listener(event);
					} catch (err) {
						console.warn('[memory] 事件监听失败', err);
					}
				}
			},
			subscribe(listener) {
				if (typeof listener !== 'function') return () => {};
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		};
	}
	return globalThis[KEY];
}

export function memoryBus() {
	return store();
}

export function emitMemory(event) {
	store().emit(event);
}

export function onMemoryEvent(listener) {
	return store().subscribe(listener);
}
