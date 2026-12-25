// memos.js — Memos 风格整页（模板空间）
// 单 widget 三栏：左导航 / 中栏（输入 + 时间线）/ 右栏（搜索 + 活跃热力图 + 标签）。
// 数据来自日记里的「重点事件」条目（lib/memo.js），写入也回到今日日记。
// 「记下」= 往今日日记 marker 下方追加 `- **HH:MM** 内容`；多行内容续行缩进两格。

import {
	appendMemo,
	formatRelative,
	loadRecentMemos,
	notifyChanged,
	nowHM,
	onChanged,
} from 'lib/memo.js';

// ---------------------------------------------------------------- 图标

const ICONS = {
	home: '<path d="M4 11.2 12 4l8 7.2"/><path d="M6.5 10.5V20h11v-9.5"/>',
	folder:
		'<path d="M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4.2l1.8 2H19a1.5 1.5 0 0 1 1.5 1.5v8.9a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
	link: '<path d="M10 13.5a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7l-1.4 1.4"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.4-1.4"/>',
	compass: '<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2.2 5.3-5.3 2.2 2.2-5.3z"/>',
	settings:
		'<circle cx="12" cy="12" r="3.2"/><path d="M12 2.6V5M12 19v2.4M2.6 12H5M19 12h2.4M5.4 5.4 7 7M17 17l1.6 1.6M18.6 5.4 17 7M7 17l-1.6 1.6"/>',
	database:
		'<ellipse cx="12" cy="5.5" rx="7.5" ry="2.9"/><path d="M4.5 5.5v13c0 1.6 3.4 2.9 7.5 2.9s7.5-1.3 7.5-2.9v-13"/><path d="M4.5 12c0 1.6 3.4 2.9 7.5 2.9s7.5-1.3 7.5-2.9"/>',
	script:
		'<path d="M13.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10A1.5 1.5 0 0 0 18.5 19V8.5z"/><path d="M13.5 3.5V8.5h5"/><path d="m10.5 12-1.8 1.8 1.8 1.8"/><path d="M13.5 15.6h2.3"/>',
	search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
	plus: '<path d="M12 5.5v13M5.5 12h13"/>',
	more: '<circle cx="6" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="18" cy="12" r="1.5"/>',
	check: '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="m8.2 12.2 2.6 2.6 5-5.4"/>',
	code: '<path d="m9 8-4.5 4L9 16M15 8l4.5 4L15 16"/>',
	clip: '<path d="M20.5 11.5 12 20a5 5 0 0 1-7-7l8.5-8.5a3.2 3.2 0 0 1 4.6 4.6l-8.1 8.1a1.6 1.6 0 0 1-2.3-2.3l7.3-7.3"/>',
	expand: '<path d="M15 3.5h5.5V9M9 20.5H3.5V15M20.5 3.5 14 10M3.5 20.5 10 14"/>',
};

const SVG_OPEN =
	'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
	'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';

// 本地图标名 → Lucide 名（内核 api.render.icon 转给 setIcon）；对不上就回退内联 SVG
const LUCIDE = {
	home: 'house',
	folder: 'folder',
	link: 'link',
	compass: 'compass',
	settings: 'settings',
	database: 'database',
	script: 'file-code-2',
	search: 'search',
	plus: 'plus',
	more: 'ellipsis',
	check: 'square-check',
	code: 'code',
	clip: 'paperclip',
	expand: 'maximize-2',
};

/** 优先用内核图标；内核不认这个名字（渲染不出 svg）时回退到内联 SVG。 */
function putIcon(host, name, api) {
	const box = host.createSpan({ cls: 'memos-ico' });
	if (api && api.render && api.render.icon) {
		try {
			api.render.icon(box, LUCIDE[name] || name);
		} catch (e) {
			/* 内核没有这个图标，走回退 */
		}
	}
	if (!box.querySelector('svg')) box.innerHTML = `${SVG_OPEN}${ICONS[name] || ''}</svg>`;
	return box;
}

// ---------------------------------------------------------------- 结构常量

const NAV = [
	{ id: 'home', icon: 'home', label: '主页' },
	{ id: 'projects', icon: 'folder', label: '项目' },
	{ id: 'resources', icon: 'link', label: '资源库' },
	{ id: 'explore', icon: 'compass', label: '探索' },
	{ id: 'scripts', icon: 'script', label: '脚本' },
	{ id: 'library', icon: 'database', label: '笔记库状态' },
	{ id: 'settings', icon: 'settings', label: '设置' },
];

const TOOLS = [
	{ key: 'tag', glyph: '#', title: '标签', insert: '#' },
	{ key: 'task', icon: 'check', title: '任务', insert: '- [ ] ' },
	{ key: 'code', icon: 'code', title: '代码块', insert: '```\n\n```', back: -4 },
	{ key: 'quote', glyph: '❝', title: '引用', insert: '> ' },
	{ key: 'clip', icon: 'clip', title: '图片', insert: '![[]]', back: -2 },
	{ key: 'expand', icon: 'expand', title: '放大编辑', expand: true },
];

const VIS_OPTIONS = ['所有人可见', '仅自己可见', '仅关注者可见'];

const HEAT_DAYS = 7 * 16; // 16 周
const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];
// 笔记库状态统计排除的目录（内核/widget 自身、附件区、模板、copilot）
const LIB_SKIP = ['home/', '.obsidian/', '.trash/', 'copilot', '模板/'];

// ---------------------------------------------------------------- 样式

