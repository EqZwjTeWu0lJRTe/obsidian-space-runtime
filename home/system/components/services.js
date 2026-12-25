import { applySystemPanelSize } from './ui.js';
import { TOOL_HINTS } from 'lib/agent/tool-registry.js';

export function renderServices(container, api) {
  applySystemPanelSize(container);
  const root = container.createDiv({ cls: 'sr-svc-panel' });
  let query = '';
  let autoRefresh = true;
  let expandedKey = '';
  let disposed = false;

  const formatDuration = (ms) => {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return h + 'h ' + m + 'm';
    if (m > 0) return m + 'm ' + s + 's';
    return s + 's';
  };
  const formatTime = (ts) => {
    if (typeof ts !== 'number' || !ts) return '—';
    return new Date(ts).toLocaleString();
  };
  const formatStatus = (value) => {
    if (value === undefined) return '无';
    try {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return text.length > 120 ? text.slice(0, 120) + '…' : text;
    } catch {
      return '无法序列化';
    }
  };

  const header = root.createDiv({ cls: 'sr-svc-header' });
  const heading = header.createDiv();
  heading.createDiv({ cls: 'sr-svc-title', text: '后台服务' });
  const countEl = heading.createDiv({ cls: 'sr-svc-count', text: '' });
  const tools = header.createDiv({ cls: 'sr-svc-tools' });
  const search = tools.createEl('input', {
    cls: 'sr-input sr-svc-search',
    attr: { placeholder: '搜索服务…', type: 'search' },
  });
  const autoLabel = tools.createEl('label', { cls: 'sr-svc-auto' });
  const auto = autoLabel.createEl('input');
  auto.type = 'checkbox';
  auto.checked = autoRefresh;
  autoLabel.createSpan({ text: '自动刷新' });
  const refresh = tools.createEl('button', { cls: 'sr-btn is-ghost', text: '刷新' });

  const table = root.createDiv({ cls: 'sr-svc-table' });
  const head = table.createDiv({ cls: 'sr-svc-row sr-svc-head' });
  for (const label of ['状态', '服务', '空间', '运行时长', '重启', '自启动', '操作']) {
    head.createDiv({ cls: 'sr-svc-cell', text: label });
  }
  const body = table.createDiv({ cls: 'sr-svc-body' });

  const agent = root.createDiv({ cls: 'sr-sys-section sr-svc-agent' });
  agent.createDiv({ cls: 'sr-sys-section-title', text: 'Agent 工具' });
  const agentStatus = agent.createDiv({ cls: 'sr-sys-hint', text: '' });
  const toolList = agent.createDiv({ cls: 'sr-svc-tool-list' });

  const filtered = () => {
    const q = query.trim().toLowerCase();
    const all = api.system.services.snapshot();
    if (!q) return all;
    return all.filter((info) =>
      [info.name, info.id, info.spaceId, info.provider, info.sourcePath]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q)),
    );
  };

  const renderRows = () => {
    if (disposed) return;
    const all = api.system.services.snapshot();
    const rows = filtered();
    const running = all.filter((info) => info.running).length;
    countEl.setText(running + ' 运行中 / ' + all.length + ' 个');
    body.empty();
    if (rows.length === 0) {
      body.createDiv({ cls: 'sr-empty', text: '没有匹配的服务。' });
      return;
    }
    for (const info of rows) {
      const state = info.state || (info.running ? 'running' : info.error ? 'error' : 'stopped');
      const row = body.createDiv({ cls: 'sr-svc-row' });
      row.addClass('is-' + state);
      if (expandedKey === info.key) row.addClass('is-expanded');

      const status = row.createDiv({ cls: 'sr-svc-cell sr-svc-status' });
      status.createSpan({ cls: 'sr-svc-dot is-' + state });
      status.createSpan({ text: state === 'running' ? '运行中' : state === 'error' ? '失败' : '已停止' });

      const name = row.createDiv({ cls: 'sr-svc-cell sr-svc-name' });
      name.createDiv({ cls: 'sr-svc-name-text', text: info.name });
      name.createDiv({ cls: 'sr-svc-id', text: info.source === 'plugin' ? '外部插件' : info.id });

      row.createDiv({ cls: 'sr-svc-cell', text: info.source === 'plugin' ? (info.provider || '外部插件') : info.spaceId });
      row.createDiv({
        cls: 'sr-svc-cell',
        text: info.running ? formatDuration(Date.now() - (info.startTime || Date.now())) : '—',
      });
      row.createDiv({ cls: 'sr-svc-cell', text: String(info.restartCount || 0) });

      const autoCell = row.createDiv({ cls: 'sr-svc-cell sr-svc-toggle-cell' });
      const toggle = autoCell.createEl('input', { cls: 'sr-svc-toggle' });
      toggle.type = 'checkbox';
      toggle.checked = info.autostart !== false;
      toggle.title = toggle.checked ? '自启动已开启' : '自启动已关闭';
      toggle.addEventListener('click', (evt) => evt.stopPropagation());
      toggle.addEventListener('change', () => {
        void api.system.services.setAutostart(info.id, toggle.checked);
      });

      const actions = row.createDiv({ cls: 'sr-svc-cell sr-svc-actions' });
      const start = actions.createEl('button', { cls: 'sr-btn is-ghost', text: '启动' });
      start.disabled = info.running;
      start.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void api.system.services.start(info.key);
      });
      const stop = actions.createEl('button', { cls: 'sr-btn is-ghost', text: '停止' });
      stop.disabled = !info.running;
      stop.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void api.system.services.stop(info.key);
      });
      const restart = actions.createEl('button', { cls: 'sr-btn is-ghost', text: '重启' });
      restart.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void api.system.services.restart(info.key);
      });

      row.addEventListener('click', () => {
        expandedKey = expandedKey === info.key ? '' : info.key;
        renderRows();
      });

      if (expandedKey === info.key) {
        const detail = body.createDiv({ cls: 'sr-svc-detail' });
        const error = detail.createDiv({ cls: 'sr-svc-detail-block' });
        error.createDiv({ cls: 'sr-svc-detail-label', text: '最近错误' });
        error.createDiv({
          cls: info.lastError ? 'sr-svc-error' : 'sr-sys-hint',
          text: info.lastError
            ? info.lastError + (info.lastErrorAt ? ' · ' + formatTime(info.lastErrorAt) : '')
            : '无',
        });
        const run = detail.createDiv({ cls: 'sr-svc-detail-block' });
        run.createDiv({ cls: 'sr-svc-detail-label', text: '最近运行' });
        run.createDiv({
          cls: 'sr-sys-hint',
          text: info.lastRunTime
            ? formatTime(info.lastRunTime) + ' · ' + formatDuration(info.lastRunDuration)
            : '—',
        });
        const source = detail.createDiv({ cls: 'sr-svc-detail-block' });
        source.createDiv({ cls: 'sr-svc-detail-label', text: '源码' });
        source.createDiv({ cls: 'sr-sys-hint', text: info.sourcePath || info.provider || '外部插件注册' });
        if (info.lastStatusAt) {
          const last = detail.createDiv({ cls: 'sr-svc-detail-block' });
          last.createDiv({ cls: 'sr-svc-detail-label', text: '最近状态' });
          last.createDiv({ cls: 'sr-sys-hint', text: formatStatus(info.lastStatus) + ' · ' + formatTime(info.lastStatusAt) });
        }
      }
    }
  };

  search.addEventListener('input', () => {
    query = search.value;
    renderRows();
  });
  auto.addEventListener('change', () => {
    autoRefresh = auto.checked;
    if (autoRefresh) renderRows();
  });
  refresh.addEventListener('click', () => renderRows());

  let stop = () => {};
  const unsubscribe = api.system.services.subscribe(() => {
    if (disposed) return;
    if (!root.isConnected) {
      stop();
      return;
    }
    if (autoRefresh) renderRows();
  });
  const timer = window.setInterval(() => {
    if (disposed) return;
    if (!root.isConnected) {
      stop();
      return;
    }
    if (autoRefresh) renderRows();
  }, 5000);
  stop = () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    window.clearInterval(timer);
  };
  api.effect(stop);

  void api.system.listAgentTools().then((list) => {
    if (disposed) return;
    const configured = api.system.isAgentConfigured() ? '已配置 API 密钥' : '未配置 API 密钥（设置 → 空间运行时）';
    agentStatus.setText(configured + ' · ' + list.length + ' 个工具');
    if (list.length === 0) {
      toolList.createDiv({ cls: 'sr-sys-hint', text: '没有可用工具。' });
      return;
    }
    // 按提示词里的介绍顺序排列，未登记的新工具留在末尾，不丢。
    const order = Object.keys(TOOL_HINTS);
    const ordered = list.slice().sort((left, right) => {
      const a = order.indexOf(left);
      const b = order.indexOf(right);
      return (a < 0 ? order.length : a) - (b < 0 ? order.length : b);
    });
    for (const name of ordered) {
      const row = toolList.createDiv({ cls: 'sr-svc-tool' });
      row.createDiv({ cls: 'sr-svc-tool-name', text: name });
      row.createDiv({ cls: 'sr-svc-tool-desc', text: TOOL_HINTS[name] || '暂无介绍。' });
    }
  }).catch(() => {
    if (!disposed) agentStatus.setText('Agent 工具加载失败');
  });

  renderRows();
}
