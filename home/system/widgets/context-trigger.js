import { matchRule, readRules, resolveSidebar, rulesPath } from 'lib/context-rules.js';

export default {
  id: 'context-trigger',
  meta: { system: true },
  name: '上下文触发器',
  icon: 'radar',
  chrome: false,
  surfaces: { background: true },
  mount(_el, api) {
    startService(api);
  },
};

function startService(api) {
  const plugin = api.getPlugin('space-runtime');
  const emit = (event, payload) => {
    try {
      plugin?.busEmit?.('system', event, payload);
    } catch (err) {
      console.warn('[context-trigger] 广播失败', err);
    }
  };

  let rules = [];
  let currentId = null;
  let currentPayload = null;
  let timer = 0;
  let evalToken = 0;
  let disposed = false;
  const ownedSnippets = new Set();

  const activeFile = () => api.app.workspace.getActiveFile?.() ?? null;

  const activeSpace = () => {
    try {
      const id = plugin?.navigator?.current?.();
      if (typeof id === 'string' && id) return id;
    } catch {
      /* 取不到时退回 api */
    }
    const fallback = api.currentSpace?.();
    return typeof fallback === 'string' ? fallback : null;
  };

  // ---- 侧栏：命中时把结果组件按规则位置写进真实侧栏绑定 ----
  // 内核绑定条件只有「或」且没有标签/正文，无法完整表达规则条件；
  // 因此由本服务算好命中的那一组，物化成 conditions:[] 的临时绑定，失配时再移除。
  const SIDEBAR_MARKER = 'contextRule';
  let ownedBindings = new Map();
  let sidebarWant = null;
  let sidebarRunning = false;

  const readBindings = () => {
    if (typeof plugin?.getSidebarBindings !== 'function') return null;
    const list = plugin.getSidebarBindings();
    return Array.isArray(list) ? list : null;
  };

  const isOurs = (binding, owned) =>
    Boolean(binding) &&
    binding.id === owned.id &&
    binding.space === owned.space &&
    Array.isArray(binding.conditions) &&
    binding.conditions.length === 0 &&
    binding[SIDEBAR_MARKER] === owned[SIDEBAR_MARKER];

  const applySidebar = async (want) => {
    if (typeof plugin?.setSidebarBindings !== 'function') return;
    const list = readBindings();
    if (!list) return;
    const bindings = list.map((binding) => ({
      ...binding,
      conditions: Array.isArray(binding.conditions) ? [...binding.conditions] : [],
    }));
    let changed = false;

    const desired = new Map();
    for (const entry of want?.entries ?? []) {
      if (!entry?.space || !entry?.id) continue;
      desired.set(`${entry.space}/${entry.id}`, {
        id: entry.id,
        space: entry.space,
        conditions: [],
        position: want.position,
        [SIDEBAR_MARKER]: want.ruleId,
      });
    }

    for (const [key, owned] of [...ownedBindings]) {
      if (desired.has(key)) continue;
      const index = bindings.findIndex((binding) => `${binding.space}/${binding.id}` === key);
      if (index >= 0 && isOurs(bindings[index], owned)) {
        bindings.splice(index, 1);
        changed = true;
      }
      ownedBindings.delete(key);
    }

    for (const [key, target] of desired) {
      const index = bindings.findIndex((binding) => `${binding.space}/${binding.id}` === key);
      if (index < 0) {
        bindings.push(target);
        ownedBindings.set(key, target);
        changed = true;
        continue;
      }
      const found = bindings[index];
      const owned = ownedBindings.get(key);
      // 已存在的用户绑定优先；用户改过的规则绑定也不再认领。
      if (!owned || !isOurs(found, owned)) {
        ownedBindings.delete(key);
        continue;
      }
      if (
        found.position !== target.position ||
        found[SIDEBAR_MARKER] !== target[SIDEBAR_MARKER]
      ) {
        bindings[index] = {
          ...found,
          position: target.position,
          [SIDEBAR_MARKER]: target[SIDEBAR_MARKER],
        };
        ownedBindings.set(key, target);
        changed = true;
      }
    }

    if (!changed) return;
    try {
      await plugin.setSidebarBindings(bindings);
    } catch (err) {
      console.warn('[context-trigger] 更新侧栏绑定失败', err);
    }
  };

  /** 串行应用，后到的目标覆盖先到的，避免并发写绑定。 */
  const queueSidebar = (want) => {
    sidebarWant = want;
    if (sidebarRunning) return;
    sidebarRunning = true;
    void (async () => {
      try {
        while (sidebarWant) {
          const next = sidebarWant;
          sidebarWant = null;
          await applySidebar(next);
        }
      } finally {
        sidebarRunning = false;
      }
    })();
  };

  const releaseSidebar = () => queueSidebar({ entries: [], ruleId: null, position: null });

  /** 上次退出时留下的临时绑定（带 marker）先清掉，再按当前上下文重新算。 */
  const purgeStaleSidebar = async () => {
    if (
      typeof plugin?.getSidebarBindings !== 'function' ||
      typeof plugin?.setSidebarBindings !== 'function'
    ) return;
    const list = readBindings();
    if (!list) return;
    // 旧的「智能侧栏」宿主也一并清掉：现在由真实侧栏绑定承担，留着会重复显示。
    const legacyHost = (binding) =>
      binding?.space === 'home' && binding?.id === 'smart-sidebar';
    const next = list.filter(
      (binding) =>
        !binding || (binding[SIDEBAR_MARKER] === undefined && !legacyHost(binding)),
    );
    if (next.length === list.length) return;
    try {
      await plugin.setSidebarBindings(next);
    } catch (err) {
      console.warn('[context-trigger] 清理旧侧栏绑定失败', err);
    }
  };

  const applySnippets = (names) => {
    const custom = api.app.customCss ?? null;
    if (typeof custom?.setCssEnabledStatus !== 'function') return;
    const alreadyEnabled = custom.enabledSnippets instanceof Set ? custom.enabledSnippets : null;
    const next = new Set(names);
    for (const name of [...ownedSnippets]) {
      if (next.has(name)) continue;
      try {
        custom.setCssEnabledStatus(name, false);
      } catch (err) {
        console.warn('[context-trigger] 关闭 CSS 片段失败', name, err);
      }
      ownedSnippets.delete(name);
    }
    for (const name of next) {
      if (ownedSnippets.has(name) || alreadyEnabled?.has(name)) continue;
      try {
        custom.setCssEnabledStatus(name, true);
        ownedSnippets.add(name);
      } catch (err) {
        console.warn('[context-trigger] 开启 CSS 片段失败', name, err);
      }
    }
  };

  const payloadFor = (rule, file, space) => ({
    id: rule.id,
    name: rule.name,
    space: rule.space,
    activeSpace: space,
    file: file?.path ?? null,
    sidebar: resolveSidebar(rule),
    position: rule.position,
    snippets: rule.snippets,
  });

  const evaluate = async (force = false) => {
    if (disposed) return;
    const token = ++evalToken;
    const file = activeFile();
    const space = activeSpace();
    let matched = null;
    for (const rule of rules) {
      if (!rule.enabled) continue;
      let ok = false;
      try {
        ok = await matchRule(api, rule, file, space);
      } catch (err) {
        console.warn('[context-trigger] 规则匹配失败', rule.id, err);
      }
      if (disposed || token !== evalToken) return;
      if (ok) {
        matched = rule;
        break;
      }
    }

    if (!matched) {
      if (currentId !== null || force) {
        currentId = null;
        currentPayload = null;
        applySnippets([]);
        releaseSidebar();
        emit('context:cleared', { file: file?.path ?? null, activeSpace: space });
      }
      return;
    }

    const payload = payloadFor(matched, file, space);
    if (
      !force &&
      currentId === matched.id &&
      currentPayload?.file === payload.file &&
      currentPayload?.activeSpace === payload.activeSpace
    ) return;
    currentId = matched.id;
    currentPayload = payload;
    applySnippets(matched.snippets);
    queueSidebar({ entries: payload.sidebar, ruleId: matched.id, position: matched.position });
    emit('context:applied', payload);
  };

  const schedule = (delay = 80) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = 0;
      void evaluate();
    }, delay);
  };

  const isRulesFile = (file) => file?.path === rulesPath(api);

  const reloadRules = async (force = true) => {
    rules = await readRules(api);
    await evaluate(force);
  };

  api.events.on('file-open', () => schedule(0));
  api.events.on('active-leaf-change', () => schedule(40));
  api.events.on('rename', () => schedule(60));
  api.events.on('changed', (file) => {
    const active = activeFile();
    if (file && active && file.path === active.path) schedule(200);
  });
  api.events.on('modify', (file) => {
    if (isRulesFile(file)) void reloadRules();
  });
  api.events.on('create', (file) => {
    if (isRulesFile(file)) void reloadRules();
  });
  api.events.on('delete', (file) => {
    if (isRulesFile(file)) void reloadRules();
  });

  if (plugin?.busOn) {
    api.effect(
      plugin.busOn('system', 'context:ping', () => {
        // 重新求值，避免向新订阅者回放已经过期的规则。
        void evaluate(true);
      }),
    );
  }

  if (typeof plugin?.navigator?.onChange === 'function') {
    api.effect(plugin.navigator.onChange(() => schedule(0)));
  }

  api.effect(() => {
    disposed = true;
    window.clearTimeout(timer);
    applySnippets([]);
    releaseSidebar();
  });

  void purgeStaleSidebar().then(() => reloadRules(false));
}
