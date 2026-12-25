import { renderContextSettings } from '../components/context-settings.js';

export default {
  id: 'context-settings',
  meta: {
    system: true,
    settings: {
      order: 49,
      label: '上下文触发器',
      icon: 'radar',
      description: '按笔记自动切换侧栏工具与 CSS',
      component: 'system/components/context-settings.js',
      export: 'renderContextSettings',
    },
  },
  name: '上下文触发器',
  icon: 'radar',
  chrome: false,
  mount(el, api) {
    void renderContextSettings(el, api);
  },
};
