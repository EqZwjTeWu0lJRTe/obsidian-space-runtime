import { section, hint, applySystemPanelSize } from './ui.js';
import {
  DEFAULT_SIDEBAR_POSITION,
  describeMatch,
  normalizeSidebarPosition,
  readRules,
  writeRules,
} from 'lib/context-rules.js';

const sidebarValue = (entry) => `${entry.space}/${entry.id}`;

const splitSidebarValue = (value, fallbackSpace) => {
  const slash = value.indexOf('/');
  return slash > 0
    ? { space: value.slice(0, slash), id: value.slice(slash + 1) }
    : { space: fallbackSpace, id: value };
};

const CONDITION_TYPE_OPTIONS = [
  ['space', '空间'],
  ['folder', '文件夹'],
  ['tag', '标签'],
  ['text', '正文'],
];

const POSITION_OPTIONS = [
  ['left', '左侧（同 tab 行）'],
  ['left-top', '左上'],
  ['left-bottom', '左下'],
  ['right', '右侧（同 tab 行）'],
  ['right-top', '右上'],
  ['right-bottom', '右下'],
];

const POSITION_LABELS = new Map(POSITION_OPTIONS);

const readSpaceOptions = async (api, plugin, includeSystem = false) => {
  const loader = plugin?.loader;
  const ids = typeof loader?.listSpaces === 'function' ? await loader.listSpaces() : ['home'];
  const out = [];
  for (const id of ids) {
    if (id === 'system' && !includeSystem) continue;
    let title = id;
    try {
      const meta = await loader?.readSpaceMeta?.(id);
      title = String(meta?.title ?? id);
    } catch {
      /* 空间元信息缺失时退回 id */
    }
    out.push({ value: id, label: title, hint: id });
  }
  return out;
};

const readFolderOptions = (api, includeRoot = true) => {
  const out = includeRoot ? [{ value: '', label: '（全库）', hint: '不限文件夹' }] : [];
  const walk = (folder) => {
    for (const child of folder?.children ?? []) {
      if (!child?.children) continue;
      const value = `${child.path}/`;
      out.push({ value, label: value, hint: '文件夹' });
      walk(child);
    }
  };
  const root = api.app.vault.getRoot?.();
  if (root) walk(root);
  return out;
};

