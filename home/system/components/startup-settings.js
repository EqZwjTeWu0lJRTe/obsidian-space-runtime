import { section, textInput, toggle } from './ui.js';

export function renderStartupSettings(container, api) {
  const current = api.system.settings.get();
  const startup = section(container, '启动', '控制空间运行时加载后的行为。');
  textInput(startup, '默认空间', '没有上次空间时进入的空间 id。', current.defaultSpace, (value) =>
    void api.system.settings.patch({ defaultSpace: value }),
  );
  toggle(startup, '启动时打开主空间', '布局就绪后自动打开主编辑器空间视图。', current.openMainOnStart, (value) =>
    void api.system.settings.patch({ openMainOnStart: value }),
  );
}
