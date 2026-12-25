import {
  section,
  action,
  hint,
  readSystemPanelSize,
  writeSystemPanelSize,
  DEFAULT_PANEL_SIZE,
} from './ui.js';

export function renderSystemLinks(container, api) {
  const current = api.system.settings.get();
  const system = section(container, '维护', '组件重载与数据目录。');
  const actions = system.createDiv({ cls: 'sr-sys-actions' });
  action(actions, '重新加载组件', () => {
    void api.app.commands.executeCommandById('space-runtime:reload-widgets');
  }, 'is-ghost');
  hint(system, '数据目录：' + current.homePath + '（在插件设置中修改）');

  const sizeSection = section(
    container,
    '系统面板尺寸',
    '状态管理、后台服务、模板仓库以模态框打开时生效；只在下次打开时应用。',
  );
  const state = readSystemPanelSize();
  const status = sizeSection.createDiv({ cls: 'sr-sys-hint', text: '' });
  const sliders = [];

  const slider = (label, key, min, max, step) => {
    const line = sizeSection.createDiv({ cls: 'sr-sys-row' });
    const left = line.createDiv({ cls: 'sr-sys-label' });
    left.createDiv({ cls: 'sr-sys-name', text: label });
    const control = line.createDiv({ cls: 'sr-sys-control sr-sys-range' });
    const input = control.createEl('input', {
      cls: 'sr-sys-range-input',
      attr: { type: 'range', min: String(min), max: String(max), step: String(step) },
    });
    input.value = String(state[key]);
    const value = control.createSpan({ cls: 'sr-sys-range-value', text: state[key] + ' px' });
    input.addEventListener('input', () => {
      state[key] = Number(input.value);
      value.setText(state[key] + ' px');
      writeSystemPanelSize(state);
      status.setText('已保存，重新打开面板后生效。');
    });
    sliders.push({ input, value, key });
  };

  slider('宽度', 'width', 560, 1600, 20);
  slider('高度', 'height', 400, 1200, 20);

  const sizeActions = sizeSection.createDiv({ cls: 'sr-sys-actions' });
  const reset = sizeActions.createEl('button', { cls: 'sr-btn is-ghost', text: '恢复默认' });
  reset.addEventListener('click', () => {
    for (const item of sliders) {
      state[item.key] = DEFAULT_PANEL_SIZE[item.key];
      item.input.value = String(state[item.key]);
      item.value.setText(state[item.key] + ' px');
    }
    writeSystemPanelSize(state);
    status.setText('已恢复默认尺寸。');
  });
}
