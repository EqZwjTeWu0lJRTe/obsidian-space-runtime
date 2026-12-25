// bitable.js — 通用多维表格（SQLite / sql.js 驱动）
//
// 对标飞书多维表格：**一个 base（= 本空间）里放多张「数据表」**，每张表一个标签页。
// 每张表有自己的列（9 种类型：文本/数字/勾选/单选/多选/日期/链接/邮箱/电话）、行，
// 以及：表头菜单（改名/改类型/左插/右插/隐藏/钉住/删除）、列宽拖拽、列重排、
// 按类型行内编辑、点表头排序、搜索；工具条还有「字段」面板（统一显隐，飞书式）与
// 「筛选」面板（条件树：条件可嵌套成组，每组各选「且/或」，按类型给运算符）。顶部还有「视图」标签栏（对标飞书）：
// 当前视图的筛选/排序/搜索作为命名视图存进 `_views.config`，默认视图「全部」不可删除。
// 仍兼作 home/lib/vendor 里 sql.js 的端到端测试。
//
// 存储：内存里是真正的 SQLite 库（sql.js）；落盘成 vault 内的真实 `.db` 文件——
//       `<home>/spaces/<当前空间>/data.db`（二进制），每次变更防抖写回、挂载时读回。
//       物理布局：`_tables`=数据表清单；`_cols`=各表的列（带 table_id）；每张逻辑表对应
//       一张真 SQL 表 `d<表id>`（列名是全局唯一的 `c<列id>`）——表与表列空间互不干扰。
//       列的类型/选项/格式/宽度/显隐/钉住等元数据存在 `_cols.meta`（JSON 文本）；
//       命名视图（各自一份筛选/排序/搜索）存在 `_views`（config 是 JSON）。
//       当前表 id、当前视图 id 存 api.settings（纯 UI 状态，不是数据）。旧版单表库首次挂载自动迁移。
//       更旧的版本曾把 DB 以 base64 存在 api.settings，首次挂载同样会自动迁移到文件。
import loadSql from 'lib/vendor/sqljs.js';

// 列类型：label 用于菜单/徽标，sql 是该列在物理表 d<表id> 里的 SQLite 存储类型（动态类型，写入时实际值决定）。
const TYPES = {
	text: { label: '文本', sql: 'TEXT' },
	number: { label: '数字', sql: 'REAL' },
	checkbox: { label: '勾选', sql: 'INTEGER' },
	select: { label: '单选', sql: 'TEXT' },
	multiselect: { label: '多选', sql: 'TEXT' },
	date: { label: '日期', sql: 'TEXT' },
	url: { label: '链接', sql: 'TEXT' },
	email: { label: '邮箱', sql: 'TEXT' },
	phone: { label: '电话', sql: 'TEXT' },
};
const TYPE_KEYS = Object.keys(TYPES);

// 筛选运算符：op -> { label, noValue? }（noValue：不需要填值，如「为空」「已勾选」）
const FILTER_OPS = {
	contains: { label: '包含' },
	notContains: { label: '不包含' },
	is: { label: '是' },
	isNot: { label: '不是' },
	isEmpty: { label: '为空', noValue: true },
	isNotEmpty: { label: '不为空', noValue: true },
	eq: { label: '=' },
	neq: { label: '≠' },
	gt: { label: '>' },
	gte: { label: '≥' },
	lt: { label: '<' },
	lte: { label: '≤' },
	before: { label: '早于' },
	after: { label: '晚于' },
	onOrBefore: { label: '不晚于' },
	onOrAfter: { label: '不早于' },
	// 相对日期：不用填值，按「今天」现算（每次求值都用当前日期，不把结果固化进条件）
	isToday: { label: '是今天', noValue: true },
	isThisWeek: { label: '本周', noValue: true },
	isThisMonth: { label: '本月', noValue: true },
	last7Days: { label: '过去 7 天', noValue: true },
	last30Days: { label: '过去 30 天', noValue: true },
	checked: { label: '已勾选', noValue: true },
	unchecked: { label: '未勾选', noValue: true },
};
// 各列类型可用的运算符（顺序即下拉顺序，首个为默认）
const OPS_BY_TYPE = {
	text: ['contains', 'notContains', 'is', 'isNot', 'isEmpty', 'isNotEmpty'],
	url: ['contains', 'notContains', 'is', 'isNot', 'isEmpty', 'isNotEmpty'],
	email: ['contains', 'notContains', 'is', 'isNot', 'isEmpty', 'isNotEmpty'],
	phone: ['contains', 'notContains', 'is', 'isNot', 'isEmpty', 'isNotEmpty'],
	number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'isEmpty', 'isNotEmpty'],
	date: ['is', 'before', 'after', 'onOrBefore', 'onOrAfter', 'isToday', 'isThisWeek', 'isThisMonth', 'last7Days', 'last30Days', 'isEmpty', 'isNotEmpty'],
	checkbox: ['checked', 'unchecked'],
	select: ['is', 'isNot', 'isEmpty', 'isNotEmpty'],
	multiselect: ['contains', 'notContains', 'isEmpty', 'isNotEmpty'],
};
function opsFor(type) {
	return OPS_BY_TYPE[type] || OPS_BY_TYPE.text;
}
function opNeedsValue(op) {
	const o = FILTER_OPS[op];
	return !(o && o.noValue);
}

// 筛选条件树：节点要么是条件 { type:'condition', field, op, value }，
// 要么是组 { type:'group', op:'and'|'or', children:[] }。根永远是组（可嵌套）。
const MAX_GROUP_DEPTH = 3; // 根组算第 1 层，最多再嵌 2 层（防手滑套娃）
function newGroup(op) {
	return { type: 'group', op: op === 'or' ? 'or' : 'and', children: [] };
}
function newCond(field, op, value) {
	return { type: 'condition', field, op, value: value == null ? '' : value };
}
// 把存在 _views.config 里的任意结构清洗成合法条件树；兼容旧的平铺 { filters, filterLogic }。
function sanitizeNode(n) {
	if (!n || typeof n !== 'object') return null;
	if (n.type === 'condition') {
		return newCond(String(n.field == null ? n.key || '' : n.field), String(n.op || ''), n.value == null ? '' : n.value);
	}
	const g = newGroup(n.op);
	const kids = Array.isArray(n.children) ? n.children : [];
	for (const k of kids) {
		const s = sanitizeNode(k);
		if (s) g.children.push(s);
	}
	return g;
}
function normalizeFilter(cfg) {
	const src = cfg && typeof cfg === 'object' ? cfg : {};
	if (src.filter && typeof src.filter === 'object' && src.filter.type) return sanitizeNode(src.filter);
	if (Array.isArray(src.filters)) {
		const g = newGroup(src.filterLogic === 'or' ? 'or' : 'and');
		for (const f of src.filters) {
			if (f && typeof f === 'object') g.children.push(newCond(String(f.key || ''), String(f.op || ''), f.value == null ? '' : f.value));
		}
		return g;
	}
	return newGroup('and');
}

// 相对日期：日期列存的是 'YYYY-MM-DD'，本地时区。这些只做字符串比较（字典序即时间序）。
function ymd(d) {
	return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function todayStr() {
	return ymd(new Date());
}
function shiftDaysStr(s, n) {
	const p = String(s).split('-').map(Number);
	const d = new Date(p[0], (p[1] || 1) - 1, p[2] || 1);
	d.setDate(d.getDate() + n);
	return ymd(d);
}
function weekRange() {
	// 以周一为一周之始；返回 [周一, 周日] 的 'YYYY-MM-DD'
	const d = new Date();
	const dow = (d.getDay() + 6) % 7; // 周一=0 … 周日=6
	const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
	const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
	return [ymd(mon), ymd(sun)];
}

const MIGRATE_KEY = 'db'; // 旧版 api.settings 里的 base64 键（仅用于一次性迁移）
const KEY_RE = /^c\d+$/; // 合法 SQL 列标识（生成式，绝不含用户输入）
const DEFAULT_W = 140; // 新列默认宽度（px）

// 选项色板：数据色用字面值（不借 --sr-*，见 DEV_NOTES）。
const PALETTE = ['#e57373', '#f0995e', '#e8c94a', '#7bc47f', '#5bb5c6', '#7f8fe0', '#c78fd6', '#9aa4b2'];

function b64ToBytes(b64) {
	const s = atob(b64);
	const u8 = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
	return u8;
}
function toArrayBuffer(u8) {
	return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}
function parseColor(s) {
	if (!s) return null;
	const m = /^rgba?\(([^)]+)\)$/.exec(s);
	if (!m) return null;
	const p = m[1].split(',').map((x) => parseFloat(x));
	if (p.length < 3) return null;
	return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
}
function parseArr(raw) {
	if (raw == null) return [];
	if (Array.isArray(raw)) return raw.map(String);
	const s = String(raw);
	if (!s) return [];
	if (s.charAt(0) === '[') {
		try {
			const a = JSON.parse(s);
			if (Array.isArray(a)) return a.map(String);
		} catch (e) {
			/* 当作普通文本 */
		}
	}
	return [s];
}
function hashColor(s) {
	let h = 0;
	for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
	return PALETTE[h % PALETTE.length];
}
function fmtNumber(raw, f) {
	if (raw == null || raw === '') return '';
	const n = Number(raw);
	if (!isFinite(n)) return String(raw);
	const opts = { useGrouping: !!(f && f.thousands) };
	if (f && Number.isInteger(f.decimals)) {
		opts.minimumFractionDigits = f.decimals;
		opts.maximumFractionDigits = f.decimals;
	}
	let s = new Intl.NumberFormat(undefined, opts).format(n);
	if (f && f.prefix) s = f.prefix + s;
	if (f && f.suffix) s = s + f.suffix;
	return s;
}
function fmtDate(raw) {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw));
	if (!m) return String(raw);
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	if (isNaN(d.getTime())) return String(raw);
	return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
function normalizeUrl(u) {
	if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
	return 'https://' + u;
}

