export default {
  id: 'system-settings-launcher',
  surfaces: { background: true },
  mount(el, api) {
    let items = [];
    let flyout = null;
    let showTimer = 0;
    let hideTimer = 0;

    void api.system.settingsComponents().then((list) => {
      items = list.filter((item) => item.launcher !== false);
    }).catch(() => undefined);

    const hide = () => {
      window.clearTimeout(showTimer);
      window.clearTimeout(hideTimer);
      flyout?.remove();
      flyout = null;
    };
    const scheduleHide = () => {
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        if (flyout?.matches(':hover')) return;
        hide();
      }, 180);
    };
    const show = () => {
      window.clearTimeout(showTimer);
      window.clearTimeout(hideTimer);
      showTimer = window.setTimeout(() => {
        hide();
        if (items.length === 0) return;
        const list = activeDocument.body.createDiv({ cls: 'sr-ribbon-flyout is-list' });
        list.createDiv({ cls: 'sr-launcher-list-header', text: '系统设置' });
        for (const item of items) {
          const row = list.createDiv({ cls: 'sr-launcher-list-item' });
          const thumb = row.createDiv({ cls: 'sr-launcher-thumb' });
          api.render.icon(thumb, item.icon);
          const text = row.createDiv({ cls: 'sr-launcher-text' });
          text.createDiv({ cls: 'sr-launcher-name', text: item.label });
          text.createDiv({ cls: 'sr-launcher-space', text: item.description || '' });
          row.addEventListener('click', (evt) => {
            evt.preventDefault();
            evt.stopPropagation();
            hide();
            void api.system.openPanel(item.id);
          });
        }
        const rect = button.el.getBoundingClientRect();
        list.style.left = rect.right + 10 + 'px';
        list.style.top = Math.min(Math.max(8, rect.top), Math.max(8, activeWindow.innerHeight - 200)) + 'px';
        list.addEventListener('mouseenter', () => window.clearTimeout(hideTimer));
        list.addEventListener('mouseleave', scheduleHide);
        flyout = list;
      }, 30);
    };

    const button = api.system.registerRibbonButton({
      icon: 'sliders-horizontal',
      title: '系统设置',
      callback: show,
    });
    button.el.addEventListener('mouseenter', show);
    button.el.addEventListener('mouseleave', scheduleHide);
    api.effect(() => {
      hide();
      button.el.removeEventListener('mouseenter', show);
      button.el.removeEventListener('mouseleave', scheduleHide);
      button.dispose();
    });
  },
};
