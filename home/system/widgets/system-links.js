import { renderSystemLinks } from '../components/system-links.js';

export default {
  id: 'system-links',
  name: '系统',
  icon: 'settings',
  chrome: false,
  meta: {
    system: true,
    settings: {
      order: 50,
      label: '系统',
      icon: 'settings',
      description: '系统面板与维护',
      component: 'system/components/system-links.js',
      export: 'renderSystemLinks',
      launcher: false,
    },
  },
  mount(el, api) {
    renderSystemLinks(el.createDiv({ cls: 'sr-sys-settings' }), api);
  },
};
