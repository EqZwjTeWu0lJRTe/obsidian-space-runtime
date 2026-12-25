import { renderCognitionMonitor } from '../components/memory-monitor.js';

export default {
	id: 'cognition-monitor',
	meta: {
		system: true,
		settings: {
			order: 51,
			label: '认知演化',
			icon: 'brain-circuit',
			description: '认知线、架构线与错误类型',
			component: 'system/components/memory-monitor.js',
			export: 'renderCognitionMonitor',
		},
	},
	name: '认知演化',
	icon: 'brain-circuit',
	chrome: false,
	surfaces: {
		command: { name: '打开认知演化' },
		modal: { title: '认知演化', width: 760, height: 680 },
	},
	mount(el, api) {
		const box = el.createDiv({ cls: 'sr-sys-settings' });
		void renderCognitionMonitor(box, api).catch((err) => {
			box.createDiv({ cls: 'sr-sys-error', text: String(err?.message ?? err) });
		});
	},
};
