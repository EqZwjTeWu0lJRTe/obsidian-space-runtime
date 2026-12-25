import { renderCapabilities } from '../components/capabilities.js';

export default {
	id: 'agent-capabilities',
	meta: {
		system: true,
		settings: {
			order: 44,
			label: '能力',
			icon: 'puzzle',
			description: 'MCP 服务器与技能',
			component: 'system/components/capabilities.js',
			export: 'renderCapabilities',
		},
	},
	name: '能力设置',
	icon: 'puzzle',
	chrome: false,
	surfaces: {
		command: { name: '打开能力设置' },
		modal: { title: '能力设置', width: 680, height: 720 },
	},
	mount(el, api) {
		const box = el.createDiv({ cls: 'sr-sys-settings' });
		void renderCapabilities(box, api);
	},
};