const CSS = `
.memos-app {
	--mm-green: var(--ek-accent);
	--mm-green-ink: var(--ek-accent);
	position: relative;
	display: flex;
	height: 100%;
	min-height: 0;
	overflow: hidden;
	background: var(--ek-paper);
	color: var(--ek-ink);
	font-size: var(--font-ui-small);
}
/* 图标槽（内核 setIcon 或回退 SVG 都塞进这里） */
.memos-ico { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }
/* 左导航 */
.memos-rail { flex: 0 0 176px; display: flex; flex-direction: column; gap: 2px;
	padding: var(--sr-space-md) var(--sr-space-sm); border-right: 1px solid var(--ek-line);
	background: var(--ek-raised); min-height: 0; overflow-y: auto; }
.memos-brand { display: flex; align-items: center; gap: 8px; padding: 0 8px var(--sr-space-md); }
.memos-avatar { width: 26px; height: 26px; border-radius: 50%; flex: 0 0 auto;
	display: flex; align-items: center; justify-content: center;
	background: var(--ek-paper); border: 1px solid var(--ek-line);
	color: var(--ek-accent); font-size: 12px; font-weight: 600; }
.memos-brand-name { font-size: 14px; font-weight: 600; letter-spacing: -.01em; color: var(--ek-ink); }
.memos-badge { font-size: 9px; padding: 0 6px; border-radius: var(--ek-radius-sm);
	background: var(--ek-accent-soft); color: var(--ek-accent); font-weight: 500; letter-spacing: .08em; }
.memos-nav-item { display: flex; align-items: center; gap: 10px; padding: 7px 10px;
	border-radius: var(--ek-radius-sm); color: var(--ek-ink-2); cursor: pointer;
	transition: background .15s ease, color .15s ease; }
.memos-nav-item:hover { background: var(--ek-hover); color: var(--ek-ink); }
.memos-nav-item.is-active { background: var(--ek-accent-soft); color: var(--ek-accent); font-weight: 600; }
.memos-nav-item svg { width: 16px; height: 16px; flex: 0 0 auto; }
.memos-nav-gap { flex: 1 1 auto; min-height: var(--sr-space-md); }
/* 中栏 */
.memos-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column;
	gap: var(--sr-space-md); padding: var(--sr-space-md); overflow: hidden; }
.memos-composer { flex: 0 0 auto; border: 1px solid var(--ek-line); border-radius: var(--ek-radius-lg);
	background: var(--ek-paper); padding: 12px 16px; display: flex; flex-direction: column;
	gap: var(--sr-space-sm); transition: border-color .15s ease, box-shadow .15s ease; }
.memos-composer:focus-within { border-color: var(--ek-accent); box-shadow: 0 0 0 2px var(--ek-accent-soft); }
.memos-input { width: 100%; border: none; background: transparent; box-shadow: none; resize: none;
	padding: 2px 0; min-height: 2.4em; max-height: 12em; font-size: var(--font-ui-medium);
	line-height: 1.55; color: var(--ek-ink); }
.memos-input::placeholder { color: var(--ek-faint); }
.memos-input:focus, .memos-input:focus-visible { outline: none; box-shadow: none; }
.memos-composer.is-expanded .memos-input { min-height: 16em; max-height: 40vh; }
.memos-tools { display: flex; align-items: center; gap: 2px; flex-wrap: wrap; }
.memos-app button.memos-tool { width: 26px; height: 26px; padding: 0; border: none; background: transparent;
	box-shadow: none; border-radius: var(--ek-radius-sm); color: var(--ek-faint); cursor: pointer;
	display: inline-flex; align-items: center; justify-content: center; font-size: var(--font-ui-small); }
.memos-app button.memos-tool:hover { background: var(--ek-hover); color: var(--ek-ink); }
.memos-tool svg { width: 15px; height: 15px; }
.memos-foot { display: flex; align-items: center; gap: var(--sr-space-sm); }
.memos-vis { padding: 3px 8px; border-radius: var(--ek-radius-sm); border: 1px solid var(--ek-line);
	background: var(--ek-paper); color: var(--ek-ink-3); font-size: var(--font-smaller); cursor: pointer; }
button.memos-save { margin-left: auto; padding: 6px 18px; border: none; border-radius: var(--ek-radius-sm);
	background: var(--ek-accent); color: var(--ek-on-accent); font-weight: 600;
	font-size: var(--font-ui-small); cursor: pointer; transition: background .15s ease; }
button.memos-save:hover { background: color-mix(in srgb, var(--ek-accent) 88%, var(--ek-ink)); }
.memos-save:disabled { opacity: .55; cursor: default; }
.memos-status { min-height: 1.1em; font-size: var(--font-smaller); color: var(--ek-ink-3); }
.memos-status.is-err { color: var(--ek-danger); }
/* 时间线 */
.memos-feed { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex;
	flex-direction: column; gap: var(--sr-space-lg); padding-right: 2px; }
.memos-item { display: flex; flex-direction: column; gap: 6px; }
.memos-item-head { display: flex; align-items: center; gap: var(--sr-space-sm);
	color: var(--ek-ink-3); font-size: var(--font-smaller); }
.memos-logo { width: 16px; height: 16px; border-radius: var(--ek-radius-sm);
	background: var(--ek-accent-soft); color: var(--ek-accent);
	display: inline-flex; align-items: center; justify-content: center;
	font-size: 9px; font-weight: 600; flex: 0 0 auto; }
.memos-item-actions { margin-left: auto; display: flex; gap: 2px; }
.memos-item-body { border: 1px solid var(--ek-line); border-radius: var(--ek-radius);
	background: var(--ek-paper); padding: 10px 14px;
	transition: background .15s ease, border-color .15s ease; }
.memos-item-body.is-clickable { cursor: pointer; }
.memos-item-body.is-clickable:hover { background: var(--ek-hover); border-color: var(--ek-line-strong); }
.memos-empty { color: var(--ek-ink-3); font-size: var(--font-smaller);
	text-align: center; padding: 18px 6px; }
/* 右栏 */
.memos-side { flex: 0 0 250px; border-left: 1px solid var(--ek-line); padding: var(--sr-space-md);
	background: var(--ek-paper); min-height: 0; overflow-y: auto; display: flex;
	flex-direction: column; gap: var(--sr-space-md); }
.memos-search { display: flex; align-items: center; gap: 6px; padding: 6px 10px;
	border: 1px solid var(--ek-line); border-radius: var(--ek-radius-sm);
	background: var(--ek-paper); color: var(--ek-faint);
	transition: border-color .15s ease; }
.memos-search:focus-within { border-color: var(--ek-accent); }
.memos-search input { flex: 1 1 auto; min-width: 0; border: none; background: transparent;
	box-shadow: none; outline: none; color: var(--ek-ink); font-size: var(--font-smaller); }
.memos-search input::placeholder { color: var(--ek-faint); }
.memos-search svg { width: 14px; height: 14px; flex: 0 0 auto; }
.memos-heat-wrap { display: flex; gap: 6px; }
.memos-heat { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 11px); gap: 3px; }
.memos-heat-cell { width: 11px; height: 11px; border-radius: 3px;
	background: color-mix(in srgb, var(--ek-line-strong) 55%, transparent); }
.memos-heat-cell.l1 { background: color-mix(in srgb, var(--mm-green) 24%, transparent); }
.memos-heat-cell.l2 { background: color-mix(in srgb, var(--mm-green) 46%, transparent); }
.memos-heat-cell.l3 { background: color-mix(in srgb, var(--mm-green) 70%, transparent); }
.memos-heat-cell.l4 { background: var(--mm-green); }
.memos-heat-cell.is-future { background: transparent; }
.memos-heat-days { display: grid; grid-template-rows: repeat(7, 11px); gap: 3px;
	font-size: 9px; line-height: 11px; color: var(--ek-ink-3); }
.memos-muted { color: var(--ek-ink-3); font-size: var(--font-smaller); }
.memos-sec-head { display: flex; align-items: center; gap: 6px;
	color: var(--ek-ink-2); font-size: 11px; font-weight: 500; letter-spacing: 0.04em; }
.memos-sec-head .memos-plus { margin-left: auto; cursor: pointer; width: 16px; height: 16px;
	display: inline-flex; align-items: center; justify-content: center; border-radius: var(--sr-radius-sm); }
.memos-sec-head .memos-plus:hover { background: var(--ek-hover); color: var(--ek-ink); }
.memos-sec-head svg { width: 14px; height: 14px; }
.memos-chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.memos-chip { font-size: var(--font-smallest); padding: 2px 9px; border-radius: var(--sr-radius-pill);
	background: var(--ek-soft); border: 1px solid transparent;
	color: var(--ek-ink-2); cursor: pointer; transition: background .15s ease, color .15s ease; }
.memos-chip:hover { background: var(--ek-hover); color: var(--ek-ink); }
.memos-chip.is-on { background: var(--ek-accent-soft); color: var(--ek-accent); }
.memos-taglist { display: flex; flex-direction: column; gap: 1px; margin-top: 6px; }
.memos-tagrow { display: flex; align-items: center; gap: 8px; padding: 4px 8px;
	border-radius: var(--ek-radius-sm); color: var(--ek-ink-3);
	cursor: pointer; font-size: var(--font-smaller); }
.memos-tagrow:hover { background: var(--ek-hover); color: var(--ek-ink); }
.memos-tagrow.is-on { color: var(--ek-accent); }
.memos-count { margin-left: auto; font-size: var(--font-smallest); }
/* 笔记库状态 */
.memos-lib { display: flex; flex-direction: column; gap: 5px; margin-top: 6px; }
.memos-lib-total { font-size: var(--font-smaller); color: var(--ek-ink-3); }
.memos-lib-total b { color: var(--ek-accent); font-size: var(--font-ui-medium); }
.memos-lib-row { display: flex; align-items: center; gap: 8px; font-size: var(--font-smallest);
	color: var(--ek-ink-3); }
.memos-lib-name { flex: 0 0 58px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
	color: var(--ek-ink); }
.memos-lib-track { flex: 1 1 auto; height: 5px; border-radius: 3px;
	background: var(--ek-soft); overflow: hidden; }
.memos-lib-fill { height: 100%; border-radius: 3px;
	background: color-mix(in srgb, var(--mm-green) 62%, transparent); }
.memos-lib-count { flex: 0 0 auto; min-width: 18px; text-align: right; }
/* 页内视图（中栏路由：项目卡片墙 / 笔记库状态 / 资源库 / 探索 / 设置） */
.memos-hidden { display: none !important; }
.memos-page { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column;
	gap: var(--sr-space-sm); padding-right: 2px; }
.memos-page-head { display: flex; align-items: baseline; gap: var(--sr-space-sm); }
.memos-page-title { font-size: 22px; font-weight: 600; letter-spacing: -0.02em; color: var(--ek-ink); }
.memos-page-sec { margin-top: var(--sr-space-lg); color: var(--ek-ink-2);
	font-size: 12px; font-weight: 600; letter-spacing: 0.02em; }
.memos-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
	gap: var(--sr-space-md); margin-top: 4px; }
.memos-card { border: 1px solid var(--ek-line); border-radius: var(--ek-radius-lg);
	background: var(--ek-paper); padding: 12px 14px; cursor: pointer;
	display: flex; flex-direction: column; gap: 6px;
	transition: border-color .15s ease, box-shadow .15s ease, transform .15s ease; }
.memos-card:hover { border-color: var(--ek-line-strong); box-shadow: var(--ek-shadow-hover); transform: translateY(-2px); }
.memos-card-name { font-size: 14px; font-weight: 600; color: var(--ek-ink); }
.memos-card-meta { display: flex; gap: 8px; color: var(--ek-faint); font-size: var(--font-smallest);
	font-variant-numeric: tabular-nums; }
.memos-stat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
	gap: var(--sr-space-md); margin-top: 4px; }
.memos-stat { background: var(--ek-soft); border-radius: var(--ek-radius-lg);
	padding: 14px 16px; display: flex; flex-direction: column; gap: 4px; }
.memos-stat-num { font-size: 30px; font-weight: 600; line-height: 1; letter-spacing: -0.03em;
	font-variant-numeric: tabular-nums; color: var(--ek-ink); }
.memos-stat-label { font-size: 11px; color: var(--ek-faint); }
/* 弹出菜单 */
.memos-menu { position: absolute; z-index: 20; min-width: 120px; padding: 5px;
	background: var(--ek-paper); border: 1px solid var(--ek-line);
	border-radius: var(--ek-radius); box-shadow: var(--ek-shadow-hover); }
.memos-menu-item { padding: 5px 9px; border-radius: var(--ek-radius-sm); cursor: pointer;
	font-size: var(--font-smaller); color: var(--ek-ink); }
.memos-menu-item:hover { background: var(--ek-hover); }
/* markdown 正文：整段交给 Obsidian 渲染器，这里只补容器内的收边与配色 */
.memos-item-body.markdown-rendered > :first-child { margin-top: 0; }
.memos-item-body.markdown-rendered > :last-child { margin-bottom: 0; }
.memos-item-body.markdown-rendered p { margin: .3em 0; line-height: 1.6; word-break: break-word; }
.memos-item-body.markdown-rendered a.tag { color: var(--ek-accent); cursor: pointer; }
.memos-item-body.markdown-rendered a.internal-link { color: var(--ek-accent); }
.memos-item-body.markdown-rendered img { max-width: 100%; height: auto; border-radius: var(--sr-radius-md); }
.memos-item-body.markdown-rendered pre { white-space: pre; overflow-x: auto; }
/* 窄容器：依次收起右栏、左栏 */
.memos-app.is-tight .memos-rail { display: none; }
.memos-app.is-narrow .memos-side { display: none; }
`;

