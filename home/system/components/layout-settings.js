import { section, numberInput, action } from './ui.js';

export function renderLayoutSettings(container, api) {
  const current = api.system.settings.get();
  const layout = section(container, '布局', '影响所有空间视图的间距与工具条。');
  numberInput(layout, '组件间距', '主区/侧栏相邻组件之间的空隙（px）。', current.gridGap, 0, 48, 2, (value) =>
    void api.system.settings.patch({ gridGap: value }),
  );
  numberInput(layout, '画布四周间距', '组件与容器边缘的距离（px）。', current.canvasPadding, 0, 96, 2, (value) =>
    void api.system.settings.patch({ canvasPadding: value }),
  );
  numberInput(layout, '工具条显示延迟', '鼠标停留多少毫秒后显示卡片按钮（0 = 立即）。', current.toolbarDelay, 0, 2000, 50, (value) =>
    void api.system.settings.patch({ toolbarDelay: value }),
  );
  const reset = action(layout, '恢复默认间距', () => {
    void api.system.settings.patch({ gridGap: 8, canvasPadding: 8, toolbarDelay: 400 });
  }, 'is-ghost');
  return reset;
}
