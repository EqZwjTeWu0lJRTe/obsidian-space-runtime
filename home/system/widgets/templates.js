import { renderTemplates } from '../components/templates.js';

export default {
  id: 'templates',
  meta: {
    system: true,
    settings: {
      order: 48,
      label: '模板仓库',
      icon: 'layout-template',
      description: '浏览、收录与使用模板',
      component: 'system/components/templates.js',
      export: 'renderTemplates',
    },
  },
  name: '模板仓库',
  icon: 'layout-template',
  chrome: false,
  mount(el, api) {
    renderTemplates(el, api);
  },
};
