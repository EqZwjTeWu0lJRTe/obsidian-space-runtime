import { renderAIStudio } from '../components/ai-studio.js';

export default {
	id: 'ai-studio',
	meta: {
		system: true,
		settings: {
			order: 45,
			label: 'AI 工坊',
			icon: 'wand-2',
			description: '把需求编译成组件 Prompt',
			component: 'system/components/ai-studio.js',
			export: 'renderAIStudio',
			launcher: true,
		},
	},
	name: 'AI 工坊',
	icon: 'wand-2',
	chrome: false,
	surfaces: {
		command: { name: '打开 AI 工坊' },
		modal: { title: 'AI 工坊', width: 720, height: 660 },
	},
	mount(el, api) {
		renderAIStudio(el.createDiv({ cls: 'sr-sys-settings' }), api);
	},
};
