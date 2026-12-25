import { section, select, toggle, action } from './ui.js';

export function renderSidebarSettings(container, api) {
  const current = api.system.settings.get();
  const sidebar = section(container, '侧栏与模板');
  select(sidebar, '模板仓库位置', '打开模板抽屉时停靠的角落。', current.templateDrawerPosition, [
    ['left', '左侧'],
    ['left-top', '左上'],
    ['left-bottom', '左下'],
    ['right', '右侧'],
    ['right-top', '右上'],
    ['right-bottom', '右下'],
  ], (value) => void api.system.settings.patch({ templateDrawerPosition: value }));
  toggle(sidebar, '新建组件自动收录为模板', '新组件同时复制到 home/widget-templates（同名不覆盖）。', current.autoCollectTemplates, (value) =>
    void api.system.settings.patch({ autoCollectTemplates: value }),
  );
  action(sidebar, '打开模板仓库', () => {
    void api.app.commands.executeCommandById('space-runtime:open-template-drawer');
  });
}
