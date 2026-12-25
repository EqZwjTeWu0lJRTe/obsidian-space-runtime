import { renderStartupSettings } from '../components/startup-settings.js';

export default {
  id: 'startup-settings-standalone',
  meta: {
    system: true,
    settings: {
      order: 10,
      label: '启动',
      icon: 'power',
      description: '默认空间与启动行为',
      component: 'system/components/startup-settings.js',
      export: 'renderStartupSettings',
    },
  },
  name: '启动设置',
  icon: 'power',
  chrome: false,
  surfaces: {
    command: { name: '打开启动设置' },
    modal: { title: '启动设置', width: 480 },
  },
  mount(el, api) {
    renderStartupSettings(el.createDiv({ cls: 'sr-sys-settings' }), api);
  },
};