const readTagOptions = (api) => {
  const tags = api.app.metadataCache.getTags?.() ?? {};
  return Object.entries(tags)
    .map(([value, count]) => ({
      value,
      label: value,
      hint: `${Number(count) || 0} 篇`,
      count: Number(count) || 0,
    }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-Hans-CN'));
};

const readSnippetOptions = async (api) => {
  const custom = api.app.customCss;
  let names = Array.isArray(custom?.snippets) ? custom.snippets.slice() : null;
  if (!names) {
    const dir = `${api.app.vault.configDir}/snippets`;
    try {
      const listing = await api.app.vault.adapter.list(dir);
      names = listing.files
        .map((file) => (file.split('/').pop() ?? file).replace(/\.css$/i, ''))
        .filter(Boolean);
    } catch {
      names = [];
    }
  }
  return [...new Set(names)]
    .filter(Boolean)
    .sort((a, b) => String(a).localeCompare(String(b), 'zh-Hans-CN'))
    .map((name) => ({ value: String(name), label: String(name), hint: 'CSS 片段' }));
};

const readSidebarOptions = async (api, plugin, spaces) => {
  const loader = plugin?.loader;
  const all = typeof loader?.listAllWidgets === 'function' ? await loader.listAllWidgets() : [];
  const titles = new Map(spaces.map((space) => [space.value, space.label]));
  const out = [];
  for (const item of all) {
    // 智能侧栏是宿主本身，嵌进自己会递归。
    if (item.id === 'smart-sidebar') continue;
    let name = item.id;
    if (typeof loader?.importWidget === 'function' && typeof loader?.spaceDir === 'function') {
      try {
        const def = await loader.importWidget(`${loader.spaceDir(item.space)}/widgets/${item.id}.js`);
        name = String(def?.name ?? def?.meta?.name ?? item.id);
      } catch {
        /* 组件加载失败时展示 id */
      }
    }
    const spaceTitle = titles.get(item.space) ?? item.space;
    out.push({
      value: `${item.space}/${item.id}`,
      label: name,
      hint:
        spaceTitle === name
          ? `${item.space}/${item.id}`
          : `${spaceTitle} · ${item.space}/${item.id}`,
      keywords: `${item.space} ${item.id} ${name}`,
    });
  }
  return out.sort((a, b) => a.hint.localeCompare(b.hint, 'zh-Hans-CN'));
};

/** 子串优先、子序列兜底；-1 表示不匹配。 */
const fuzzyScore = (query, text) => {
  if (!query) return 0;
  const index = text.indexOf(query);
  if (index >= 0) return 2000 - index - Math.max(0, text.length - query.length) * 0.1;
  let pos = 0;
  let first = -1;
  let gaps = 0;
  for (const ch of query) {
    const found = text.indexOf(ch, pos);
    if (found < 0) return -1;
    if (first < 0) first = found;
    gaps += found - pos;
    pos = found + 1;
  }
  return 1000 - gaps - first;
};

export async function renderContextSettings(container, api) {
  applySystemPanelSize(container);
  const plugin = api.getPlugin('space-runtime');
  const panel = container.createDiv({ cls: 'sr-ctx' });

  const statusSection = section(panel, '当前状态', '后台服务随当前笔记与空间匹配规则，切走时自动还原。');
  const status = statusSection.createDiv({ cls: 'sr-sys-hint', text: '等待匹配…' });

  const rulesSection = section(
    panel,
    '触发规则',
    '从上到下取第一条命中的启用规则。条件之间可选「与/或」，勾选「排除」反转该条件；条件全空表示始终匹配。',
  );
  const list = rulesSection.createDiv({ cls: 'sr-ctx-list' });
  const actions = rulesSection.createDiv({ cls: 'sr-sys-actions' });
  const addBtn = actions.createEl('button', { cls: 'sr-btn is-secondary', text: '添加规则' });
  const saveBtn = actions.createEl('button', { cls: 'sr-btn is-primary', text: '保存规则' });
  const reloadBtn = actions.createEl('button', { cls: 'sr-btn is-ghost', text: '重新读取' });
  hint(rulesSection, '点击输入框会列出可选值；输入文字可模糊筛选。「条件」决定何时触发，「结果」是触发后要做的事。');

  const optionCache = new Map();
  const getOptions = (key, loader) => {
    if (!optionCache.has(key)) {
      optionCache.set(
        key,
        Promise.resolve()
          .then(loader)
          .catch((err) => {
            console.warn('[context-settings] 读取选项失败', key, err);
            optionCache.delete(key);
            return [];
          }),
      );
    }
    return optionCache.get(key);
  };

  let comboCleanups = [];
  api.effect(() => {
    comboCleanups.forEach((fn) => fn());
    comboCleanups = [];
  });

  let spaceLabels = new Map();
  const spaceList = await getOptions('spaces-cond', () => readSpaceOptions(api, plugin, true));
  spaceLabels = new Map((Array.isArray(spaceList) ? spaceList : []).map((space) => [space.value, space.label]));

  let rules = await readRules(api);

  const markDirty = () => {
    saveBtn.setText('保存规则 *');
  };

  const comboField = (parent, opts) => {
    const field = parent.createDiv({
      cls: opts.compact
        ? 'sr-ctx-cond-value'
        : 'sr-ctx-field' + (opts.wide ? ' sr-ctx-field-wide' : ''),
    });
    if (!opts.compact) field.createDiv({ cls: 'sr-ctx-label', text: opts.label });
    const combo = field.createDiv({ cls: 'sr-ctx-combo' });
    const chips = combo.createDiv({ cls: 'sr-ctx-chips' });
    const input = combo.createEl('input', {
      cls: 'sr-ctx-combo-input',
      attr: { type: 'text', spellcheck: 'false', placeholder: opts.placeholder ?? '点击选择' },
    });
    const drop = combo.createDiv({ cls: 'sr-ctx-dropdown' });
    drop.hidden = true;

    const normalize = opts.transform ?? ((value) => value);
    let values = [...(opts.selected ?? [])];
    let options = [];
    let loaded = false;
    let loading = false;
    let loadingToken = 0;
    let opened = false;
    let query = '';
    let items = [];
    let active = -1;

    const fallbackLabel = (value) => {
      if (!value) return '（全库）';
      const custom = opts.fallbackLabel?.(value);
      if (custom) return custom;
      if (opts.kind === 'sidebar') return splitSidebarValue(value, '').id || value;
      return value;
    };

    const optionFor = (value) => {
      const found = options.find((option) => option.value === value);
      return found ?? { value, label: fallbackLabel(value), hint: '当前值', missing: true };
    };

    const renderChips = () => {
      chips.empty();
      for (const value of values) {
        const option = optionFor(value);
        const chip = chips.createSpan({
          cls: 'sr-ctx-chip',
          attr: { title: option.hint ? `${option.label} · ${option.hint}` : option.label },
        });
        chip.createSpan({ cls: 'sr-ctx-chip-label', text: option.label });
        if (opts.multiple || opts.clearable) {
          const remove = chip.createSpan({ cls: 'sr-ctx-chip-x', text: '×' });
          remove.addEventListener('mousedown', (evt) => evt.preventDefault());
          remove.addEventListener('click', (evt) => {
            evt.stopPropagation();
            values = values.filter((item) => item !== value);
            commit();
          });
        }
      }
      input.placeholder = values.length ? '' : opts.placeholder ?? '点击选择';
    };

    const commit = () => {
      renderChips();
      opts.onChange([...values]);
    };

    const choose = (raw) => {
      if (raw === '' && !opts.multiple) {
        values = [];
        commit();
        close();
        return;
      }
      const value = normalize(raw);
      if (!value) return;
      if (opts.multiple) {
        if (values.includes(value)) values = values.filter((item) => item !== value);
        else values = [...values, value];
        commit();
        query = '';
        input.value = '';
        renderOptions();
        input.focus();
        return;
      }
      values = [value];
      commit();
      query = '';
      input.value = '';
      close();
    };

    const filterItems = () => {
      const pool = options.slice();
      for (const value of values) {
        if (!pool.some((option) => option.value === value)) pool.push(optionFor(value));
      }
      const q = query.trim().toLowerCase();
      let result;
      if (!q) {
        const selected = pool.filter((option) => values.includes(option.value));
        const rest = pool.filter((option) => !values.includes(option.value));
        result = [...selected, ...rest].slice(0, 60);
      } else {
        const scored = [];
        for (const option of pool) {
          const hay = `${option.label ?? ''} ${option.hint ?? ''} ${option.keywords ?? ''} ${option.value}`.toLowerCase();
          const score = fuzzyScore(q, hay);
          if (score >= 0) scored.push({ option, score });
        }
        scored.sort(
          (a, b) =>
            b.score - a.score ||
            String(a.option.label).localeCompare(String(b.option.label), 'zh-Hans-CN'),
        );
        result = scored.slice(0, 60).map((entry) => entry.option);
      }
      if (
        opts.allowCustom &&
        q &&
        !pool.some((option) => String(option.value).toLowerCase() === q)
      ) {
        result.push({
          value: query.trim(),
          label: `使用「${query.trim()}」`,
          hint: '自定义',
          custom: true,
        });
      }
      return result;
    };

    const renderOptions = () => {
      if (!opened) return;
      drop.empty();
      items = [];
      if (loading) {
        drop.createDiv({ cls: 'sr-ctx-dropdown-hint', text: '正在读取…' });
        return;
      }
      items = filterItems();
      if (items.length === 0) {
        drop.createDiv({
          cls: 'sr-ctx-dropdown-hint',
          text: options.length ? '没有匹配项' : '没有可选项',
        });
        return;
      }
      if (active >= items.length) active = items.length - 1;
      items.forEach((option, index) => {
        const row = drop.createDiv({
          cls:
            'sr-ctx-option' +
            (index === active ? ' is-active' : '') +
            (values.includes(option.value) ? ' is-selected' : ''),
        });
        const main = row.createDiv({ cls: 'sr-ctx-option-main' });
        main.createSpan({ cls: 'sr-ctx-option-label', text: option.label });
        if (option.hint) main.createSpan({ cls: 'sr-ctx-option-hint', text: option.hint });
        if (values.includes(option.value)) {
          row.createSpan({ cls: 'sr-ctx-option-check', text: '✓' });
        }
        row.addEventListener('mousedown', (evt) => evt.preventDefault());
        row.addEventListener('click', () => choose(option.value));
      });
    };

    const load = async () => {
      if (loaded || loading) return;
      loading = true;
      const token = ++loadingToken;
      renderOptions();
      try {
        const list = await opts.loadOptions();
        if (token !== loadingToken) return;
        options = (Array.isArray(list) ? list : [])
          .map((option) => (typeof option === 'string' ? { value: option, label: option } : option))
          .filter((option) => option && option.value !== undefined)
          .map((option) => ({ ...option, label: option.label ?? String(option.value) }));
        loaded = true;
      } finally {
        loading = false;
        if (token === loadingToken) {
          renderChips();
          renderOptions();
        }
      }
    };

    const placeDropdown = () => {
      if (!opened) return;
      const host = combo.closest('.sr-modal-body') ?? combo.closest('.modal');
      const hostRect = host?.getBoundingClientRect();
      const rect = combo.getBoundingClientRect();
      const bottom = Math.min(window.innerHeight, hostRect?.bottom ?? window.innerHeight);
      const top = hostRect?.top ?? 0;
      const below = bottom - rect.bottom;
      const above = rect.top - top;
      drop.classList.toggle('is-up', below < 240 && above > below);
    };

    function open() {
      if (!opened) {
        opened = true;
        drop.hidden = false;
        active = -1;
        placeDropdown();
      }
      if (!loaded) void load();
      else renderOptions();
    }

    function close() {
      opened = false;
      drop.hidden = true;
      drop.empty();
      query = '';
      input.value = '';
      active = -1;
    }

    combo.addEventListener('mousedown', (evt) => {
      if (evt.target === input) return;
      if (evt.target?.closest?.('.sr-ctx-chip, .sr-ctx-dropdown')) return;
      evt.preventDefault();
      input.focus();
      open();
    });
    input.addEventListener('focus', open);
    input.addEventListener('click', open);
    input.addEventListener('input', () => {
      query = input.value;
      active = -1;
      open();
      renderOptions();
    });
    input.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape') {
        close();
        return;
      }
      if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
        if (!opened) open();
        if (items.length) {
          evt.preventDefault();
          const delta = evt.key === 'ArrowDown' ? 1 : -1;
          active = (active + delta + items.length) % items.length;
          renderOptions();
        }
        return;
      }
      if (evt.key === 'Enter') {
        if (opened && items.length) {
          evt.preventDefault();
          choose(items[Math.max(active, 0)].value);
        }
        return;
      }
      if (evt.key === 'Backspace' && !input.value && opts.multiple && values.length) {
        values = values.slice(0, -1);
        commit();
      }
    });

    const doc = combo.ownerDocument ?? window.document;
    const onDocDown = (evt) => {
      if (!opened) return;
      if (combo.contains(evt.target)) return;
      close();
    };
    doc.addEventListener('mousedown', onDocDown);
    (opts.cleanups ?? comboCleanups).push(() =>
      doc.removeEventListener('mousedown', onDocDown),
    );

    renderChips();
    if (opts.autoLoad) void load();
    return { input, open, close };
  };

  const renderList = () => {
    comboCleanups.forEach((fn) => fn());
    comboCleanups = [];
    list.empty();
    if (rules.length === 0) {
      list.createDiv({ cls: 'sr-sys-hint', text: '还没有规则。点「添加规则」开始。' });
      return;
    }
    rules.forEach((rule, index) => {
      const card = list.createDiv({ cls: 'sr-ctx-card' });
      const head = card.createDiv({ cls: 'sr-ctx-card-head' });
      const enabledWrap = head.createEl('label', { cls: 'sr-ctx-enabled' });
      const enabled = enabledWrap.createEl('input');
      enabled.type = 'checkbox';
      enabled.checked = rule.enabled !== false;
      enabled.addEventListener('change', () => {
        rule.enabled = enabled.checked;
        markDirty();
      });
      enabledWrap.createSpan({ text: '启用' });

      const name = head.createEl('input', { cls: 'sr-input sr-ctx-name', attr: { placeholder: '规则名称' } });
      name.value = rule.name;
      name.addEventListener('input', () => {
        rule.name = name.value;
        markDirty();
      });

      const remove = head.createEl('button', { cls: 'sr-btn is-ghost is-danger', text: '删除' });
      remove.addEventListener('click', () => {
        void api.system
          .requestPermission({
            title: '删除规则',
            body: `确定删除规则「${rule.name || rule.id}」？`,
            confirmText: '删除',
          })
          .then((ok) => {
            if (!ok) return;
            rules.splice(index, 1);
            renderList();
            markDirty();
          });
      });

      if (!rule.match || typeof rule.match !== 'object') rule.match = { mode: 'all', items: [] };
      if (!Array.isArray(rule.match.items)) rule.match.items = [];
      if (rule.match.mode !== 'any') rule.match.mode = 'all';

      const summaryText = () => {
        const text = describeMatch(rule, spaceLabels);
        const position = POSITION_LABELS.get(normalizeSidebarPosition(rule.position));
        return (rule.sidebar?.length ?? 0) > 0 && position ? `${text} · 侧栏 ${position}` : text;
      };
      const summary = card.createDiv({ cls: 'sr-ctx-summary', text: summaryText() });
      const touch = () => {
        summary.setText(summaryText());
        markDirty();
      };

      // ---------- 条件（与 / 或 / 排除） ----------
      const conditionsBlock = card.createDiv({ cls: 'sr-ctx-block' });
      const conditionsHead = conditionsBlock.createDiv({ cls: 'sr-ctx-block-head' });
      conditionsHead.createDiv({ cls: 'sr-ctx-block-title', text: '条件' });
      const relation = conditionsHead.createEl('select', { cls: 'dropdown sr-ctx-relation' });
      relation.createEl('option', { value: 'all', text: '满足全部（与）' });
      relation.createEl('option', { value: 'any', text: '满足任一（或）' });
      relation.value = rule.match.mode;
      relation.addEventListener('change', () => {
        rule.match.mode = relation.value === 'any' ? 'any' : 'all';
        touch();
      });
      const addCondBtn = conditionsHead.createEl('button', {
        cls: 'sr-btn is-ghost',
        text: '+ 条件',
      });
      const conds = conditionsBlock.createDiv({ cls: 'sr-ctx-conds' });
      const condCleanups = [];

      const renderConditions = () => {
        condCleanups.forEach((fn) => fn());
        condCleanups.length = 0;
        conds.empty();
        if (rule.match.items.length === 0) {
          conds.createDiv({ cls: 'sr-ctx-empty', text: '没有条件 → 始终匹配。' });
          return;
        }
        rule.match.items.forEach((condition, condIndex) => {
          if (!condition || typeof condition !== 'object') return;
          if (!Array.isArray(condition.values)) condition.values = [];
          const row = conds.createDiv({ cls: 'sr-ctx-cond' });

          const typeSelect = row.createEl('select', { cls: 'dropdown sr-ctx-cond-type' });
          for (const [value, text] of CONDITION_TYPE_OPTIONS) {
            typeSelect.createEl('option', { value, text });
          }
          const known = CONDITION_TYPE_OPTIONS.some(([value]) => value === condition.type);
          if (!known) condition.type = 'folder';
          typeSelect.value = condition.type;
          typeSelect.addEventListener('change', () => {
            condition.type = typeSelect.value;
            condition.values = [];
            renderConditions();
            touch();
          });

          if (condition.type === 'text') {
            const input = row.createEl('input', {
              cls: 'sr-input sr-ctx-cond-input',
              attr: { placeholder: '正文包含…' },
            });
            input.value = condition.values[0] ?? '';
            input.addEventListener('input', () => {
              const value = input.value.trim();
              condition.values = value ? [value] : [];
              touch();
            });
          } else if (condition.type === 'space') {
            comboField(row, {
              compact: true,
              cleanups: condCleanups,
              placeholder: '选择空间',
              kind: 'space',
              multiple: true,
              fallbackLabel: (value) => spaceLabels.get(value) || plugin?.getSpaceTitle?.(value) || value,
              transform: (value) => String(value ?? '').trim().replace(/^\/+|\/+$/g, ''),
              selected: condition.values,
              loadOptions: () =>
                getOptions('spaces-cond', () => readSpaceOptions(api, plugin, true)),
              onChange: (values) => {
                condition.values = [...new Set(values.filter(Boolean))];
                touch();
              },
            });
          } else {
            comboField(row, {
              compact: true,
              cleanups: condCleanups,
              placeholder: condition.type === 'folder' ? '选择文件夹' : '选择标签',
              kind: condition.type,
              multiple: condition.type === 'tag',
              clearable: condition.type === 'folder',
              allowCustom: condition.type === 'tag',
              transform: (value) => {
                const text = String(value ?? '').trim();
                if (!text) return '';
                if (condition.type === 'tag') return text.startsWith('#') ? text : '#' + text;
                return text.endsWith('/') ? text : text + '/';
              },
              selected: condition.values,
              loadOptions: () =>
                condition.type === 'folder'
                  ? getOptions('folders-cond', () => readFolderOptions(api, false))
                  : getOptions('tags', () => readTagOptions(api)),
              onChange: (values) => {
                condition.values = [...new Set(values.filter(Boolean))];
                touch();
              },
            });
          }

          const negate = row.createEl('label', { cls: 'sr-ctx-cond-negate' });
          const negateBox = negate.createEl('input');
          negateBox.type = 'checkbox';
          negateBox.checked = condition.negate === true;
          negateBox.addEventListener('change', () => {
            condition.negate = negateBox.checked;
            touch();
          });
          negate.createSpan({ text: '排除' });

          const removeCond = row.createEl('button', {
            cls: 'sr-btn is-ghost sr-ctx-cond-remove',
            text: '×',
            attr: { title: '删除条件' },
          });
          removeCond.addEventListener('click', () => {
            rule.match.items.splice(condIndex, 1);
            renderConditions();
            touch();
          });
        });
      };

      addCondBtn.addEventListener('click', () => {
        rule.match.items.push({ type: 'folder', values: [], negate: false });
        renderConditions();
        markDirty();
      });
      renderConditions();

      // ---------- 结果 ----------
      const resultsBlock = card.createDiv({ cls: 'sr-ctx-block' });
      const resultsHead = resultsBlock.createDiv({ cls: 'sr-ctx-block-head' });
      resultsHead.createDiv({ cls: 'sr-ctx-block-title', text: '结果' });
      const grid = resultsBlock.createDiv({ cls: 'sr-ctx-grid' });

      comboField(grid, {
        label: '侧栏组件',
        placeholder: '点击选择组件（可多选）',
        kind: 'sidebar',
        multiple: true,
        wide: true,
        autoLoad: true,
        selected: (rule.sidebar ?? []).map(sidebarValue),
        loadOptions: () =>
          getOptions('sidebar', async () =>
            readSidebarOptions(api, plugin, await getOptions('spaces', () => readSpaceOptions(api, plugin))),
          ),
        onChange: (values) => {
          rule.sidebar = values
            .map((value) => splitSidebarValue(value, rule.space))
            .filter((entry) => entry.id);
          touch();
        },
      });
      comboField(grid, {
        label: 'CSS 片段',
        placeholder: '点击选择片段',
        kind: 'snippet',
        multiple: true,
        selected: rule.snippets ?? [],
        loadOptions: () => getOptions('snippets', () => readSnippetOptions(api)),
        onChange: (values) => {
          rule.snippets = values
            .map((value) => String(value).trim().replace(/\.css$/i, ''))
            .filter(Boolean);
          touch();
        },
      });
      const positionField = grid.createDiv({ cls: 'sr-ctx-field' });
      positionField.createDiv({ cls: 'sr-ctx-label', text: '侧栏位置' });
      const positionSelect = positionField.createEl('select', { cls: 'dropdown sr-ctx-position' });
      for (const [value, text] of POSITION_OPTIONS) {
        positionSelect.createEl('option', { value, text });
      }
      positionSelect.value = normalizeSidebarPosition(rule.position);
      positionSelect.addEventListener('change', () => {
        rule.position = positionSelect.value;
        touch();
      });
    });
  };

  addBtn.addEventListener('click', () => {
    const base = 'rule-' + Date.now().toString(36);
    let id = base;
    let n = 2;
    while (rules.some((rule) => rule.id === id)) id = base + '-' + n++;
    rules.push({
      id,
      name: '新规则',
      enabled: true,
      space: 'home',
      position: DEFAULT_SIDEBAR_POSITION,
      match: { mode: 'all', items: [] },
      sidebar: [],
      snippets: [],
    });
    renderList();
    markDirty();
  });

  saveBtn.addEventListener('click', () => {
    void save();
  });

  reloadBtn.addEventListener('click', () => {
    void (async () => {
      optionCache.clear();
      rules = await readRules(api);
      renderList();
      saveBtn.setText('保存规则');
      status.setText('已重新读取规则与可选项。');
    })();
  });

  const save = async () => {
    const seen = new Set();
    for (const rule of rules) {
      let id = String(rule.id || rule.name || 'rule').trim() || 'rule';
      const base = id;
      let n = 2;
      while (seen.has(id)) id = `${base}-${n++}`;
      seen.add(id);
      rule.id = id;
    }
    try {
      await writeRules(api, rules);
      let note = '';
      try {
        // 旧版「智能侧栏」把组件嵌进宿主视图；现在由后台服务写真实侧栏绑定，留着会重复显示。
        const bindings = plugin?.getSidebarBindings?.() ?? [];
        const next = bindings.filter(
          (binding) => !(binding?.space === 'home' && binding?.id === 'smart-sidebar'),
        );
        if (next.length !== bindings.length && typeof plugin?.setSidebarBindings === 'function') {
          await plugin.setSidebarBindings(next);
          note = '，并已移除旧的「智能侧栏」绑定';
        }
      } catch (err) {
        console.warn('[context-settings] 清理旧侧栏绑定失败', err);
      }
      saveBtn.setText('保存规则');
      status.setText('已保存，后台服务会自动重载' + note + '。');
    } catch (err) {
      console.error('[context-settings] 保存失败', err);
      status.setText('保存失败：' + String(err?.message ?? err));
    }
  };

  const showStatus = (payload) => {
    if (!status.isConnected) return;
    if (payload?.id) {
      status.setText(`已命中：${payload.name || payload.id} · ${payload.file || '当前笔记'}`);
    }
  };

  if (plugin?.busOn) {
    api.effect(plugin.busOn('system', 'context:applied', showStatus));
    api.effect(
      plugin.busOn('system', 'context:cleared', () => {
        if (status.isConnected) status.setText('当前笔记未命中任何规则。');
      }),
    );
    plugin.busEmit?.('system', 'context:ping');
  }

  renderList();
  saveBtn.setText('保存规则');
}