const CSS = `
.sr-bitable { position:relative; display:flex; flex-direction:column; gap:8px; height:100%; min-height:0;
  font-size:var(--bt-font, var(--font-ui-small)); color:var(--ek-ink); }
.sr-bitable .bt-toolbar { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
/* 数据表标签栏（对标飞书的多表切换） */
.sr-bitable .bt-tabs { display:flex; align-items:center; gap:4px; flex-wrap:wrap;
  padding-top:var(--bt-topbar, 0px);
  border-bottom:1px solid var(--ek-line); padding-bottom:4px; }
.sr-bitable .bt-tab { display:flex; align-items:center; gap:2px; padding:2px 10px;
  max-width:220px; border-radius:var(--ek-radius); border:1px solid transparent;
  cursor:pointer; color:var(--ek-ink-3); }
.sr-bitable .bt-tab:hover { background:var(--ek-hover); color:var(--ek-ink); }
.sr-bitable .bt-tab.is-active { background:var(--ek-hover); border-color:var(--ek-line);
  color:var(--ek-ink); font-weight:600; }
.sr-bitable .bt-tab-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sr-bitable .bt-tab-add { border:0; background:transparent; color:var(--ek-ink-3);
  padding:2px 8px; border-radius:var(--ek-radius); font-size:1.05em; }
.sr-bitable .bt-tab-add:hover { background:var(--ek-hover); color:var(--ek-ink); }
.sr-bitable .bt-tab-rename { width:110px; border:0; background:transparent; color:inherit;
  font:inherit; padding:0; }
/* 视图标签栏（对标飞书：每张表的命名视图，默认视图「全部」不可删） */
.sr-bitable .bt-views { display:flex; align-items:center; gap:3px; flex-wrap:wrap; padding-bottom:2px; }
.sr-bitable .bt-view { display:flex; align-items:center; gap:2px; padding:1px 9px; max-width:180px;
  border-radius:var(--ek-radius); cursor:pointer; color:var(--ek-ink-3); font-size:.92em; }
.sr-bitable .bt-view:hover { background:var(--ek-hover); color:var(--ek-ink); }
.sr-bitable .bt-view.is-active { background:var(--ek-hover); color:var(--ek-ink); font-weight:600;
  box-shadow:inset 0 0 0 1px var(--ek-line); }
.sr-bitable .bt-view-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sr-bitable .bt-view-add { border:0; background:transparent; color:var(--ek-ink-3);
  padding:1px 7px; border-radius:var(--ek-radius); font-size:1.05em; }
.sr-bitable .bt-view-add:hover { background:var(--ek-hover); color:var(--ek-ink); }
.sr-bitable .bt-view-rename { width:100px; border:0; background:transparent; color:inherit;
  font:inherit; padding:0; }
.sr-bitable .bt-spacer { flex:1 1 auto; }
.sr-bitable button { cursor:pointer; }
.sr-bitable .bt-btn { padding:3px 10px; border-radius:6px; border:1px solid var(--ek-line);
  background:var(--ek-paper); color:var(--ek-ink); }
.sr-bitable .bt-btn:hover { background:var(--ek-hover); }
.sr-bitable .bt-btn.is-primary { background:var(--ek-accent); color:var(--ek-on-accent); border-color:transparent; }
.sr-bitable .bt-input-c { padding:3px 8px; border-radius:6px; border:1px solid var(--ek-line);
  background:transparent; color:var(--ek-ink); }
.sr-bitable .bt-search { padding:3px 8px; border-radius:6px; border:1px solid var(--ek-line);
  background:transparent; color:var(--ek-ink); width:140px; }
.sr-bitable .bt-scroll { flex:1 1 auto; min-height:0; overflow:auto; }
.sr-bitable table.bt-table { border-collapse:collapse; table-layout:fixed; width:100%; }
/* 表格：保留横线 + 纵线；内距调到「文字刚好撑满、不拥挤」 */
.sr-bitable th, .sr-bitable td { border-bottom:1px solid var(--ek-line);
  border-right:1px solid var(--ek-line); padding:var(--bt-cell-py,4px) var(--bt-cell-px,10px);
  text-align:center; vertical-align:middle; }
.sr-bitable col.bt-col-idx { width:var(--bt-idx-w,36px); }
.sr-bitable th:last-child, .sr-bitable td:last-child { border-right:0; }
.sr-bitable tbody tr:hover td:not(.is-pin):not(.bt-idx):not(.bt-group-cell) {
  background:color-mix(in srgb, var(--ek-ink) 4%, var(--bt-bg,var(--ek-paper))); }
.sr-bitable thead th { position:sticky; top:0; z-index:3; background:var(--bt-bg,var(--ek-paper));
  border-bottom:0; box-shadow:inset 0 -1px 0 var(--ek-line); white-space:nowrap; }
.sr-bitable thead th.is-pin { z-index:4;
  box-shadow:inset 0 -1px 0 var(--ek-line), inset -1px 0 0 var(--ek-line); }
.sr-bitable .bt-idx { position:sticky; left:0; z-index:2; background:var(--bt-bg,var(--ek-paper));
  border-right:0; box-shadow:inset -1px 0 0 var(--ek-line); color:var(--ek-ink-3);
  font-size:.85em; text-align:center; }
.sr-bitable thead .bt-idx { z-index:4;
  box-shadow:inset 0 -1px 0 var(--ek-line), inset -1px 0 0 var(--ek-line); }
.sr-bitable tbody td.is-pin { position:sticky; z-index:2; background:var(--bt-bg,var(--ek-paper));
  border-right:0; box-shadow:inset -1px 0 0 var(--ek-line); }
.sr-bitable th.bt-act-th { z-index:3; }
.sr-bitable .bt-fill-th, .sr-bitable .bt-fill { border-bottom:1px solid var(--ek-line); }
.sr-bitable thead .bt-fill-th { background:var(--bt-bg,var(--ek-paper)); }
.sr-bitable .bt-th-inner { display:flex; align-items:center; justify-content:center; gap:5px; }
.sr-bitable .bt-th-icon { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center;
  width:1em; height:1em; color:var(--ek-ink-3); opacity:.75; }
.sr-bitable .bt-th-icon svg { width:.95em; height:.95em; }
.sr-bitable .bt-th-label { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis;
  text-align:center; cursor:default; font-weight:500; user-select:none; }
.sr-bitable th.is-sorted .bt-th-label { color:var(--ek-accent); }
.sr-bitable .bt-sort { flex:0 0 auto; color:var(--ek-accent); font-size:.85em; }
.sr-bitable .bt-resizer { position:absolute; top:0; right:-3px; width:7px; height:100%;
  cursor:col-resize; z-index:1; }
.sr-bitable .bt-resizer:hover { background:color-mix(in srgb, var(--ek-accent) 40%, transparent); }
.sr-bitable.is-dragging { cursor:grabbing; user-select:none; }
.sr-bitable .bt-dropline { position:absolute; z-index:25; width:2px; background:var(--ek-accent);
  pointer-events:none; }
.sr-bitable .bt-chip { display:inline-block; margin:0 3px 1px 0; padding:1px 8px; border-radius:999px;
  font-size:var(--bt-chip-font, var(--font-smallest)); line-height:1.5; color:var(--ek-ink); }
/* 单元格里的芯片：单行、超宽截断，避免撑高行 */
.sr-bitable td .bt-chip { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; vertical-align:middle; }
.sr-bitable td.bt-multi-cell { white-space:nowrap; }
.sr-bitable .bt-chip-more { display:inline-block; margin:0 2px 1px 0; padding:1px 7px; border-radius:999px;
  font-size:var(--bt-chip-font, var(--font-smallest)); line-height:1.5; color:var(--ek-ink-3);
  background:var(--ek-hover); }
.sr-bitable .bt-cell-text { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  padding-left:var(--bt-text-px,0px); padding-right:var(--bt-text-px,0px); }
.sr-bitable .bt-cell-empty { color:var(--ek-ink-3); opacity:.55; }
.sr-bitable .bt-link { color:var(--ek-accent); text-decoration:none;
  overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block;
  padding-left:var(--bt-text-px,0px); padding-right:var(--bt-text-px,0px); }
.sr-bitable .bt-link:hover { text-decoration:underline; }
.sr-bitable .bt-input, .sr-bitable .bt-rename { width:100%; border:0; background:transparent;
  color:inherit; font:inherit; padding:2px 4px; border-radius:4px; }
.sr-bitable .bt-input:focus, .sr-bitable .bt-rename:focus {
  outline:1px solid var(--ek-accent); background:var(--ek-hover); }
.sr-bitable .bt-empty { color:var(--ek-ink-3); text-align:center; padding:16px; }
.sr-bitable .bt-status { color:var(--ek-ink-3); font-size:.85em; }
.sr-bitable .bt-status.is-error { color:var(--text-error); }
.sr-bitable .bt-row-del { border:0; background:transparent; color:var(--ek-ink-3);
  font-size:1em; line-height:1; padding:0 4px; border-radius:4px; }
.sr-bitable .bt-row-del:hover { color:var(--text-error); background:var(--ek-hover); }
/* 弹出菜单（本地实现，见 memos.js 的 showMenu 写法）。
   z-index 必须 > 抽屉(38)：详情抽屉里点单选/多选要开菜单，菜单若低于抽屉会被盖住 → 看起来「选项字段不能编辑」。dialog 40 仍在菜单之上。 */
.sr-bitable .bt-menu { position:absolute; z-index:39; min-width:180px; max-width:280px;
  max-height:min(60vh,420px); overflow:auto; padding:4px; background:var(--ek-paper);
  border:1px solid var(--ek-line); border-radius:var(--ek-radius);
  box-shadow:var(--shadow-s,0 4px 14px rgba(0,0,0,.16)); font-size:var(--font-smaller); }
.sr-bitable .bt-menu-item { display:flex; align-items:center; gap:8px; padding:5px 9px;
  border-radius:var(--ek-radius-sm); cursor:pointer; color:var(--ek-ink); }
.sr-bitable .bt-menu-item:hover { background:var(--ek-hover); }
.sr-bitable .bt-menu-item.is-active { color:var(--ek-accent); font-weight:600; }
.sr-bitable .bt-menu-item.is-danger { color:var(--text-error); }
.sr-bitable .bt-menu-text { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sr-bitable .bt-menu-caret { flex:0 0 auto; color:var(--ek-ink-3); }
.sr-bitable .bt-menu-dot { flex:0 0 auto; width:12px; height:12px; border-radius:50%; }
.sr-bitable .bt-menu-sep { height:1px; margin:4px 2px; background:var(--ek-line); }
.sr-bitable .bt-menu-label { padding:4px 9px 2px; color:var(--ek-ink-3); font-size:.85em; }
.sr-bitable .bt-menu-note { padding:4px 9px; color:var(--ek-ink-3); }
.sr-bitable .bt-menu-back { color:var(--ek-ink-3); }
.sr-bitable .bt-opt-row { display:flex; align-items:center; gap:6px; padding:2px 4px; }
.sr-bitable .bt-swatch { flex:0 0 auto; width:14px; height:14px; border-radius:4px;
  border:1px solid var(--ek-line); cursor:pointer; }
.sr-bitable .bt-opt-input { flex:1 1 auto; min-width:0; padding:2px 6px; border-radius:4px;
  border:1px solid var(--ek-line); background:transparent; color:var(--ek-ink); font:inherit; }
.sr-bitable .bt-opt-del { border:0; background:transparent; color:var(--ek-ink-3);
  padding:0 4px; border-radius:4px; }
.sr-bitable .bt-opt-del:hover { color:var(--text-error); background:var(--ek-hover); }
.sr-bitable .bt-fmt-preview { margin:2px 4px 6px; padding:4px 8px; border-radius:6px;
  background:var(--ek-hover); text-align:center; font-variant-numeric:tabular-nums; }
.sr-bitable .bt-fmt-row { display:flex; align-items:center; gap:8px; padding:2px 4px; }
.sr-bitable .bt-fmt-lab { flex:0 0 48px; color:var(--ek-ink-3); }
.sr-bitable .bt-fmt-row select, .sr-bitable .bt-fmt-row input[type=text] {
  flex:1 1 auto; min-width:0; padding:2px 6px; border-radius:4px;
  border:1px solid var(--ek-line); background:transparent; color:var(--ek-ink); }
.sr-bitable .bt-menu-check .bt-menu-text { cursor:pointer; }
/* 站内确认/输入框（Electron 把 prompt/confirm 阉了，自己造） */
.sr-bitable .bt-dialog { position:absolute; z-index:40; min-width:200px; padding:10px;
  background:var(--ek-paper); border:1px solid var(--ek-line); border-radius:var(--ek-radius);
  box-shadow:var(--shadow-s,0 6px 18px rgba(0,0,0,.2)); font-size:var(--font-smaller); color:var(--ek-ink); }
.sr-bitable .bt-dlg-msg { margin:0 0 8px; line-height:1.4; word-break:break-word; }
.sr-bitable input.bt-dlg-input { width:100%; box-sizing:border-box; padding:4px 8px; margin:0 0 8px;
  border:1px solid var(--ek-line); border-radius:6px; background:var(--bt-bg,transparent);
  color:var(--ek-ink); font:inherit; }
.sr-bitable input.bt-dlg-input:focus { border-color:var(--ek-accent); outline:none; }
.sr-bitable .bt-dlg-btns { display:flex; justify-content:flex-end; gap:6px; }
.sr-bitable .bt-toast { position:absolute; left:50%; bottom:14px; transform:translateX(-50%);
  z-index:50; padding:5px 14px; border-radius:20px; background:var(--ek-ink); color:var(--ek-paper);
  font-size:var(--font-smaller); opacity:.94; pointer-events:none; white-space:nowrap; }
/* 工具条上的「已生效」态（筛选/字段） */
.sr-bitable .bt-btn.is-active { background:var(--ek-accent); color:var(--ek-on-accent); border-color:transparent; }
/* 弹层「面板」（比菜单大、可含表单；与菜单/对话框同源定位） */
.sr-bitable .bt-panel { position:absolute; z-index:36; padding:8px; background:var(--ek-paper);
  border:1px solid var(--ek-line); border-radius:var(--ek-radius);
  box-shadow:var(--shadow-s,0 6px 18px rgba(0,0,0,.2)); font-size:var(--font-smaller); color:var(--ek-ink);
  max-height:min(72vh,520px); overflow:auto; }
.sr-bitable .bt-panel-head { display:flex; align-items:center; gap:8px; padding:2px 4px 8px; }
.sr-bitable .bt-panel-title { flex:1 1 auto; font-weight:600; }
.sr-bitable .bt-panel-act { border:0; background:transparent; color:var(--ek-accent);
  padding:2px 6px; border-radius:4px; font-size:inherit; cursor:pointer; }
.sr-bitable .bt-panel-act:hover { background:var(--ek-hover); }
.sr-bitable .bt-panel-foot { display:flex; gap:6px; padding:6px 2px 2px; }
/* 外观面板：每行「标签 + 滑杆 + 数值」，实时调单元格尺寸/字号 */
.sr-bitable .bt-appear-row { display:flex; align-items:center; gap:8px; padding:5px 4px; }
.sr-bitable .bt-appear-lab { flex:0 0 68px; color:var(--ek-ink); }
.sr-bitable .bt-appear-row input[type=range] { flex:1 1 auto; min-width:0; margin:0; }
.sr-bitable .bt-appear-val { flex:0 0 42px; text-align:right; color:var(--ek-ink-3);
  font-variant-numeric:tabular-nums; }
.sr-bitable .bt-appear-note { padding:2px 4px 6px; color:var(--ek-ink-3); font-size:.9em; line-height:1.4; }
/* 筛选条件行 */
.sr-bitable .bt-flt-logic { display:flex; align-items:center; gap:6px; padding:2px 4px 6px; color:var(--ek-ink-3); }
.sr-bitable .bt-flt-row { display:flex; align-items:center; gap:6px; padding:3px 2px; }
.sr-bitable .bt-flt-row select, .sr-bitable .bt-flt-row input { padding:2px 6px; border-radius:4px;
  border:1px solid var(--ek-line); background:transparent; color:var(--ek-ink); font:inherit; min-width:0; }
.sr-bitable .bt-flt-field { flex:0 0 92px; }
.sr-bitable .bt-flt-op { flex:0 0 88px; }
.sr-bitable .bt-flt-val { flex:1 1 auto; }
.sr-bitable .bt-flt-noval { color:var(--ek-ink-3); padding-left:4px; }
.sr-bitable .bt-flt-del { flex:0 0 auto; border:0; background:transparent; color:var(--ek-ink-3);
  padding:0 5px; border-radius:4px; font-size:1.1em; line-height:1; }
.sr-bitable .bt-flt-del:hover { color:var(--text-error); background:var(--ek-hover); }
.sr-bitable .bt-flt-empty { color:var(--ek-ink-3); padding:6px 4px; }
/* 条件组（可嵌套）：左侧竖线 + 缩进，一眼看出层级 */
.sr-bitable .bt-flt-group { border-left:2px solid var(--ek-line); margin:4px 0 4px 2px;
  padding:2px 0 2px 10px; }
.sr-bitable .bt-flt-ghead { display:flex; align-items:center; gap:6px; padding:2px 0 4px;
  color:var(--ek-ink-3); }
.sr-bitable .bt-flt-ghead select { padding:2px 6px; border-radius:4px; border:1px solid var(--ek-line);
  background:transparent; color:var(--ek-ink); }
.sr-bitable .bt-flt-gfoot { display:flex; gap:6px; padding:4px 2px 2px; }
.sr-bitable .bt-flt-gfoot .bt-btn { font-size:.9em; padding:2px 8px; }
.sr-bitable .bt-flt-logic select { padding:2px 6px; border-radius:4px; border:1px solid var(--ek-line);
  background:transparent; color:var(--ek-ink); font:inherit; }
/* 字段可见性行 */
.sr-bitable .bt-fld-row { display:flex; align-items:center; gap:8px; padding:4px 6px; border-radius:4px; cursor:pointer; }
.sr-bitable .bt-fld-row:hover { background:var(--ek-hover); }
.sr-bitable .bt-fld-eye { flex:0 0 auto; width:16px; height:16px; display:flex; align-items:center;
  justify-content:center; color:var(--ek-ink-3); }
.sr-bitable .bt-fld-eye svg { width:15px; height:15px; }
.sr-bitable .bt-fld-name { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sr-bitable .bt-fld-type { flex:0 0 auto; color:var(--ek-ink-3); font-size:.85em; }
.sr-bitable .bt-fld-gear { flex:0 0 auto; display:flex; align-items:center; color:var(--ek-ink-3);
  opacity:0; padding:0 2px; }
.sr-bitable .bt-fld-gear svg { width:14px; height:14px; }
.sr-bitable .bt-fld-row:hover .bt-fld-gear { opacity:.7; }
.sr-bitable .bt-fld-gear:hover { opacity:1 !important; color:var(--ek-ink); }
.sr-bitable .bt-fld-row.is-hidden .bt-fld-name { opacity:.5; }
.sr-bitable .bt-fld-row.is-hidden .bt-fld-eye { opacity:.45; }
/* 分组：整行 colspan 的组头，粘在表头正下方（top 由 --bt-thead-h 量得） */
.sr-bitable td.bt-group-cell { position:sticky; top:var(--bt-thead-h,0px); z-index:3;
  background:var(--bt-bg,var(--ek-paper)); cursor:pointer; user-select:none;
  box-shadow:inset 0 -1px 0 var(--ek-line); }
.sr-bitable td.bt-group-cell:hover { background:color-mix(in srgb, var(--bt-bg,var(--ek-paper)) 94%, var(--ek-ink)); }
.sr-bitable .bt-group-toggle { display:inline-block; width:12px; color:var(--ek-ink-3); }
.sr-bitable .bt-group-label { margin-left:2px; font-weight:600; }
.sr-bitable .bt-group-label.is-empty { font-weight:400; color:var(--ek-ink-3); opacity:.65; }
.sr-bitable .bt-group-count { margin-left:6px; color:var(--ek-ink-3); font-weight:400; font-size:.9em; }
/* 分组选择面板 */
.sr-bitable .bt-grp-row { display:flex; align-items:center; gap:8px; padding:4px 6px;
  border-radius:4px; cursor:pointer; }
.sr-bitable .bt-grp-row:hover { background:var(--ek-hover); }
.sr-bitable .bt-grp-row.is-active { color:var(--ek-accent); font-weight:600; }
.sr-bitable .bt-grp-name { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sr-bitable .bt-grp-type { flex:0 0 auto; color:var(--ek-ink-3); font-size:.85em; }
/* 记录详情：右侧滑出抽屉（可编辑，飞书式）。layer 裁掉 translateX 滑出部分，免得给 overflow:auto 的 el 撑出横向滚动条 */
.sr-bitable .bt-drawer-layer { position:absolute; inset:0; overflow:hidden; pointer-events:none; z-index:38; }
.sr-bitable .bt-drawer-mask { position:absolute; inset:0; z-index:37; background:rgba(0,0,0,.32);
  opacity:0; transition:opacity .16s ease; }
.sr-bitable .bt-drawer-layer.is-open .bt-drawer-mask { opacity:1; pointer-events:auto; }
.sr-bitable .bt-drawer { position:absolute; top:0; right:0; bottom:0; z-index:38; width:min(520px,94%);
  display:flex; flex-direction:column; background:var(--ek-paper);
  box-shadow:-10px 0 30px rgba(0,0,0,.16); transform:translateX(100%);
  transition:transform .2s cubic-bezier(.2,.7,.2,1); padding-top:var(--bt-topbar,0px); pointer-events:auto; }
.sr-bitable .bt-drawer-layer.is-open .bt-drawer { transform:none; }
.sr-bitable .bt-drawer-head { display:flex; align-items:flex-start; gap:8px; padding:16px 22px 8px; }
.sr-bitable .bt-drawer-titles { flex:1 1 auto; min-width:0; }
.sr-bitable .bt-drawer-title { font-size:1.16em; font-weight:600; line-height:1.35; overflow-wrap:anywhere; }
.sr-bitable .bt-drawer-sub { color:var(--ek-ink-3); font-size:.86em; margin-top:2px;
  overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sr-bitable .bt-drawer-close { flex:0 0 auto; border:0; background:transparent; color:var(--ek-ink-3);
  font-size:1.2em; line-height:1; padding:4px 8px; border-radius:6px; cursor:pointer; }
.sr-bitable .bt-drawer-close:hover { color:var(--text-error); background:var(--ek-hover); }
.sr-bitable .bt-drawer-body { flex:1 1 auto; min-height:0; overflow:auto; padding:8px 14px 20px; }
/* 字段行：左标签(定宽) + 右值；飞书式——无分隔线，纯靠留白与整行 hover 高亮区分 */
.sr-bitable .bt-detail-field { display:grid; grid-template-columns:132px minmax(0,1fr); gap:6px 14px;
  align-items:start; padding:11px 10px; border-radius:8px; }
.sr-bitable .bt-detail-field:hover { background:var(--ek-hover); }
.sr-bitable .bt-detail-label { display:flex; align-items:flex-start; gap:7px; color:var(--ek-ink-3);
  font-size:.92em; line-height:1.5; overflow-wrap:anywhere; padding-top:1px; }
.sr-bitable .bt-detail-icon { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center;
  width:1.05em; height:1.5em; color:var(--ek-ink-3); opacity:.8; }
.sr-bitable .bt-detail-icon svg { width:.95em; height:.95em; }
.sr-bitable .bt-detail-label-txt { flex:1 1 auto; min-width:0; }
.sr-bitable .bt-detail-value { min-width:0; line-height:1.5; }
.sr-bitable .bt-detail-text { white-space:pre-wrap; overflow-wrap:anywhere; }
.sr-bitable .bt-detail-link { overflow-wrap:anywhere; }
.sr-bitable .bt-detail-empty { color:var(--ek-ink-3); opacity:.55; }
/* 可编辑值：整行 hover 已给底色，值本身只给「可编辑」光标提示；单选/多选加 ▾ */
.sr-bitable .bt-detail-value.is-editable { cursor:text; }
/* 单选/多选 chip 去值「×」：hover 才显，避免默认就一排叉号 */
.sr-bitable .bt-chip.bt-chip-rm { display:inline-flex; align-items:center; gap:3px; padding-right:5px; }
.sr-bitable .bt-chip-x { cursor:pointer; opacity:0; margin-left:1px; font-size:.86em; line-height:1;
  border-radius:50%; padding:0 2px; }
.sr-bitable .bt-chip.bt-chip-rm:hover .bt-chip-x { opacity:.65; }
.sr-bitable .bt-chip-x:hover { opacity:1; }
/* 底部「N 个隐藏字段」折叠入口 */
.sr-bitable .bt-detail-hidden-toggle { color:var(--ek-ink-3); font-size:.9em; cursor:pointer;
  padding:8px 10px; border-radius:8px; user-select:none; }
.sr-bitable .bt-detail-hidden-toggle:hover { background:var(--ek-hover); color:var(--ek-ink); }
.sr-bitable .bt-detail-caret { color:var(--ek-ink-3); margin-left:6px; font-size:.8em; opacity:.7; }
.sr-bitable .bt-detail-edit { width:100%; box-sizing:border-box; font:inherit; color:var(--ek-ink);
  background:var(--ek-paper); border:1px solid var(--ek-accent); border-radius:6px; padding:5px 8px; }
.sr-bitable textarea.bt-detail-edit { min-height:3.4em; resize:vertical; }
/* 双链（markdown）在单元格/详情里的排版：压掉块级边距，内链随主题 */
.sr-bitable .bt-md { display:block; overflow-wrap:anywhere; }
.sr-bitable td .bt-cell-text.bt-md p { margin:0; }
.sr-bitable .bt-md > :first-child { margin-top:0; }
.sr-bitable .bt-md > :last-child { margin-bottom:0; }
.sr-bitable .bt-md a.internal-link { color:var(--ek-accent); text-decoration:none; cursor:pointer; }
.sr-bitable .bt-md a.internal-link:hover { text-decoration:underline; }
.sr-bitable .bt-md a.is-unresolved { opacity:.55; }
/* 行号可点开详情；动作列的 ↗ 悬停才出现（隐藏时必须 pointer-events:none，否则照样吃点击） */
.sr-bitable tbody td.bt-idx { cursor:pointer; }
.sr-bitable .bt-row-expand { border:0; background:transparent; color:var(--ek-ink-3);
  font-size:1em; line-height:1; padding:0 4px; border-radius:4px; cursor:pointer;
  opacity:0; pointer-events:none; }
.sr-bitable tbody tr:hover .bt-row-expand { opacity:1; pointer-events:auto; }
.sr-bitable .bt-row-expand:hover { color:var(--ek-accent); background:var(--ek-hover); }
@media (hover:none) { .sr-bitable .bt-row-expand { opacity:1; pointer-events:auto; } }
`;

