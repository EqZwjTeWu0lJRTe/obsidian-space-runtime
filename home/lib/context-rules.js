// context-rules.js — 上下文触发器的规则读写与匹配（纯逻辑，服务与设置面板共用）

const str = (value) => (typeof value === 'string' ? value.trim() : '');

const asArray = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.split(/[\s,，]+/);
  return [];
};

const normalizeTag = (value) => {
  const tag = str(value);
  if (!tag) return '';
  return tag.startsWith('#') ? tag : '#' + tag;
};

const normalizeTags = (value) => {
  const out = [];
  for (const raw of asArray(value)) {
    const tag = normalizeTag(raw);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
};

export const CONDITION_TYPES = ['space', 'folder', 'tag', 'text'];

/** 侧栏停靠位置，与内核 SidebarPosition 保持一致。 */
export const SIDEBAR_POSITIONS = [
  'left',
  'left-top',
  'left-bottom',
  'right',
  'right-top',
  'right-bottom',
];

export const DEFAULT_SIDEBAR_POSITION = 'right-top';

export const normalizeSidebarPosition = (value) =>
  SIDEBAR_POSITIONS.includes(value) ? value : DEFAULT_SIDEBAR_POSITION;

/** 文件夹统一留尾斜杠，标签统一带 #，其余去空白。 */
const normalizeValues = (type, raw) => {
  if (type === 'tag') return normalizeTags(raw);
  const out = [];
  for (const item of asArray(raw)) {
    let value = str(item);
    if (!value) continue;
    if (type === 'folder' && !value.endsWith('/')) value += '/';
    if (type === 'space') value = value.replace(/^\/+|\/+$/g, '');
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
};

const normalizeCondition = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const type = str(raw.type).toLowerCase();
  if (!CONDITION_TYPES.includes(type)) return null;
  const values = normalizeValues(type, raw.values ?? raw.value);
  if (values.length === 0) return null;
  return { type, values, negate: raw.negate === true || raw.not === true };
};

/** 新格式 { mode:'all'|'any', items:[...] }；旧格式 { folder, tags, hasText } 自动迁移。 */
const normalizeMatch = (raw) => {
  const source = raw && typeof raw === 'object' ? raw : {};
  const items = [];
  if (Array.isArray(source.items)) {
    for (const entry of source.items) {
      const item = normalizeCondition(entry);
      if (item) items.push(item);
    }
  } else {
    const folders = normalizeValues('folder', source.folder);
    if (folders.length) items.push({ type: 'folder', values: folders, negate: false });
    const tags = normalizeValues('tag', source.tags ?? source.tag);
    if (tags.length) items.push({ type: 'tag', values: tags, negate: false });
    const hasText = str(source.hasText);
    if (hasText) items.push({ type: 'text', values: [hasText], negate: false });
  }
  return { mode: source.mode === 'any' ? 'any' : 'all', items };
};

export function rulesPath(api) {
  const home = api.system?.settings?.get?.()?.homePath ?? 'home';
  return `${home}/system/context-rules.json`;
}

export function resolveSidebar(rule) {
  const fallbackSpace = str(rule?.space) || 'home';
  const raw = asArray(rule?.sidebar ?? rule?.sidebarWidgets);
  const out = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const value = entry.trim();
      if (!value) continue;
      const slash = value.indexOf('/');
      if (slash > 0) out.push({ space: value.slice(0, slash), id: value.slice(slash + 1) });
      else out.push({ space: fallbackSpace, id: value });
      continue;
    }
    if (entry && typeof entry === 'object') {
      const id = str(entry.id);
      if (!id) continue;
      out.push({ space: str(entry.space) || fallbackSpace, id });
    }
  }
  return out;
}

export function normalizeRule(raw) {
  const match = raw?.match && typeof raw.match === 'object' ? raw.match : {};
  const name = str(raw?.name) || str(raw?.id) || '未命名规则';
  return {
    id: str(raw?.id) || name,
    name,
    enabled: raw?.enabled !== false,
    space: str(raw?.space) || 'home',
    position: normalizeSidebarPosition(raw?.position),
    match: normalizeMatch(match),
    sidebar: resolveSidebar(raw),
    snippets: asArray(raw?.snippets ?? raw?.cssSnippets)
      .map((item) => str(item).replace(/\.css$/i, ''))
      .filter(Boolean),
  };
}

