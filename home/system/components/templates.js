import { renderWidgetPreview } from 'lib/widget-preview.js';
import { applySystemPanelSize } from './ui.js';

export function renderTemplates(container, api) {
  applySystemPanelSize(container);
  const root = container.createDiv({ cls: 'sr-tpl-drawer' });
  let templates = [];
  let uncollected = [];
  let usage = new Map();
  let category = null;
  let query = '';
  let loading = true;
  let status = '';

  const positions = [
    ['left', '左侧'],
    ['left-top', '左上'],
    ['left-bottom', '左下'],
    ['right', '右侧'],
    ['right-top', '右上'],
    ['right-bottom', '右下'],
  ];

  const load = async () => {
    loading = true;
    render();
    templates = await api.templates.list().catch(() => []);
    uncollected = await api.templates.uncollected().catch(() => []);
    const rows = await api.templates.usage(templates.map((item) => item.id)).catch(() => []);
    usage = new Map(rows.map((row) => [row.id, row]));
    loading = false;
    render();
  };

  const targetSpace = () => (api.currentSpace() === 'system' ? 'home' : api.currentSpace());

  const addTemplate = async (item, target) => {
    const space = targetSpace();
    const id = await api.templates.insert(item.id, space);
    if (!id) {
      status = '模板复制失败：' + item.id;
      render();
      return;
    }
    if (target === 'main') await api.templates.addToCanvas(space, id, space);
    else await api.templates.addToSidebar(space, id, space, target);
    status = '已加入 ' + space + '：' + id;
    await load();
  };

  const chooseTarget = (item) => {
    api.system.showModal({
      title: '加入 · ' + item.name,
      width: 420,
      render(body, modal) {
        body.createDiv({ cls: 'sr-sys-hint', text: '目标空间：' + targetSpace() + '（当前空间为 system 时默认 home）' });
        const actions = body.createDiv({ cls: 'sr-tpl-targets' });
        const button = (label, target) => {
          const btn = actions.createEl('button', { cls: 'sr-btn is-secondary', text: label });
          btn.addEventListener('click', () => {
            modal.close();
            void addTemplate(item, target);
          });
        };
        button('主区', 'main');
        for (const item2 of positions) button(item2[1], item2[0]);
      },
    });
  };

  const doCollect = async (item, options) => {
    const result = await api.templates.collect(item.spaces[0], item.id, options);
    if (!result.ok) {
      status = result.reason === 'system' ? '系统组件不能收录为模板。' : '收录失败：' + (result.reason || '未知');
    } else {
      status = '已收录：' + (options && options.asId ? options.asId : item.id);
    }
    await load();
  };

  const renameTemplate = (item) => {
    api.system.showModal({
      title: '另存为模板 · ' + item.id,
      width: 360,
      render(body, modal) {
        const input = body.createEl('input', { cls: 'sr-input' });
        input.value = item.id + '-2';
        const actions = body.createDiv({ cls: 'sr-sys-actions' });
        const save = actions.createEl('button', { cls: 'sr-btn is-primary', text: '保存' });
        save.addEventListener('click', () => {
          const asId = input.value.trim();
          modal.close();
          if (asId) void doCollect(item, { asId });
        });
        actions.createEl('button', { cls: 'sr-btn is-ghost', text: '取消' }).addEventListener('click', () => modal.close());
      },
    });
  };

  const collect = async (item) => {
    const result = await api.templates.collect(item.spaces[0], item.id);
    if (!result.ok && result.reason === 'exists') {
      api.system.showModal({
        title: '模板已存在 · ' + item.id,
        width: 420,
        render(body, modal) {
          body.createDiv({ cls: 'sr-sys-hint', text: '模板只复制代码，不含数据；收录为单向静态复制，不会自动同步。' });
          const actions = body.createDiv({ cls: 'sr-sys-actions' });
          const overwrite = actions.createEl('button', { cls: 'sr-btn is-danger', text: '覆盖' });
          overwrite.addEventListener('click', () => {
            modal.close();
            void doCollect(item, { overwrite: true });
          });
          const rename = actions.createEl('button', { cls: 'sr-btn is-primary', text: '另存为…' });
          rename.addEventListener('click', () => {
            modal.close();
            renameTemplate(item);
          });
          actions.createEl('button', { cls: 'sr-btn is-ghost', text: '取消' }).addEventListener('click', () => modal.close());
        },
      });
      return;
    }
    if (!result.ok) {
      status = result.reason === 'system' ? '系统组件不能收录为模板。' : '收录失败：' + (result.reason || '未知');
      await load();
      return;
    }
    status = '已收录：' + item.id;
    await load();
  };

  const preview = (item) => void api.templates.preview(item.id);

  const editCategory = (item) => {
    api.system.showModal({
      title: '修改分类 · ' + item.name,
      width: 380,
      render(body, modal) {
        const input = body.createEl('input', { cls: 'sr-input' });
        input.value = item.category;
        const actions = body.createDiv({ cls: 'sr-sys-actions' });
        const save = actions.createEl('button', { cls: 'sr-btn is-primary', text: '保存' });
        save.addEventListener('click', () => {
          void api.templates.setCategory(item.file, input.value).then((ok) => {
            status = ok ? '分类已更新' : '未找到 meta.category，请改源码';
            modal.close();
            void load();
          });
        });
      },
    });
  };

  const remove = async (item) => {
    const ok = await api.system.requestPermission({
      title: '删除模板',
      body: '删除模板「' + item.name + '」的源码？已复制到空间或笔记的组件不受影响。',
      confirmText: '删除',
    });
    if (!ok) return;
    await api.templates.remove(item.file);
    await load();
  };

  const showUsage = (item) => {
    const row = usage.get(item.id);
    api.system.showModal({
      title: '使用位置 · ' + item.name,
      width: 480,
      render(body) {
        if (!row || (row.spaces.length === 0 && row.files.length === 0)) {
          body.createDiv({ cls: 'sr-sys-hint', text: '该模板目前没有被任何空间或笔记使用。' });
          return;
        }
        if (row.spaces.length > 0) {
          body.createDiv({ cls: 'sr-sys-section-title', text: '空间' });
          const home = api.system.settings.get().homePath;
          for (const space of row.spaces) {
            const dir = space === 'system' ? home + '/system' : home + '/spaces/' + space;
            const path = dir + '/widgets/' + item.id + '.js';
            const btn = body.createEl('button', { cls: 'sr-tpl-usage-row', text: space + ' · ' + path });
            btn.addEventListener('click', () => void api.open(path));
          }
        }
        if (row.files.length > 0) {
          body.createDiv({ cls: 'sr-sys-section-title', text: '笔记' });
          for (const file of row.files) {
            const btn = body.createEl('button', { cls: 'sr-tpl-usage-row', text: file.path + ':' + file.line });
            btn.addEventListener('click', () => void api.open(file.path, { line: file.line - 1 }));
          }
        }
      },
    });
  };

  const render = () => {
    root.empty();
    const header = root.createDiv({ cls: 'sr-tpl-header' });
    header.createDiv({ cls: 'sr-tpl-title', text: '模板仓库' });
    const refresh = header.createEl('button', { cls: 'sr-icon-btn' });
    api.render.icon(refresh, 'refresh-cw');
    refresh.addEventListener('click', () => void load());

    const search = root.createEl('input', {
      cls: 'sr-tpl-search',
      attr: { placeholder: '搜索模板…', type: 'search' },
    });
    search.value = query;
    search.addEventListener('input', () => {
      query = search.value;
      renderList();
    });
    root.createDiv({ cls: 'sr-tpl-note', text: '模板只复制代码，不含数据；系统组件不会出现在收录列表。' });
    renderChips();
    renderList();
    if (status) root.createDiv({ cls: 'sr-sys-hint', text: status });
  };

  const renderChips = () => {
    const chips = root.createDiv({ cls: 'sr-tpl-chips' });
    const categories = [...new Set(templates.map((item) => item.category))];
    const chip = (label, value) => {
      const btn = chips.createEl('button', {
        cls: 'sr-tpl-chip' + (category === value ? ' is-active' : ''),
        text: label,
      });
      btn.addEventListener('click', () => {
        category = value;
        render();
      });
    };
    chip('全部', null);
    for (const value of categories) chip(value, value);
  };

  const renderList = () => {
    const list = root.querySelector('.sr-tpl-list') ?? root.createDiv({ cls: 'sr-tpl-list' });
    list.empty();
    if (loading) {
      list.createDiv({ cls: 'sr-empty', text: '正在加载模板…' });
      return;
    }
    const q = query.trim().toLowerCase();
    const items = templates.filter(
      (item) =>
        (!category || item.category === category) &&
        (q === '' || item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q)),
    );
    if (items.length === 0) {
      list.createDiv({ cls: 'sr-empty', text: '没有模板。把通用组件 .js 放进 home/widget-templates/ 即可。' });
    }
    for (const item of items) renderCard(list, item);

    const extra = uncollected.filter((item) => q === '' || item.id.toLowerCase().includes(q));
    if (extra.length > 0 && (category === null || q !== '')) {
      list.createDiv({ cls: 'sr-tpl-section', text: '空间组件（未收录）' });
      for (const item of extra) {
        const card = list.createDiv({ cls: 'sr-tpl-card sr-tpl-card-compact' });
        const body = card.createDiv({ cls: 'sr-tpl-body' });
        body.createDiv({ cls: 'sr-tpl-name', text: item.id });
        body.createDiv({ cls: 'sr-tpl-sub', text: '空间：' + item.spaces.join('、') });
        if (item.conflict) body.createDiv({ cls: 'sr-tpl-desc', text: '空间版本与模板不同' });
        const actions = body.createDiv({ cls: 'sr-tpl-actions' });
        const collectBtn = actions.createEl('button', {
          cls: 'sr-btn is-secondary',
          text: item.conflict ? '同步 / 覆盖…' : '收录为模板',
        });
        collectBtn.addEventListener('click', () => void collect(item));
      }
    }
  };

  const renderCard = (list, item) => {
    const card = list.createDiv({ cls: 'sr-tpl-card' });
    const thumb = card.createDiv({ cls: 'sr-tpl-preview' });
    renderWidgetPreview(thumb, item.previewType);
    const body = card.createDiv({ cls: 'sr-tpl-body' });
    body.createDiv({ cls: 'sr-tpl-name', text: item.name });
    body.createDiv({ cls: 'sr-tpl-sub', text: item.id + ' · ' + item.category });
    body.createDiv({
      cls: 'sr-tpl-desc' + (item.description ? '' : ' is-empty'),
      text: item.description || '暂无介绍：请在该模板的 meta.description 里补一句说明。',
    });
    const row = usage.get(item.id);
    const usageText = row ? '空间：' + (row.spaces.join('、') || '—') + ' · 文件：' + row.files.length : '使用情况：—';
    body.createDiv({ cls: 'sr-tpl-usage', text: usageText });
    const actions = body.createDiv({ cls: 'sr-tpl-actions' });
    const action = (icon, label, onClick, danger = false) => {
      const btn = actions.createEl('button', { cls: 'sr-icon-btn' + (danger ? ' sr-danger' : '') });
      api.render.icon(btn, icon);
      btn.setAttr('aria-label', label);
      btn.setAttr('title', label);
      btn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        onClick();
      });
    };
    action('eye', '预览', () => preview(item));
    action('list', '使用位置', () => showUsage(item));
    action('copy-plus', '加入', () => chooseTarget(item));
    action('file-code', '打开源码', () => void api.templates.openSource(item.file));
    action('tag', '修改分类', () => editCategory(item));
    action('trash-2', '删除模板', () => void remove(item), true);
  };

  void load();
}
