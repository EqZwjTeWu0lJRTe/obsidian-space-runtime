import { applySystemPanelSize } from './ui.js';

export function renderStates(container, api) {
  applySystemPanelSize(container);
  const root = container.createDiv({ cls: 'sr-sys-panel' });
  let selected = api.states.current();
  let message = '';

  const render = () => {
    root.empty();
    const header = root.createDiv({ cls: 'sr-sys-panel-header' });
    header.createDiv({ cls: 'sr-sys-panel-title', text: '状态' });
    const actions = header.createDiv({ cls: 'sr-sys-actions' });
    const add = actions.createEl('button', { cls: 'sr-btn is-primary', text: '新建状态' });
    add.addEventListener('click', () => void create());

    const states = api.states.list();
    if (!selected && states.length > 0) selected = states[0].id;
    const list = root.createDiv({ cls: 'sr-sys-list' });
    if (states.length === 0) {
      list.createDiv({ cls: 'sr-sys-hint', text: '还没有状态。点「新建状态」开始。' });
    }
    for (const state of states) {
      const item = list.createDiv({ cls: 'sr-sys-item' + (state.id === selected ? ' is-active' : '') });
      item.createSpan({ cls: 'sr-sys-item-title', text: state.title });
      item.createSpan({ cls: 'sr-sys-item-id', text: state.id });
      const itemActions = item.createDiv({ cls: 'sr-sys-actions' });
      const apply = itemActions.createEl('button', { cls: 'sr-btn is-ghost', text: '应用' });
      apply.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void api.states.apply(state.id).then(() => render());
      });
      const del = itemActions.createEl('button', { cls: 'sr-btn is-ghost is-danger', text: '删除' });
      del.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void remove(state.id);
      });
      item.addEventListener('click', () => {
        selected = state.id;
        message = '';
        render();
      });
    }

    if (!selected) return;
    const def = api.states.read(selected);
    const editor = root.createDiv({ cls: 'sr-sys-editor' });
    editor.createDiv({ cls: 'sr-sys-section-title', text: '编辑 ' + selected });
    const area = editor.createEl('textarea', { cls: 'sr-sys-textarea' });
    area.value = JSON.stringify(def ?? {}, null, 2);
    const footer = editor.createDiv({ cls: 'sr-sys-actions' });
    const save = footer.createEl('button', { cls: 'sr-btn is-primary', text: '保存' });
    save.addEventListener('click', () => {
      let next;
      try {
        next = JSON.parse(area.value);
      } catch (err) {
        message = 'JSON 解析失败：' + String(err && err.message || err);
        render();
        return;
      }
      next.id = selected;
      void api.states.save(selected, next).then(() => {
        message = '已保存';
        render();
      }).catch((err) => {
        message = '保存失败：' + String(err && err.message || err);
        render();
      });
    });
    if (message) editor.createDiv({ cls: 'sr-sys-hint', text: message });
  };

  const create = async () => {
    const id = 'state-' + Date.now().toString(36);
    await api.states.save(id, {
      id,
      title: '新状态',
      icon: 'circle-dot',
      appearance: { cssVars: {}, cssSnippets: { enable: [], disable: [] } },
      visibility: { hiddenPaths: [], visiblePaths: [], hiddenSpaces: [] },
      layout: { hideSidebar: false, hideStatusBar: false },
    });
    selected = id;
    render();
  };

  const remove = async (id) => {
    const ok = await api.system.requestPermission({
      title: '删除状态',
      body: '确定删除状态「' + id + '」？此操作不可撤销。',
      confirmText: '删除',
    });
    if (!ok) return;
    await api.states.remove(id);
    if (selected === id) selected = null;
    render();
  };

  render();
}
