import { renderSidebarSettings } from '../components/sidebar-settings.js';

export default {
  id: 'sidebar-settings-standalone',
  meta: {
    system: true,
    settings: {
      order: 30,
      label: '侧栏与模板',
      icon: 'panel-right',
      description: '模板仓库与侧栏位置',
      component: 'system/components/sidebar-settings.js',
      export: 'renderSidebarSettings',
    },
  },
  name: '侧栏设置',
  icon: 'panel-right',
  chrome: false,
  surfaces: {
    command: { name: '打开侧栏设置' },
    modal: { title: '侧栏设置', width: 520 },
  },
  mount(el, api) {
    renderSidebarSettings(el.createDiv({ cls: 'sr-sys-settings' }), api);
  },
};