// ---------------------------------------------------------------- 组件

export default {
	id: 'memos',
	meta: {
		name: '备忘录',
		category: '效率',
		previewType: 'list',
		description: '卡片式备忘录，支持标签筛选、搜索与行内编辑。',
	},
	// 卡片带边框：完整外框 + 圆角 + 卡内缩一圈，hover 出工具条。
	// （对比：chrome:false = 无框/圆角、铺满整格，22:17 内核起同样有工具条。见 DEV_NOTES。）
	chrome: true,
	mount(el, api) {
		api.css(CSS);
		el.addClass('memos-app');

		let memos = [];
		let query = '';
		let tagFilter = '';
		let menu = null;
		let view = 'home';

		const tsOf = (m) => {
			const d = new Date(`${m.date}T${m.time || '23:59'}:00`);
			return Number.isNaN(d.getTime()) ? 0 : d.getTime();
		};

		// ---------- 左导航 ----------
		const rail = el.createDiv({ cls: 'memos-rail' });
		const brand = rail.createDiv({ cls: 'memos-brand' });
		brand.createDiv({ cls: 'memos-avatar', text: '模' });
		brand.createSpan({ cls: 'memos-brand-name', text: 'Memos' });
		brand.createSpan({ cls: 'memos-badge', text: 'MOD' });
		const railRows = [];
		for (const item of NAV) {
			const row = rail.createDiv({ cls: 'memos-nav-item', attr: { title: item.label } });
			putIcon(row, item.icon, api);
			row.createSpan({ text: item.label });
			row.onclick = () => setView(item.id);
			railRows.push({ id: item.id, el: row });
		}
		rail.createDiv({ cls: 'memos-nav-gap' });

		// ---------- 中栏 ----------
		const main = el.createDiv({ cls: 'memos-main' });

		const composer = main.createDiv({ cls: 'memos-composer' });
		const input = composer.createEl('textarea', {
			cls: 'memos-input',
			attr: { rows: '1', placeholder: '现在的想法是…' },
		});

		const tools = composer.createDiv({ cls: 'memos-tools' });
		const toolEls = TOOLS.map((t) => {
			const b = tools.createEl('button', { cls: 'memos-tool', attr: { type: 'button', title: t.title } });
			if (t.glyph) b.setText(t.glyph);
			else putIcon(b, t.icon, api);
			return { def: t, el: b };
		});

		const foot = composer.createDiv({ cls: 'memos-foot' });
		const vis = foot.createEl('select', { cls: 'memos-vis', attr: { title: '可见范围（模板里仅记录，不生效）' } });
		VIS_OPTIONS.forEach((v) => vis.createEl('option', { text: v, value: v }));
		vis.value = api.settings.get('vis', VIS_OPTIONS[0]);
		if (!VIS_OPTIONS.includes(vis.value)) vis.value = VIS_OPTIONS[0];
		vis.onchange = () => {
			void api.settings.set('vis', vis.value);
		};
		const save = foot.createEl('button', { cls: 'memos-save', text: '记下', attr: { type: 'button' } });

		const status = main.createDiv({ cls: 'memos-status' });

		const feed = main.createDiv({ cls: 'memos-feed' });
		const pageBox = main.createDiv({ cls: 'memos-page memos-hidden' });

		// ---------- 右栏 ----------
		const side = el.createDiv({ cls: 'memos-side' });
		const search = side.createDiv({ cls: 'memos-search' });
		putIcon(search, 'search', api);
		const searchInput = search.createEl('input', { attr: { type: 'text', placeholder: '搜索备忘录' } });

		const heatWrap = side.createDiv({ cls: 'memos-heat-wrap' });
		const heat = heatWrap.createDiv({ cls: 'memos-heat' });
		const heatDays = heatWrap.createDiv({ cls: 'memos-heat-days' });
		WEEKDAY.forEach((w) => heatDays.createDiv({ text: w }));
		const heatNote = side.createDiv({ cls: 'memos-muted' });

		const libHead = side.createDiv({ cls: 'memos-sec-head', attr: { title: '查看详细笔记库状态' } });
		libHead.style.cursor = 'pointer';
		libHead.createSpan({ text: '笔记库状态' });
		libHead.onclick = () => setView('library');
		const libBox = side.createDiv({ cls: 'memos-lib' });

		const shortHead = side.createDiv({ cls: 'memos-sec-head' });
		shortHead.createSpan({ text: '捷径' });
		const shortPlus = shortHead.createDiv({ cls: 'memos-plus', attr: { title: '添加快捷搜索' } });
		putIcon(shortPlus, 'plus', api);
		const shortBox = side.createDiv({ cls: 'memos-chips' });

		const tagHead = side.createDiv({ cls: 'memos-sec-head' });
		tagHead.createSpan({ text: '全部标签' });
		const tagPlus = tagHead.createDiv({ cls: 'memos-plus', attr: { title: '暂无标签管理' } });
		putIcon(tagPlus, 'plus', api);
		const tagBox = side.createDiv({ cls: 'memos-taglist' });

		// ---------- 交互 ----------
		let timer = 0;
		const flash = (msg, ok) => {
			status.setText(msg);
			status.toggleClass('is-err', ok === false);
			window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				status.setText('');
				status.removeClass('is-err');
			}, 4000);
		};
		api.effect(() => window.clearTimeout(timer));

		const autoSize = () => {
			input.style.height = 'auto';
			input.style.height = `${Math.min(input.scrollHeight, 400)}px`;
		};

		const insertAt = (text, back) => {
			const s = input.selectionStart ?? input.value.length;
			const e = input.selectionEnd ?? s;
			input.value = input.value.slice(0, s) + text + input.value.slice(e);
			const pos = s + text.length + (back || 0);
			input.focus();
			input.setSelectionRange(pos, pos);
			autoSize();
		};

		const closeMenu = () => {
			if (menu) {
				menu.remove();
				menu = null;
			}
		};

		const showMenu = (anchor, items) => {
			closeMenu();
			menu = el.createDiv({ cls: 'memos-menu' });
			const a = anchor.getBoundingClientRect();
			const r = el.getBoundingClientRect();
			menu.style.left = `${Math.max(4, a.right - r.left - 130)}px`;
			menu.style.top = `${a.bottom - r.top + 4}px`;
			for (const [label, run] of items) {
				const row = menu.createDiv({ cls: 'memos-menu-item', text: label });
				row.onclick = () => {
					closeMenu();
					run();
				};
			}
		};

		const setTag = (tag) => {
			tagFilter = tagFilter === tag ? '' : tag;
			if (view !== 'home') setView('home');
			renderSide();
			renderFeed();
		};

		const openDiary = (path) => {
			void api.app.workspace.openLinkText(path, '', false);
		};

		toolEls.forEach(({ def, el: btn }) => {
			btn.onclick = () => {
				if (def.expand) {
					composer.toggleClass('is-expanded', !composer.hasClass('is-expanded'));
					autoSize();
					return;
				}
				insertAt(def.insert, def.back);
			};
		});

		let searchTimer = 0;
		searchInput.addEventListener('input', () => {
			window.clearTimeout(searchTimer);
			searchTimer = window.setTimeout(() => {
				query = searchInput.value.trim();
				renderFeed();
			}, 160);
		});
		api.effect(() => window.clearTimeout(searchTimer));

		shortPlus.onclick = () => {
			const v = window.prompt('快捷搜索内容（标签或关键词）：', '#');
			if (v === null) return;
			const text = v.trim();
			if (!text) return;
			const list = api.settings.get('shortcuts', []);
			const next = Array.isArray(list) ? list.slice() : [];
			if (!next.includes(text)) next.push(text);
			void api.settings.set('shortcuts', next);
			renderShortcuts();
		};
		tagPlus.onclick = () => flash('模板里标签只读；点标签即可筛选', false);

		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				void submit();
			}
		});
		input.addEventListener('input', autoSize);
		save.onclick = () => {
			void submit();
		};

		// 点击委托：标签筛选 / 卡片打开日记（内链、外链、嵌入交给 Obsidian 自己处理）
		feed.addEventListener('click', (e) => {
			const t = e.target;
			if (!t || !t.closest) return;
			const tag = t.closest('a.tag');
			if (tag) {
				// 别让 Obsidian 的全局处理器把 #标签 当搜索打开
				e.preventDefault();
				e.stopPropagation();
				const name = (tag.dataset.tag || tag.getAttribute('data-href') || tag.textContent || '')
					.replace(/^#/, '')
					.trim();
				setTag(name);
				return;
			}
			if (t.closest('a.internal-link, a.external-link, .internal-embed')) return;
			const more = t.closest('.memos-more');
			if (more) {
				e.stopPropagation(); // 别让根上的「点空白关闭」立刻把它关掉
				const path = more.dataset.path || '';
				showMenu(more, [
					['打开日记', () => openDiary(path)],
					['复制内容', () => void navigator.clipboard.writeText(more.dataset.body || '')],
				]);
				return;
			}
			const card = t.closest('.memos-item-body');
			if (card && card.dataset.path) openDiary(card.dataset.path);
		});
		el.addEventListener('click', (e) => {
			if (!e.target.closest || !e.target.closest('.memos-menu')) closeMenu();
		});

		// ---------- 渲染 ----------
		const visible = () =>
			memos.filter((m) => {
				if (tagFilter && !m.tags.includes(tagFilter)) return false;
				if (query) {
					const hay = `${m.body} ${m.tags.join(' ')}`.toLowerCase();
					if (!hay.includes(query.toLowerCase())) return false;
				}
				return true;
			});

		const renderFeed = () => {
			const list = visible();
			feed.empty();
			if (!list.length) {
				feed.createDiv({
					cls: 'memos-empty',
					text: memos.length ? '没有匹配的记录。' : '还没有记录。在上面写第一条吧。',
				});
				return;
			}
			for (const m of list) {
				const item = feed.createDiv({ cls: 'memos-item' });
				const head = item.createDiv({ cls: 'memos-item-head' });
				head.createDiv({ cls: 'memos-logo', text: 'M' });
				head.createSpan({ text: formatRelative(tsOf(m)) });

				const actions = head.createDiv({ cls: 'memos-item-actions' });
				const more = actions.createDiv({ cls: 'memos-tool memos-more', attr: { title: '更多' } });
				more.dataset.path = m.file ? m.file.path : '';
				more.dataset.body = m.body || '';
				putIcon(more, 'more', api);

				const body = item.createDiv({ cls: 'memos-item-body is-clickable markdown-rendered' });
				body.dataset.path = m.file ? m.file.path : '';
				void api.render
					.markdown(body, m.body || m.text || '', m.file ? m.file.path : '')
					.catch((e) => console.error('[memos] 渲染失败', e));
			}
		};

		const renderSide = () => {
			const counts = new Map();
			for (const m of memos) counts.set(m.date, (counts.get(m.date) || 0) + 1);

			// 热力图：16 周 × 7 天，列=周，行=星期（周日在上）
			const today = new Date();
			today.setHours(0, 0, 0, 0);
			const cols = Math.ceil(HEAT_DAYS / 7);
			const start = new Date(today);
			start.setDate(today.getDate() - today.getDay() - (cols - 1) * 7);

			heat.empty();
			let active = 0;
			for (let c = 0; c < cols; c++) {
				for (let r = 0; r < 7; r++) {
					const d = new Date(start);
					d.setDate(start.getDate() + c * 7 + r);
					const cell = heat.createDiv({ cls: 'memos-heat-cell' });
					if (d > today) {
						cell.addClass('is-future');
						continue;
					}
					const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
						d.getDate()
					).padStart(2, '0')}`;
					const n = counts.get(key) || 0;
					if (n > 0) {
						active += 1;
						cell.addClass(n >= 4 ? 'l4' : `l${n}`);
					}
					cell.title = `${key} · ${n} 条`;
				}
			}
			heatNote.setText(`共 ${memos.length} 条 · 活跃 ${active} 天`);

			// 标签
			const tagCount = new Map();
			for (const m of memos) {
				for (const t of m.tags) tagCount.set(t, (tagCount.get(t) || 0) + 1);
			}
			const tags = [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
			tagBox.empty();
			// 筛选中先给一条「当前筛选」——否则标签消失后筛选就再也退不出来了
			if (tagFilter) {
				const bar = tagBox.createDiv({ cls: 'memos-tagrow is-on', attr: { title: '清除筛选' } });
				bar.createSpan({ text: `# ${tagFilter}` });
				bar.createSpan({ cls: 'memos-count', text: '✕' });
				bar.onclick = () => setTag(tagFilter);
			}
			if (!tags.length) {
				tagBox.createDiv({ cls: 'memos-muted', text: '暂无标签' });
			}
			for (const [t, n] of tags) {
				const row = tagBox.createDiv({
					cls: tagFilter === t ? 'memos-tagrow is-on' : 'memos-tagrow',
					attr: { title: `筛选 #${t}` },
				});
				row.createSpan({ text: `# ${t}` });
				row.createSpan({ cls: 'memos-count', text: String(n) });
				row.onclick = () => setTag(t);
			}
		};

		// 笔记库状态：统计（排除系统 / 模板 / copilot 目录），右栏紧凑版与中栏详细版共用
		const collectLibrary = () => {
			const files = api.app.vault.getMarkdownFiles();
			const lib = files.filter((f) => !LIB_SKIP.some((s) => f.path.startsWith(s)));
			const byTop = new Map();
			const tagCount = new Map();
			const weekAgo = Date.now() - 7 * 86400000;
			let recent = 0;
			for (const f of lib) {
				const top = f.path.includes('/') ? f.path.split('/')[0] : '根目录';
				byTop.set(top, (byTop.get(top) || 0) + 1);
				if (f.stat && f.stat.mtime > weekAgo) recent += 1;
				const fm = api.app.metadataCache.getFileCache(f)?.frontmatter;
				const tags = fm ? fm.tags : null;
				if (Array.isArray(tags)) {
					for (const t of tags) {
						if (t) tagCount.set(String(t), (tagCount.get(String(t)) || 0) + 1);
					}
				} else if (typeof tags === 'string' && tags.trim()) {
					const t = tags.trim();
					tagCount.set(t, (tagCount.get(t) || 0) + 1);
				}
			}
			return { total: lib.length, recent, byTop, tagCount };
		};

		const barRows = (host, entries, n) => {
			const rows = entries.slice(0, n);
			const max = rows.length ? rows[0][1] : 1;
			for (const [name, count] of rows) {
				const row = host.createDiv({ cls: 'memos-lib-row', attr: { title: `${name} · ${count}` } });
				row.createSpan({ cls: 'memos-lib-name', text: name });
				const track = row.createDiv({ cls: 'memos-lib-track' });
				track.createDiv({ cls: 'memos-lib-fill' }).style.width = `${Math.max(
					6,
					Math.round((count / max) * 100)
				)}%`;
				row.createSpan({ cls: 'memos-lib-count', text: String(count) });
			}
		};

		const renderLibrary = () => {
			const { total, recent, byTop } = collectLibrary();
			const rows = [...byTop.entries()].sort((a, b) => b[1] - a[1]);
			libBox.empty();
			const head = libBox.createDiv({ cls: 'memos-lib-total' });
			head.createSpan({ text: '共 ' });
			head.createEl('b', { text: String(total) });
			head.createSpan({ text: ` 篇 · 近 7 天 ${recent} 篇` });
			barRows(libBox, rows, 8);
		};

		const renderShortcuts = () => {
			const list = api.settings.get('shortcuts', []);
			const arr = Array.isArray(list) ? list : [];
			shortBox.empty();
			if (!arr.length) {
				shortBox.createDiv({ cls: 'memos-muted', text: '点 + 添加（如 #Memos）' });
				return;
			}
			for (const s of arr) {
				const chip = shortBox.createDiv({
					cls: query === s ? 'memos-chip is-on' : 'memos-chip',
					text: s,
				});
				chip.onclick = () => {
					query = query === s ? '' : s;
					searchInput.value = query;
					renderShortcuts();
					renderFeed();
				};
			}
		};

		// ---------- 页内视图（中栏路由） ----------
		const pageHead = (title, sub) => {
			const head = pageBox.createDiv({ cls: 'memos-page-head' });
			head.createDiv({ cls: 'memos-page-title', text: title });
			if (sub) head.createSpan({ cls: 'memos-muted', text: sub });
			return head;
		};

		const openPath = (path) => {
			void api.app.workspace.openLinkText(path, '', false);
		};

		const listRows = (host, files) => {
			if (!files.length) {
				host.createDiv({ cls: 'memos-empty', text: '这里还没有内容。' });
				return;
			}
			for (const f of files) {
				const row = host.createDiv({ cls: 'memos-tagrow', attr: { title: f.path } });
				row.createSpan({ text: f.basename });
				row.createSpan({ cls: 'memos-count', text: formatRelative(f.stat ? f.stat.mtime : 0) });
				row.onclick = () => openPath(f.path);
			}
		};

		// 项目：原生卡片墙（每个项目文件夹一份 README 代表该项目）
		const renderProjectsPage = () => {
			const found = new Map();
			for (const f of api.app.vault.getMarkdownFiles()) {
				if (!f.path.startsWith('项目/')) continue;
				const parts = f.path.split('/');
				if (parts.length !== 3) continue;
				if (!/^(readme|reamde)\.md$/i.test(parts[2])) continue;
				const fm = (api.app.metadataCache.getFileCache(f) || {}).frontmatter || {};
				found.set(parts[1], { file: f, fm });
			}
			pageHead('项目', `${found.size} 个`);
			const cards = pageBox.createDiv({ cls: 'memos-cards' });
			if (!found.size) {
				pageBox.createDiv({
					cls: 'memos-empty',
					text: '项目/ 下还没有项目（每个项目文件夹放一份 README）。',
				});
				return;
			}
			const mtime = (e) => (e[1].file.stat ? e[1].file.stat.mtime : 0);
			const entries = [...found.entries()].sort((a, b) => mtime(b) - mtime(a));
			for (const [name, { file, fm }] of entries) {
				const card = cards.createDiv({ cls: 'memos-card', attr: { title: file.path } });
				card.createDiv({ cls: 'memos-card-name', text: name });
				const meta = card.createDiv({ cls: 'memos-card-meta' });
				if (fm.status) meta.createSpan({ text: String(fm.status) });
				meta.createSpan({ text: formatRelative(file.stat ? file.stat.mtime : 0) });
				card.onclick = () => openPath(file.path);
			}
		};

		// 笔记库状态：中栏详细版（统计卡 + 目录分布 + 标签 Top20）
		const renderLibraryPage = () => {
			const { total, recent, byTop, tagCount } = collectLibrary();
			pageHead('笔记库状态', `${total} 篇 · 近 7 天 ${recent} 篇`);
			const grid = pageBox.createDiv({ cls: 'memos-stat-grid' });
			const stat = (num, label) => {
				const s = grid.createDiv({ cls: 'memos-stat' });
				s.createDiv({ cls: 'memos-stat-num', text: String(num) });
				s.createDiv({ cls: 'memos-stat-label', text: label });
			};
			stat(total, '笔记总数');
			stat(recent, '近 7 天新增');
			stat(byTop.size, '顶层目录');
			stat(tagCount.size, '标签种类');

			pageBox.createDiv({ cls: 'memos-page-sec', text: '目录分布' });
			barRows(
				pageBox.createDiv({ cls: 'memos-lib' }),
				[...byTop.entries()].sort((a, b) => b[1] - a[1]),
				12
			);

			pageBox.createDiv({ cls: 'memos-page-sec', text: '标签 Top 20' });
			const tagEntries = [...tagCount.entries()]
				.sort((a, b) => b[1] - a[1])
				.map(([t, n]) => [`#${t}`, n]);
			barRows(pageBox.createDiv({ cls: 'memos-lib' }), tagEntries, 20);
		};

		// 资源库：资源/ 目录下最近更新
		const renderResourcesPage = () => {
			const files = api.app.vault
				.getMarkdownFiles()
				.filter((f) => f.path.startsWith('资源/'))
				.sort((a, b) => (b.stat ? b.stat.mtime : 0) - (a.stat ? a.stat.mtime : 0));
			pageHead('资源库', `${files.length} 篇`);
			listRows(pageBox, files.slice(0, 40));
		};

		// 探索：最近更新 + 随机漫游
		const renderExplorePage = () => {
			const all = api.app.vault
				.getMarkdownFiles()
				.filter((f) => !LIB_SKIP.some((s) => f.path.startsWith(s)));
			const files = all.slice().sort((a, b) => (b.stat ? b.stat.mtime : 0) - (a.stat ? a.stat.mtime : 0));
			const head = pageHead('探索', '最近更新');
			const dice = head.createEl('button', { cls: 'memos-tool', attr: { title: '随机漫游' } });
			putIcon(dice, 'compass', api);
			dice.onclick = () => {
				if (all.length) openPath(all[Math.floor(Math.random() * all.length)].path);
			};
			listRows(pageBox, files.slice(0, 30));
		};

		// 脚本：全库 .js / .py / .sh，点击复制其绝对路径
		const renderScriptsPage = () => {
			const exts = ['.js', '.py', '.sh'];
			const all = api.app.vault.getFiles().filter((f) => {
				if (LIB_SKIP.some((s) => f.path.startsWith(s))) return false;
				const dot = f.path.lastIndexOf('.');
				return dot >= 0 && exts.includes(f.path.slice(dot).toLowerCase());
			});
			const adapter = api.app.vault.adapter;
			const base =
				(typeof adapter.getBasePath === 'function' ? adapter.getBasePath() : adapter.basePath) || '';
			pageHead('脚本', `${all.length} 个 · 点击复制路径`);
			if (!all.length) {
				pageBox.createDiv({ cls: 'memos-empty', text: '没有找到 .js / .py / .sh 脚本。' });
				return;
			}
			// 按所在目录分组，多的排前面
			const byDir = new Map();
			for (const f of all) {
				const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '根目录';
				if (!byDir.has(dir)) byDir.set(dir, []);
				byDir.get(dir).push(f);
			}
			const dirs = [...byDir.keys()].sort((a, b) => byDir.get(b).length - byDir.get(a).length);
			for (const dir of dirs) {
				pageBox.createDiv({ cls: 'memos-page-sec', text: `${dir}（${byDir.get(dir).length}）` });
				const box = pageBox.createDiv({ cls: 'memos-taglist' });
				for (const f of byDir.get(dir)) {
					const row = box.createDiv({ cls: 'memos-tagrow', attr: { title: f.path } });
					row.createSpan({ text: f.name });
					const cnt = row.createSpan({ cls: 'memos-count', text: '复制' });
					row.onclick = () => {
						const abs = base ? `${base}/${f.path}` : f.path;
						void navigator.clipboard.writeText(abs).then(() => {
							cnt.setText('已复制 ✓');
							row.addClass('is-on');
							window.setTimeout(() => {
								if (cnt.isConnected) {
									cnt.setText('复制');
									row.removeClass('is-on');
								}
							}, 1500);
						});
					};
				}
			}
		};

		// 设置：默认可见范围 + 捷径管理 + 打开 Obsidian 设置
		const renderSettingsPage = () => {
			pageHead('设置', 'Memos 小组件');

			pageBox.createDiv({ cls: 'memos-page-sec', text: '默认可见范围' });
			const sel = pageBox.createEl('select', { cls: 'memos-vis' });
			VIS_OPTIONS.forEach((v) => sel.createEl('option', { text: v, value: v }));
			sel.value = api.settings.get('vis', VIS_OPTIONS[0]);
			if (!VIS_OPTIONS.includes(sel.value)) sel.value = VIS_OPTIONS[0];
			sel.onchange = () => void api.settings.set('vis', sel.value);

			pageBox.createDiv({ cls: 'memos-page-sec', text: '捷径（点击删除）' });
			const chips = pageBox.createDiv({ cls: 'memos-chips' });
			const stored = api.settings.get('shortcuts', []);
			const list = Array.isArray(stored) ? stored : [];
			if (!list.length) chips.createDiv({ cls: 'memos-muted', text: '暂无捷径，去「主页」右栏点 + 添加。' });
			for (const s of list) {
				const chip = chips.createDiv({ cls: 'memos-chip', text: `${s} ✕` });
				chip.onclick = () => {
					void api.settings.set(
						'shortcuts',
						list.filter((x) => x !== s)
					);
					renderShortcuts();
					renderPage();
				};
			}

			pageBox.createDiv({ cls: 'memos-page-sec', text: '其它' });
			const btn = pageBox.createEl('button', {
				cls: 'memos-save',
				text: '打开 Obsidian 设置',
				attr: { type: 'button' },
			});
			btn.onclick = () => api.app.setting.open();
		};

		const renderPage = () => {
			pageBox.empty();
			if (view === 'projects') renderProjectsPage();
			else if (view === 'resources') renderResourcesPage();
			else if (view === 'explore') renderExplorePage();
			else if (view === 'scripts') renderScriptsPage();
			else if (view === 'library') renderLibraryPage();
			else if (view === 'settings') renderSettingsPage();
		};

		const setView = (id) => {
			view = id;
			for (const row of railRows) row.el.toggleClass('is-active', row.id === id);
			const home = id === 'home';
			composer.toggleClass('memos-hidden', !home);
			status.toggleClass('memos-hidden', !home);
			feed.toggleClass('memos-hidden', !home);
			pageBox.toggleClass('memos-hidden', home);
			if (home) renderFeed();
			renderPage();
		};

		const refresh = async () => {
			try {
				memos = await loadRecentMemos(api, 60);
			} catch (e) {
				console.error('[memos] 读取失败', e);
				memos = [];
			}
			renderSide();
			renderFeed();
			renderLibrary();
			if (view !== 'home') renderPage();
		};

		const submit = async () => {
			const text = input.value.trim();
			if (!text) {
				input.focus();
				return;
			}
			save.disabled = true;
			try {
				const body = text
					.split('\n')
					.map((l, i) => (i ? `  ${l}` : l))
					.join('\n');
				const path = await appendMemo(api, `- **${nowHM()}** ${body}`);
				input.value = '';
				composer.removeClass('is-expanded');
				autoSize();
				flash(`已记到 ${path}`);
				feed.scrollTop = 0;
				await refresh();
				notifyChanged(api);
			} catch (e) {
				console.error('[memos] 保存失败', e);
				flash(`保存失败：${e.message}`, false);
			} finally {
				save.disabled = false;
			}
		};

		// ---------- 尺寸自适应 ----------
		api.host.onResize(({ width }) => {
			el.toggleClass('is-tight', width < 860);
			el.toggleClass('is-narrow', width < 600);
		});

		// 占满主区高度（内核重建后的 requestSize({fill:true})）：
		// 首次挂载自动适配一次，之后交还给用户；随时可用命令再填。
		if (
			api.host.type === 'main' &&
			api.host.grid &&
			api.host.grid.viewportH > 0 &&
			!api.settings.get('fitDone', false)
		) {
			void api.requestSize({ fill: true }).then((ok) => {
				if (ok) void api.settings.set('fitDone', true);
			});
		}
		// 预览模态框与画布上的同一组件共用 widget id，而命令 ID 全局唯一；
		// 重复注册会抛「命令 ID 冲突」并让整个预览报错。模态框里也不需要这个命令。
		if (api.host.type !== 'modal') {
			api.register.command({
				id: 'fit',
				name: '填满主区高度',
				callback: () => void api.requestSize({ fill: true }),
			});
		}

		// ---------- 启动 ----------
		autoSize();
		renderShortcuts();
		setView('home');
		void refresh();

		let idle = 0;
		const schedule = () => {
			window.clearTimeout(idle);
			idle = window.setTimeout(() => {
				void refresh();
			}, 800);
		};
		api.effect(() => window.clearTimeout(idle));
		api.effect(() => closeMenu());
		onChanged(api, schedule);
		['modify', 'create', 'delete', 'rename'].forEach((name) => api.events.on(name, schedule));
	},
};
