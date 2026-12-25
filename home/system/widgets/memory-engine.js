import { startMemoryEngine, stopMemoryEngine } from 'lib/memory/engine.js';

// 后台服务：只负责装配。切面与监听器随 widget scope 生命周期释放。
export default {
	id: 'memory-engine',
	meta: { system: true },
	name: '记忆引擎（后台）',
	icon: 'brain',
	chrome: false,
	surfaces: { background: true },
	mount(_el, api) {
		startMemoryEngine(api);
		api.effect(() => stopMemoryEngine());
	},
};
