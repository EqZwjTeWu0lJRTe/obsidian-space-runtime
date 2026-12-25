import { renderMemoryMonitor } from '../components/memory-monitor.js';

export default {
	id: 'memory-monitor',
	meta: {
		system: true,
		settings: {
			order: 50,
			label: '记忆引擎',
			icon: 'brain',
			description: '事实轨迹、事件簇与被动意图',
			component: 'system/components/memory-monitor.js',
			export: 'renderMemoryMonitor',
		},
	},
	name: '记忆引擎',
	icon: 'brain',
	chrome: false,
	surfaces: {
		command: { name: '打开记忆引擎' },
		modal: { title: '记忆引擎', width: 760, height: 680 },
	},
	mount(el, api) {
		const box = el.createDiv({ cls: 'sr-sys-settings' });
		void renderMemoryMonitor(box, api).catch((err) => {
			box.createDiv({ cls: 'sr-sys-error', text: String(err?.message ?? err) });
		});
	},
};
