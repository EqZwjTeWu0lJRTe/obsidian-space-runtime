// smart-sidebar.js — 智能侧栏：接收「上下文触发器」的广播，动态挂载规则指定的侧栏组件。

import { mountNestedWidget } from 'lib/nested-widget.js';

export default {
  id: 'smart-sidebar',
  name: '智能侧栏',
  icon: 'sparkles',
  chrome: false,
  mount(el, api) {
    const root = el.createDiv({ cls: 'sr-smart' });
    const plugin = api.getPlugin('space-runtime');
    let hosts = [];
    let key = '';
    let token = 0;
    let disposed = false;

    const disposeHosts = () => {
      const list = hosts;
      hosts = [];
      for (const host of list) {
        try {
          host.dispose();
        } catch (err) {
          console.error('[smart-sidebar] 卸载子组件失败', err);
        }
      }
    };

    const clear = (text) => {
      token += 1;
      key = '';
      disposeHosts();
      root.empty();
      root.createDiv({ cls: 'sr-empty', text });
    };

    const render = (payload) => {
      if (disposed || !payload || !payload.id) return;
      const entries = Array.isArray(payload.sidebar) ? payload.sidebar : [];
      const nextKey = payload.id + '|' + entries.map((entry) => entry.space + '/' + entry.id).join(',');
      if (nextKey === key) return;
      key = nextKey;
      const myToken = ++token;
      disposeHosts();
      root.empty();

      const head = root.createDiv({ cls: 'sr-smart-head' });
      head.createDiv({ cls: 'sr-smart-title', text: '智能侧栏' });
      head.createSpan({ cls: 'sr-smart-badge', text: payload.name || payload.id });

      if (entries.length === 0) {
        root.createDiv({ cls: 'sr-empty', text: '该规则没有配置侧栏组件。' });
        return;
      }

      const body = root.createDiv({ cls: 'sr-smart-body' });
      for (const entry of entries) {
        const section = body.createDiv({ cls: 'sr-smart-section' });
        const headEl = section.createDiv({ cls: 'sr-smart-section-head' });
        const iconEl = headEl.createSpan({ cls: 'sr-smart-section-icon' });
        const nameEl = headEl.createSpan({ cls: 'sr-smart-section-name', text: entry.id });
        const host = section.createDiv({ cls: 'sr-smart-host', attr: { 'data-space': entry.space, 'data-widget': entry.id } });

        void mountNestedWidget(host, api, entry.space, entry.id)
          .then((instance) => {
            if (disposed || myToken !== token) {
              instance.dispose();
              section.remove();
              return;
            }
            hosts.push(instance);
            const def = instance.def ?? {};
            if (def.name) nameEl.setText(def.name);
            if (def.icon) api.render.icon(iconEl, def.icon);
          })
          .catch((err) => {
            console.error('[smart-sidebar] 加载失败', entry.space, entry.id, err);
            if (myToken === token) {
              iconEl.empty();
              host.createDiv({ cls: 'sr-empty', text: '加载失败：' + entry.space + '/' + entry.id });
            }
          });
      }
    };

    api.effect(() => {
      disposed = true;
      disposeHosts();
    });

    root.createDiv({ cls: 'sr-empty', text: '等待上下文规则…' });

    if (plugin?.busOn && plugin?.busEmit) {
      api.effect(plugin.busOn('system', 'context:applied', (payload) => render(payload)));
      api.effect(plugin.busOn('system', 'context:cleared', () => clear('当前笔记没有匹配的上下文规则。')));
      plugin.busEmit('system', 'context:ping');
      return;
    }

    api.bus.on('context:applied', (payload) => render(payload));
    api.bus.on('context:cleared', () => clear('当前笔记没有匹配的上下文规则。'));
    api.bus.emit('context:ping');
  },
};
