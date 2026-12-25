import { renderServices } from '../components/services.js';

export default {
  id: 'services',
  meta: {
    system: true,
    settings: {
      order: 47,
      label: '后台服务',
      icon: 'server',
      description: '服务状态、自启动与 Agent 工具',
      component: 'system/components/services.js',
      export: 'renderServices',
    },
  },
  name: '后台服务',
  icon: 'server',
  chrome: false,
  mount(el, api) {
    renderServices(el, api);
  },
};
