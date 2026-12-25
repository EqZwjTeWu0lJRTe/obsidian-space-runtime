import { renderAgentSettings } from '../components/agent-settings.js';

export default {
	id: 'agent-settings',
	meta: {
		system: true,
		settings: {
			order: 41,
			label: 'Agent',
			icon: 'bot',
			description: '全局能力、Agents 与运行参数',
			component: 'system/components/agent-settings.js',
			export: 'renderAgentSettings',
		},
	},
	name: 'Agent 设置',
	icon: 'bot',
	chrome: false,
	surfaces: {
		command: { name: '打开 Agent 设置' },
		modal: { title: 'Agent 设置', width: 980, height: 760 },
	},
	mount(el, api) {
		const box = el.createDiv({ cls: 'sr-sys-settings' });
		void renderAgentSettings(box, api);
	},
};