export async function readRules(api) {
  const adapter = api.app.vault.adapter;
  const path = rulesPath(api);
  try {
    if (!(await adapter.exists(path))) return [];
    const raw = await adapter.read(path);
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter((item) => item && typeof item === 'object').map(normalizeRule);
  } catch (err) {
    console.warn('[context-rules] 读取失败', err);
    return [];
  }
}

export async function writeRules(api, rules) {
  const adapter = api.app.vault.adapter;
  const path = rulesPath(api);
  const dir = path.slice(0, path.lastIndexOf('/'));
  if (dir && !(await adapter.exists(dir))) await api.app.vault.createFolder(dir);
  await adapter.write(path, JSON.stringify(rules.map(normalizeRule), null, 2) + '\n');
}

export function fileTags(api, file) {
  const tags = new Set();
  const add = (value) => {
    const tag = normalizeTag(value);
    if (tag) tags.add(tag);
  };
  const cache = api.app.metadataCache.getFileCache?.(file) ?? null;
  const frontmatter = cache?.frontmatter ?? {};
  const raw = frontmatter.tags ?? frontmatter.tag;
  if (Array.isArray(raw)) raw.forEach(add);
  else if (raw) String(raw).split(/[\s,，]+/).forEach(add);
  for (const item of cache?.tags ?? []) add(item.tag);
  return tags;
}

/**
 * 规则命中：每个条件是一个叶子；条件内多个值取「或」，
 * 条件之间按 mode 取「与」/「或」，negate 反转该条件。无有效条件视为始终命中。
 * `spaceId` 为当前空间；空间缺失时该条件不命中（排除也不命中）。
 */
export async function matchRule(api, rule, file, spaceId = null) {
  const match = normalizeMatch(rule?.match);
  const items = match.items;
  if (items.length === 0) return true;

  const path = file?.path ?? '';
  const needText = Boolean(file) && items.some((item) => item.type === 'text');
  const text = needText ? await api.app.vault.cachedRead(file).catch(() => '') : '';
  let tags = null;

  const hit = (item) => {
    if (item.type === 'space') {
      return Boolean(spaceId) && item.values.includes(spaceId);
    }
    if (!file) return false;
    if (item.type === 'folder') {
      return item.values.some((value) => {
        const folder = value.replace(/\/+$/, '');
        return Boolean(folder) && (path === folder || path.startsWith(folder + '/'));
      });
    }
    if (item.type === 'tag') {
      tags ??= fileTags(api, file);
      return item.values.some((want) =>
        [...tags].some((tag) => tag === want || tag.startsWith(want + '/')),
      );
    }
    if (item.type === 'text') {
      return item.values.some((value) => text.includes(value));
    }
    return false;
  };

  const evaluate = (item) => {
    // 没有可判定的上下文时整条条件按不命中处理，排除也不该凭空成立。
    if (item.type === 'space' ? !spaceId : !file) return false;
    const matched = hit(item);
    return item.negate ? !matched : matched;
  };

  return match.mode === 'any' ? items.some(evaluate) : items.every(evaluate);
}

const describeCondition = (item, spaceLabels) => {
  let body;
  if (item.type === 'space') {
    const label = (value) => spaceLabels?.get?.(value) ?? value;
    body = '空间 ' + item.values.map(label).join(' 或 ');
  } else if (item.type === 'folder') body = '文件夹 ' + item.values.join(' 或 ');
  else if (item.type === 'tag') body = '标签 ' + item.values.join(' 或 ');
  else body = '正文含' + item.values.map((value) => '「' + value + '」').join(' 或 ');
  return (item.negate ? '排除 ' : '') + body;
};

export function describeMatch(rule, spaceLabels = null) {
  const match = normalizeMatch(rule?.match);
  if (match.items.length === 0) return '始终匹配';
  return match.items
    .map((item) => describeCondition(item, spaceLabels))
    .join(match.mode === 'any' ? ' 或 ' : ' 与 ');
}
