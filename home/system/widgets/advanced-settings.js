const TAB_KEY = 'sr:sys-settings-tab';

export default {
  id: 'advanced-settings',
  name: '高级设置',
  icon: 'sliders-horizontal',
  chrome: false,
  // 左侧导航有瞬时状态（当前页签），别让「返回空间视图 / 外部数据变化」把面板重挂回第一页。
  liveRefresh: false,
  mount(el, api) {
    const root = el.createDiv({ cls: 'sr-sys-console sr-sys-console--drawer' });
    const trigger = root.createEl('button', {
      cls: 'sr-sys-drawer-tab',
      attr: { type: 'button', 'aria-label': '设置导航', 'aria-expanded': 'false' },
    });
    try {
      api.render?.icon?.(trigger, 'chevron-right');
    } catch {
      /* 图标名不可用时留空 */
    }
    const nav = root.createDiv({ cls: 'sr-sys-nav' });
    const content = root.createDiv({ cls: 'sr-sys-settings sr-sys-content' });

    let closeTimer = 0;
    const setOpen = (open) => {
      root.toggleClass('is-open', open);
      trigger.setAttr('aria-expanded', String(open));
      trigger.title = open ? '收起设置导航' : '悬停展开设置导航';
    };
    const open = () => {
      window.clearTimeout(closeTimer);
      setOpen(true);
    };
    const close = () => {
      window.clearTimeout(closeTimer);
      setOpen(false);
    };
    const scheduleClose = () => {
      window.clearTimeout(closeTimer);
      closeTimer = window.setTimeout(() => {
        if (!root.matches(':hover') && !root.contains(document.activeElement)) setOpen(false);
      }, 160);
    };
    if (typeof api.effect === 'function') api.effect(() => window.clearTimeout(closeTimer));

    // 鼠标/触控笔悬停展开；触屏没有 hover，靠点击开关。
    trigger.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse') open();
    });
    nav.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse') open();
    });
    trigger.addEventListener('click', () => {
      if (root.hasClass('is-open')) close();
      else open();
    });
    root.addEventListener('pointerleave', scheduleClose);
    content.addEventListener('pointerenter', () => close());
    content.addEventListener('focusin', () => {
      if (!nav.contains(document.activeElement)) close();
    });
    // 键盘聚焦才自动展开；鼠标 / 触屏点击交给 click 切换，避免 focus 先开、click 又关。
    trigger.addEventListener('focus', () => {
      if (trigger.matches(':focus-visible')) open();
    });
    nav.addEventListener('focusin', open);
    root.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (!root.contains(document.activeElement)) close();
      }, 0);
    });
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      close();
      trigger.focus();
    });

    const show = (item) => {
      nav.empty();
      content.empty();
      try {
        window.localStorage.setItem(TAB_KEY, item.id);
      } catch {
        /* 存储不可用时只影响重挂后的默认页 */
      }
      const items = root._srItems || [];
      for (const entry of items) {
        const active = entry.id === item.id;
        const button = nav.createEl('button', {
          cls: 'sr-sys-nav-item' + (active ? ' is-active' : ''),
          text: entry.label,
          attr: { type: 'button', 'aria-current': active ? 'page' : 'false' },
        });
        button.addEventListener('click', () => {
          show(entry);
          close();
        });
      }
      try {
        const result = item.render(content, api);
        if (result && typeof result.then === 'function') {
          result.catch((err) => content.createDiv({ cls: 'sr-sys-error', text: String(err) }));
        }
      } catch (err) {
        content.createDiv({ cls: 'sr-sys-error', text: String(err) });
      }
    };

    api.system.settingsComponents().then((items) => {
      root._srItems = items;
      if (items.length === 0) {
        content.createDiv({ cls: 'sr-sys-hint', text: '没有发现设置组件。需要在 system 组件 meta.settings 中声明。' });
        return;
      }
      let initial = items[0];
      try {
        const saved = window.localStorage.getItem(TAB_KEY);
        const found = saved ? items.find((entry) => entry.id === saved) : null;
        if (found) initial = found;
      } catch {
        /* 存储不可用时回退到第一页 */
      }
      show(initial);
    }).catch((err) => {
      content.createDiv({ cls: 'sr-sys-error', text: String(err) });
    });
  },
};
