import { renderAISettings } from '../components/ai-settings.js';

export default {
  id: 'ai-settings-standalone',
  meta: {
    system: true,
    settings: {
      order: 40,
      label: 'AI',
      icon: 'sparkles',
      description: 'Base URL、模型与密钥状态',
      component: 'system/components/ai-settings.js',
      export: 'renderAISettings',
    },
  },
  name: 'AI 设置',
  icon: 'sparkles',
  chrome: false,
  surfaces: {
    command: { name: '打开 AI 设置' },
    modal: { title: 'AI 设置', width: 520 },
  },
  mount(el, api) {
    renderAISettings(el.createDiv({ cls: 'sr-sys-settings' }), api);
  },
};
