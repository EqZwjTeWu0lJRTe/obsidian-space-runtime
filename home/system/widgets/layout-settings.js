import { renderLayoutSettings } from '../components/layout-settings.js';

export default {
  id: 'layout-settings-standalone',
  meta: {
    system: true,
    settings: {
      order: 20,
      label: '布局',
      icon: 'layout-grid',
      description: '间距、工具条与画布',
      component: 'system/components/layout-settings.js',
      export: 'renderLayoutSettings',
    },
  },
  name: '布局设置',
  icon: 'layout-grid',
  chrome: false,
  surfaces: {
    command: { name: '打开布局设置' },
    modal: { title: '布局设置', width: 520 },
  },
  mount(el, api) {
    renderLayoutSettings(el.createDiv({ cls: 'sr-sys-settings' }), api);
  },
};