export default {
	id: 'bitable',
	meta: {
		name: '多维表格',
		category: '数据',
		previewType: 'table',
		description: '支持自定义字段、视图、筛选与分组的多维表格，数据保存在本地 SQLite。',
	},
	// 重状态组件：排序/搜索/滚动/行内输入都不该被内核的「自动重挂」清掉。
	// 外部数据变化时保留 DOM 不动；要跨实例同步就自己订阅 api.bus（见 persist 后的 emit）。
	liveRefresh: false,
	async mount(el, api) {
		el.addClass('sr-bitable');
		api.css(CSS);

		const tabs = el.createDiv({ cls: 'bt-tabs' });
		const viewsEl = el.createDiv({ cls: 'bt-views' });
		const toolbar = el.createDiv({ cls: 'bt-toolbar' });
		const scroll = el.createDiv({ cls: 'bt-scroll' });
		const status = el.createDiv({ cls: 'bt-status' });
		status.setText('加载 SQLite（sql.js）…');

		// ---- 加载 sql.js（本 widget 的核心测试点：读 wasm 字节并实例化） ----
		let SQL;
		let loadMs = 0;
		try {
			const t0 = performance.now();
			SQL = await loadSql(api);
			loadMs = Math.round(performance.now() - t0);
		} catch (e) {
			console.error('[bitable] sql.js 加载失败', e);
			status.addClass('is-error');
			status.setText('sql.js 加载失败：' + (e && e.message ? e.message : String(e)));
			return;
		}

		// ---- DB 文件路径：<home>/spaces/<当前空间>/data.db（空间目录必然已存在，无需建目录） ----
		const srPlugin = api.getPlugin('space-runtime');
		const homeRoot = (srPlugin && srPlugin.settings && srPlugin.settings.homePath) || 'home';
		const DB_PATH = homeRoot + '/spaces/' + api.currentSpace() + '/data.db';

		// ---- 建 / 读取数据库：文件优先 → 旧 base64 迁移 → 空库 ----
		let TID = null; // 当前数据表 id（下面 createSchema 之后解析）
		let db = new SQL.Database();
		let migrated = false;
		const bytes = await readDbBytes();
		if (bytes) {
			try {
				db = new SQL.Database(bytes);
			} catch (e) {
				console.warn('[bitable] 读取 DB 文件失败，改用空库', e);
			}
		} else {
			const legacy = api.settings.get(MIGRATE_KEY, '');
			if (legacy) {
				try {
					db = new SQL.Database(b64ToBytes(legacy));
					migrated = true;
				} catch (e) {
					console.warn('[bitable] 迁移旧 base64 数据失败', e);
				}
			}
		}
		const schemaState = createSchema(); // 'fresh' | 'migrated' | 'ok'
		// 当前数据表：api.settings 里记的 id 若还在就用它，否则退回第一张
		TID = (() => {
			const all = tables();
			const saved = Number(api.settings.get('activeTableId', 0)) || 0;
			return all.some((t) => t.id === saved) ? saved : all[0].id;
		})();

		// ---- SQL 小工具（闭包持 db；q=查询成对象数组，run=写） ----
		function q(sql, params) {
			const stmt = db.prepare(sql);
			try {
				if (params && params.length) stmt.bind(params);
				const rows = [];
				while (stmt.step()) rows.push(stmt.getAsObject());
				return rows;
			} finally {
				stmt.free();
			}
		}
		function run(sql, params) {
			db.run(sql, params || []);
		}
		// ---- 逻辑「数据表」层：一个 db 里多张表；物理上每张逻辑表 = 一张真 SQL 表 d<id> ----
		// 写成函数声明（非 const 箭头）：createSchema() 在本行之前就被调用，函数声明才会提前提升。
		function DATA_T(tid) {
			return 'd' + tid; // tid 是数据库自增整数，拼进 SQL 安全
		}
		function tables() {
			return q('SELECT * FROM _tables ORDER BY pos, id');
		}
		function tableById(tid) {
			return q('SELECT * FROM _tables WHERE id=?', [tid])[0] || null;
		}
		function colsOf(tid) {
			return q('SELECT * FROM _cols WHERE table_id=? ORDER BY pos, id', [tid]);
		}
		function countRows(tid) {
			return q('SELECT COUNT(*) AS n FROM ' + DATA_T(tid))[0].n;
		}
		function createDataTable(tid) {
			run('CREATE TABLE IF NOT EXISTS ' + DATA_T(tid) + ' (id INTEGER PRIMARY KEY AUTOINCREMENT)');
		}
		function addTable(name) {
			const pos = q('SELECT IFNULL(MAX(pos),-1)+1 AS p FROM _tables')[0].p;
			run('INSERT INTO _tables (name,pos) VALUES (?,?)', [name, pos]);
			const tid = q('SELECT last_insert_rowid() AS id')[0].id;
			createDataTable(tid);
			ensureDefaultView(tid);
			return tid;
		}
		function renameTable(tid, name) {
			run('UPDATE _tables SET name=? WHERE id=?', [name, tid]);
		}
		function deleteTable(tid) {
			if (tables().length <= 1) return false; // 至少留一张
			run('DROP TABLE IF EXISTS ' + DATA_T(tid));
			run('DELETE FROM _cols WHERE table_id=?', [tid]);
			run('DELETE FROM _views WHERE table_id=?', [tid]);
			run('DELETE FROM _tables WHERE id=?', [tid]);
			applyTableOrder(tables()); // 压实 pos
			return true;
		}
		function duplicateTable(tid) {
			const src = tableById(tid);
			if (!src) return null;
			const ntid = addTable(src.name + ' 副本');
			const oldCols = colsOf(tid);
			for (const c of oldCols) {
				run('INSERT INTO _cols (table_id,key,label,type,pos,meta) VALUES (?,?,?,?,?,?)', [
					ntid,
					null,
					c.label,
					c.type,
					c.pos,
					c.meta,
				]);
				const nid = q('SELECT last_insert_rowid() AS id')[0].id;
				const nkey = 'c' + nid;
				run('ALTER TABLE ' + DATA_T(ntid) + ' ADD COLUMN ' + nkey + ' ' + (TYPES[c.type] ? TYPES[c.type].sql : 'TEXT'));
				run('UPDATE _cols SET key=? WHERE id=?', [nkey, nid]);
			}
			if (oldCols.length) {
				const sel = oldCols.map((c) => c.key).join(', ');
				const names = colsOf(ntid).map((c) => c.key).join(', ');
				run('INSERT INTO ' + DATA_T(ntid) + ' (' + names + ') SELECT ' + sel + ' FROM ' + DATA_T(tid));
			}
			// 视图一并复制（addTable 已给 ntid 建了默认视图，先清掉再照抄源表的）
			run('DELETE FROM _views WHERE table_id=?', [ntid]);
			const srcViews = viewsOf(tid);
			for (const v of srcViews) {
				run('INSERT INTO _views (table_id,name,pos,config) VALUES (?,?,?,?)', [ntid, v.name, v.pos, v.config]);
			}
			if (!srcViews.length) ensureDefaultView(ntid);
			return ntid;
		}
		function applyTableOrder(arr) {
			run('BEGIN');
			try {
				for (let i = 0; i < arr.length; i++) run('UPDATE _tables SET pos=? WHERE id=?', [i, arr[i].id]);
				run('COMMIT');
			} catch (e) {
				run('ROLLBACK');
				throw e;
			}
		}

		// ---- 视图层：每张表若干「命名视图」，各自记一份筛选/排序/搜索（config 是 JSON） ----
		// 约定：pos 最靠前（views[0]）的是默认视图，不可删除（这也是那张表始终存在的兜底视图）。
		function viewsOf(tid) {
			return q('SELECT * FROM _views WHERE table_id=? ORDER BY pos, id', [tid]);
		}
		function viewById(vid) {
			return q('SELECT * FROM _views WHERE id=?', [vid])[0] || null;
		}
		function ensureDefaultView(tid) {
			if (q('SELECT 1 FROM _views WHERE table_id=? LIMIT 1', [tid]).length) return false;
			run('INSERT INTO _views (table_id,name,pos,config) VALUES (?,?,?,?)', [tid, '全部', 0, null]);
			return true;
		}
		function addView(tid, name, config) {
			const pos = q('SELECT IFNULL(MAX(pos),-1)+1 AS p FROM _views WHERE table_id=?', [tid])[0].p;
			run('INSERT INTO _views (table_id,name,pos,config) VALUES (?,?,?,?)', [
				tid,
				name,
				pos,
				config ? JSON.stringify(config) : null,
			]);
			return q('SELECT last_insert_rowid() AS id')[0].id;
		}
		function renameView(vid, name) {
			run('UPDATE _views SET name=? WHERE id=?', [name, vid]);
		}
		function deleteView(vid) {
			run('DELETE FROM _views WHERE id=?', [vid]);
		}
		function setViewConfig(vid, cfg) {
			run('UPDATE _views SET config=? WHERE id=?', [cfg ? JSON.stringify(cfg) : null, vid]);
		}

		// 当前表 id（视图态；由 api.settings 记住）—— 声明在 mount 顶部，见 TID 初始化处
		function cols() {
			return colsOf(TID);
		}

		// 建表 / 迁移。返回 'fresh'（全新库，待 seed）/ 'migrated'（动过结构，需写回）/ 'ok'。
		function createSchema() {
			run('CREATE TABLE IF NOT EXISTS _tables (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, pos INTEGER NOT NULL, meta TEXT)');
			run(
				'CREATE TABLE IF NOT EXISTS _cols (id INTEGER PRIMARY KEY AUTOINCREMENT, table_id INTEGER, key TEXT UNIQUE, label TEXT NOT NULL, type TEXT NOT NULL, pos INTEGER NOT NULL, meta TEXT)'
			);
			run(
				'CREATE TABLE IF NOT EXISTS _views (id INTEGER PRIMARY KEY AUTOINCREMENT, table_id INTEGER NOT NULL, name TEXT NOT NULL, pos INTEGER NOT NULL, config TEXT)'
			);
			let migrated = false;
			// 旧 _cols 补列（table_id / meta）
			const colNames = q("SELECT name FROM pragma_table_info('_cols')").map((r) => r.name);
			if (colNames.indexOf('table_id') < 0) {
				run('ALTER TABLE _cols ADD COLUMN table_id INTEGER');
				migrated = true;
			}
			if (colNames.indexOf('meta') < 0) {
				run('ALTER TABLE _cols ADD COLUMN meta TEXT');
				migrated = true;
			}
			const phys = q("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
			let state = 'ok';
			if (!q('SELECT 1 FROM _tables LIMIT 1').length) {
				// 没有逻辑表：插一张默认表；若存在旧版单表 `_data`，把它整表改名成 d<tid>（不丢数据）
				run('INSERT INTO _tables (name,pos) VALUES (?,?)', ['表 1', 0]);
				const tid = q('SELECT last_insert_rowid() AS id')[0].id;
				if (phys.indexOf('_data') >= 0) {
					run('ALTER TABLE _data RENAME TO ' + DATA_T(tid));
					state = 'migrated';
				} else {
					state = 'fresh';
				}
				run('UPDATE _cols SET table_id=? WHERE table_id IS NULL', [tid]);
				console.info('[bitable] 已准备默认数据表 ' + DATA_T(tid));
			}
			let addedView = false;
			for (const t of tables()) {
				createDataTable(t.id); // 兜底：逻辑表必有物理表
				if (ensureDefaultView(t.id)) addedView = true; // 每张表至少一个视图（默认「全部」）
			}
			if (state !== 'ok') return state;
			return migrated || addedView ? 'migrated' : 'ok';
		}
		// meta 读写：JSON.parse 一律兜 null/失败；写入走 UPDATE（键恒为生成式 id，不进用户输入）。
		function metaOf(c) {
			if (!c.__m) {
				let m = null;
				try {
					m = c.meta ? JSON.parse(c.meta) : null;
				} catch (e) {
					m = null;
				}
				c.__m = m && typeof m === 'object' && !Array.isArray(m) ? m : {};
			}
			return c.__m;
		}
		function patchMeta(c, patch) {
			const m = Object.assign({}, metaOf(c), patch);
			c.__m = m;
			c.meta = JSON.stringify(m);
			run('UPDATE _cols SET meta=? WHERE id=?', [c.meta, c.id]);
			return m;
		}
		function addColumn(label, type, meta) {
			const t = TYPES[type] ? type : 'text';
			const pos = q('SELECT IFNULL(MAX(pos),-1)+1 AS p FROM _cols WHERE table_id=?', [TID])[0].p;
			run('INSERT INTO _cols (table_id,key,label,type,pos,meta) VALUES (?,?,?,?,?,?)', [
				TID,
				null,
				label,
				t,
				pos,
				meta ? JSON.stringify(meta) : null,
			]);
			const id = q('SELECT last_insert_rowid() AS id')[0].id;
			const key = 'c' + id;
			try {
				run('ALTER TABLE ' + DATA_T(TID) + ' ADD COLUMN ' + key + ' ' + TYPES[t].sql);
			} catch (e) {
				run('DELETE FROM _cols WHERE id=?', [id]);
				throw e;
			}
			run('UPDATE _cols SET key=? WHERE id=?', [key, id]);
			return { id, key };
		}
		function delColumn(id) {
			const r = q('SELECT key FROM _cols WHERE id=?', [id])[0];
			if (!r) return;
			if (KEY_RE.test(r.key)) {
				try {
					run('ALTER TABLE ' + DATA_T(TID) + ' DROP COLUMN ' + r.key);
				} catch (e) {
					console.warn('[bitable] 该 SQLite 不支持 DROP COLUMN，保留孤立列', e);
				}
			}
			run('DELETE FROM _cols WHERE id=?', [id]);
		}
		function renameColumn(id, label) {
			run('UPDATE _cols SET label=? WHERE id=?', [label, id]);
		}
		function addRow() {
			run('INSERT INTO ' + DATA_T(TID) + ' DEFAULT VALUES');
			return q('SELECT last_insert_rowid() AS id')[0].id;
		}
		function delRow(id) {
			run('DELETE FROM ' + DATA_T(TID) + ' WHERE id=?', [id]);
		}
		function setCell(rowId, key, val) {
			if (!KEY_RE.test(key)) return;
			run('UPDATE ' + DATA_T(TID) + ' SET ' + key + '=? WHERE id=?', [val, rowId]);
		}
		function applyOrder(arr) {
			run('BEGIN');
			try {
				for (let i = 0; i < arr.length; i++) run('UPDATE _cols SET pos=? WHERE id=?', [i, arr[i].id]);
				run('COMMIT');
			} catch (e) {
				run('ROLLBACK');
				throw e;
			}
		}
		function inferOptions(c) {
			let vals = [];
			try {
				vals = q(
					'SELECT DISTINCT ' + c.key + ' AS v FROM ' + DATA_T(TID) + ' WHERE ' + c.key + ' IS NOT NULL AND CAST(' + c.key + " AS TEXT) <> ''"
				);
			} catch (e) {
				vals = [];
			}
			const seen = [];
			for (const r of vals) {
				const v = r.v == null ? '' : String(r.v);
				if (v && seen.indexOf(v) < 0) seen.push(v);
			}
			return seen.slice(0, 24).map((v, i) => ({ value: v, color: PALETTE[i % PALETTE.length] }));
		}
		function displayText(c, raw) {
			if (raw == null || raw === '') return '';
			switch (c.type) {
				case 'checkbox':
					return '';
				case 'number':
					return fmtNumber(raw, metaOf(c).format);
				case 'multiselect':
					return parseArr(raw).join(' ');
				case 'select':
					return String(raw);
				case 'date':
					return String(raw);
				default:
					return String(raw);
			}
		}
		// 搜索/筛选都在 JS 侧做：SQL 只管排序取回全部行。
		// （multiselect 的 JSON 标点会误命中 CAST ... LIKE，故不走 SQL 过滤。）

		// 单条筛选条件是否命中（c=列定义，f={key,op,value}，raw=单元格原值）
		function testFilter(c, f, raw) {
			const op = f.op;
			const empty =
				raw == null ||
				raw === '' ||
				(c.type === 'multiselect' && parseArr(raw).length === 0);
			if (op === 'isEmpty') return empty;
			if (op === 'isNotEmpty') return !empty;
			if (c.type === 'checkbox') return op === 'checked' ? !!raw : !raw;
			if (c.type === 'number') {
				const n = Number(raw);
				const m = Number(f.value);
				if (!isFinite(n) || !isFinite(m) || String(f.value).trim() === '') return false;
				switch (op) {
					case 'eq':
						return n === m;
					case 'neq':
						return n !== m;
					case 'gt':
						return n > m;
					case 'gte':
						return n >= m;
					case 'lt':
						return n < m;
					case 'lte':
						return n <= m;
				}
				return true;
			}
			if (c.type === 'date') {
				// 存的是 YYYY-MM-DD，字典序即时间序
				const a = raw == null ? '' : String(raw);
				// 相对日期（不需填值）——必须在「值」判空之前拦截
				if (op === 'isToday') return a === todayStr();
				if (op === 'isThisWeek') {
					const r = weekRange();
					return !!a && a >= r[0] && a <= r[1];
				}
				if (op === 'isThisMonth') return !!a && a.slice(0, 7) === todayStr().slice(0, 7);
				if (op === 'last7Days') {
					const t = todayStr();
					return !!a && a >= shiftDaysStr(t, -6) && a <= t;
				}
				if (op === 'last30Days') {
					const t = todayStr();
					return !!a && a >= shiftDaysStr(t, -29) && a <= t;
				}
				const b = String(f.value == null ? '' : f.value);
				if (!a || !b) return false;
				switch (op) {
					case 'is':
						return a === b;
					case 'before':
						return a < b;
					case 'after':
						return a > b;
					case 'onOrBefore':
						return a <= b;
					case 'onOrAfter':
						return a >= b;
				}
				return true;
			}
			if (c.type === 'multiselect') {
				const list = parseArr(raw);
				const v = String(f.value == null ? '' : f.value);
				if (op === 'contains') return list.indexOf(v) >= 0;
				if (op === 'notContains') return list.indexOf(v) < 0;
				return true;
			}
			if (c.type === 'select') {
				const a = raw == null ? '' : String(raw);
				const b = String(f.value == null ? '' : f.value);
				if (op === 'is') return a === b;
				if (op === 'isNot') return a !== b;
				return true;
			}
			// 文本类（text/url/email/phone）
			const hay = displayText(c, raw).toLowerCase();
			const needle = String(f.value == null ? '' : f.value).toLowerCase();
			switch (op) {
				case 'contains':
					return hay.indexOf(needle) >= 0;
				case 'notContains':
					return hay.indexOf(needle) < 0;
				case 'is':
					return hay === needle;
				case 'isNot':
					return hay !== needle;
			}
			return true;
		}
		// 条件树求值：条件节点读单元格判真；组节点按 and/or 归并（可任意嵌套）。
		// 字段已删的条件视为「通过」（不拦行）。
		function evalNode(node, r, cs) {
			if (!node) return true;
			if (node.type === 'condition') {
				const c = cs.find((x) => x.key === node.field);
				return c ? !!testFilter(c, node, r[c.key]) : true;
			}
			const kids = Array.isArray(node.children) ? node.children : [];
			if (!kids.length) return true;
			const res = kids.map((k) => evalNode(k, r, cs));
			return node.op === 'or' ? res.some(Boolean) : res.every(Boolean);
		}
		function rowsFor() {
			const cs = cols();
			let sql = 'SELECT * FROM ' + DATA_T(TID);
			if (sort.key && cs.some((c) => c.key === sort.key)) {
				sql += ' ORDER BY ' + sort.key + ' ' + (sort.dir === 'desc' ? 'DESC' : 'ASC');
			} else {
				sql += ' ORDER BY id ASC';
			}
			let rows = q(sql);
			if (search) {
				const needle = search.toLowerCase();
				rows = rows.filter((r) => cs.some((c) => displayText(c, r[c.key]).toLowerCase().indexOf(needle) >= 0));
			}
			if (hasFilters()) rows = rows.filter((r) => evalNode(filterTree, r, cs));
			return rows;
		}
		function seed() {
			const a = addColumn('名称', 'text');
			const b = addColumn('数量', 'number');
			const d = addColumn('完成', 'checkbox');
			const data = [
				['需求梳理', 3, 1],
				['接口联调', 5, 0],
				['上线发布', 1, 0],
			];
			for (const r of data) {
				const id = addRow();
				setCell(id, a.key, r[0]);
				setCell(id, b.key, r[1]);
				setCell(id, d.key, r[2]);
			}
		}

		// ---- 持久化：读写 vault 内的 .db 文件（vault API 优先，adapter 兜底） ----
		async function readDbBytes() {
			const vault = api.app.vault;
			try {
				const f = vault.getAbstractFileByPath(DB_PATH);
				if (f) return new Uint8Array(await vault.readBinary(f));
			} catch (e) {
				/* 落到 adapter */
			}
			try {
				if (await vault.adapter.exists(DB_PATH)) return new Uint8Array(await vault.adapter.readBinary(DB_PATH));
			} catch (e) {
				/* 视为不存在 */
			}
			return null;
		}
		async function writeDbBytes(ab) {
			const vault = api.app.vault;
			try {
				const f = vault.getAbstractFileByPath(DB_PATH);
				if (f) await vault.modifyBinary(f, ab);
				else await vault.createBinary(DB_PATH, ab);
				return;
			} catch (e) {
				/* 落到 adapter */
			}
			await vault.adapter.writeBinary(DB_PATH, ab);
		}
		let persistTimer = 0;
		// 同一数据表可能同时在主区与侧栏（或分屏）各有一个实例。用实例 id 认领自己的写盘，
		// 别把「自己刚写的」当成「别人改的」再读回来（回声）。
		const INSTANCE = Math.random().toString(36).slice(2);
		let reloading = false;
		async function saveNow() {
			try {
				await writeDbBytes(toArrayBuffer(db.export()));
				// 通知同空间的其它实例：文件变了，可以按需重载。
				api.bus.emit('bitable:changed', { from: INSTANCE, path: DB_PATH });
			} catch (e) {
				console.error('[bitable] 写 DB 文件失败', e);
			}
		}
		function persist() {
			window.clearTimeout(persistTimer);
			persistTimer = window.setTimeout(() => {
				persistTimer = 0;
				void saveNow();
			}, 300);
		}
		api.effect(() => window.clearTimeout(persistTimer));
		if (schemaState !== 'ok') persist(); // 迁移过结构：立即写回文件（否则文件要等到下一次编辑才一致）

		// 别把正在编辑的单元格/焦点输入框里的内容冲掉。
		function isEditing() {
			const ae = document.activeElement;
			return !!ae && el.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
		}
		// 跨实例同步：别的实例落盘后，把本站的库换成文件里的最新版（不重挂，保留排序/搜索）。
		async function reloadFromDisk() {
			if (reloading) return;
			reloading = true;
			try {
				const b = await readDbBytes();
				if (!b) return;
				const nd = new SQL.Database(b);
				try { db.close(); } catch { /* 旧库释放失败无妨 */ }
				db = nd;
				const all = tables();
				if (!all.some((t) => t.id === TID)) TID = all[0] ? all[0].id : TID;
				void api.settings.set('activeTableId', TID);
				loadViewsForTable(); // 别的实例可能改了视图/配置，一并重读
				renderTabs();
				renderViews();
				renderToolbar();
				renderTable();
				renderStatus();
			} catch (e) {
				console.warn('[bitable] 跨实例重载失败', e);
			} finally {
				reloading = false;
			}
		}
		api.bus.on('bitable:changed', (payload) => {
			const p = payload || {};
			if (p.from === INSTANCE) return; // 自己写的，忽略回声
			if (reloading) return;
			if (persistTimer) return; // 本实例还有未落盘的改动，别拿别的覆盖
			if (isEditing()) return; // 正在输入，别打断
			void reloadFromDisk();
		});

		// ---- 视图状态 ----
		// sort/search/filter（条件树）现在属于「当前视图」（VID），改动即写回该视图的 _views.config。
		let sort = { key: null, dir: 'asc' };
		let search = '';
		let filterTree = newGroup('and'); // 条件树，根是组；见 evalNode/renderGroupBody
		let groupBy = null; // 分组列 key（c<id>）；null = 不分组（随视图持久化）
		let collapsed = new Set(); // 已折叠组 key（纯内存，不持久化）
		let views = []; // 当前表的视图列表（_views 行）
		let VID = null; // 当前视图 id
		let tableEl = null;
		let theadRowEl = null;
		let tbodyEl = null;
		let colWByKey = new Map(); // 列 key → 列宽（px），供多选芯片按宽度截断，避免逐格读布局
		let uiFontFamily = ''; // 每次渲染取一次，别在单元格循环里反复 getComputedStyle
		let filterBtn = null; // 工具条按钮引用（用于同步「已生效」态与计数）
		let fieldBtn = null;
		let groupBtn = null;
		let appearBtn = null; // 「外观」按钮
		const thById = new Map(); // colId -> th（供菜单「改名」就地编辑）

		// ---- 外观（表格尺寸/字号，交用户自己调；落在 api.settings，实时生效）----
		// 这些值只驱动 CSS 变量（--bt-cell-* / --bt-font / --bt-idx-w / --bt-chip-font / --bt-text-px）
		// 或列宽计算（autoWidth/autoMax），不写进数据/视图，因此纯前端、即时可见、跨实例各自记。
		const DISPLAY_DEFAULTS = {
			padY: 4, padX: 10, font: 13, idxW: 36, chipFont: 11, textPad: 0,
			autoWidth: true, autoMax: 320,
		};
		const display = Object.assign({}, DISPLAY_DEFAULTS, api.settings.get('display', {}) || {});
		for (const k of Object.keys(DISPLAY_DEFAULTS)) {
			const d = DISPLAY_DEFAULTS[k];
			if (typeof d === 'boolean') {
				if (typeof display[k] !== 'boolean') display[k] = d;
			} else if (typeof display[k] !== 'number' || !isFinite(display[k])) display[k] = d;
		}
		function applyDisplay() {
			el.style.setProperty('--bt-cell-py', display.padY + 'px');
			el.style.setProperty('--bt-cell-px', display.padX + 'px');
			el.style.setProperty('--bt-font', display.font + 'px');
			el.style.setProperty('--bt-idx-w', display.idxW + 'px');
			el.style.setProperty('--bt-chip-font', display.chipFont + 'px');
			el.style.setProperty('--bt-text-px', display.textPad + 'px');
		}
		// 量文字宽（canvas 2d，无回流、快）。fontStr 形如 "13px Inter, sans-serif"。
		let _mctx = null;
		function measureTxt(text, fontStr) {
			if (!_mctx) _mctx = el.ownerDocument.createElement('canvas').getContext('2d');
			_mctx.font = fontStr;
			return _mctx.measureText(text == null ? '' : String(text)).width;
		}
		function saveDisplay() {
			void api.settings.set('display', Object.assign({}, display));
		}
		applyDisplay();

		// 当前视图配置的读/写。config 里字段被删后仍留着无害（渲染筛选面板时会自动剔除）。
		function currentConfig() {
			return {
				filter: filterTree,
				sort: { key: sort.key, dir: sort.dir },
				search,
				group: groupBy,
			};
		}
		function loadViewIntoState(v) {
			let cfg = null;
			try {
				cfg = v && v.config ? JSON.parse(v.config) : null;
			} catch (e) {
				cfg = null;
			}
			if (!cfg || typeof cfg !== 'object') cfg = {};
			const s = cfg.sort;
			sort = s && typeof s === 'object' ? { key: s.key || null, dir: s.dir === 'desc' ? 'desc' : 'asc' } : { key: null, dir: 'asc' };
			search = typeof cfg.search === 'string' ? cfg.search : '';
			filterTree = normalizeFilter(cfg); // 兼容旧的平铺 {filters,filterLogic}
			// 分组列：必须仍存在于当前表，否则视为不分组。折叠态是瞬时的，随视图/表切换清空。
			groupBy = typeof cfg.group === 'string' && cols().some((c) => c.key === cfg.group) ? cfg.group : null;
			collapsed.clear();
		}
		function saveViewState() {
			if (VID == null) return;
			setViewConfig(VID, currentConfig());
			persist();
		}
		// 把当前表的视图读进来，选定 VID（优先上次记住的、仍存在的），并把其配置装进状态。
		function loadViewsForTable() {
			views = viewsOf(TID);
			if (!views.length) {
				ensureDefaultView(TID);
				views = viewsOf(TID);
			}
			const saved = Number(api.settings.get('activeViewId:' + TID, 0)) || 0;
			VID = views.some((v) => v.id === saved) ? saved : views[0] ? views[0].id : null;
			if (VID != null) void api.settings.set('activeViewId:' + TID, VID);
			loadViewIntoState(VID != null ? viewById(VID) : null);
		}

		function btn(parent, text, on, primary) {
			const b = parent.createEl('button', { cls: 'bt-btn' + (primary ? ' is-primary' : ''), text });
			b.addEventListener('click', on);
			return b;
		}

		// 内核的悬浮工具条（重命名/移动空间/去侧栏/删除 + 拖拽柄）是 position:absolute 盖在卡片顶部，
		// 本身不占布局高度、且 opacity:0 时**照样吃点击** —— 于是它会静静盖住标签栏的头几像素，
		// 点标签容易点到「删除」。这里量出它的实际高度，让标签栏整体让到它下面。
		function measureTopBar() {
			const shell = el.parentElement;
			const kt = shell ? shell.querySelector(':scope > .sr-widget-toolbar') : null;
			let need = 0;
			if (kt && kt.getBoundingClientRect().height > 0) {
				const padTop = parseFloat(getComputedStyle(el).paddingTop) || 0;
				need = Math.ceil(kt.getBoundingClientRect().bottom - (el.getBoundingClientRect().top + padTop) + 2);
			}
			el.style.setProperty('--bt-topbar', Math.max(0, need) + 'px');
		}

		function visibleCols(cs) {
			return cs.filter((c) => !metaOf(c).hidden);
		}
		function pinPrefix(cs) {
			let k = 0;
			while (k < cs.length && metaOf(cs[k]).pin) k++;
			return k;
		}

		// --bt-bg：粘性单元/表头需要不透明底色。内核卡壳是半透明色，直接拿会在整列拉缝，
		// 故把 el 及祖先的 (半透明) 背景按 alpha 合成到白底，得到一个与外观一致的实色。
		function setBtBg() {
			const layers = [];
			let node = el;
			while (node) {
				const p = parseColor(getComputedStyle(node).backgroundColor);
				if (p && p.a > 0) {
					layers.push(p);
					if (p.a >= 1) break;
				}
				node = node.parentElement;
			}
			let r = 255;
			let g = 255;
			let b = 255;
			for (let i = layers.length - 1; i >= 0; i--) {
				const L = layers[i];
				r = L.r * L.a + r * (1 - L.a);
				g = L.g * L.a + g * (1 - L.a);
				b = L.b * L.a + b * (1 - L.a);
			}
			el.style.setProperty('--bt-bg', 'rgb(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ')');
		}

		// ---- 弹出菜单（复刻 memos.js 的本地写法；这里是「页面栈」：子面板=压栈，可返回） ----
		let menu = null;
		let menuStack = [];
		function closeMenu() {
			if (menu) {
				menu.remove();
				menu = null;
			}
			menuStack = [];
		}
		function paintMenu() {
			if (!menu || !menuStack.length) return;
			menu.empty();
			if (menuStack.length > 1) {
				const back = menu.createDiv({ cls: 'bt-menu-item bt-menu-back' });
				back.createSpan({ cls: 'bt-menu-text', text: '‹ 返回' });
				back.addEventListener('click', (e) => {
					e.stopPropagation();
					menuStack.pop();
					paintMenu();
				});
			}
			const page = menuStack[menuStack.length - 1];
			page(menu);
			// 溢出到视口底部就翻到锚点上方
			const a = menu.__anchorRect;
			const r = el.getBoundingClientRect();
			const mh = menu.offsetHeight;
			if (a && a.bottom - r.top + mh + 8 > el.clientHeight) {
				const top = a.top - r.top - mh - 2;
				menu.style.top = Math.max(4, top) + 'px';
			}
		}
		function openMenu(anchor, page, opts) {
			closeMenu();
			menu = el.createDiv({ cls: 'bt-menu' });
			const a = anchor.getBoundingClientRect();
			const r = el.getBoundingClientRect();
			const w = 180;
			// 默认右对齐锚点右缘（表格单元格用）；详情里改用左对齐，菜单才紧跟字段值下方、不甩到最右
			const wantLeft = opts && opts.align === 'left' ? a.left - r.left : a.right - r.left - w + 8;
			const left = Math.min(Math.max(4, wantLeft), Math.max(4, el.clientWidth - w - 4));
			menu.style.left = left + 'px';
			menu.style.top = a.bottom - r.top + 4 + 'px';
			menu.__anchorRect = a;
			menuStack = [page];
			paintMenu();
		}
		function pushMenu(page) {
			menuStack.push(page);
			paintMenu();
		}
		function replaceTop(page) {
			if (!menu) return;
			menuStack[menuStack.length - 1] = page;
			paintMenu();
		}
		function mItem(box, label, on, opts) {
			const o = opts || {};
			const row = box.createDiv({ cls: 'bt-menu-item' + (o.active ? ' is-active' : '') + (o.danger ? ' is-danger' : '') });
			if (o.dot) {
				const d = row.createDiv({ cls: 'bt-menu-dot' });
				d.style.background = o.dot;
			}
			row.createSpan({ cls: 'bt-menu-text', text: label });
			if (o.arrow) row.createSpan({ cls: 'bt-menu-caret', text: '›' });
			row.addEventListener('click', (e) => {
				e.stopPropagation();
				if (on) on();
			});
			return row;
		}
		function mSep(box) {
			box.createDiv({ cls: 'bt-menu-sep' });
		}
		function mLabel(box, text) {
			box.createDiv({ cls: 'bt-menu-label', text });
		}

		// ---- 站内确认框 / 输入框 ----
		// Electron 渲染进程里 window.prompt 直接抛 "prompt() is not supported"，
		// window.confirm/alert 也不可靠（同步原生弹窗在 Obsidian 里常被拦）。
		// 所以自己造：与菜单同一套思路 —— el 的子节点、absolute 定位、点空白/Esc 关。
		let dlg = null;
		function closeDialog() {
			if (dlg) {
				dlg.remove();
				dlg = null;
			}
		}
		function openDialog(anchor, build) {
			closeMenu();
			closeDialog();
			const box = el.createDiv({ cls: 'bt-dialog' });
			const w = 240;
			const r = el.getBoundingClientRect();
			const a = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
			box.style.width = w + 'px';
			box.style.left = Math.max(4, Math.min(a ? a.left - r.left : (el.clientWidth - w) / 2, el.clientWidth - w - 4)) + 'px';
			box.style.top = (a ? a.bottom - r.top + 4 : 20) + 'px';
			build(box, closeDialog);
			const bh = box.offsetHeight;
			if (a && a.bottom - r.top + bh + 8 > el.clientHeight) box.style.top = Math.max(4, a.top - r.top - bh - 2) + 'px';
			dlg = box;
			return box;
		}
		function dlgButtons(box, okText, onOk, onCancel) {
			const row = box.createDiv({ cls: 'bt-dlg-btns' });
			const cancel = btn(row, '取消', () => {
				closeDialog();
				if (onCancel) onCancel();
			});
			const ok = btn(row, okText || '确定', () => {
				closeDialog();
				if (onOk) onOk();
			}, true);
			// 按钮不许冒泡到 el 的「点空白关菜单/关对话框」委托，否则会先被关掉
			for (const b of [cancel, ok]) b.addEventListener('click', (e) => e.stopPropagation());
			return { ok, cancel };
		}
		function btConfirm(anchor, msg, onOk) {
			openDialog(anchor, (box) => {
				box.createDiv({ cls: 'bt-dlg-msg', text: msg });
				dlgButtons(box, '确定', onOk);
			});
		}
		function btPrompt(anchor, label, value, onOk) {
			openDialog(anchor, (box) => {
				box.createDiv({ cls: 'bt-dlg-msg', text: label });
				const inp = box.createEl('input', { cls: 'bt-dlg-input' });
				inp.value = value || '';
				const commit = () => {
					const v = inp.value.trim();
					if (v) onOk(v);
				};
				inp.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						e.stopPropagation();
						const v = inp.value.trim();
						closeDialog();
						if (v) onOk(v);
					} else if (e.key === 'Escape') {
						e.stopPropagation();
						closeDialog();
					}
				});
				dlgButtons(box, '确定', commit);
				inp.focus();
				inp.select();
			});
		}
		function btToast(msg) {
			const t = el.createDiv({ cls: 'bt-toast', text: msg });
			setTimeout(() => t.remove(), 1900);
		}

		// ---- 弹层「面板」（比菜单大，可含表单；复用菜单/对话框的定位与关闭语义）----
		let panel = null;
		let panelRect = null; // 打开时锚点的 rect（存下来，免得工具条重建后锚点失效）
		let detailRoot = null; // 记录详情抽屉的最外层 .bt-drawer-layer
		let detailTimer = 0; // 关闭动画的定时器（清理由 closeDetail 统一负责）
		let detailTitleEl = null; // 抽屉标题（＝第一列显示文本，飞书式）；详情里改了主字段时同步它
		let detailNum = 0; // 当前详情对应的行号（切数据源/关闭时更新）
		function closePanel() {
			if (panel) {
				panel.remove();
				panel = null;
			}
			panelRect = null;
		}
		function openPanel(anchor, width, cls) {
			closeMenu();
			closeDialog();
			closePanel();
			const box = el.createDiv({ cls: 'bt-panel' + (cls ? ' ' + cls : '') });
			box.style.width = width + 'px';
			panel = box;
			const a = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : el.getBoundingClientRect();
			panelRect = a;
			return box;
		}
		// 内容填好后再调：按锚点 rect 定位，底边溢出就翻到上方
		function positionPanel() {
			if (!panel) return;
			const r = el.getBoundingClientRect();
			const a = panelRect || r;
			const w = panel.offsetWidth || 260;
			panel.style.left = Math.min(Math.max(4, a.left - r.left), Math.max(4, el.clientWidth - w - 4)) + 'px';
			const below = a.bottom - r.top + 4;
			panel.style.top = below + 'px';
			const h = panel.offsetHeight;
			if (a.bottom - r.top + h + 8 > el.clientHeight && a.top - r.top - h - 2 >= 4) {
				panel.style.top = Math.max(4, a.top - r.top - h - 2) + 'px';
			}
		}

		// ---- 记录详情抽屉（可编辑）：点行号 / 行尾 ↗ 打开，纵排该行所有字段，字段值就地改 ----
		// 画在 el 上（el 是 position:relative 的包含块），layer 用 overflow:hidden 裁掉滑出的抽屉。
		function closeDetail(immediate) {
			window.clearTimeout(detailTimer);
			detailTimer = 0;
			if (!detailRoot) { detailTitleEl = null; return; }
			const node = detailRoot;
			detailTitleEl = null;
			if (immediate) {
				detailRoot = null;
				node.remove();
				return;
			}
			node.removeClass('is-open'); // 触发滑出过渡，动画完再摘
			detailTimer = window.setTimeout(() => {
				if (detailRoot === node) detailRoot = null;
				node.remove();
			}, 180);
		}
		// 把含 [[双链]] 的文本按 markdown 渲染：Obsidian 全局会接管 a.internal-link 的点击。
		// sourcePath 取当前活动笔记，让相对内链/嵌入解析得对；拿不到就传空串（绝对 [[note]] 不受影响）。
		function renderMd(host, text) {
			let src = '';
			try {
				const f = api.app.workspace.getActiveFile();
				if (f) src = f.path;
			} catch (e) {
				/* 无活动文件：留空 */
			}
			host.addClass('markdown-rendered');
			api.render.markdown(host, text, src).catch(() => {});
		}
		// 内链悬停预览：widget 不在 markdown leaf 里，内核不会为这些 a.internal-link 派发 hover-link。
		// 用事件委托把鼠标经过的内链直接交给内置 page-preview 插件；移开时由插件自己收起。
		let hoverLink = null;
		function previewInst() {
			try {
				const p = api.app.internalPlugins.getPluginById('page-preview');
				return p && p.instance ? p.instance : null;
			} catch (e) {
				return null;
			}
		}
		el.addEventListener('mouseover', (e) => {
			const a = e.target && e.target.closest ? e.target.closest('a.internal-link') : null;
			if (!a || a === hoverLink) return;
			const linktext = a.getAttribute('data-href') || a.textContent || '';
			const inst = previewInst();
			const parent = api.app.workspace.activeLeaf;
			if (!linktext || !inst || typeof inst.onLinkHover !== 'function' || !parent) return;
			let src = '';
			try {
				const f = api.app.workspace.getActiveFile();
				if (f) src = f.path;
			} catch (err) {
				/* 无活动文件：留空 */
			}
			hoverLink = a;
			try {
				inst.onLinkHover(parent, a, linktext, src);
			} catch (err) {
				/* 内核版本差异：静默放弃预览，不影响点击 */
			}
		});
		el.addEventListener('mouseout', (e) => {
			if (!hoverLink) return;
			const to = e.relatedTarget;
			if (to && hoverLink.contains(to)) return; // 还在同一条链内（进出子元素）
			hoverLink = null;
		});
		// 文本类值的展示：空 → —；含 [[双链]] → 按 markdown 渲染（内链可点）；否则纯文本（长文本换行）。
		function paintDetailText(host, c, raw) {
			const txt = c.type === 'number' ? fmtNumber(raw, metaOf(c).format) : c.type === 'date' ? fmtDate(raw) : raw == null ? '' : String(raw);
			if (txt === '') host.createSpan({ cls: 'bt-detail-empty', text: '请输入内容' });
			else if (String(raw).indexOf('[[') >= 0) {
				const md = host.createSpan({ cls: 'bt-detail-text bt-md', attr: { title: txt } });
				renderMd(md, String(raw));
			} else host.createSpan({ cls: 'bt-detail-text', text: txt });
		}
		// 详情里改完一个字段：写库 → 刷新背后表格（保留抽屉与滚动）→ 重画本字段 → 同步标题。
		function commitDetail(host, c, r, val) {
			setCell(r.id, c.key, val);
			r[c.key] = val;
			persist();
			rerenderKeepScroll(true);
			renderDetailValue(host, c, r);
			updateDetailTitle(r, detailNum);
		}
		// 详情里的「就地编辑」：文本用 textarea（可多行），其余单行 input；Enter/blur 存，Esc 撤，Cmd/Ctrl+Enter 存。
		function editDetailInline(host, c, r) {
			if (host.querySelector('.bt-detail-edit')) return; // 已在编辑就别重开
			host.empty();
			const multi = c.type === 'text';
			const inputType =
				c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : c.type === 'url' ? 'url' : c.type === 'email' ? 'email' : c.type === 'phone' ? 'tel' : 'text';
			const input = multi
				? host.createEl('textarea', { cls: 'bt-detail-edit', attr: { rows: '3' } })
				: host.createEl('input', { cls: 'bt-detail-edit', attr: { type: inputType } });
			const raw = r[c.key];
			input.value = raw == null ? '' : String(raw);
			let done = false;
			const commit = (save) => {
				if (done) return;
				done = true;
				if (!save) { renderDetailValue(host, c, r); return; } // 撤销：还原值显示
				let v;
				if (c.type === 'number') {
					const s = input.value.trim();
					v = s === '' ? null : Number(s);
					if (v != null && !isFinite(v)) v = null;
				} else {
					v = input.value === '' ? null : input.value;
				}
				commitDetail(host, c, r, v);
			};
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Escape') { e.preventDefault(); commit(false); }
				else if (e.key === 'Enter' && (!multi || e.metaKey || e.ctrlKey)) { e.preventDefault(); commit(true); }
			});
			input.addEventListener('click', (e) => e.stopPropagation());
			input.addEventListener('blur', () => commit(true));
			input.focus();
			if (input.select && !multi) input.select();
		}
		// 每个字段的值：可编辑控件。文本/数字/日期点一下就地改；链接类显示为链接、点空白改；单选/多选点开选项菜单；勾选直接切换。
		function renderDetailValue(host, c, r) {
			host.empty();
			host.removeClass('is-editable');
			const raw = r[c.key];
			// 勾选：0 也是有效值，恒画勾选框（不判空、不走 displayText），可点即改
			if (c.type === 'checkbox') {
				const box = host.createEl('input', { cls: 'bt-check', attr: { type: 'checkbox' } });
				box.checked = !!raw;
				box.addEventListener('change', () => commitDetail(host, c, r, box.checked ? 1 : 0));
				return;
			}
			if (c.type === 'select' || c.type === 'multiselect') {
				host.addClass('is-editable');
				const draw = () => {
					host.empty();
					const cur = r[c.key];
					// 飞书式 chip：带「×」可去值（单选清空、多选取掉该项）。× 只在 hover 时显。
					const one = (v, color) => {
						const chip = host.createSpan({ cls: 'bt-chip bt-chip-rm', attr: { title: v } });
						chip.style.background = 'color-mix(in srgb, ' + color + ' 22%, transparent)';
						chip.createSpan({ text: v });
						const x = chip.createSpan({ cls: 'bt-chip-x', text: '×', attr: { title: '清除' } });
						x.addEventListener('click', (e) => {
							e.stopPropagation(); // 别让点击冒到 host 去开菜单
							const nv = c.type === 'select' ? null : parseArr(r[c.key]).filter((z) => z !== v);
							commitDetail(host, c, r, nv);
						});
						return chip;
					};
					if (c.type === 'select') {
						if (cur == null || cur === '') host.createSpan({ cls: 'bt-detail-empty', text: '请输入内容' });
						else one(String(cur), optionColor(c, String(cur)));
					} else {
						const vals = parseArr(cur);
						if (!vals.length) host.createSpan({ cls: 'bt-detail-empty', text: '请输入内容' });
						else for (const v of vals) one(v, optionColor(c, v));
					}
					host.createSpan({ cls: 'bt-detail-caret', text: '▾' });
					updateDetailTitle(r, detailNum); // 若改的正是主字段列 → 同步标题
				};
				draw();
				// 用 onclick 赋值（非 addEventListener）：重画本字段会重设，不会累积监听器
				host.onclick = (e) => {
					e.stopPropagation(); // 别冒泡到 el 的「点空白关菜单」委托，否则刚开就关
					openMenu(host, selectCellPage(c, r, { keepDetail: true, refresh: draw }), { align: 'left' });
				};
				return;
			}
			// 链接类字段（url/email/phone）在详情里渲染成可点的链接；点链接本体打开，点其他处就地编辑
			if (c.type === 'url' || c.type === 'email' || c.type === 'phone') {
				const s = raw == null ? '' : String(raw);
				if (!s) host.createSpan({ cls: 'bt-detail-empty', text: '请输入内容' });
				else {
					const href = c.type === 'url' ? normalizeUrl(s) : (c.type === 'email' ? 'mailto:' : 'tel:') + s;
					host.createEl('a', { cls: 'bt-link bt-detail-link', text: s, attr: { href, target: '_blank', rel: 'noopener' } });
				}
				host.addClass('is-editable');
				host.onclick = (e) => {
					if (e.target.closest && e.target.closest('a')) return;
					editDetailInline(host, c, r);
				};
				return;
			}
			paintDetailText(host, c, raw);
			host.addClass('is-editable');
			host.onclick = (e) => {
				if (e.target.closest && e.target.closest('a')) return; // 内链交给 Obsidian，别进编辑
				editDetailInline(host, c, r);
			};
		}
		// 抽屉标题＝第一列显示文本（飞书式），空则回退「记录 #N」。详情里改了主字段后同步。
		function updateDetailTitle(r, num) {
			if (!detailTitleEl) return;
			const cs = cols();
			const primary = cs[0] ? displayText(cs[0], r[cs[0].key]) : '';
			detailTitleEl.setText(primary || '记录 #' + num);
			detailTitleEl.setAttr('title', primary || '');
		}
		// 字段类型图标（飞书式：标签左侧一枚）。Lucide 名不可用（静默失败）时退回文字字形。
		const FIELD_ICON = {
			text: ['align-left', 'A'],
			number: ['hash', '#'],
			checkbox: ['square-check', '☑'],
			select: ['circle-dot', '◉'],
			multiselect: ['tags', '❏'],
			date: ['calendar', '▦'],
			url: ['link', '🔗'],
			email: ['mail', '✉'],
			phone: ['phone', '☎'],
		};
		function fieldIcon(parent, c) {
			const ic = parent.createSpan({ cls: 'bt-detail-icon', attr: { 'aria-hidden': 'true' } });
			const pair = FIELD_ICON[c.type] || FIELD_ICON.text;
			try {
				api.render.icon(ic, pair[0]);
			} catch (e) {
				/* 图标名不被识别：走下面的字形兜底 */
			}
			if (!ic.querySelector('svg')) ic.setText(pair[1]);
		}
		function openDetail(r, num) {
			closeDetail(true); // 重开前先清掉上一个（含未完成的关闭动画）
			closeMenu();
			closeDialog();
			closePanel();
			const layer = el.createDiv({ cls: 'bt-drawer-layer' });
			const mask = layer.createDiv({ cls: 'bt-drawer-mask' });
			const drawer = layer.createDiv({ cls: 'bt-drawer' });
			const cs = cols();
			const head = drawer.createDiv({ cls: 'bt-drawer-head' });
			const titles = head.createDiv({ cls: 'bt-drawer-titles' });
			const t = tableById(TID);
			const primary = cs[0] ? displayText(cs[0], r[cs[0].key]) : '';
			// 飞书式：标题＝主字段值，副标题＝行号·表名
			detailNum = num;
			detailTitleEl = titles.createDiv({ cls: 'bt-drawer-title', text: primary || '记录 #' + num, attr: { title: primary || '' } });
			titles.createDiv({ cls: 'bt-drawer-sub', text: '记录 #' + num + (t ? ' · ' + t.name : '') });
			const close = head.createEl('button', { cls: 'bt-drawer-close', text: '×', attr: { title: '关闭' } });
			close.addEventListener('click', (e) => {
				e.stopPropagation();
				closeDetail();
			});
			const body = drawer.createDiv({ cls: 'bt-drawer-body' });
			if (!cs.length) body.createDiv({ cls: 'bt-detail-empty', text: '无字段' });
			// 飞书式：只铺可见字段；被隐藏的收进底部折叠，避免抽屉里出现一堆平时看不到的列
			const vis = visibleCols(cs);
			const hidden = cs.filter((c) => vis.indexOf(c) < 0);
			const fieldRow = (parent, c) => {
				const field = parent.createDiv({ cls: 'bt-detail-field' });
				const label = field.createDiv({ cls: 'bt-detail-label', attr: { title: c.label } });
				fieldIcon(label, c);
				label.createSpan({ cls: 'bt-detail-label-txt', text: c.label });
				renderDetailValue(field.createDiv({ cls: 'bt-detail-value' }), c, r);
			};
			for (const c of vis) fieldRow(body, c);
			if (hidden.length) {
				const toggle = body.createDiv({ cls: 'bt-detail-hidden-toggle', text: '▸ ' + hidden.length + ' 个隐藏字段' });
				const wrap = body.createDiv();
				wrap.style.display = 'none';
				for (const c of hidden) fieldRow(wrap, c);
				toggle.onclick = () => {
					const opening = wrap.style.display === 'none';
					wrap.style.display = opening ? 'block' : 'none';
					toggle.setText((opening ? '▾ ' : '▸ ') + hidden.length + ' 个隐藏字段');
				};
			}
			mask.addEventListener('click', () => closeDetail());
			detailRoot = layer;
			void drawer.offsetWidth; // 强制 reflow，让加 is-open 时真正触发滑入过渡
			layer.addClass('is-open');
		}

		// 点 el 内空白 / 滚动 / Esc 关菜单、对话框与面板；卸载兜底。
		// 用 composedPath（派发时冻结的路径）判断「是否点在某层内」：面板里的点击常会先重画面板，
		// 把被点的行从树上摘掉，此时再靠 target.closest 就找不到容器、会误判成「点了外面」而关掉。
		el.addEventListener('click', (e) => {
			const path = e.composedPath ? e.composedPath() : [];
			const has = (cls) => path.some((n) => n && n.classList && n.classList.contains(cls));
			if (menu && !has('bt-menu')) closeMenu();
			if (dlg && !has('bt-dialog')) closeDialog();
			if (panel && !has('bt-panel')) closePanel();
		});
		scroll.addEventListener('scroll', () => {
			closeMenu();
			closePanel();
		});
		const onKey = (e) => {
			if (e.key === 'Escape') {
				closeMenu();
				closeDialog();
				closePanel();
				closeDetail(true);
			}
		};
		document.addEventListener('keydown', onKey);
		api.effect(() => document.removeEventListener('keydown', onKey));
		api.effect(() => {
			closeMenu();
			closeDialog();
			closePanel();
			closeDetail(true);
		});

		// ---------------------------------------------------------- 数据表（标签栏）
		function switchTableForce(tid) {
			TID = tid;
			void api.settings.set('activeTableId', tid);
			closeMenu();
			closePanel();
			loadViewsForTable(); // 每张表记住自己的当前视图
			renderTabs();
			renderViews();
			renderToolbar();
			renderTable();
			renderStatus();
		}
		function switchTable(tid) {
			if (tid && tid !== TID) switchTableForce(tid);
		}
		function renderTabs() {
			tabs.empty();
			for (const t of tables()) {
				const active = t.id === TID;
				const tab = tabs.createDiv({ cls: 'bt-tab' + (active ? ' is-active' : ''), attr: { title: t.name + '（右键：数据表操作）' } });
				tab.dataset.tid = String(t.id);
				const name = tab.createSpan({ cls: 'bt-tab-name', text: t.name });
				name.addEventListener('click', () => switchTable(t.id));
				name.addEventListener('dblclick', (e) => {
					e.stopPropagation();
					renameTabInline(tab, t);
				});
				// 数据表菜单改为右键触发（原来只有活动标签上有个小 ⋯，位置贴顶易误触内核工具条）
				tab.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					e.stopPropagation();
					openMenu(tab, tableMenuPage(t, tab));
				});
			}
			const add = tabs.createEl('button', { cls: 'bt-tab-add', text: '＋', attr: { title: '新建数据表' } });
			add.addEventListener('click', (e) => {
				e.stopPropagation();
				newTableFlow(add);
			});
		}

		// ---------------------------------------------------------- 视图（标签栏）
		// 视图只是「一份命名好的筛选/排序/搜索」，切换视图 = 换一份配置重渲染；数据不受影响。
		function renderViews() {
			if (!viewsEl) return;
			viewsEl.empty();
			views = viewsOf(TID);
			if (!views.length) {
				ensureDefaultView(TID);
				views = viewsOf(TID);
			}
			if (VID == null || !views.some((v) => v.id === VID)) VID = views[0] ? views[0].id : null;
			for (const v of views) {
				const active = v.id === VID;
				const tab = viewsEl.createDiv({ cls: 'bt-view' + (active ? ' is-active' : ''), attr: { title: v.name + '（右键：视图操作）' } });
				tab.dataset.vid = String(v.id);
				const name = tab.createSpan({ cls: 'bt-view-name', text: v.name });
				name.addEventListener('click', () => switchView(v.id));
				name.addEventListener('dblclick', (e) => {
					e.stopPropagation();
					renameViewInline(tab, v);
				});
				tab.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					e.stopPropagation();
					openMenu(tab, viewMenuPage(v, tab));
				});
			}
			const add = viewsEl.createEl('button', { cls: 'bt-view-add', text: '＋', attr: { title: '新建视图' } });
			add.addEventListener('click', (e) => {
				e.stopPropagation();
				newViewFlow(add);
			});
		}
		function switchView(vid) {
			if (vid == null || vid === VID) return;
			saveViewState(); // 切走前把当前视图的配置落定
			VID = vid;
			void api.settings.set('activeViewId:' + TID, vid);
			loadViewIntoState(viewById(vid));
			closeMenu();
			closePanel();
			renderViews();
			renderToolbar(); // 搜索框要反映新视图的 search
			renderTable();
			renderStatus();
		}
		function renameViewInline(tab, v) {
			tab.empty();
			const input = tab.createEl('input', { cls: 'bt-view-rename' });
			input.value = v.name;
			input.focus();
			input.select();
			let done = false;
			const commit = (ok) => {
				if (done) return;
				done = true;
				const val = input.value.trim();
				if (ok && val) renameView(v.id, val);
				persist();
				renderViews();
			};
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') commit(true);
				else if (e.key === 'Escape') commit(false);
			});
			input.addEventListener('blur', () => commit(true));
			input.addEventListener('click', (e) => e.stopPropagation());
		}
		function newViewFlow(anchor) {
			btPrompt(anchor, '新建视图', '视图 ' + (views.length + 1), (name) => {
				saveViewState();
				const vid = addView(TID, name, currentConfig()); // 新视图沿用当前筛选/排序/搜索，等于「另存一份」
				persist();
				closeMenu();
				switchView(vid);
			});
		}
		function viewMenuPage(v, tabEl) {
			return (box) => {
				mLabel(box, v.name);
				mItem(box, '重命名', () => {
					closeMenu();
					const tab = tabEl && tabEl.isConnected ? tabEl : viewsEl.querySelector('.bt-view.is-active');
					if (tab) renameViewInline(tab, v);
				});
				mItem(box, '复制视图', () => {
					saveViewState();
					const vid = addView(TID, v.name + ' 副本', v.config);
					persist();
					closeMenu();
					switchView(vid);
				});
				mSep(box);
				mItem(box, '删除视图', () => deleteViewFlow(v), { danger: true });
			};
		}
		function deleteViewFlow(v) {
			const list = viewsOf(TID);
			if (list.length <= 1) {
				btToast('至少要保留一个视图。');
				return;
			}
			if (list[0] && list[0].id === v.id) {
				btToast('默认视图「' + v.name + '」不可删除。');
				return;
			}
			const anchor = viewsEl.querySelector('.bt-view.is-active') || viewsEl;
			closeMenu();
			btConfirm(anchor, '删除视图「' + v.name + '」？（只删视图，不动数据）', () => {
				deleteView(v.id);
				persist();
				if (VID === v.id) {
					const rest = viewsOf(TID);
					VID = rest[0] ? rest[0].id : null;
					if (VID != null) void api.settings.set('activeViewId:' + TID, VID);
					loadViewIntoState(rest[0] || null);
				}
				renderViews();
				renderToolbar();
				renderTable();
				renderStatus();
			});
		}

		function renameTabInline(tab, t) {
			tab.empty();
			const input = tab.createEl('input', { cls: 'bt-tab-rename' });
			input.value = t.name;
			input.focus();
			input.select();
			let done = false;
			const commit = (ok) => {
				if (done) return;
				done = true;
				const v = input.value.trim();
				if (ok && v) renameTable(t.id, v);
				persist();
				renderTabs();
			};
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') commit(true);
				else if (e.key === 'Escape') commit(false);
			});
			input.addEventListener('blur', () => commit(true));
			input.addEventListener('click', (e) => e.stopPropagation());
		}
		function newTableFlow(anchor) {
			btPrompt(anchor, '新建数据表', '表 ' + (tables().length + 1), (name) => {
				const tid = addTable(name);
				persist();
				closeMenu();
				switchTableForce(tid);
			});
		}
		function moveTable(from, to) {
			const list = tables().slice();
			if (from < 0 || from >= list.length || to < 0 || to >= list.length) return;
			const moved = list.splice(from, 1)[0];
			list.splice(to, 0, moved);
			applyTableOrder(list);
			persist();
			renderTabs();
		}
		function deleteTableFlow(t) {
			if (tables().length <= 1) {
				btToast('至少要保留一张数据表。');
				return;
			}
			const anchor = tabs.querySelector('.bt-tab.is-active');
			closeMenu();
			btConfirm(anchor, '删除数据表「' + t.name + '」？其全部数据将丢失。', () => {
				const list = tables();
				const i = list.findIndex((x) => x.id === t.id);
				deleteTable(t.id);
				persist();
				const rest = tables();
				switchTableForce(rest[Math.min(i, rest.length - 1)].id);
			});
		}
		function tableMenuPage(t, tabEl) {
			return (box) => {
				mLabel(box, t.name);
				mItem(box, '重命名', () => {
					closeMenu();
					const tab = tabEl && tabEl.isConnected ? tabEl : tabs.querySelector('.bt-tab.is-active');
					if (tab) renameTabInline(tab, t);
				});
				mItem(box, '复制表', () => {
					const ntid = duplicateTable(t.id);
					closeMenu();
					persist();
					switchTableForce(ntid);
				});
				mSep(box);
				const list = tables();
				const i = list.findIndex((x) => x.id === t.id);
				mItem(box, '向左移', () => moveTable(i, i - 1));
				mItem(box, '向右移', () => moveTable(i, i + 1));
				mSep(box);
				mItem(box, '删除表', () => deleteTableFlow(t), { danger: true });
			};
		}

		// ---------------------------------------------------------- 列操作
		function cycleSort(c) {
			if (sort.key !== c.key) sort = { key: c.key, dir: 'asc' };
			else if (sort.dir === 'asc') sort = { key: c.key, dir: 'desc' };
			else sort = { key: null, dir: 'asc' };
			saveViewState();
			renderTable();
		}
		function renameInline(th, c) {
			const inner = th.querySelector('.bt-th-inner');
			if (!inner) return;
			inner.empty();
			const input = inner.createEl('input', { cls: 'bt-rename' });
			input.value = c.label;
			input.focus();
			input.select();
			let done = false;
			const commit = (ok) => {
				if (done) return;
				done = true;
				if (ok && input.value.trim()) renameColumn(c.id, input.value.trim());
				persist();
				renderTable();
			};
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') commit(true);
				else if (e.key === 'Escape') commit(false);
			});
			input.addEventListener('blur', () => commit(true));
			input.addEventListener('click', (e) => e.stopPropagation());
		}
		function startRename(c) {
			const th = thById.get(c.id);
			if (th) {
				renameInline(th, c);
				return;
			}
			// 列被隐藏时没有 th 可就地编辑，退回站内输入框
			btPrompt(null, '列名', c.label, (v) => {
				renameColumn(c.id, v);
				persist();
				renderTable();
			});
		}
		function toggleHidden(c) {
			patchMeta(c, { hidden: !metaOf(c).hidden });
			persist();
			closeMenu();
			renderTable();
		}
		function togglePinCol(c) {
			const cs = cols();
			const idx = cs.findIndex((x) => x.id === c.id);
			if (idx < 0) return;
			if (metaOf(c).pin) {
				for (let j = idx; j < cs.length; j++) patchMeta(cs[j], { pin: false });
			} else {
				for (let j = 0; j < cs.length; j++) patchMeta(cs[j], { pin: j <= idx });
			}
			persist();
			closeMenu();
			renderTable();
		}
		function delColumnConfirm(c) {
			const anchor = thById.get(c.id) || null;
			closeMenu();
			btConfirm(anchor, '删除列「' + c.label + '」？该列的数据将不再显示。', () => {
				delColumn(c.id);
				if (groupBy === c.key) {
					groupBy = null; // 删的正是分组列 → 退化为不分组
					collapsed.clear();
					syncGroupBtn();
				}
				persist();
				renderTable();
				renderStatus();
			});
		}
		function insertColumnAt(refCol, dir) {
			const before = cols();
			const idx = before.findIndex((x) => x.id === refCol.id);
			if (idx < 0) return;
			const at = dir < 0 ? idx : idx + 1;
			const created = addColumn('新列', 'text', null);
			const cs = cols();
			const src = cs.findIndex((x) => x.id === created.id);
			const arr = cs.slice();
			const moved = arr.splice(src, 1)[0];
			arr.splice(at, 0, moved);
			applyOrder(arr);
			persist();
			renderTable();
			renderStatus();
		}
		function reorderColumns(src, ins) {
			const cs = cols();
			if (src < 0 || src >= cs.length) return;
			const arr = cs.slice();
			const moved = arr.splice(src, 1)[0];
			let d = ins;
			if (src < ins) d -= 1;
			if (d < 0) d = 0;
			if (d > arr.length) d = arr.length;
			arr.splice(d, 0, moved);
			applyOrder(arr);
			persist();
		}
		function changeType(c, t) {
			if (!TYPES[t] || c.type === t) return;
			run('UPDATE _cols SET type=? WHERE id=?', [t, c.id]);
			c.type = t;
			const meta = metaOf(c);
			if ((t === 'select' || t === 'multiselect') && !(Array.isArray(meta.options) && meta.options.length)) {
				const inferred = inferOptions(c);
				if (inferred.length) patchMeta(c, { options: inferred });
			}
			persist();
			renderTable();
			renderStatus();
		}
		function addOption(c, value) {
			const meta = metaOf(c);
			const opts = Array.isArray(meta.options) ? meta.options.slice() : [];
			if (!value || opts.some((o) => o.value === value)) return opts;
			opts.push({ value, color: PALETTE[opts.length % PALETTE.length] });
			patchMeta(c, { options: opts });
			persist();
			return opts;
		}
		function optionColor(c, value) {
			const opts = metaOf(c).options;
			if (Array.isArray(opts)) {
				const o = opts.find((x) => x && x.value === value);
				if (o && o.color) return o.color;
			}
			return hashColor(value);
		}

		// ---------------------------------------------------------- 菜单页面
		function typeMenuPage(c) {
			return (box) => {
				mLabel(box, '列类型');
				for (const t of TYPE_KEYS) {
					mItem(box, TYPES[t].label, () => {
						changeType(c, t);
						closeMenu();
					}, { active: c.type === t });
				}
			};
		}
		function numberFormatPage(c) {
			return (box) => {
				const f = Object.assign({ decimals: 2, thousands: false, prefix: '', suffix: '' }, metaOf(c).format || {});
				const preview = box.createDiv({ cls: 'bt-fmt-preview' });
				const paint = () => preview.setText(fmtNumber(1234.5678, f));
				const apply = () => {
					patchMeta(c, {
						format: { decimals: f.decimals, thousands: f.thousands, prefix: f.prefix, suffix: f.suffix },
					});
					persist();
					renderTable();
				};
				const r1 = box.createDiv({ cls: 'bt-fmt-row' });
				r1.createSpan({ cls: 'bt-fmt-lab', text: '小数位' });
				const sel = r1.createEl('select');
				for (let n = 0; n <= 6; n++) sel.createEl('option', { text: String(n), attr: { value: String(n) } });
				sel.value = String(f.decimals);
				sel.addEventListener('change', () => {
					f.decimals = Number(sel.value);
					paint();
					apply();
				});
				const r2 = box.createDiv({ cls: 'bt-fmt-row' });
				r2.createSpan({ cls: 'bt-fmt-lab', text: '千分位' });
				const cb = r2.createEl('input', { cls: 'bt-check', attr: { type: 'checkbox' } });
				cb.checked = !!f.thousands;
				cb.addEventListener('change', () => {
					f.thousands = cb.checked;
					paint();
					apply();
				});
				const r3 = box.createDiv({ cls: 'bt-fmt-row' });
				r3.createSpan({ cls: 'bt-fmt-lab', text: '前缀' });
				const pi = r3.createEl('input', { attr: { type: 'text', placeholder: '如 ¥' } });
				pi.value = f.prefix || '';
				pi.addEventListener('input', () => {
					f.prefix = pi.value;
					paint();
					apply();
				});
				const r4 = box.createDiv({ cls: 'bt-fmt-row' });
				r4.createSpan({ cls: 'bt-fmt-lab', text: '后缀' });
				const si = r4.createEl('input', { attr: { type: 'text', placeholder: '如 元' } });
				si.value = f.suffix || '';
				si.addEventListener('input', () => {
					f.suffix = si.value;
					paint();
					apply();
				});
				paint();
			};
		}
		function optionsPage(c) {
			const page = (box) => {
				mLabel(box, c.type === 'select' ? '单选选项' : '多选选项');
				const meta = metaOf(c);
				const opts = Array.isArray(meta.options) ? meta.options : [];
				if (!opts.length) box.createDiv({ cls: 'bt-menu-note', text: '还没有选项' });
				const save = () => {
					patchMeta(c, { options: opts });
					persist();
					renderTable();
				};
				opts.forEach((o, i) => {
					const row = box.createDiv({ cls: 'bt-opt-row' });
					const sw = row.createDiv({ cls: 'bt-swatch', attr: { title: '点击换色' } });
					sw.style.background = o.color;
					sw.addEventListener('click', (e) => {
						e.stopPropagation();
						const ci = PALETTE.indexOf(o.color);
						o.color = PALETTE[(ci + 1 + PALETTE.length) % PALETTE.length];
						sw.style.background = o.color;
						save();
					});
					const inp = row.createEl('input', { cls: 'bt-opt-input' });
					inp.value = o.value;
					inp.addEventListener('click', (e) => e.stopPropagation());
					inp.addEventListener('change', () => {
						const v = inp.value.trim();
						if (!v) {
							inp.value = o.value;
							return;
						}
						o.value = v;
						save();
					});
					const del = row.createEl('button', { cls: 'bt-opt-del', text: '×', attr: { title: '删除选项' } });
					del.addEventListener('click', (e) => {
						e.stopPropagation();
						opts.splice(i, 1);
						save();
						replaceTop(optionsPage(c));
					});
				});
				const add = box.createDiv({ cls: 'bt-opt-row' });
				const ai = add.createEl('input', { cls: 'bt-opt-input', attr: { placeholder: '＋ 新选项' } });
				ai.addEventListener('click', (e) => e.stopPropagation());
				ai.addEventListener('keydown', (e) => {
					if (e.key !== 'Enter') return;
					const v = ai.value.trim();
					if (!v) return;
					ai.value = '';
					addOption(c, v);
					replaceTop(optionsPage(c));
				});
			};
			return page;
		}
		// ctx.keepDetail：从详情抽屉里用（改完保留抽屉）；ctx.refresh：改完重画抽屉里的值。
		function selectCellPage(c, r, ctx) {
			const keep = !!(ctx && ctx.keepDetail);
			const done = () => {
				if (ctx && ctx.refresh) ctx.refresh();
				renderTable(keep);
			};
			return (box) => {
				mLabel(box, c.type === 'select' ? '选择一项' : '选择（可多选）');
				const meta = metaOf(c);
				const opts = Array.isArray(meta.options) ? meta.options : [];
				const cur = c.type === 'select' ? (r[c.key] == null ? '' : String(r[c.key])) : parseArr(r[c.key]);
				opts.forEach((o) => {
					const on = c.type === 'select' ? cur === o.value : cur.indexOf(o.value) >= 0;
					mItem(box, o.value, () => {
						if (c.type === 'select') {
							setCell(r.id, c.key, o.value);
							r[c.key] = o.value;
							persist();
							closeMenu();
							done();
						} else {
							const next = on ? cur.filter((v) => v !== o.value) : cur.concat(o.value);
							const val = JSON.stringify(next);
							setCell(r.id, c.key, val);
							r[c.key] = val;
							persist();
							replaceTop(selectCellPage(c, r, ctx));
							done();
						}
					}, { dot: optionColor(c, o.value), active: on });
				});
				mSep(box);
				const add = box.createDiv({ cls: 'bt-opt-row' });
				const ai = add.createEl('input', { cls: 'bt-opt-input', attr: { placeholder: '＋ 新选项' } });
				ai.addEventListener('click', (e) => e.stopPropagation());
				ai.addEventListener('keydown', (e) => {
					if (e.key !== 'Enter') return;
					const v = ai.value.trim();
					if (!v) return;
					ai.value = '';
					addOption(c, v);
					if (c.type === 'select') {
						setCell(r.id, c.key, v);
						r[c.key] = v;
						persist();
						closeMenu();
						done();
					} else {
						const next = parseArr(r[c.key]).concat([v]);
						const val = JSON.stringify(next);
						setCell(r.id, c.key, val);
						r[c.key] = val;
						persist();
						replaceTop(selectCellPage(c, r, ctx));
						done();
					}
				});
			};
		}
		function colMenuPage(c) {
			return (box) => {
				mLabel(box, c.label);
				mItem(box, '改名', () => {
					closeMenu();
					startRename(c);
				});
				mItem(box, '改类型（' + (TYPES[c.type] ? TYPES[c.type].label : c.type) + '）', () => pushMenu(typeMenuPage(c)), { arrow: true });
				if (c.type === 'number') mItem(box, '数字格式…', () => pushMenu(numberFormatPage(c)), { arrow: true });
				if (c.type === 'select' || c.type === 'multiselect')
					mItem(box, '选项…', () => pushMenu(optionsPage(c)), { arrow: true });
				mSep(box);
				mItem(box, '向左插入列', () => insertColumnAt(c, -1));
				mItem(box, '向右插入列', () => insertColumnAt(c, +1));
				mSep(box);
				mItem(box, metaOf(c).hidden ? '取消隐藏' : '隐藏列', () => toggleHidden(c));
				mItem(box, metaOf(c).pin ? '取消钉住' : '钉住列', () => togglePinCol(c));
				mSep(box);
				mItem(box, '删除列', () => delColumnConfirm(c), { danger: true });
			};
		}
		// ---------------------------------------------------------- 筛选
		// 筛选属于当前视图：任何筛选改动都经此，顺带把视图配置写回。
		function applyFilters() {
			saveViewState();
			renderTable();
			renderStatus();
		}
		function syncFilterBtn() {
			if (!filterBtn) return;
			const n = condCount(filterTree);
			filterBtn.setText(n ? '筛选 · ' + n : '筛选');
			filterBtn.classList.toggle('is-active', n > 0);
			filterBtn.setAttr('title', n ? n + ' 个筛选条件已生效' : '筛选');
		}
		function syncFieldBtn() {
			if (!fieldBtn) return;
			const hid = cols().filter((c) => metaOf(c).hidden).length;
			fieldBtn.setText(hid ? '字段 · 隐藏 ' + hid : '字段');
			fieldBtn.classList.toggle('is-active', hid > 0);
			fieldBtn.setAttr('title', '显示/隐藏字段');
		}
		function syncGroupBtn() {
			if (!groupBtn) return;
			const c = groupCol();
			groupBtn.setText(c ? '分组 · ' + c.label : '分组');
			groupBtn.classList.toggle('is-active', !!c);
			groupBtn.setAttr('title', c ? '按「' + c.label + '」分组（点此更换）' : '按字段值分组');
		}
		function repaintFilter() {
			if (panel && panel.classList.contains('bt-filter-panel')) {
				renderFilterPanel(panel);
				positionPanel();
			}
			applyFilters();
		}
		// 计数/判空：只在「条件」叶子上数。
		function condCount(node) {
			if (!node) return 0;
			if (node.type === 'condition') return 1;
			let n = 0;
			for (const k of node.children || []) n += condCount(k);
			return n;
		}
		function hasFilters() {
			return condCount(filterTree) > 0;
		}
		// 剔除字段已删的条件；空掉的非根组也一并丢弃（根组即使空也保留）。
		function pruneNode(node, cs, isRoot) {
			if (node.type === 'condition') return cs.some((c) => c.key === node.field) ? node : null;
			const kids = [];
			for (const k of node.children || []) {
				const p = pruneNode(k, cs, false);
				if (p) kids.push(p);
			}
			node.children = kids;
			if (!kids.length && !isRoot) return null;
			return node;
		}
		function removeGroupFrom(node, target) {
			const kids = node.children || [];
			const i = kids.indexOf(target);
			if (i >= 0) {
				kids.splice(i, 1);
				return true;
			}
			for (const k of kids) if (k.type === 'group' && removeGroupFrom(k, target)) return true;
			return false;
		}

		function openFilterPanel(anchor) {
			const box = openPanel(anchor, 420, 'bt-filter-panel');
			renderFilterPanel(box);
			positionPanel();
		}
		function renderFilterPanel(box) {
			if (!box) return;
			box.empty();
			const cs = cols();
			filterTree = pruneNode(filterTree, cs, true) || newGroup('and'); // 丢掉字段已删的条件/空组

			const head = box.createDiv({ cls: 'bt-panel-head' });
			head.createSpan({ cls: 'bt-panel-title', text: '筛选' });
			if (hasFilters()) {
				const clear = head.createEl('button', { cls: 'bt-panel-act', text: '清空' });
				clear.addEventListener('click', (e) => {
					e.stopPropagation();
					filterTree = newGroup('and');
					repaintFilter();
					syncFilterBtn();
				});
			}

			if (!hasFilters()) {
				box.createDiv({ cls: 'bt-flt-empty', text: '还没有筛选条件。' });
			} else {
				renderGroupBody(box, filterTree, cs, 1);
			}
			// 空树时也放一个「＋ 条件」入口
			if (!hasFilters()) {
				const foot = box.createDiv({ cls: 'bt-flt-gfoot' });
				const add = btn(foot, '＋ 条件', () => {
					if (!cs.length) return;
					filterTree.children.push(newCond(cs[0].key, opsFor(cs[0].type)[0], ''));
					repaintFilter();
					syncFilterBtn();
				});
				add.addEventListener('click', (e) => e.stopPropagation());
				const addG = btn(foot, '＋ 条件组', () => {
					const g = newGroup('and');
					if (cs.length) g.children.push(newCond(cs[0].key, opsFor(cs[0].type)[0], ''));
					filterTree.children.push(g);
					repaintFilter();
					syncFilterBtn();
				});
				addG.addEventListener('click', (e) => e.stopPropagation());
			}
		}
		// 递归画条件树。depth 从 1（根）起；到 MAX_GROUP_DEPTH 就不再给「加条件组」。
		function renderGroupBody(container, node, cs, depth) {
			let host = container;
			if (depth > 1) {
				const g = container.createDiv({ cls: 'bt-flt-group' });
				const gh = g.createDiv({ cls: 'bt-flt-ghead' });
				gh.createSpan({ text: '满足' });
				fltOpSelect(gh, node);
				gh.createSpan({ text: '条件' });
				const gdel = gh.createEl('button', { cls: 'bt-flt-del', text: '×', attr: { title: '删除条件组' } });
				gdel.addEventListener('click', (e) => {
					e.stopPropagation();
					removeGroupFrom(filterTree, node);
					repaintFilter();
					syncFilterBtn();
				});
				host = g;
			} else {
				const lr = host.createDiv({ cls: 'bt-flt-logic' });
				lr.createSpan({ text: '满足' });
				fltOpSelect(lr, node);
				lr.createSpan({ text: '的条件' });
			}
			for (const child of node.children) {
				if (child.type === 'group') renderGroupBody(host, child, cs, depth + 1);
				else renderFilterRow(host, child, cs, node);
			}
			const foot = host.createDiv({ cls: 'bt-flt-gfoot' });
			const addC = btn(foot, '＋ 条件', () => {
				if (!cs.length) return;
				node.children.push(newCond(cs[0].key, opsFor(cs[0].type)[0], ''));
				repaintFilter();
				syncFilterBtn();
			});
			addC.addEventListener('click', (e) => e.stopPropagation());
			if (depth < MAX_GROUP_DEPTH) {
				const addG = btn(foot, '＋ 条件组', () => {
					const g = newGroup(node.op === 'or' ? 'or' : 'and');
					if (cs.length) g.children.push(newCond(cs[0].key, opsFor(cs[0].type)[0], ''));
					node.children.push(g);
					repaintFilter();
					syncFilterBtn();
				});
				addG.addEventListener('click', (e) => e.stopPropagation());
			}
		}
		function fltOpSelect(host, node) {
			const sel = host.createEl('select');
			sel.createEl('option', { text: '所有条件（且）', attr: { value: 'and' } });
			sel.createEl('option', { text: '任一条件（或）', attr: { value: 'or' } });
			sel.value = node.op;
			sel.addEventListener('change', () => {
				node.op = sel.value === 'or' ? 'or' : 'and';
				applyFilters(); // 结构不变，只重算
			});
			return sel;
		}
		function renderFilterRow(box, f, cs, parent) {
			let c = cs.find((x) => x.key === f.field);
			if (!c) return;
			const row = box.createDiv({ cls: 'bt-flt-row' });
			// 字段
			const fld = row.createEl('select', { cls: 'bt-flt-field' });
			for (const x of cs) fld.createEl('option', { text: x.label, attr: { value: x.key } });
			fld.value = c.key;
			fld.addEventListener('change', () => {
				f.field = fld.value;
				const nc = cs.find((x) => x.key === f.field) || cs[0];
				f.op = opsFor(nc.type)[0];
				f.value = '';
				repaintFilter();
			});
			// 运算
			const ops = opsFor(c.type);
			if (ops.indexOf(f.op) < 0) f.op = ops[0];
			const opSel = row.createEl('select', { cls: 'bt-flt-op' });
			for (const o of ops) opSel.createEl('option', { text: FILTER_OPS[o].label, attr: { value: o } });
			opSel.value = f.op;
			opSel.addEventListener('change', () => {
				f.op = opSel.value;
				repaintFilter(); // 值编辑器形态可能变，整面板重画
			});
			// 值
			renderFilterValue(row, c, f);
			// 删除
			const del = row.createEl('button', { cls: 'bt-flt-del', text: '×', attr: { title: '删除条件' } });
			del.addEventListener('click', (e) => {
				e.stopPropagation();
				const i = parent.children.indexOf(f);
				if (i >= 0) parent.children.splice(i, 1);
				repaintFilter();
				syncFilterBtn();
			});
		}
		function renderFilterValue(row, c, f) {
			if (!opNeedsValue(f.op)) {
				row.createSpan({ cls: 'bt-flt-val bt-flt-noval', text: '—' });
				return;
			}
			if (c.type === 'select' || c.type === 'multiselect') {
				const opts = metaOf(c).options;
				const sel = row.createEl('select', { cls: 'bt-flt-val' });
				sel.createEl('option', { text: '选择…', attr: { value: '' } });
				if (Array.isArray(opts)) for (const o of opts) sel.createEl('option', { text: o.value, attr: { value: o.value } });
				// 手输过的、已不在选项表里的值也补上，避免选不到
				if (f.value && !(Array.isArray(opts) && opts.some((o) => o.value === f.value))) {
					sel.createEl('option', { text: f.value, attr: { value: f.value } });
				}
				sel.value = f.value || '';
				sel.addEventListener('change', () => {
					f.value = sel.value;
					applyFilters();
				});
				return;
			}
			const inputType = c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text';
			const inp = row.createEl('input', { cls: 'bt-flt-val', attr: { type: inputType, placeholder: '值' } });
			inp.value = f.value == null ? '' : f.value;
			// 打字不重画面板（否则丢焦点），只刷新表格
			inp.addEventListener('input', () => {
				f.value = inp.value;
				applyFilters();
			});
		}

		// ---------------------------------------------------------- 分组（面板）
		function openGroupPanel(anchor) {
			closeMenu();
			const box = openPanel(anchor, 240, 'bt-group-panel');
			renderGroupPanel(box);
			positionPanel();
		}
		function renderGroupPanel(box) {
			if (!box) return;
			box.empty();
			const gcol = groupCol();
			box.createDiv({ cls: 'bt-panel-head' }).createSpan({ cls: 'bt-panel-title', text: '分组' });
			const mk = (label, type, key, active) => {
				const row = box.createDiv({ cls: 'bt-grp-row' + (active ? ' is-active' : '') });
				row.createSpan({ cls: 'bt-grp-name', text: label, attr: { title: label } });
				if (type) row.createSpan({ cls: 'bt-grp-type', text: type });
				row.addEventListener('click', (e) => {
					e.stopPropagation();
					setGroupBy(key);
				});
			};
			mk('不分组', '', null, !gcol);
			for (const c of cols()) mk(c.label, TYPES[c.type] ? TYPES[c.type].label : c.type, c.key, !!gcol && gcol.key === c.key);
		}
		function setGroupBy(key) {
			const next = key && cols().some((c) => c.key === key) ? key : null;
			if (next === groupBy) return;
			groupBy = next;
			collapsed.clear();
			saveViewState(); // 分组随视图持久化
			if (panel && panel.classList.contains('bt-group-panel')) {
				renderGroupPanel(panel);
				positionPanel();
			}
			syncGroupBtn();
			rerenderKeepScroll();
		}

		// ---------------------------------------------------------- 外观（单元格尺寸/字号，用户自调）
		function openAppearPanel(anchor) {
			closeMenu();
			const box = openPanel(anchor, 280, 'bt-appear-panel');
			renderAppearPanel(box);
			positionPanel();
		}
		function renderAppearPanel(box) {
			if (!box) return;
			box.empty();
			const head = box.createDiv({ cls: 'bt-panel-head' });
			head.createSpan({ cls: 'bt-panel-title', text: '外观' });
			const reset = head.createEl('button', { cls: 'bt-panel-act', text: '恢复默认' });
			reset.addEventListener('click', (e) => {
				e.stopPropagation();
				Object.assign(display, DISPLAY_DEFAULTS);
				applyDisplay();
				saveDisplay();
				renderAppearPanel(box);
				positionPanel();
			});
			box.createDiv({ cls: 'bt-appear-note', text: '拖滑杆即时生效、自动保存。列宽自适应按每列最宽内容定宽、封顶「最大列宽」。' });
			const row = (label, key, min, max, step, after) => {
				const r = box.createDiv({ cls: 'bt-appear-row' });
				r.createSpan({ cls: 'bt-appear-lab', text: label });
				const inp = r.createEl('input', {
					attr: { type: 'range', min: String(min), max: String(max), step: String(step) },
				});
				inp.value = String(display[key]);
				const val = r.createSpan({ cls: 'bt-appear-val', text: display[key] + 'px' });
				inp.addEventListener('input', (e) => {
					e.stopPropagation();
					display[key] = Number(inp.value);
					val.setText(display[key] + 'px');
					applyDisplay();
					if (after) after();
				});
				inp.addEventListener('change', (e) => {
					e.stopPropagation();
					saveDisplay();
				});
				return inp;
			};
			const toggle = (label, key, after) => {
				const r = box.createDiv({ cls: 'bt-appear-row' });
				r.createSpan({ cls: 'bt-appear-lab', text: label });
				const cb = r.createEl('input', { attr: { type: 'checkbox' } });
				cb.checked = !!display[key];
				r.createSpan({ cls: 'bt-spacer' });
				cb.addEventListener('change', (e) => {
					e.stopPropagation();
					display[key] = cb.checked;
					saveDisplay();
					if (after) after();
				});
				return cb;
			};
			// 改动「影响列宽」的项时，自适应要重算列宽（否则文字会挤/空）；自适应关着就不用管。
			const reflow = () => {
				if (display.autoWidth) rerenderKeepScroll();
			};
			row('上下内距', 'padY', 0, 16, 1);
			row('左右内距', 'padX', 2, 28, 1, reflow);
			row('表格字号', 'font', 9, 20, 1, reflow);
			row('行号列宽', 'idxW', 20, 80, 2);
			row('选项字号', 'chipFont', 8, 18, 1, reflow);
			row('文字左右内距', 'textPad', 0, 40, 1, reflow);
			toggle('列宽自适应', 'autoWidth', () => {
				if (!display.autoWidth) bakeAutoWidths(); // 关掉自适应：先把当前列宽固化，免得跳回旧值
				rerenderKeepScroll();
			});
			row('最大列宽', 'autoMax', 80, 800, 10, reflow);
		}

		// ---------------------------------------------------------- 字段显隐（统一入口）
		function openFieldPanel(anchor) {
			const box = openPanel(anchor, 264, 'bt-field-panel');
			renderFieldPanel(box);
			positionPanel();
		}
		function renderFieldPanel(box) {
			if (!box) return;
			box.empty();
			const cs = cols();
			const hid = cs.filter((c) => metaOf(c).hidden).length;
			const head = box.createDiv({ cls: 'bt-panel-head' });
			head.createSpan({ cls: 'bt-panel-title', text: '字段（' + (cs.length - hid) + '/' + cs.length + ' 显示）' });
			const toggleAll = head.createEl('button', { cls: 'bt-panel-act', text: hid ? '全部显示' : '全部隐藏' });
			toggleAll.addEventListener('click', (e) => {
				e.stopPropagation();
				const hide = hid === 0;
				for (const c of cs) patchMeta(c, { hidden: hide });
				persist();
				renderFieldPanel(box);
				positionPanel();
				applyFilters();
				syncFieldBtn();
			});
			for (const c of cs) {
				const hidden = !!metaOf(c).hidden;
				const row = box.createDiv({ cls: 'bt-fld-row' + (hidden ? ' is-hidden' : '') });
				const eye = row.createSpan({ cls: 'bt-fld-eye' });
				api.render.icon(eye, hidden ? 'eye-off' : 'eye');
				row.createSpan({ cls: 'bt-fld-name', text: c.label, attr: { title: c.label } });
				row.createSpan({ cls: 'bt-fld-type', text: TYPES[c.type] ? TYPES[c.type].label : c.type });
				const gear = row.createSpan({ cls: 'bt-fld-gear', attr: { title: '字段设置' } });
				api.render.icon(gear, 'settings-2');
				row.addEventListener('click', () => {
					patchMeta(c, { hidden: !hidden });
					persist();
					renderFieldPanel(box);
					positionPanel();
					applyFilters();
					syncFieldBtn();
				});
				// 锚点在面板关闭后会失效，先量下 rect 再关
				const rect = row.getBoundingClientRect();
				gear.addEventListener('click', (e) => {
					e.stopPropagation();
					closePanel();
					openMenu({ getBoundingClientRect: () => rect }, colMenuPage(c));
				});
			}
		}

		// ---------------------------------------------------------- 单元格
		function renderChip(parent, value, color) {
			const chip = parent.createSpan({ cls: 'bt-chip', text: value });
			chip.style.background = 'color-mix(in srgb, ' + color + ' 20%, transparent)';
			chip.style.boxShadow = 'inset 0 0 0 1px color-mix(in srgb, ' + color + ' 45%, transparent)';
			return chip;
		}
		// 多选单元格：芯片装不下时，从末尾往前隐藏并补一个「+N」（飞书式），使单元格保持单行、不撑高。
		// 注意：单元格芯片有 `max-width:100%`（防单个长值溢出），会让「只放得下 1 个」时也测得下 → 故先给它留出「+N」的位。
		// 性能：旧实现每格读 scrollWidth/clientWidth（强制同步布局），28 行 × 6 个多选列要 400ms+；
		// 这里改用画布测宽 + 已知列宽推算，不在渲染循环里触发布局。
		function fitMultiCell(td, chips, innerW) {
			if (chips.length < 2) return; // 单个芯片交给 CSS max-width
			if (!(innerW > 0)) return;
			const font = display.chipFont + 'px ' + (uiFontFamily || (uiFontFamily = getComputedStyle(el).fontFamily));
			const widths = chips.map((ch) => measureTxt(ch.textContent, font) + 19); // 8*2 padding + 3 margin
			let sum = 0;
			for (const w of widths) sum += w;
			if (sum <= innerW) return;
			let kept = 0;
			let used = 0;
			for (let i = 0; i < chips.length; i++) {
				const hidden = chips.length - i - 1;
				const moreW = hidden > 0 ? measureTxt('+' + hidden, font) + 16 : 0; // 7*2 + 2 margin
				if (used + widths[i] + moreW > innerW) break;
				used += widths[i];
				kept = i + 1;
			}
			if (kept === 0) {
				kept = 1;
				chips[0].style.maxWidth = 'calc(100% - 3.5em)';
			}
			for (let i = kept; i < chips.length; i++) chips[i].style.display = 'none';
			if (kept < chips.length) {
				const more = td.createSpan({ cls: 'bt-chip-more' });
				more.setText('+' + (chips.length - kept));
			}
		}
		function renderCell(td, r, c) {
			td.empty();
			td.removeClass('is-editing');
			const raw = r[c.key];
			if (c.type === 'checkbox') {
				const box = td.createEl('input', { cls: 'bt-check', attr: { type: 'checkbox' } });
				box.checked = !!raw;
				box.addEventListener('change', () => {
					const v = box.checked ? 1 : 0;
					setCell(r.id, c.key, v);
					r[c.key] = v;
					persist();
					if (groupBy === c.key) rerenderKeepScroll(); // 改的就是分组列 → 该行要换组
				});
				td.onclick = null;
				return;
			}
			if (c.type === 'select') {
				if (raw != null && raw !== '') renderChip(td, String(raw), optionColor(c, String(raw)));
				else td.createSpan({ cls: 'bt-cell-empty', text: '—' });
				td.onclick = (e) => {
					e.stopPropagation();
					openMenu(td, selectCellPage(c, r));
				};
				return;
			}
			if (c.type === 'multiselect') {
				const vals = parseArr(raw);
				if (vals.length) {
					td.addClass('bt-multi-cell');
					const chips = vals.map((v) => renderChip(td, v, optionColor(c, v)));
					const colW = colWByKey.get(c.key) || 0;
					fitMultiCell(td, chips, colW - 2 * (display.padX + display.textPad) - 2);
				} else td.createSpan({ cls: 'bt-cell-empty', text: '—' });
				td.onclick = (e) => {
					e.stopPropagation();
					openMenu(td, selectCellPage(c, r));
				};
				return;
			}
			if (c.type === 'url' || c.type === 'email' || c.type === 'phone') {
				const s = raw == null ? '' : String(raw);
				if (s) {
					const href = c.type === 'url' ? normalizeUrl(s) : (c.type === 'email' ? 'mailto:' : 'tel:') + s;
					td.createEl('a', { cls: 'bt-link', text: s, attr: { href } });
				} else {
					td.createSpan({ cls: 'bt-cell-empty', text: '—' });
				}
				td.onclick = (e) => {
					if (e.target.closest && e.target.closest('a')) return;
					editCell(td, r, c);
				};
				return;
			}
			const txt =
				c.type === 'number'
					? fmtNumber(raw, metaOf(c).format)
					: c.type === 'date'
					? fmtDate(raw)
					: raw == null
					? ''
					: String(raw);
			if (txt === '') td.createSpan({ cls: 'bt-cell-empty', text: '—' });
			else if (String(raw).indexOf('[[') >= 0) {
				// 含 [[双链]]：按 markdown 渲染，内链可点；其余仍走纯文本（省性能、避免误渲染）
				const md = td.createSpan({ cls: 'bt-cell-text bt-md', attr: { title: txt } });
				renderMd(md, String(raw));
			} else td.createSpan({ cls: 'bt-cell-text', text: txt, attr: { title: txt } });
			td.onclick = (e) => {
				if (e.target.closest && e.target.closest('a')) return; // 内链交给 Obsidian，别进编辑
				editCell(td, r, c);
			};
		}
		function editCell(td, r, c) {
			if (td.classList.contains('is-editing')) return;
			td.empty();
			td.addClass('is-editing');
			td.onclick = null;
			const inputType =
				c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : c.type === 'url' ? 'url' : c.type === 'email' ? 'email' : c.type === 'phone' ? 'tel' : 'text';
			const input = td.createEl('input', { cls: 'bt-input', attr: { type: inputType } });
			const raw = r[c.key];
			input.value = raw == null ? '' : String(raw);
			let done = false;
			const commit = (save) => {
				if (done) return;
				done = true;
				if (save) {
					let v;
					if (c.type === 'number') {
						const s = input.value.trim();
						v = s === '' ? null : Number(s);
						if (v != null && !isFinite(v)) v = null;
					} else {
						v = input.value === '' ? null : input.value;
					}
					setCell(r.id, c.key, v);
					r[c.key] = v;
					persist();
				}
				// 改的正是分组列 → 整表重渲染（该行要换组）。td 随即被重建，别再 renderCell 旧节点。
				if (save && groupBy === c.key) {
					rerenderKeepScroll();
					return;
				}
				renderCell(td, r, c);
			};
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					commit(true);
				} else if (e.key === 'Escape') {
					e.preventDefault();
					commit(false);
				}
			});
			input.addEventListener('blur', () => commit(true));
			input.addEventListener('click', (e) => e.stopPropagation());
			input.focus();
			if (input.select) input.select();
		}

		// ---------------------------------------------------------- 列宽拖拽 / 列重排
		function findHeaderAt(x, y) {
			let node = document.elementFromPoint(x, y);
			while (node && node !== el) {
				if (node.tagName === 'TH' && node.dataset && node.dataset.colIdx != null) return node;
				node = node.parentElement;
			}
			return null;
		}
		let dragCleanup = null;
		api.effect(() => {
			if (dragCleanup) dragCleanup();
		});
		function onHeaderPointerDown(c, ev) {
			if (ev.button !== 0) return;
			const cs = cols();
			const csIdx = cs.findIndex((x) => x.id === c.id);
			const pinned = !!metaOf(c).pin;
			const pinN = pinPrefix(cs);
			const sx = ev.clientX;
			const sy = ev.clientY;
			let moved = false;
			let dropAt = null;
			let line = null;
			const move = (e) => {
				if (!moved) {
					if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) < 5) return;
					if (pinned) return; // 钉住列不可拖
					moved = true;
					el.addClass('is-dragging');
					line = el.createDiv({ cls: 'bt-dropline' });
				}
				const r = el.getBoundingClientRect();
				const target = findHeaderAt(e.clientX, e.clientY);
				if (!target) {
					line.style.display = 'none';
					dropAt = null;
					return;
				}
				const tIdx = Number(target.dataset.colIdx);
				const tr = target.getBoundingClientRect();
				const after = e.clientX > tr.left + tr.width / 2;
				const ins = after ? tIdx + 1 : tIdx;
				if (pinN > 0 && ins < pinN) {
					line.style.display = 'none';
					dropAt = null;
					return;
				}
				line.style.display = 'block';
				line.style.left = Math.max(0, (after ? tr.right : tr.left) - r.left) + 'px';
				line.style.top = tr.top - r.top + 'px';
				line.style.height = tr.height + 'px';
				dropAt = ins;
			};
			const up = () => {
				window.removeEventListener('pointermove', move);
				window.removeEventListener('pointerup', up);
				dragCleanup = null;
				if (line) line.remove();
				el.removeClass('is-dragging');
				if (moved) {
					if (dropAt != null && dropAt !== csIdx && dropAt !== csIdx + 1) {
						reorderColumns(csIdx, dropAt);
						renderTable();
					}
				} else {
					cycleSort(c);
				}
			};
			window.addEventListener('pointermove', move);
			window.addEventListener('pointerup', up);
			dragCleanup = () => {
				window.removeEventListener('pointermove', move);
				window.removeEventListener('pointerup', up);
				if (line) line.remove();
			};
		}
		function attachResizer(th, c, colEl) {
			const grip = th.createDiv({ cls: 'bt-resizer' });
			grip.addEventListener('pointerdown', (ev) => {
				if (ev.button !== 0) return;
				ev.preventDefault();
				ev.stopPropagation();
				try {
					grip.setPointerCapture(ev.pointerId); // 合成事件无活动指针会抛，兜住即可
				} catch (e) {
					/* 忽略 */
				}
				const startX = ev.clientX;
				const startW = Math.max(48, th.offsetWidth); // 基线只在按下时取一次（拖动中 offsetWidth 会随设置变）
				let lastW = startW;
				// pointermove 只改 <col> 宽度，绝不 renderTable（scroll.empty 会毁掉被捕获的手柄）
				const onMove = (e) => {
					lastW = Math.max(48, startW + (e.clientX - startX));
					colEl.style.width = lastW + 'px';
				};
				const onUp = () => {
					grip.removeEventListener('pointermove', onMove);
					grip.removeEventListener('pointerup', onUp);
					// 手动拖列 = 接管列宽：先把当前「自适应」的列宽固化进 meta，再关掉自适应，
					// 否则其它列会在下次渲染时跳回旧的存储宽（体验突兀）。
					if (display.autoWidth) {
						bakeAutoWidths();
						display.autoWidth = false;
						saveDisplay();
						if (panel && panel.classList.contains('bt-appear-panel')) {
							renderAppearPanel(panel);
							positionPanel();
						}
					}
					// 存「拖拽增量算出的声明宽」，不读 getBoundingClientRect（有 filler 后两者相等，
					// 但按增量存才不会受未来任何拉伸影响）。
					patchMeta(c, { width: Math.round(lastW) });
					persist();
					updatePinOffsets();
				};
				grip.addEventListener('pointermove', onMove);
				grip.addEventListener('pointerup', onUp);
			});
		}

		// 钉住偏移量：渲染后从真实布局量取（table-layout:fixed 下浏览器会再分配余量，按 meta.width 求和会错位）
		function updatePinOffsets() {
			if (!tableEl || !theadRowEl || !tbodyEl) return;
			const heads = Array.prototype.slice.call(theadRowEl.children);
			if (!heads.length) return;
			heads[0].style.left = '0px';
			let left = heads[0].offsetWidth;
			const lefts = [];
			for (let k = 1; k < heads.length - 1; k++) {
				const th = heads[k];
				if (!th.classList.contains('is-pin')) break;
				th.style.left = left + 'px';
				lefts.push(left);
				left += th.offsetWidth;
			}
			if (!lefts.length) return;
			const rows = Array.prototype.slice.call(tbodyEl.children);
			for (const tr of rows) {
				// 组头行是整行 colspan 的 sticky cell，写 left 会让它双向粘死 → 跳过
				if (tr.classList.contains('bt-empty-row') || tr.classList.contains('bt-group-row')) continue;
				const tds = Array.prototype.slice.call(tr.children);
				if (tds[0]) tds[0].style.left = '0px';
				for (let k = 0; k < lefts.length; k++) {
					if (tds[k + 1]) tds[k + 1].style.left = lefts[k] + 'px';
				}
			}
		}
		api.host.onResize(() => {
			measureTopBar();
			updatePinOffsets();
			measureTheadH();
		});

		// ---------------------------------------------------------- 分组（单级）
		// 组头是 position:sticky 于 tbody，须落在 thead（top:0）正下方 → 量出表头实际高，写进 --bt-thead-h。
		function measureTheadH() {
			if (theadRowEl) el.style.setProperty('--bt-thead-h', Math.round(theadRowEl.getBoundingClientRect().height) + 'px');
		}
		function groupCol() {
			if (!groupBy) return null;
			return cols().find((c) => c.key === groupBy) || null;
		}
		// 组键：同键归一。空值一律 ''；checkbox 恒 '0'/'1'（无空组）；多选按排序后的值集合（重排不产生重复组）。
		function groupKeyOf(c, raw) {
			if (c.type === 'checkbox') return raw ? '1' : '0';
			if (c.type === 'multiselect') {
				const a = parseArr(raw);
				return a.length ? a.slice().sort().join('') : '';
			}
			return raw == null || raw === '' ? '' : String(raw);
		}
		// 组头标签：select/多选画 chip（用选项色）；空组写「空值」；checkbox 写 已勾选/未勾选。
		function paintGroupLabel(host, c, raw) {
			const lab = host.createSpan({ cls: 'bt-group-label' });
			// checkbox 恒两组、无「空值」：组的代表行 raw 可能是 SQL NULL，别当空值。
			if (c.type === 'checkbox') {
				lab.setText(raw ? '已勾选' : '未勾选');
				return;
			}
			const empty = raw == null || raw === '' || (c.type === 'multiselect' && !parseArr(raw).length);
			if (empty) {
				lab.addClass('is-empty');
				lab.setText('空值');
				return;
			}
			if (c.type === 'select') {
				renderChip(lab, String(raw), optionColor(c, String(raw)));
				return;
			}
			if (c.type === 'multiselect') {
				for (const v of parseArr(raw)) renderChip(lab, v, optionColor(c, v));
				return;
			}
			lab.setText(displayText(c, raw) || '空值');
		}
		// 单趟按 rs 顺序推入 → 组内保序；组间升序，空值组恒最后。
		function bucketRows(c, rs) {
			const map = new Map();
			for (const r of rs) {
				const k = groupKeyOf(c, r[c.key]);
				let b = map.get(k);
				if (!b) {
					b = { key: k, raw: r[c.key], rows: [] };
					map.set(k, b);
				}
				b.rows.push(r);
			}
			const arr = Array.from(map.values());
			arr.sort((a, b) => {
				const ea = a.key === '';
				const eb = b.key === '';
				if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1;
				if (c.type === 'number') {
					const na = Number(a.raw);
					const nb = Number(b.raw);
					if (isFinite(na) && isFinite(nb) && na !== nb) return na - nb;
				} else if (c.type === 'checkbox') {
					return (a.key === '1' ? 1 : 0) - (b.key === '1' ? 1 : 0);
				} else if (c.type === 'date') {
					const sa = String(a.raw);
					const sb = String(b.raw);
					return sa < sb ? -1 : sa > sb ? 1 : 0;
				} else if (c.type === 'select') {
					const opts = (metaOf(c).options || []).map((o) => o.value);
					const ia = opts.indexOf(String(a.raw));
					const ib = opts.indexOf(String(b.raw));
					if (ia !== ib) return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
				}
				return displayText(c, a.raw).localeCompare(displayText(c, b.raw));
			});
			return arr;
		}
		// 重渲染但保住滚动位置（renderTable 会 scroll.empty() 把 scrollTop 归零）。
		function rerenderKeepScroll(keepDetail) {
			const top = scroll.scrollTop;
			renderTable(keepDetail);
			renderStatus();
			scroll.scrollTop = top;
		}

		// ---------------------------------------------------------- 渲染
		function buildHeader(hr, c, fullIdx, pinSet, colEl) {
			const th = hr.createEl('th', { cls: 'bt-th' + (fullIdx < pinSet ? ' is-pin' : '') });
			th.dataset.colIdx = String(fullIdx);
			if (sort.key === c.key) th.addClass('is-sorted');
			thById.set(c.id, th);
			const inner = th.createDiv({ cls: 'bt-th-inner' });
			// 飞书式：列名前放一枚类型图标（Lucide 名不被识别时退回字形）
			const ic = inner.createSpan({ cls: 'bt-th-icon', attr: { 'aria-hidden': 'true' } });
			const pair = FIELD_ICON[c.type] || FIELD_ICON.text;
			try {
				api.render.icon(ic, pair[0]);
			} catch (e) {
				/* 图标名不被识别：走字形兜底 */
			}
			if (!ic.querySelector('svg')) ic.setText(pair[1]);
			const label = inner.createSpan({ cls: 'bt-th-label', text: c.label, attr: { title: c.label + '（右键：列操作）' } });
			label.addEventListener('pointerdown', (ev) => onHeaderPointerDown(c, ev));
			if (sort.key === c.key) inner.createSpan({ cls: 'bt-sort', text: sort.dir === 'desc' ? '▼' : '▲' });
			// 列菜单改为右键触发（原来是个常驻 ⋯ 按钮，占宽且易误触）
			th.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				e.stopPropagation();
				openMenu(th, colMenuPage(c));
			});
			if (colEl) attachResizer(th, c, colEl);
			return th;
		}
		// 按「一列最宽内容」算列宽：量文字（canvas）取该列最大值，加左右内距与边框，
		// 下限 MIN_AUTO_W、上限 display.autoMax。列宽自适应开时用它，否则用存的 meta.width。
		const MIN_AUTO_W = 48;
		function autoColWidth(c, rs) {
			const family = getComputedStyle(el).fontFamily;
			const cellFont = display.font + 'px ' + family;
			const chipFont = display.chipFont + 'px ' + family;
			const CHIP_CHROME = 19; // chip padding 8*2 + margin-right 3
			let w = 0;
			for (const r of rs) {
				const raw = r[c.key];
				if (raw == null || raw === '') continue;
				if (c.type === 'checkbox') {
					w = Math.max(w, 18);
				} else if (c.type === 'select' || c.type === 'multiselect') {
					const vals = c.type === 'select' ? [String(raw)] : parseArr(raw);
					if (!vals.length) continue;
					let s = 0;
					for (const v of vals) s += measureTxt(v, chipFont) + CHIP_CHROME;
					w = Math.max(w, s);
				} else {
					w = Math.max(w, measureTxt(displayText(c, raw), cellFont));
				}
			}
			// 表头（图标 + 标签）也要放得下
			w = Math.max(w, measureTxt(c.label, cellFont) + 24);
			const needed = w + 2 * (display.padX + display.textPad) + 2; // +2 边框
			return Math.round(Math.min(Math.max(needed, MIN_AUTO_W), Math.max(MIN_AUTO_W, display.autoMax)));
		}

		// 把当前「自适应」算出的列宽写进 meta（关闭自适应 / 手动拖列时固化，避免列宽跳回旧值）
		function bakeAutoWidths() {
			if (!theadRowEl) return;
			const vis = visibleCols(cols());
			const ths = Array.prototype.slice.call(theadRowEl.children).filter(
				(th) => !th.classList.contains('bt-idx') && !th.classList.contains('bt-act-th') && !th.classList.contains('bt-fill-th')
			);
			ths.forEach((th, i) => {
				const c = vis[i];
				if (c) patchMeta(c, { width: Math.round(th.offsetWidth) });
			});
		}

		function renderTable(keepDetail) {
			// 默认关掉详情抽屉（免得留一份过期快照）；keepDetail=true 时保留（详情内编辑后刷新背后表格用）
			if (!keepDetail) closeDetail(true);
			uiFontFamily = getComputedStyle(el).fontFamily || getComputedStyle(el.ownerDocument.body).fontFamily;
			scroll.empty();
			thById.clear();
			setBtBg();
			const cs = cols();
			const vis = visibleCols(cs);
			const pinSet = pinPrefix(cs);
			const rs = rowsFor();
			const gcol = groupCol();
			if (groupBy && !gcol) groupBy = null; // 分组列被删：静默退化为不分组
			const numById = gcol ? new Map(rs.map((r, i) => [r.id, i + 1])) : null;
			const table = scroll.createEl('table', { cls: 'bt-table' });
			tableEl = table;
			const cg = table.createEl('colgroup');
			cg.createEl('col', { cls: 'bt-col-idx' }); // 宽度由 CSS 变量 --bt-idx-w 控制（见「外观」面板）
			const colEls = [];
			for (const c of vis) {
				const col = cg.createEl('col');
				const w = display.autoWidth ? autoColWidth(c, rs) : metaOf(c).width || DEFAULT_W;
				col.style.width = w + 'px';
				colEls.push(col);
			}
			colWByKey = new Map(vis.map((c, i) => [c.key, parseFloat(colEls[i].style.width) || 0]));
			cg.createEl('col', { cls: 'bt-col-act' }).style.width = '52px';
			// 吸收余量的 filler 列：table-layout:fixed + width:100% 下，未定宽的列独吞剩余宽度，
			// 这样其余各列的「声明宽=渲染宽」，列宽/钉住偏移才不会越用越宽（无 filler 时余量按比例摊给所有列）。
			cg.createEl('col', { cls: 'bt-col-fill' });

			const hr = table.createEl('thead').createEl('tr');
			theadRowEl = hr;
			hr.createEl('th', { cls: 'bt-th bt-idx', text: '#' });
			vis.forEach((c, i) => buildHeader(hr, c, cs.indexOf(c), pinSet, colEls[i]));
			hr.createEl('th', { cls: 'bt-th bt-act-th' });
			hr.createEl('th', { cls: 'bt-th bt-fill-th' });

			const tb = table.createEl('tbody');
			tbodyEl = tb;
			const renderRow = (r, num) => {
				const tr = tb.createEl('tr');
				// 行号格：点开记录详情（单元格点击是其「就地编辑」，故此入口不与之冲突）
				const idxTd = tr.createEl('td', { cls: 'bt-idx', text: String(num), attr: { title: '点开记录详情' } });
				idxTd.addEventListener('click', () => openDetail(r, num));
				for (const c of vis) {
					const td = tr.createEl('td');
					if (cs.indexOf(c) < pinSet) td.addClass('is-pin');
					renderCell(td, r, c);
				}
				const delCell = tr.createEl('td', { cls: 'bt-row-del-cell' });
				// 悬停才出现的「展开详情」（靠 CSS，隐藏时 pointer-events:none）
				const expand = delCell.createEl('button', { cls: 'bt-row-expand', text: '↗', attr: { title: '记录详情' } });
				expand.addEventListener('click', (e) => {
					e.stopPropagation();
					openDetail(r, num);
				});
				const d = delCell.createEl('button', { cls: 'bt-row-del', text: '×', attr: { title: '删除行' } });
				d.addEventListener('click', () => {
					delRow(r.id);
					persist();
					renderTable();
					renderStatus();
				});
				tr.createEl('td', { cls: 'bt-fill' });
			};
			if (!rs.length) {
				tb.createEl('tr', { cls: 'bt-empty-row' }).createEl('td', {
					cls: 'bt-empty',
					attr: { colspan: String(vis.length + 3) },
					text: search || hasFilters() ? '无匹配行。' : '没有行。点「＋ 行」添加。',
				});
			} else if (gcol) {
				for (const b of bucketRows(gcol, rs)) {
					const gr = tb.createEl('tr', { cls: 'bt-group-row' });
					const cell = gr.createEl('td', { cls: 'bt-group-cell', attr: { colspan: String(vis.length + 3) } });
					cell.dataset.gkey = b.key;
					const isCol = collapsed.has(b.key);
					cell.createSpan({ cls: 'bt-group-toggle', text: isCol ? '▸' : '▾' });
					paintGroupLabel(cell, gcol, b.raw);
					cell.createSpan({ cls: 'bt-group-count', text: String(b.rows.length) });
					cell.addEventListener('click', () => {
						if (collapsed.has(b.key)) collapsed.delete(b.key);
						else collapsed.add(b.key);
						rerenderKeepScroll();
					});
					if (!isCol) for (const r of b.rows) renderRow(r, numById.get(r.id));
				}
			} else {
				rs.forEach((r, i) => renderRow(r, i + 1));
			}
			updatePinOffsets();
			measureTheadH();
		}

		function renderStatus() {
			const total = countRows(TID);
			const cs = cols();
			const vis = visibleCols(cs).length;
			const t = tableById(TID);
			let ver = '?';
			try {
				ver = q('SELECT sqlite_version() AS v')[0].v;
			} catch (e) {
				/* 忽略 */
			}
			// 有搜索或筛选时显示「命中/总」行数
			const filtered = !!search || hasFilters();
			const shown = filtered ? rowsFor().length : total;
			const rowTxt = filtered ? shown + '/' + total + ' 行' : total + ' 行';
			status.removeClass('is-error');
			status.setText(
				(t ? t.name + ' · ' : '') + rowTxt + ' · ' + vis + '/' + cs.length + ' 列 · ' + tables().length + ' 张表 · SQLite ' + ver + ' · ' + DB_PATH
			);
			status.setAttr('title', 'DB 文件：' + DB_PATH + '\nsql.js 加载 ' + loadMs + 'ms');
		}

		function renderToolbar() {
			toolbar.empty();
			btn(toolbar, '＋ 行', () => {
				addRow();
				persist();
				renderTable();
				renderStatus();
			}, true);
			const nameEl = toolbar.createEl('input', { cls: 'bt-input-c', attr: { type: 'text', placeholder: '新列名' } });
			const typeEl = toolbar.createEl('select', { cls: 'bt-input-c' });
			TYPE_KEYS.forEach((k) => typeEl.createEl('option', { text: TYPES[k].label, attr: { value: k } }));
			const addCol = () => {
				const label = nameEl.value.trim();
				if (!label) {
					nameEl.focus();
					return;
				}
				addColumn(label, typeEl.value, null);
				nameEl.value = '';
				persist();
				renderTable();
				renderStatus();
			};
			btn(toolbar, '＋ 列', addCol);
			nameEl.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') addCol();
			});
			// 字段：统一的显隐入口（点自己再点一次 = 收起）
			fieldBtn = btn(toolbar, '字段', (e) => {
				e.stopPropagation();
				if (panel && panel.classList.contains('bt-field-panel')) closePanel();
				else openFieldPanel(fieldBtn);
			});
			// 筛选：多条件（且/或）
			filterBtn = btn(toolbar, '筛选', (e) => {
				e.stopPropagation();
				if (panel && panel.classList.contains('bt-filter-panel')) closePanel();
				else openFilterPanel(filterBtn);
			});
			// 分组：按一个字段的值把记录分块（点自己再点一次 = 收起）
			groupBtn = btn(toolbar, '分组', (e) => {
				e.stopPropagation();
				if (panel && panel.classList.contains('bt-group-panel')) closePanel();
				else openGroupPanel(groupBtn);
			});
			// 外观：调单元格尺寸/字号（点自己再点一次 = 收起）
			appearBtn = btn(toolbar, '外观', (e) => {
				e.stopPropagation();
				if (panel && panel.classList.contains('bt-appear-panel')) closePanel();
				else openAppearPanel(appearBtn);
			});
			syncFieldBtn();
			syncFilterBtn();
			syncGroupBtn();
			toolbar.createDiv({ cls: 'bt-spacer' });
			const searchEl = toolbar.createEl('input', { cls: 'bt-search', attr: { type: 'search', placeholder: '搜索…' } });
			searchEl.value = search;
			searchEl.addEventListener('input', () => {
				search = searchEl.value.trim();
				saveViewState();
				renderTable();
				renderStatus();
			});
			const resetBtn = btn(toolbar, '重置', () => {
				btConfirm(resetBtn, '清空当前数据表并恢复示例数据？此操作不可撤销。', reset);
			});
			// 阻止这次点击继续冒泡到 el 的「点空白关对话框」委托（否则刚开就被关）
			resetBtn.addEventListener('click', (e) => e.stopPropagation());
		}

		// 只重置当前表（表本身保留，id 不变）；不影响同一 base 里其它表。
		function reset() {
			run('DROP TABLE IF EXISTS ' + DATA_T(TID));
			createDataTable(TID);
			run('DELETE FROM _cols WHERE table_id=?', [TID]);
			seed();
			sort = { key: null, dir: 'asc' };
			search = '';
			filterTree = newGroup('and');
			groupBy = null;
			collapsed.clear();
			saveViewState(); // 列都换了，当前视图的旧条件也一并清掉
			closePanel();
			persist();
			renderToolbar();
			renderViews();
			renderTable();
			renderStatus();
		}

		// ---- 首屏 ----
		if (migrated) {
			await saveNow();
			await api.settings.set(MIGRATE_KEY, null);
			console.info('[bitable] 已把旧 base64 数据迁移到文件：' + DB_PATH);
		}
		if (schemaState === 'fresh') {
			seed(); // 全新库：第一张表给点示例数据
			persist();
		} else if (schemaState === 'migrated') {
			persist(); // 迁移过结构（补列/改名 _data），把文件也写一致
		}
		void api.settings.set('activeTableId', TID);
		loadViewsForTable();
		renderTabs();
		renderViews();
		renderToolbar();
		renderTable();
		renderStatus();
		measureTopBar();
	},
};
