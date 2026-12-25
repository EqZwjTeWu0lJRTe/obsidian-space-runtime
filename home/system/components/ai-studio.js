import { section, hint } from './ui.js';

/* ---------------- 选项表：所有可选项都对应 Prompt 里的一条约束 ---------------- */

const KINDS = [
	['card', '画布卡片', '挂在主区或侧栏；导出 default { id, name, mount }。'],
	['tool', '独立工具', '用 surfaces 绑定命令、Ribbon、独立窗口或弹窗。'],
	['background', '后台服务', '无头运行；surfaces.background = true，不随空间切换卸载。'],
	['module', '共享 UI 模块', '保存到 home/lib/，只导出渲染函数，供其他组件导入。'],
	['settings', '系统设置组件', '保存到 home/system/components/，可一键补 meta.settings 外壳。'],
];

const HOSTS = [
	['canvas', '主区画布', '宽度可变，窄时自动降列。'],
	['sidebar', '侧栏', '280–360px 窄容器，工具栏要能换行。'],
	['embed', '笔记嵌入', '代码块必须写显式 space。'],
	['mobile', '移动端', '不依赖 hover，触控目标要够大。'],
	['popout', 'Pop-out 跨窗口', '用 ownerDocument / ownerWindow。'],
];

const DATA_SOURCES = [
	['note', '当前笔记正文', '当前激活笔记的文本'],
	['frontmatter', '当前笔记属性', 'frontmatter / properties'],
	['folder', '文件夹下的笔记', '按路径遍历 Markdown'],
	['tags', '标签 / 元数据', '标签、别名、任务缓存'],
	['vault', '全库文件列表', '文件树、最近修改'],
	['settings', '组件设置', 'api.settings 读写'],
	['states', '状态文件', 'api.states 状态库'],
	['bus', '跨组件消息', 'api.bus 广播'],
	['templates', '模板仓库', 'api.templates'],
	['daily', '日记', 'api.daily 跟随日记设置'],
	['sqlite', 'SQLite 物理表', 'home/lib/vendor 的 sql.js'],
	['dataview', 'Dataview 查询', '公开 API，未装时降级'],
	['tasks', 'Tasks 查询', '公开 API，未装时降级'],
	['other', '其他来源', '在数据细节里说明'],
];

const DATA_SHAPES = [
	['', '由 AI 决定'],
	['list', '纵向列表'],
	['grid', '卡片网格'],
	['table', '表格'],
	['tree', '树 / 大纲'],
	['timeline', '时间线'],
	['chart', '图表'],
	['form', '表单'],
	['static', '纯静态展示'],
	['other', '其他（细节说明）'],
];

const INTERACTIONS = [
	['search', '搜索 / 筛选', '输入去抖，保留清除入口'],
	['sort', '排序', '表头或下拉切换，记住状态'],
	['group', '分组', '粘性组头，可折叠'],
	['edit', '新增 / 编辑', '就地编辑或详情编辑'],
	['delete', '删除', '回收站 + 二次确认'],
	['drag', '拖拽排序', '重画后重新绑定'],
	['menu', '右键 / 下拉菜单', '注意层级与事件冒泡'],
	['detail', '详情抽屉', '层级、遮罩与编辑态'],
	['views', '多视图', '视图配置持久化'],
	['bulk', '批量选择', '只作用于当前筛选结果'],
	['shortcut', '键盘快捷键', '输入框内不抢键'],
	['export', '导入 / 导出', 'JSON / Markdown / CSV'],
	['resize', '拖拽调整尺寸', '不覆盖用户手动尺寸'],
	['none', '只读展示', '无编辑能力'],
];

const PERSISTENCE = [
	['none', '不持久化', '关闭即丢，适合临时视图'],
	['settings', '组件设置', 'api.settings，小型配置'],
	['states', '状态文件', 'api.states，结构化数据'],
	['bus', '只广播', 'api.bus，不落盘'],
];

const QUALITY = [
	['empty', '空状态', '无数据时给出可操作提示'],
	['loading', '加载状态', '异步读取有占位或骨架'],
	['error', '错误处理', '捕获异常并提示，不白屏'],
	['race', '并发 / 竞态', '过期请求用 token 丢弃'],
	['cleanup', '资源清理', '监听器 / 定时器全走 api.effect'],
	['perf', '性能', '大数据避免逐条重排'],
	['a11y', '可访问性', '键盘可达，按钮有 aria-label'],
	['confirm', '危险操作确认', '删除 / 覆盖前确认'],
	['preserve', '刷新保留状态', '按需 liveRefresh:false'],
	['chinese', '中文界面', '文案简短、无营销腔'],
];

const PREVIEW_TYPES = [
	['text', '文本'],
	['list', '列表'],
	['table', '表格'],
	['chart', '图表'],
	['kanban', '看板'],
	['heatmap', '热力图'],
	['clock', '时钟'],
	['form', '表单'],
];

const PERMISSIONS = [
	['readNote', '读取当前笔记', 'getActiveFile + vault.cachedRead'],
	['writeFile', '写入 / 追加文件', '失败必须提示，不静默覆盖'],
	['delete', '删除文件', '优先 fileManager.trashFile'],
	['agent', '调用内置 Agent', '处理未配置 / 网络 / 非 JSON'],
	['openFile', '打开库内文件', 'api.open，支持 mod 点击'],
];

const SURFACES = [
	['command', '命令面板', '可绑定快捷键'],
	['ribbon', '左侧 Ribbon', '使用上方图标'],
	['floating', '独立窗口', 'Obsidian 1.13+，同 id 共享数据'],
	['modal', '模态框', '移动端自动全屏'],
];

const AGENT_TOOLS = [
	['readCurrentNote', 'readCurrentNote', '读取当前笔记路径与正文'],
	['findBestMatch', 'findBestMatch', '在候选中找最匹配项'],
	['askApproval', 'askApproval', '弹出审批卡片：单选 / 多选 / 填空 / 多问题'],
];

const KIND_INFO = Object.fromEntries(KINDS.map(([key, label, desc]) => [key, { label, desc }]));

const LOCKED = [
	'只使用 --sr-* 语义变量与 .sr-* 骨架，禁止写死 px、色值与阴影',
	'事件监听、定时器、观察者必须用 api.effect 登记清理',
	'禁止 Node.js API、require、eval、new Function 与 lookbehind 正则',
	'禁止直接 app.workspace.on；使用 api.events / api.bus',
	'不要臆造 API；不确定时退回最小可用实现并注释说明',
	'一屏只保留一个主操作按钮',
];

const DEFAULTS = {
	id: 'ai-widget',
	name: '智能组件',
	icon: 'package',
	category: '',
	description: '',
	previewType: 'text',
	targetSpace: 'home',
	kind: 'card',
	renderName: 'renderWidget',
	hosts: { canvas: true, sidebar: false, embed: false, mobile: false, popout: false },
	chrome: false,
	aspect: '',
	liveRefresh: false,
	renderSettings: false,
	sources: ['note'],
	sourceDetail: '',
	dataShape: '',
	scale: 'small',
	interactions: [],
	persistence: 'none',
	permissions: {
		readNote: true,
		writeFile: false,
		delete: false,
		agent: false,
		openFile: false,
		command: true,
		ribbon: false,
		floating: false,
		modal: false,
	},
	tools: { readCurrentNote: true, findBestMatch: false, askApproval: true },
	business: '',
	examples: '',
	reference: '',
	extra: '',
	quality: ['empty', 'error', 'cleanup', 'chinese'],
	step: 1,
};

const LEGACY_SOURCES = {
	'当前笔记正文': 'note',
	'当前笔记 Frontmatter': 'frontmatter',
	'指定文件夹下的笔记': 'folder',
	'SQLite 物理表（d1/d2…）': 'sqlite',
	'Dataview 查询': 'dataview',
	'Tasks 查询': 'tasks',
	'其他（在补充里说明）': 'other',
};

// 内核 loader 会重写源码里的 `from '…'`（连字符串也不放过），
// 生成文本时拆开拼，避免把提示里的路径换成 blob URL。
const FROM_WORD = 'fr' + 'om';
const IMPORT_WORD = 'im' + 'port';

const VALID_KINDS = new Set(KINDS.map(([key]) => key));
const VALID_SOURCES = new Set(DATA_SOURCES.map(([key]) => key));
const VALID_INTERACTIONS = new Set(INTERACTIONS.map(([key]) => key));
const VALID_QUALITY = new Set(QUALITY.map(([key]) => key));

const SOURCE_HINTS = {
	note: "const file = api.app.workspace.getActiveFile(); const text = file ? await api.app.vault.cachedRead(file) : ''; 监听 active-leaf-change / file-open 更新。",
	frontmatter: 'const cache = file ? api.app.metadataCache.getFileCache(file) : null; 读 cache?.frontmatter；监听 changed 后重读。',
	folder: 'api.app.vault.getMarkdownFiles() 按路径前缀过滤；读取用 cachedRead，数量多时分批，先读元数据再读正文。',
	tags: '全库用 api.app.metadataCache.getTags()；单文件用 getFileCache(file)?.tags 或 frontmatter.tags；统一去掉 # 前缀。',
	vault: 'api.app.vault.getMarkdownFiles() / getFiles()；只渲染当前需要的部分，不要一次性全量 DOM。',
	settings: 'api.settings.get(key, fallback) / await api.settings.set(key, value)；按宿主 + widget 分区，适合小型配置。',
	states: 'api.states.list() / read(id) / save(id, def) / apply(id)；先 read 判空，再合并字段，避免覆盖其他内容。',
	bus: "api.bus.emit('前缀:事件', payload) / api.bus.on(...)；同空间、不持久化、不回放，事件名必须加前缀。",
	templates: 'api.templates.list() / insert() / addToCanvas() / addToSidebar()；只走公开 API，不直接改模板文件。',
	daily: 'api.daily.find(date) / getOrCreate(date)；不要自己拼日记路径或日期格式。',
	sqlite: "复用 home/lib/vendor/sqljs.js 适配层（静态 " + IMPORT_WORD + " 'lib/vendor/sqljs.js' 或 api.import）；物理表为 d1/d2…，不要 require。",
	dataview: 'api.app.plugins.plugins.dataview?.api；插件未启用时提示用户并降级，不要让组件崩溃。',
	tasks: "api.app.plugins.plugins['obsidian-tasks-plugin']?.apiV1；插件未启用时提示用户并降级。",
	other: '按数据细节实现，优先使用 Obsidian 公开 API。',
};

const SHAPE_HINTS = {
	list: '纵向列表，行高用 --sr-space；空状态与分割线清晰。',
	grid: 'CSS grid + auto-fit/minmax，窄容器自动降列。',
	table: '表格需要粘性表头、列宽收缩与横向滚动容器。',
	tree: '递归缩进或展开箭头；分支多时懒加载。',
	timeline: '按日期/阶段分组，组头可粘性吸附。',
	chart: '用 SVG/Canvas 绘制，配合 api.host.onResize 重绘；不要引入新依赖。',
	form: '输入校验、保存反馈、未保存提示。',
	static: '纯展示，不做编辑与拖拽。',
	other: '按数据细节说明的形态实现。',
};

const INTERACTION_HINTS = {
	search: '输入去抖 150–250ms，保留清除按钮；优先用 data-* 过滤，避免每次按键全量重建 DOM。',
	sort: '点击表头或下拉切换升降序；排序状态放 api.settings 或用 liveRefresh:false 保留。',
	group: '单级分组即可；组头 position: sticky，折叠状态可以不持久化。',
	edit: '就地编辑要阻止行点击冲突；保存失败回滚并提示；未提交时不要被自动刷新吞掉。',
	delete: '优先 api.app.fileManager.trashFile(file)（回收站）；删除前确认，批量删除列出数量。',
	drag: '用指针事件或 HTML5 draggable；重画后重新绑定；拖拽结束持久化顺序。',
	menu: '绝对定位 + 足够高的 z-index（要盖过抽屉/模态）；点击外部关闭；stopPropagation 防止触发父级。',
	detail: '抽屉与遮罩注意层级；opacity:0 仍会吃点击，隐藏时用 pointer-events:none；closest(\'a\') 不要进入编辑。',
	views: '视图配置存 api.settings；默认视图不可删；切换视图时保留滚动与筛选。',
	bulk: '全选只作用于当前筛选结果；批量操作后清空选择并刷新统计。',
	shortcut: '只在组件聚焦时监听；忽略 input / textarea / contenteditable 内的按键。',
	export: '导出用 Blob + a[download]；写回 vault 前确认；文件名去掉非法字符。',
	resize: '用 api.requestSize；用户手动拖拽过的尺寸优先，不要用初始值覆盖。',
	none: '只读展示。',
};

const PERSIST_HINTS = {
	none: '不持久化，关闭即丢；所有状态只保存在组件实例里。',
	settings: '用 api.settings 保存小型配置（排序、筛选、视图选择）；读写失败要提示。',
	states: '用 api.states 保存结构化状态；保存前 read 合并，避免覆盖其他字段。',
	bus: '只通过 api.bus 广播，不落盘；接收方自行判断来源与过期。',
};

const PERM_HINTS = {
	readNote: '用 api.app.workspace.getActiveFile() + vault.cachedRead；文件不存在时显示空状态。',
	writeFile: '写入前检查文件存在；覆盖前确认；失败给出提示，不要静默吞掉。',
	delete: '优先 api.app.fileManager.trashFile(file)（回收站）；删除前确认，批量删除列出数量。',
	agent: '需要工具循环时用 api.agent.run({ system, text, tools })；单次分类/摘要用 api.agent.quick；处理未配置密钥、网络失败、超时与非 JSON 返回。',
	openFile: '用 api.open(path)，支持 mod 点击新标签与定位行。',
};

const QUALITY_HINTS = {
	empty: '无数据时给出下一步操作，不要只显示空白。',
	loading: '异步读取有占位/骨架，避免布局跳动。',
	error: 'try/catch 包裹异步调用，保留已有内容并提供重试。',
	race: '每次异步请求带 token，过期结果直接丢弃。',
	cleanup: '事件、定时器、观察者、ResizeObserver 全部用 api.effect 登记。',
	perf: '先过滤/排序再渲染；大数据分批或窗口化；避免每次输入全量重建。',
	a11y: '按钮有 aria-label，键盘可达，不只用颜色表达状态。',
	confirm: '删除、覆盖、批量操作前用 api.system.requestPermission 或自绘确认框。',
	preserve: '有临时状态时声明 liveRefresh:false，并自己监听数据变化刷新。',
	chinese: '界面文案简短、准确、中文；不使用营销腔。',
};

const HOST_HINTS = {
	canvas: '主区画布：宽度可变，窄时自动降列；整理布局只做等比缩放。',
	sidebar: '侧栏：窄容器，工具栏折叠或换行；避免横向滚动；可能只有 280–360px 宽。',
	embed: '笔记嵌入：代码块必须写显式 space: <空间>；不要依赖代码块自身路径推断空间。',
	mobile: '移动端：不依赖 hover，触控目标足够大；多列在窄屏降为单列。',
	popout: "Pop-out：使用 container.ownerDocument / ownerWindow；不要直接使用 document / window / instanceof HTMLElement；监听器走 api.effect。",
};

/* ---------------- 小工具 ---------------- */

function clone(value) {
	return JSON.parse(JSON.stringify(value));
}

function sanitizeId(value) {
	return String(value ?? '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9-_]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 64);
}

function deriveRenderName(id) {
	const parts = String(id ?? '')
		.split(/[^a-zA-Z0-9]+/)
		.filter(Boolean);
	if (parts.length === 0) return 'renderWidget';
	return 'render' + parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
}

function stripCode(raw) {
	let text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
	const fence = text.match(/```(?:javascript|js|typescript|ts)?\s*\n([\s\S]*?)\n```/i);
	if (fence) text = fence[1].trim();
	else text = text.replace(/^```[^\n]*\n?/i, '').replace(/\n?```\s*$/, '').trim();
	if (!/^(?:import|export|\/\*\*|\/\/|const|let|var|function|'use strict'|"use strict")/.test(text)) {
		const start = text.search(/^(?:import|export|\/\*\*|\/\/|const|let|var|function)\b/m);
		if (start > 0) text = text.slice(start).trim();
	}
	return text;
}

function escapeSingle(value) {
	return String(value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function singleLine(value) {
	return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value) {
	return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function errorMessage(err) {
	return String(err && err.message ? err.message : err);
}

function basename(path) {
	return String(path ?? '').split('/').pop() || String(path ?? '');
}

function formatNumber(value) {
	return String(Number(value)).replace(/\.0+$/, '');
}

function toggleIn(list, key, checked) {
	const next = new Set(Array.isArray(list) ? list : []);
	if (checked) next.add(key);
	else next.delete(key);
	return [...next];
}

/* ---------------- 草稿读写 ---------------- */

function loadDraft(api) {
	const saved = api.settings.get('draft', null);
	const base = saved && typeof saved === 'object' ? saved : {};
	const next = { ...clone(DEFAULTS), ...base };
	next.hosts = { ...DEFAULTS.hosts, ...(base.hosts || {}) };
	next.permissions = { ...DEFAULTS.permissions, ...(base.permissions || {}) };
	next.tools = { ...DEFAULTS.tools, ...(base.tools || {}) };

	// 旧版：reuse=module + type=card/tool/background。
	if (!base.kind && VALID_KINDS.has(base.type)) next.kind = base.type;
	if (base.reuse === 'module') next.kind = 'module';
	if (!VALID_KINDS.has(next.kind)) next.kind = 'card';

	// 旧版只有单个 dataSource 字符串。
	if (Array.isArray(base.sources)) {
		next.sources = [...new Set(base.sources.filter((key) => VALID_SOURCES.has(key)))];
	} else {
		const legacy = LEGACY_SOURCES[String(base.dataSource || '')];
		next.sources = [legacy || (base.dataSource ? 'other' : 'note')];
	}
	if (!base.sourceDetail && base.dataDetail) next.sourceDetail = String(base.dataDetail);

	next.interactions = Array.isArray(base.interactions)
		? [...new Set(base.interactions.filter((key) => VALID_INTERACTIONS.has(key)))]
		: [];
	next.quality = Array.isArray(base.quality)
		? [...new Set(base.quality.filter((key) => VALID_QUALITY.has(key)))]
		: [...DEFAULTS.quality];

	// 旧版响应式勾选迁移到宿主。
	if (!base.hosts && base.responsive) {
		if (base.responsive.compact) next.hosts.sidebar = true;
		if (base.responsive.mobile) next.hosts.mobile = true;
		if (base.responsive.popout) next.hosts.popout = true;
	}

	if (!DATA_SHAPES.some(([value]) => value === next.dataShape)) next.dataShape = '';
	if (!PREVIEW_TYPES.some(([value]) => value === next.previewType)) next.previewType = 'text';
	if (!PERSISTENCE.some(([value]) => value === next.persistence)) next.persistence = 'none';
	if (!['small', 'medium', 'large'].includes(next.scale)) next.scale = 'small';
	next.aspect = next.aspect == null ? '' : String(next.aspect);
	next.step = Math.min(3, Math.max(1, Number(next.step) || 1));
	next.id = sanitizeId(next.id) || DEFAULTS.id;
	if (!base.renderName) next.renderName = deriveRenderName(next.id);

	delete next.reuse;
	delete next.type;
	delete next.dataSource;
	delete next.dataDetail;
	delete next.responsive;
	return next;
}

/* ---------------- 面板 ---------------- */

export function renderAIStudio(container, api) {
	const doc = container.ownerDocument;
	const win = doc.defaultView ?? window;
	const root = container.createDiv({ cls: 'sr-studio' });
	const uid = 'sr-studio-' + Math.random().toString(36).slice(2, 8);
	const state = loadDraft(api);
	let promptText = '';
	let codeText = '';
	let savedPath = '';
	let saveTimer = 0;
	let issueTimer = 0;
	let ready = false;
	let renderNameDirty = false;
	let statusEl = null;

	const persist = () => {
		if (!ready) return;
		win.clearTimeout(saveTimer);
		saveTimer = win.setTimeout(() => {
			void api.settings.set('draft', clone(state)).catch(() => undefined);
		}, 350);
	};

	const setStatus = (text, isError = false) => {
		if (!statusEl) return;
		statusEl.setText(text || '');
		statusEl.toggleClass('sr-sys-error', Boolean(isError));
	};

	root.createDiv({ cls: 'sr-studio-title', text: 'AI 工坊' });
	root.createDiv({
		cls: 'sr-sys-hint',
		text: '把需求收敛成 space-runtime 的工程约束，生成可复用 Prompt 或直接产出组件源码。选项越具体，AI 越少猜 API。',
	});

	const steps = ['形态', '数据与交互', '逻辑与生成'];
	const stepBar = root.createDiv({ cls: 'sr-studio-steps' });
	const stepButtons = steps.map((label, index) => {
		const button = stepBar.createEl('button', { cls: 'sr-studio-step', text: index + 1 + ' · ' + label });
		button.addEventListener('click', () => go(index + 1));
		return button;
	});

	/* ---------------- 第一步：形态 ---------------- */
	const panel1 = root.createDiv({ cls: 'sr-studio-panel' });

	const basic = section(panel1, '基本信息', 'ID 同时是文件名与组件标识：小写字母、数字、-、_。');
	const idRow = basic.createDiv({ cls: 'sr-studio-row' });
	const idField = field(idRow, '组件 ID', '例如 ai-tag-extractor', state.id, 'ai-widget');
	const nameField = field(idRow, '组件名称', '显示在添加、@ 菜单与设置里。', state.name, '智能组件');
	const iconRow = basic.createDiv({ cls: 'sr-studio-row' });
	const iconField = field(iconRow, '图标', 'Lucide 图标名，例如 sparkles、package、wand-2。', state.icon, 'package');
	selectField(iconRow, '缩略图类型', '只影响 @ 菜单里的占位骨架。', state.previewType, PREVIEW_TYPES, (value) => {
		state.previewType = value;
		persist();
	});
	const catField = field(basic, '分类', '用于 @ 菜单分组；留空则用「AI 生成」。', state.category, '例如 效率');
	const descField = field(basic, '描述', '一句话说明用途，会写进 meta.description。', state.description, '例如 把当前笔记的标签整理成可筛选列表');

	const spaceBox = basic.createDiv({ cls: 'sr-studio-field' });
	spaceBox.createDiv({ cls: 'sr-studio-label', text: '目标空间' });
	spaceBox.createDiv({ cls: 'sr-sys-desc', text: '独立组件会保存到这里（system 除外）；模块与设置组件不需要。' });
	const spaceSelect = spaceBox.createEl('select', { cls: 'sr-input' });
	spaceSelect.addEventListener('change', () => {
		state.targetSpace = spaceSelect.value;
		resetSaved();
		persist();
		updateSavePath();
	});

	const kindSection = section(panel1, '输出形态', '决定文件位置、导出方式与运行方式。');
	for (const [value, label, desc] of KINDS) {
		choice(kindSection, uid + '-kind', value, label, desc, state.kind, (next) => {
			state.kind = next;
			resetSaved();
			persist();
			syncAll();
		});
	}
	const fnBox = kindSection.createDiv({ cls: 'sr-studio-field' });
	fnBox.createDiv({ cls: 'sr-studio-label', text: '渲染函数名' });
	fnBox.createDiv({ cls: 'sr-sys-desc', text: '需符合 JavaScript 标识符规范；保存到 home/lib 或 home/system/components。' });
	const renderNameInput = fnBox.createEl('input', { cls: 'sr-input' });
	renderNameInput.value = state.renderName;
	renderNameInput.addEventListener('input', () => {
		state.renderName = renderNameInput.value.trim();
		renderNameDirty = true;
		persist();
	});
	const fnHint = kindSection.createDiv({ cls: 'sr-sys-hint' });
	const kindHint = kindSection.createDiv({ cls: 'sr-sys-hint' });

	const hostSection = section(panel1, '运行环境', '多选；每一项都会变成响应式与跨窗口约束。');
	const hostGrid = hostSection.createDiv({ cls: 'sr-studio-grid' });
	for (const [key, label, desc] of HOSTS) {
		check(hostGrid, label, desc, state.hosts[key], (checked) => {
			state.hosts[key] = checked;
			persist();
		});
	}

	const engSection = section(panel1, '工程选项', '只在需要时打开；留空表示使用内核默认值。');
	const engGrid = engSection.createDiv({ cls: 'sr-studio-grid' });
	const chromeCheck = check(engGrid, '整页应用（chrome:false）', '去掉内核外框、圆角与工具条，自绘滚动区。', state.chrome, (checked) => {
		state.chrome = checked;
		persist();
	});
	const liveCheck = check(engGrid, '保留瞬时状态（liveRefresh:false）', '排序、搜索、滚动、未提交输入不被重挂清掉。', state.liveRefresh, (checked) => {
		state.liveRefresh = checked;
		persist();
	});
	const renderCheck = check(engGrid, '提供卡片设置（renderSettings）', '卡片工具条出现齿轮，用 ctx.get/set 读写设置。', state.renderSettings, (checked) => {
		state.renderSettings = checked;
		persist();
	});
	const aspectField = field(engSection, '固定宽高比（可选）', '例如 1.5；留空则不声明 aspect。', state.aspect, '例如 1.5');
	aspectField.type = 'number';
	aspectField.min = '0.1';
	aspectField.max = '10';
	aspectField.step = '0.1';
	aspectField.addEventListener('input', () => {
		state.aspect = aspectField.value.trim();
		persist();
	});

	/* ---------------- 第二步：数据与交互 ---------------- */
	const panel2 = root.createDiv({ cls: 'sr-studio-panel' });

	const sourceSection = section(panel2, '数据来源', '可多选。每个来源都会附带实现提示；全部不选表示纯静态 UI。');
	const sourceGrid = sourceSection.createDiv({ cls: 'sr-studio-grid' });
	for (const [key, label, desc] of DATA_SOURCES) {
		check(sourceGrid, label, desc, state.sources.includes(key), (checked) => {
			state.sources = toggleIn(state.sources, key, checked);
			persist();
		});
	}
	const detailField = areaField(
		sourceSection,
		'数据细节',
		'字段名、筛选条件、排序、数据量、示例数据都可以写在这里。',
		state.sourceDetail,
		'例如：frontmatter.tags 去重后按出现次数排序；忽略附件与模板文件夹。',
		(value) => {
			state.sourceDetail = value;
			persist();
		},
	);
	detailField.addClass('sr-studio-detail');

	const shapeRow = sourceSection.createDiv({ cls: 'sr-studio-row' });
	selectField(shapeRow, '数据形态', '决定列表、表格、图表还是表单。', state.dataShape, DATA_SHAPES, (value) => {
		state.dataShape = value;
		persist();
	});
	selectField(
		shapeRow,
		'数据规模',
		'决定是否需要分页、分批或窗口化。',
		state.scale,
		[
			['small', '小（<100 条）'],
			['medium', '中（100–2000 条）'],
			['large', '大（>2000 条）'],
		],
		(value) => {
			state.scale = value;
			persist();
		},
	);

	const interSection = section(panel2, '交互能力', '只勾选真正需要的；每项都会附带实现要点。');
	const interGrid = interSection.createDiv({ cls: 'sr-studio-grid' });
	for (const [key, label, desc] of INTERACTIONS) {
		check(interGrid, label, desc, state.interactions.includes(key), (checked) => {
			state.interactions = toggleIn(state.interactions, key, checked);
			persist();
		});
	}

	const persistSection = section(panel2, '状态与持久化', '决定数据放在内存、组件设置还是状态文件。');
	selectField(persistSection, '持久化方式', '', state.persistence, PERSISTENCE, (value) => {
		state.persistence = value;
		persistHint.setText(PERSIST_HINTS[value] || '');
		persist();
	});
	const persistHint = hint(persistSection, PERSIST_HINTS[state.persistence] || '');

	const permSection = section(panel2, '文件与权限', '只勾选真正需要的；勾得越多，生成的代码越复杂。');
	const permGrid = permSection.createDiv({ cls: 'sr-studio-grid' });
	for (const [key, label, desc] of PERMISSIONS) {
		check(permGrid, label, desc, state.permissions[key], (checked) => {
			state.permissions[key] = checked;
			persist();
			syncAll();
		});
	}

	const surfaceSection = section(panel2, '呼出入口（surfaces）', '仅独立工具有效；都不选时默认生成命令入口。');
	const surfaceGrid = surfaceSection.createDiv({ cls: 'sr-studio-grid' });
	for (const [key, label, desc] of SURFACES) {
		check(surfaceGrid, label, desc, state.permissions[key], (checked) => {
			state.permissions[key] = checked;
			persist();
		});
	}
	const surfaceHint = hint(surfaceSection, '主区卡片不需要命令入口；侧栏显示由「侧栏与模板」的绑定条件控制。');

	const toolsSection = section(panel2, 'Agent 工具权限', '仅当勾选「调用内置 Agent」时生效。');
	const toolGrid = toolsSection.createDiv({ cls: 'sr-studio-grid' });
	for (const [key, label, desc] of AGENT_TOOLS) {
		check(toolGrid, label, desc, state.tools[key], (checked) => {
			state.tools[key] = checked;
			persist();
		});
	}
	hint(toolsSection, '不勾选任何工具时，Prompt 会要求只使用 api.agent.quick。');

	/* ---------------- 第三步：逻辑与生成 ---------------- */
	const panel3 = root.createDiv({ cls: 'sr-studio-panel' });

	const logicSection = section(panel3, '业务逻辑', '用自然语言写清目标、边界与失败处理；越具体，生成的代码越可用。');
	const businessArea = logicSection.createEl('textarea', { cls: 'sr-sys-textarea' });
	businessArea.value = state.business;
	businessArea.placeholder =
		'例如：读取当前笔记的 frontmatter.tags，渲染成可搜索的标签列表；点击标签跳转到带该标签的笔记；空标签时提示添加。';
	businessArea.addEventListener('input', () => {
		state.business = businessArea.value;
		persist();
	});

	const exampleSection = section(panel3, '输入与输出示例（可选）', '给一组真实数据，帮助 AI 判断数据结构与边界。');
	const examplesArea = exampleSection.createEl('textarea', { cls: 'sr-sys-textarea sr-studio-detail' });
	examplesArea.value = state.examples;
	examplesArea.placeholder = '输入示例：\ntags: [读书, 2026, 待整理]\n\n期望输出：\n三个标签芯片，按字母排序，点击后筛选。';
	examplesArea.addEventListener('input', () => {
		state.examples = examplesArea.value;
		persist();
	});

	const refSection = section(panel3, '参考实现（可选）', '生成时只附带源码前 150 行，不会修改参考文件。');
	const refBox = refSection.createDiv({ cls: 'sr-studio-field' });
	refBox.createDiv({ cls: 'sr-studio-label', text: '选择参考组件' });
	const refSelect = refBox.createEl('select', { cls: 'sr-input' });
	refSelect.disabled = true;
	refSelect.addEventListener('change', () => {
		state.reference = refSelect.value;
		persist();
		syncReferenceHint();
	});
	const refHint = hint(refSection, '不选也可以；参考只用于学习结构与 API 用法。');

	const extraSection = section(panel3, '额外要求（可选）', '性能、兼容、交互细节、不要使用的库，都可以写在这里。');
	const extraArea = extraSection.createEl('textarea', { cls: 'sr-sys-textarea sr-studio-detail' });
	extraArea.value = state.extra;
	extraArea.placeholder = '例如：不要使用第三方库；窄到 320px 也要可用；读取失败时保留上次数据并提示重试。';
	extraArea.addEventListener('input', () => {
		state.extra = extraArea.value;
		persist();
	});

	const qualitySection = section(panel3, '质量清单', '勾选后会变成明确的验收条件。');
	const qualityGrid = qualitySection.createDiv({ cls: 'sr-studio-grid' });
	for (const [key, label, desc] of QUALITY) {
		check(qualityGrid, label, desc, state.quality.includes(key), (checked) => {
			state.quality = toggleIn(state.quality, key, checked);
			persist();
		});
	}

	const lockedSection = section(panel3, '框架约束', '这些约束固定勾选，不能取消。');
	for (const text of LOCKED) {
		const line = lockedSection.createDiv({ cls: 'sr-studio-locked' });
		const box = line.createEl('input', { cls: 'sr-sys-check' });
		box.type = 'checkbox';
		box.checked = true;
		box.disabled = true;
		line.createSpan({ text });
	}
	hint(
		lockedSection,
		'笔记内嵌使用 space-widget 时，代码块必须写显式 space: <空间>；后台服务不会随空间切换卸载。',
	);

	/* ---------------- 步骤导航 ---------------- */
	const footer = root.createDiv({ cls: 'sr-studio-footer' });
	const backBtn = footer.createEl('button', { cls: 'sr-btn is-ghost', text: '上一步' });
	const nextBtn = footer.createEl('button', { cls: 'sr-btn is-primary', text: '下一步' });
	backBtn.addEventListener('click', () => go(state.step - 1));
	nextBtn.addEventListener('click', () => go(state.step + 1));

	/* ---------------- 输出面板 ---------------- */
	const output = root.createDiv({ cls: 'sr-studio-output is-hidden' });
	const promptSection = section(output, '生成的 Prompt', '可以先改，再复制到 Claudian，或直接用内置 Agent 生成代码。');
	const promptArea = promptSection.createEl('textarea', { cls: 'sr-sys-textarea sr-studio-prompt' });
	promptArea.addEventListener('input', () => {
		promptText = promptArea.value;
	});
	const promptActions = promptSection.createDiv({ cls: 'sr-sys-actions' });
	const copyPromptBtn = promptActions.createEl('button', { cls: 'sr-btn is-secondary', text: '复制 Prompt' });
	const agentBtn = promptActions.createEl('button', { cls: 'sr-btn is-primary', text: '用 Agent 生成代码' });
	agentBtn.disabled = !api.agent.isConfigured();
	if (!api.agent.isConfigured()) {
		hint(promptSection, '未配置 API 密钥：可复制 Prompt 到 Claudian，或在「AI」设置里配置后回来生成。');
	}
	statusEl = output.createDiv({ cls: 'sr-sys-hint' });

	const codeSection = section(output, '生成的代码', '请先检查 API、导出形态与文件路径，再保存到空间。');
	codeSection.toggleClass('is-hidden', true);
	const codeArea = codeSection.createEl('textarea', { cls: 'sr-sys-textarea sr-studio-code' });
	const issuesBox = codeSection.createDiv({ cls: 'sr-studio-issues' });
	const codeActions = codeSection.createDiv({ cls: 'sr-sys-actions' });
	const checkBtn = codeActions.createEl('button', { cls: 'sr-btn is-secondary', text: '检查代码' });
	const copyCodeBtn = codeActions.createEl('button', { cls: 'sr-btn is-secondary', text: '复制代码' });
	const saveBtn = codeActions.createEl('button', { cls: 'sr-btn is-primary', text: '保存到空间' });
	saveBtn.disabled = true;
	const shellBtn = codeActions.createEl('button', { cls: 'sr-btn is-secondary', text: '写入设置外壳' });
	shellBtn.toggleClass('is-hidden', true);
	const openBtn = codeActions.createEl('button', { cls: 'sr-btn is-ghost', text: '打开文件' });
	openBtn.toggleClass('is-hidden', true);
	const savePath = codeSection.createDiv({ cls: 'sr-sys-hint' });

	const genBtn = footer.createEl('button', { cls: 'sr-btn is-primary', text: '生成 Prompt' });

	/* ---------------- 复制 ---------------- */
	const copyText = async (text, okText) => {
		try {
			await win.navigator.clipboard.writeText(text);
			setStatus(okText);
		} catch {
			const area = doc.createElement('textarea');
			area.value = text;
			area.style.position = 'fixed';
			area.style.opacity = '0';
			doc.body.appendChild(area);
			area.select();
			doc.execCommand('copy');
			area.remove();
			setStatus(okText);
		}
	};

	copyPromptBtn.addEventListener('click', () => void copyText(promptText, 'Prompt 已复制。'));
	copyCodeBtn.addEventListener('click', () => void copyText(codeText, '代码已复制。'));
	checkBtn.addEventListener('click', () => {
		if (!codeText.trim()) {
			setStatus('没有可检查的代码。', true);
			return;
		}
		const { errors, warnings } = refreshIssues();
		if (errors > 0) setStatus('检查完成：' + errors + ' 个错误，' + warnings + ' 个警告。修复错误后才能保存。', true);
		else setStatus('检查通过' + (warnings > 0 ? '，' + warnings + ' 个警告可保存。' : '，未发现问题。'));
	});
	agentBtn.addEventListener('click', () => void generateCode());
	saveBtn.addEventListener('click', () => void saveCode());
	shellBtn.addEventListener('click', () => void saveShell());
	openBtn.addEventListener('click', () => {
		if (savedPath) void api.open(savedPath);
	});
	genBtn.addEventListener('click', () => void showPrompt());

	codeArea.addEventListener('input', () => {
		codeText = codeArea.value;
		updateSavePath();
		win.clearTimeout(issueTimer);
		issueTimer = win.setTimeout(() => {
			refreshIssues();
		}, 250);
	});

	/* ---------------- 同步与渲染 ---------------- */
	const resetSaved = () => {
		savedPath = '';
		openBtn.toggleClass('is-hidden', true);
		shellBtn.toggleClass('is-hidden', true);
	};

	const syncReferenceHint = () => {
		refHint.setText(
			state.reference
				? '已选：' + state.reference + '（生成时附带前 150 行）'
				: '不选也可以；参考只用于学习结构与 API 用法。',
		);
	};

	const syncShellBtn = () => {
		shellBtn.toggleClass('is-hidden', state.kind !== 'settings' || !savedPath);
	};

	const syncAll = () => {
		const kind = state.kind;
		const module = kind === 'module' || kind === 'settings';
		spaceBox.toggleClass('is-hidden', module);
		fnBox.toggleClass('is-hidden', !module);
		fnHint.toggleClass('is-hidden', !module);
		fnHint.setText(
			kind === 'settings'
				? "设置组件导出 renderX(container, api)，可导入 './ui.js' 的 section / hint；外壳由 AI 工坊生成。"
				: '共享模块导出 renderX(container, api)，不导出 default；保存位置为 home/lib/。',
		);
		renderNameInput.value = state.renderName || deriveRenderName(state.id);

		hostSection.toggleClass('is-hidden', kind === 'background' || kind === 'settings');
		chromeCheck.parentElement.toggleClass('is-hidden', kind === 'background' || module);
		liveCheck.parentElement.toggleClass('is-hidden', kind === 'background' || module);
		renderCheck.parentElement.toggleClass('is-hidden', kind !== 'card' && kind !== 'tool');
		aspectField.parentElement.toggleClass('is-hidden', kind !== 'card');

		surfaceSection.toggleClass('is-hidden', kind !== 'tool');
		surfaceHint.setText(
			kind === 'background'
				? '后台服务没有可见入口，用 api.bus 或状态日志反馈。'
				: '主区卡片不需要命令入口；侧栏显示由「侧栏与模板」的绑定条件控制。',
		);
		toolsSection.toggleClass('is-hidden', !state.permissions.agent);

		const info = KIND_INFO[kind] || KIND_INFO.card;
		kindHint.setText(info.desc);
		saveBtn.setText(
			kind === 'module' ? '保存到 home/lib' : kind === 'settings' ? '保存到系统组件' : '保存到空间',
		);
		updateSavePath();
		syncShellBtn();
	};

	const go = (step) => {
		const next = Math.min(3, Math.max(1, Number(step) || 1));
		state.step = next;
		persist();
		panel1.toggleClass('is-hidden', next !== 1);
		panel2.toggleClass('is-hidden', next !== 2);
		panel3.toggleClass('is-hidden', next !== 3);
		stepButtons.forEach((button, index) => button.toggleClass('is-active', index === next - 1));
		backBtn.disabled = next === 1;
		nextBtn.toggleClass('is-hidden', next === 3);
		genBtn.toggleClass('is-hidden', next !== 3);
	};

	const targetPath = () => {
		const home = api.system.settings.get().homePath;
		const id = sanitizeId(state.id) || 'ai-widget';
		const space = state.targetSpace || 'home';
		if (state.kind === 'module') return home + '/lib/' + id + '.js';
		if (state.kind === 'settings') return home + '/system/components/' + id + '.js';
		return home + '/spaces/' + space + '/widgets/' + id + '.js';
	};

	const updateSavePath = () => {
		savePath.setText('保存位置：' + targetPath());
	};

	const showPrompt = async () => {
		const id = sanitizeId(state.id);
		if (!id) {
			output.removeClass('is-hidden');
			setStatus('组件 ID 不能为空，只能使用小写字母、数字、- 和 _。', true);
			go(1);
			return;
		}
		const fnName = String(state.renderName || '').trim() || deriveRenderName(id);
		if ((state.kind === 'module' || state.kind === 'settings') && !/^[A-Za-z_$][\w$]*$/.test(fnName)) {
			output.removeClass('is-hidden');
			setStatus('渲染函数名必须是合法的 JavaScript 标识符。', true);
			go(1);
			return;
		}
		setStatus(state.reference ? '正在读取参考实现…' : '正在编译 Prompt…');
		const reference = state.reference ? await readReference(api, state.reference) : null;
		promptText = buildPrompt({ ...state, id }, reference);
		promptArea.value = promptText;
		output.removeClass('is-hidden');
		output.scrollIntoView({ block: 'nearest' });
		genBtn.addClass('is-secondary');
		genBtn.removeClass('is-primary');
		agentBtn.addClass('is-primary');
		agentBtn.removeClass('is-secondary');
		updateSavePath();
		setStatus(
			reference && reference.error
				? 'Prompt 已生成（参考文件读取失败，已忽略）。'
				: 'Prompt 已生成，可复制到 Claudian 或调用 Agent。表单改动后请重新生成。',
		);
	};

	const generateCode = async () => {
		if (!promptText.trim()) {
			setStatus('请先生成 Prompt。', true);
			return;
		}
		if (!api.agent.isConfigured()) {
			setStatus('未配置 API 密钥：请复制 Prompt 到 Claudian，或在「AI」设置里配置。', true);
			return;
		}
		agentBtn.disabled = true;
		setStatus('正在调用 Agent 生成代码…');
		try {
			const raw = await api.agent.quick(
				'你是 space-runtime 框架的资深 widget 开发者。严格按用户给出的契约输出一个完整的 JavaScript ES module；不要 Markdown 代码块，不要解释，不要臆造 API。',
				promptText,
			);
			codeText = stripCode(String(raw ?? ''));
			codeArea.value = codeText;
			codeSection.removeClass('is-hidden');
			agentBtn.addClass('is-secondary');
			agentBtn.removeClass('is-primary');
			refreshIssues();
			updateSavePath();
			setStatus('代码已生成，请检查后保存。');
		} catch (err) {
			setStatus('生成失败：' + errorMessage(err), true);
		} finally {
			agentBtn.disabled = false;
		}
	};

	const ensureFolder = async (dir) => {
		let current = '';
		for (const part of dir.split('/').filter(Boolean)) {
			current = current ? current + '/' + part : part;
			if (!(await api.app.vault.adapter.exists(current))) {
				await api.app.vault.adapter.mkdir(current);
			}
		}
	};

	const writeFile = async (path, content, label) => {
		const dir = path.split('/').slice(0, -1).join('/');
		if (dir) await ensureFolder(dir);
		if (await api.app.vault.adapter.exists(path)) {
			const ok = await api.system.requestPermission({
				title: '覆盖' + label,
				body: '文件已存在：' + path + '。覆盖后旧内容将丢失。',
				confirmText: '覆盖',
			});
			if (!ok) return false;
		}
		await api.app.vault.adapter.write(path, content.endsWith('\n') ? content : content + '\n');
		return true;
	};

	const saveCode = async () => {
		if (!codeText.trim()) {
			setStatus('没有可保存的代码。', true);
			return;
		}
		const { errors } = refreshIssues();
		if (errors > 0) {
			setStatus('代码有 ' + errors + ' 个错误，先修复再保存。', true);
			return;
		}
		const path = targetPath();
		try {
			const ok = await writeFile(path, codeText, '组件');
			if (!ok) return;
			savedPath = path;
			openBtn.removeClass('is-hidden');
			syncShellBtn();
			setStatus('已保存：' + path + '（保存后自动热重载）');
		} catch (err) {
			setStatus('保存失败：' + errorMessage(err), true);
		}
	};

	const saveShell = async () => {
		if (state.kind !== 'settings') return;
		const id = sanitizeId(state.id) || 'ai-widget';
		const fnName = String(state.renderName || '').trim() || deriveRenderName(id);
		const name = String(state.name || id).trim() || id;
		const icon = String(state.icon || 'package').trim() || 'package';
		const description = String(state.description || '').trim();
		const home = api.system.settings.get().homePath;
		const path = home + '/system/widgets/' + id + '.js';
		const lines = [
			[IMPORT_WORD, '{ ' + fnName + ' }', FROM_WORD, "'../components/" + id + ".js';"].join(' '),
			'',
			'export default {',
			"\tid: '" + escapeSingle(id) + "',",
			"\tname: '" + escapeSingle(name) + "',",
			"\ticon: '" + escapeSingle(icon) + "',",
			'\tmeta: {',
			'\t\tsystem: true,',
			'\t\tsettings: {',
			'\t\t\torder: 90,',
			"\t\t\tlabel: '" + escapeSingle(name) + "',",
			"\t\t\ticon: '" + escapeSingle(icon) + "',",
		];
		if (description) lines.push("\t\t\tdescription: '" + escapeSingle(description) + "',");
		lines.push(
			"\t\t\tcomponent: 'system/components/" + id + ".js',",
			"\t\t\texport: '" + fnName + "',",
			'\t\t\tlauncher: true,',
			'\t\t},',
			'\t},',
			'\tsurfaces: {',
			"\t\tcommand: { name: '打开" + escapeSingle(name) + "' },",
			"\t\tmodal: { title: '" + escapeSingle(name) + "', width: 880, height: 640 },",
			'\t},',
			'\tmount(el, api) {',
			"\t\t" + fnName + "(el.createDiv({ cls: 'sr-sys-settings' }), api);",
			'\t},',
			'};',
			'',
		);
		try {
			const ok = await writeFile(path, lines.join('\n'), '设置外壳');
			if (!ok) return;
			savedPath = path;
			openBtn.removeClass('is-hidden');
			setStatus('设置外壳已写入：' + path + '（如未显示，请检查 meta.settings）。');
		} catch (err) {
			setStatus('写入外壳失败：' + errorMessage(err), true);
		}
	};

	const refreshIssues = () => {
		const issues = codeText.trim() ? inspectCode(codeText, state) : [];
		issuesBox.empty();
		const errors = issues.filter((issue) => issue.level === 'error').length;
		const warnings = issues.filter((issue) => issue.level === 'warn').length;
		if (codeText.trim()) {
			if (issues.length === 0) {
				issuesBox.createDiv({ cls: 'sr-studio-issue is-ok', text: '检查通过：没有发现明显问题。' });
			} else {
				for (const issue of issues) {
					const row = issuesBox.createDiv({
						cls: 'sr-studio-issue ' + (issue.level === 'error' ? 'is-error' : 'is-warn'),
					});
					row.createSpan({ cls: 'sr-studio-issue-tag', text: issue.level === 'error' ? '错误' : '警告' });
					row.createSpan({ text: issue.text });
				}
			}
		}
		saveBtn.disabled = !codeText.trim() || errors > 0;
		return { errors, warnings };
	};

	/* ---------------- 初始化 ---------------- */
	idField.addEventListener('input', () => {
		state.id = idField.value;
		if (!renderNameDirty) {
			state.renderName = deriveRenderName(state.id);
			renderNameInput.value = state.renderName;
		}
		resetSaved();
		persist();
		updateSavePath();
	});
	nameField.addEventListener('input', () => {
		state.name = nameField.value;
		persist();
	});
	iconField.addEventListener('input', () => {
		state.icon = iconField.value.trim() || 'package';
		persist();
	});
	catField.addEventListener('input', () => {
		state.category = catField.value;
		persist();
	});
	descField.addEventListener('input', () => {
		state.description = descField.value;
		persist();
	});

	void (async () => {
		const home = api.system.settings.get().homePath;
		const fallback = [api.system.settings.get().defaultSpace || 'home'];
		let ids = [];
		try {
			const listing = await api.app.vault.adapter.list(home + '/spaces');
			for (const folder of listing.folders || []) {
				const id = folder.split('/').pop();
				if (id && id !== 'system' && (await api.app.vault.adapter.exists(folder + '/space.json'))) {
					ids.push(id);
				}
			}
		} catch {
			ids = fallback;
		}
		if (ids.length === 0) ids = fallback;
		ids.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
		spaceSelect.empty();
		for (const id of ids) {
			const option = spaceSelect.createEl('option');
			option.value = id;
			option.text = id;
		}
		if (!ids.includes(state.targetSpace)) state.targetSpace = ids[0];
		spaceSelect.value = state.targetSpace;
		updateSavePath();
	})();

	void loadReferenceOptions();

	syncReferenceHint();
	syncAll();
	go(state.step);
	ready = true;

	async function loadReferenceOptions() {
		refSelect.empty();
		const none = refSelect.createEl('option');
		none.value = '';
		none.text = '不使用参考';
		try {
			const groups = await listReferences(api);
			for (const group of groups) {
				const og = refSelect.createEl('optgroup');
				og.label = group.label;
				for (const item of group.items) {
					const option = og.createEl('option');
					option.value = item.path;
					option.text = item.label;
				}
			}
			if (state.reference && !groups.some((group) => group.items.some((item) => item.path === state.reference))) {
				state.reference = '';
				persist();
			}
		} catch {
			/* 目录读取失败时保留「不使用参考」 */
		} finally {
			refSelect.value = state.reference || '';
			refSelect.disabled = false;
			syncReferenceHint();
		}
	}
}

/* ---------------- 表单零件 ---------------- */

function field(parent, label, desc, value, placeholder) {
	const box = parent.createDiv({ cls: 'sr-studio-field' });
	box.createDiv({ cls: 'sr-studio-label', text: label });
	if (desc) box.createDiv({ cls: 'sr-sys-desc', text: desc });
	const input = box.createEl('input', { cls: 'sr-input' });
	input.value = value ?? '';
	if (placeholder) input.placeholder = placeholder;
	return input;
}

function areaField(parent, label, desc, value, placeholder, onChange) {
	const box = parent.createDiv({ cls: 'sr-studio-field' });
	box.createDiv({ cls: 'sr-studio-label', text: label });
	if (desc) box.createDiv({ cls: 'sr-sys-desc', text: desc });
	const area = box.createEl('textarea', { cls: 'sr-sys-textarea' });
	area.value = value ?? '';
	if (placeholder) area.placeholder = placeholder;
	area.addEventListener('input', () => onChange(area.value));
	return area;
}

function selectField(parent, label, desc, value, options, onChange) {
	const box = parent.createDiv({ cls: 'sr-studio-field' });
	box.createDiv({ cls: 'sr-studio-label', text: label });
	if (desc) box.createDiv({ cls: 'sr-sys-desc', text: desc });
	const select = box.createEl('select', { cls: 'sr-input' });
	for (const [key, text] of options) {
		const option = select.createEl('option');
		option.value = key;
		option.text = text;
	}
	select.value = value;
	select.addEventListener('change', () => onChange(select.value));
	return select;
}

function choice(parent, name, value, label, desc, current, onChange) {
	const row = parent.createDiv({ cls: 'sr-studio-option' });
	const input = row.createEl('input', { cls: 'sr-studio-radio' });
	input.type = 'radio';
	input.name = name;
	input.value = value;
	input.checked = current === value;
	input.addEventListener('change', () => {
		if (input.checked) onChange(value);
	});
	const text = row.createDiv({ cls: 'sr-studio-option-text' });
	text.createDiv({ cls: 'sr-studio-option-title', text: label });
	if (desc) text.createDiv({ cls: 'sr-sys-desc', text: desc });
	row.addEventListener('click', (evt) => {
		if (evt.target === input || evt.target.closest?.('input')) return;
		input.click();
	});
	return input;
}

function check(parent, label, desc, checked, onChange) {
	const row = parent.createDiv({ cls: 'sr-studio-check' });
	const input = row.createEl('input', { cls: 'sr-sys-check' });
	input.type = 'checkbox';
	input.checked = Boolean(checked);
	input.addEventListener('change', () => onChange(input.checked));
	const text = row.createDiv({ cls: 'sr-studio-option-text' });
	text.createDiv({ cls: 'sr-studio-option-title', text: label });
	if (desc) text.createDiv({ cls: 'sr-sys-desc', text: desc });
	row.addEventListener('click', (evt) => {
		if (evt.target === input || evt.target.closest?.('input')) return;
		input.click();
	});
	return input;
}

/* ---------------- 参考实现 ---------------- */

async function listReferences(api) {
	const home = api.system.settings.get().homePath;
	const adapter = api.app.vault.adapter;
	const groups = [];
	const spaces = [];
	try {
		const listing = await adapter.list(home + '/spaces');
		for (const folder of listing.folders || []) {
			const id = folder.split('/').pop();
			if (!id || id === 'system') continue;
			for (const file of await listDir(adapter, folder + '/widgets')) {
				spaces.push({ path: file, label: id + ' / ' + basename(file) });
			}
		}
	} catch {
		/* 没有 spaces 目录时忽略 */
	}
	pushGroup(groups, '空间组件', spaces);
	pushGroup(groups, '共享模块（home/lib）', await filesToItems(adapter, home + '/lib', 'lib'));
	pushGroup(groups, '系统组件', await filesToItems(adapter, home + '/system/components', 'system'));
	pushGroup(groups, '组件模板', await filesToItems(adapter, home + '/widget-templates', '模板'));
	return groups;
}

async function listDir(adapter, dir) {
	try {
		const listing = await adapter.list(dir);
		return (listing.files || []).filter((file) => file.endsWith('.js'));
	} catch {
		return [];
	}
}

async function filesToItems(adapter, dir, prefix) {
	return (await listDir(adapter, dir)).map((file) => ({
		path: file,
		label: prefix + ' / ' + basename(file),
	}));
}

function pushGroup(groups, label, items) {
	if (items.length === 0) return;
	items.sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'));
	groups.push({ label, items: items.slice(0, 80) });
}

async function readReference(api, path) {
	if (!path) return null;
	try {
		const raw = String(await api.app.vault.adapter.read(path)).replace(/\r\n/g, '\n');
		const lines = raw.split('\n');
		const maxLines = 150;
		const maxChars = 7000;
		let code = lines.slice(0, maxLines).join('\n');
		let truncated = lines.length > maxLines;
		if (code.length > maxChars) {
			code = code.slice(0, maxChars);
			truncated = true;
		}
		return { path, code, truncated };
	} catch (err) {
		return { path, code: '', error: errorMessage(err) };
	}
}

/* ---------------- 代码检查 ---------------- */

function stripComments(code) {
	let out = '';
	let i = 0;
	while (i < code.length) {
		const ch = code[i];
		const next = code[i + 1];
		if (ch === '"' || ch === "'" || ch === '`') {
			const quote = ch;
			out += ch;
			i += 1;
			while (i < code.length) {
				const c = code[i];
				out += c;
				i += 1;
				if (c === '\\') {
					if (i < code.length) {
						out += code[i];
						i += 1;
					}
					continue;
				}
				if (c === quote) break;
			}
			continue;
		}
		if (ch === '/' && next === '/') {
			while (i < code.length && code[i] !== '\n') i += 1;
			continue;
		}
		if (ch === '/' && next === '*') {
			i += 2;
			while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
				if (code[i] === '\n') out += '\n';
				i += 1;
			}
			i += 2;
			continue;
		}
		out += ch;
		i += 1;
	}
	return out;
}

function extractCssCalls(code) {
	const calls = [];
	let index = code.indexOf('api.css');
	while (index >= 0) {
		let i = index + 'api.css'.length;
		while (i < code.length && /\s/.test(code[i])) i += 1;
		if (code[i] !== '(') {
			index = code.indexOf('api.css', index + 1);
			continue;
		}
		let depth = 0;
		let quote = '';
		let start = i + 1;
		let end = i;
		for (; end < code.length; end += 1) {
			const ch = code[end];
			if (quote) {
				if (ch === '\\') {
					end += 1;
					continue;
				}
				if (ch === quote) quote = '';
				continue;
			}
			if (ch === '"' || ch === "'" || ch === '`') {
				quote = ch;
				continue;
			}
			if (ch === '(') depth += 1;
			else if (ch === ')') {
				depth -= 1;
				if (depth === 0) break;
			}
		}
		calls.push(code.slice(start, end));
		index = code.indexOf('api.css', end + 1);
	}
	return calls;
}

function inspectCode(code, state) {
	const issues = [];
	const seen = new Set();
	const add = (level, text) => {
		const key = level + ':' + text;
		if (seen.has(key)) return;
		seen.add(key);
		issues.push({ level, text });
	};
	const scan = String(code || '').replace(/\r\n/g, '\n');
	if (!scan.trim()) {
		add('error', '代码为空。');
		return issues;
	}
	const body = stripComments(scan);
	const kind = state.kind || 'card';
	const module = kind === 'module' || kind === 'settings';
	const id = sanitizeId(state.id) || 'ai-widget';
	const fnName = String(state.renderName || '').trim() || deriveRenderName(id);

	// 禁用能力。
	if (/\brequire\s*\(/.test(body)) add('error', '禁止 require()：手机端不支持 Node 模块。');
	if (/\beval\s*\(/.test(body)) add('error', '禁止 eval()。');
	if (new RegExp('new\\s+Function\\s*\\(').test(body)) add('error', '禁止 new Function()。');
	if (new RegExp("\\bfrom\\s*['\"](?:node:)?(?:fs|path|os|child_process|http|https|crypto|net|tls|electron|process|buffer|stream|util)['\"]").test(body)) {
		add('error', '禁止 import Node 内置模块。');
	}
	const posLookbehind = '(?' + '<=';
	const negLookbehind = '(?' + '<!';
	if (body.includes(posLookbehind) || body.includes(negLookbehind)) {
		add('error', '禁止 lookbehind 正则（iOS 16.4 以下不支持）。');
	}
	if (/\bapp\.workspace\.on\s*\(/.test(body)) add('error', '不要直接 app.workspace.on，用 api.events.on。');
	if (/\b(?:window\.)?(?:prompt|confirm|alert)\s*\(/.test(body)) {
		add('warn', '原生 prompt / confirm / alert 不可靠，改用自绘面板或 api.system.requestPermission。');
	}

	// 导出形态。
	if (module) {
		if (/export\s+default\b/.test(body)) add('error', '模块/设置组件不要 export default。');
		const fnPattern = new RegExp('export\\s+(?:async\\s+)?(?:function|const|let|var)\\s+' + escapeRegExp(fnName) + '\\b');
		const exportList = new RegExp('export\\s*\\{[^}]*\\b' + escapeRegExp(fnName) + '\\b');
		if (!fnPattern.test(body) && !exportList.test(body)) {
			add('error', '没有找到导出函数 ' + fnName + '(container, api)。');
		}
		if (/\bsurfaces\s*:/.test(body)) add('warn', '模块/设置组件不声明 surfaces，由外壳负责入口。');
	} else {
		if (!/export\s+default\b/.test(body)) add('error', '独立组件必须 export default。');
		if (!/\bmount\s*\(/.test(body)) add('error', '独立组件缺少 mount(el, api)。');
		if (!/\bmeta\s*:/.test(body)) add('warn', '建议声明 meta（name / category / previewType）。');
		if (!new RegExp("\\bid\\s*:\\s*['\"]" + escapeRegExp(id) + "['\"]").test(body)) {
			add('warn', "导出对象的 id 与表单不一致（期望 '" + id + "'）。");
		}
		if (kind === 'tool') {
			if (!/\bsurfaces\s*:/.test(body)) add('error', '独立工具必须声明 surfaces，否则没有入口。');
			else {
				for (const [key, label] of SURFACES) {
					if (!state.permissions[key]) continue;
					if (!new RegExp('\\b' + key + '\\s*:').test(body)) {
						add('warn', '选择了「' + label + '」入口，但代码里没有找到 ' + key + '。');
					}
				}
			}
		}
		if (kind === 'background' && !/background\s*:\s*true/.test(body)) {
			add('error', '后台服务必须声明 surfaces: { background: true }。');
		}
		if (kind === 'card' && /background\s*:\s*true/.test(body)) {
			add('warn', '画布卡片声明了 background，确认这是否是后台服务。');
		}
	}

	// 工程选项一致性。
	if (state.chrome && !/chrome\s*:\s*false/.test(body)) add('warn', '勾选了整页应用，但代码里没有 chrome: false。');
	if (state.liveRefresh && !/liveRefresh\s*:\s*false/.test(body)) add('warn', '勾选了保留瞬时状态，但代码里没有 liveRefresh: false。');
	if (state.renderSettings && (kind === 'card' || kind === 'tool') && !/renderSettings\s*\(/.test(body)) {
		add('warn', '勾选了卡片设置，但代码里没有 renderSettings(container, ctx)。');
	}
	if (state.aspect) {
		const aspect = Number(state.aspect);
		if (aspect > 0 && !/aspect\s*:/.test(body)) add('warn', '填写了固定宽高比，但代码里没有 aspect。');
	}

	// 清理与安全。
	if (/(?:setTimeout|setInterval)\s*\(/.test(body) && !/api\.effect\s*\(/.test(body)) {
		add('warn', '出现了定时器但没有 api.effect；请在卸载时清理。');
	}
	if (/\b(?:window|document)\.addEventListener\s*\(/.test(body) && !/api\.effect\s*\(/.test(body)) {
		add('warn', '出现了全局事件监听但没有 api.effect；请在卸载时注销。');
	}
	if (/innerHTML\s*=/.test(body)) add('warn', '避免 innerHTML；用 createEl / setText，HTML 必须先过 api.render.sanitize。');
	if (/\.plugins\.plugins\[/.test(body)) add('warn', '不要直接操作其他插件的内部状态；优先用公开 API 并做存在性判断。');
	if (state.hosts.popout && /\bdocument\./.test(body) && !/ownerDocument/.test(body)) {
		add('warn', 'Pop-out 场景不要直接用 document，改用 container.ownerDocument / ownerWindow。');
	}

	// 样式令牌。
	for (const call of extractCssCalls(scan)) {
		if (/\b\d+px\b/.test(call)) add('warn', 'api.css 里出现 px，改用 --sr-* 间距/尺寸变量。');
		if (/#[0-9a-fA-F]{3,8}\b/.test(call)) add('warn', 'api.css 里出现十六进制色值，改用 --sr-* 语义色。');
		if (/rgba?\(/.test(call)) add('warn', 'api.css 里出现 rgb/rgba 色值，改用 --sr-* 语义色。');
	}

	return issues;
}

/* ---------------- Prompt 拼装 ---------------- */

function buildPrompt(state, reference) {
	const id = sanitizeId(state.id);
	const name = String(state.name || '').trim() || id;
	const icon = String(state.icon || 'package').trim() || 'package';
	const category = String(state.category || '').trim() || 'AI 生成';
	const description = String(state.description || '').trim();
	const kind = state.kind || 'card';
	const info = KIND_INFO[kind] || KIND_INFO.card;
	const space = state.targetSpace || 'home';
	const module = kind === 'module' || kind === 'settings';
	const fnName = String(state.renderName || '').trim() || deriveRenderName(id);
	const lines = [];

	lines.push('# 角色');
	lines.push(
		'你是 space-runtime 框架的资深 widget 开发者。产出必须能直接在 Obsidian 中运行：严格使用给定契约，不臆造 API，不引入新依赖。',
	);
	lines.push('');
	lines.push('# 任务');
	lines.push('把「' + name + '」实现为' + info.label + '。' + (description ? '目标：' + description : ''));
	lines.push('');

	lines.push('# 组件信息');
	lines.push('- ID: ' + id);
	lines.push('- 名称: ' + name);
	lines.push('- 图标: ' + icon);
	lines.push('- 分类: ' + category);
	lines.push('- 形态: ' + info.label);
	if (!module) lines.push('- 目标空间: ' + space);
	if (description) lines.push('- 描述: ' + description);
	if (!module) {
		const metaParts = [
			"name: '" + escapeSingle(name) + "'",
			"category: '" + escapeSingle(category) + "'",
			"previewType: '" + (state.previewType || 'text') + "'",
		];
		if (description) metaParts.push("description: '" + escapeSingle(singleLine(description)) + "'");
		lines.push('- meta 建议: { ' + metaParts.join(', ') + ' }');
	}
	lines.push('');

	const path = kind === 'module'
		? 'home/lib/' + id + '.js'
		: kind === 'settings'
			? 'home/system/components/' + id + '.js'
			: 'home/spaces/' + space + '/widgets/' + id + '.js';
	lines.push('# 文件与导出');
	lines.push('- 文件路径: ' + path);
	if (kind === 'module') {
		lines.push('- 导出: export function ' + fnName + '(container, api) { ... }；不要 export default，不要声明 id / meta / surfaces。');
		lines.push('- 该模块会被其他组件直接 import；只负责往 container 里构建 UI，不创建新的外层卡片。');
	} else if (kind === 'settings') {
		lines.push('- 导出: export function ' + fnName + '(container, api) { ... }；不要 export default，不要声明 id / meta / surfaces。');
		lines.push(
			"- 可直接 import { section, hint } " + FROM_WORD + " './ui.js'；使用 .sr-sys-section / .sr-sys-* 设置页骨架。",
		);
		lines.push('- 设置外壳（meta.settings、命令与模态框）由 AI 工坊另行生成，不需要你输出。');
	} else {
		lines.push(
			"- 导出: export default { id: '" + escapeSingle(id) + "', name: '" + escapeSingle(name) + "', icon: '" + escapeSingle(icon) + "', meta, mount(el, api) { ... } }。",
		);
		if (kind === 'tool') lines.push('- mount 会被模态框 / 独立窗口 / 标签页复用；必要时实现 unmount 释放外部资源。');
	}

	if (kind === 'tool') {
		const surfaces = [];
		if (state.permissions.command) surfaces.push("command: { name: '" + escapeSingle(name) + "' }");
		if (state.permissions.ribbon) surfaces.push("ribbon: { icon: '" + escapeSingle(icon) + "', title: '" + escapeSingle(name) + "' }");
		if (state.permissions.floating) surfaces.push('floating: { width: 420, height: 520 }');
		if (state.permissions.modal) surfaces.push("modal: { title: '" + escapeSingle(name) + "', width: 560 }");
		if (surfaces.length === 0) surfaces.push("command: { name: '" + escapeSingle(name) + "' }");
		lines.push('- surfaces: { ' + surfaces.join(', ') + ' }');
	} else if (kind === 'background') {
		lines.push('- surfaces: { background: true }（后台无头服务）。');
	} else if (!module) {
		lines.push('- surfaces: 省略（普通画布组件）。');
	}
	lines.push('');

	lines.push('# 运行环境');
	if (kind === 'background') {
		lines.push('- 后台服务：挂载隐藏 DOM，不渲染可见界面，不依赖用户点击。');
		lines.push("- 后台服务里 api.currentSpace() 可能是 'system'；需要当前空间时用 api.getPlugin('space-runtime')?.navigator?.current()。");
		lines.push('- 跨空间广播用 plugin.busEmit / busOn；api.bus 只在本空间内。');
	} else if (kind === 'settings') {
		lines.push('- 系统设置页：渲染在系统设置弹窗/面板中；宽度可变，高约 600–700px，内容区自行滚动。');
	} else {
		const hosts = HOSTS.filter(([key]) => state.hosts[key]).map(([, label]) => label);
		lines.push('- 宿主: ' + (hosts.length ? hosts.join(' / ') : '主区画布'));
	}
	for (const [key] of HOSTS) {
		if (state.hosts[key] && kind !== 'background' && kind !== 'settings') lines.push('- ' + HOST_HINTS[key]);
	}
	if (kind !== 'background' && kind !== 'settings') {
		lines.push('- 用 api.host.type / width / height 与 api.host.onResize 适配尺寸，不要写死宽高；内容区用 min-height: 0 + overflow: auto。');
	}
	lines.push('');

	lines.push('# 工程声明');
	if (state.chrome && kind !== 'background' && !module) {
		lines.push('- chrome: false —— 整页应用：去掉内核外框、圆角与工具条，自绘滚动区；仍必须响应宿主尺寸。');
	}
	if (state.aspect && kind === 'card') {
		const aspect = Number(state.aspect);
		if (aspect > 0) lines.push('- aspect: ' + formatNumber(aspect) + ' —— 声明固定宽高比，整理布局与侧栏按比例缩放。');
	}
	if (state.liveRefresh && (kind === 'card' || kind === 'tool')) {
		lines.push('- liveRefresh: false —— 保留排序、搜索、滚动、未提交输入等瞬时状态；自己监听 api.events / api.bus 按需刷新，不要依赖重挂。');
	}
	if (state.renderSettings && (kind === 'card' || kind === 'tool')) {
		lines.push('- renderSettings(container, ctx) —— 用 ctx.get(key, default) / ctx.set(key, value) 读写同分区设置，ctx.rerender() 触发重绘；没有设置面板就不显示齿轮。');
	}
	if (!lines[lines.length - 1].startsWith('- ')) {
		lines.push('- 使用内核默认值。');
	}
	lines.push('');

	lines.push('# 数据');
	const sources = Array.isArray(state.sources) ? state.sources : [];
	if (sources.length === 0) {
		lines.push('- 无外部数据源：纯静态或本地交互 UI。');
	} else {
		for (const key of sources) {
			const item = DATA_SOURCES.find(([value]) => value === key);
			if (!item) continue;
			lines.push('- ' + item[1] + '：' + (SOURCE_HINTS[key] || SOURCE_HINTS.other));
		}
	}
	const shape = DATA_SHAPES.find(([value]) => value === state.dataShape);
	if (shape && shape[0]) lines.push('- 数据形态: ' + shape[1] + '（' + (SHAPE_HINTS[shape[0]] || '') + '）');
	lines.push('- 数据规模: ' + scaleLabel(state.scale) + '；' + scaleHint(state.scale));
	const detail = String(state.sourceDetail || '').trim();
	if (detail) lines.push('- 数据细节: ' + detail);
	lines.push('- 必须处理空数据、加载中、读取失败三种状态；读取失败时保留已有内容并给出重试入口。');
	lines.push('');

	lines.push('# 交互与状态');
	const interactions = (state.interactions || []).filter((key) => key !== 'none');
	if (interactions.length === 0) lines.push('- 只读展示，不提供编辑入口。');
	for (const key of interactions) {
		const item = INTERACTIONS.find(([value]) => value === key);
		if (!item) continue;
		lines.push('- ' + item[1] + '：' + (INTERACTION_HINTS[key] || ''));
	}
	lines.push('- 持久化: ' + (PERSIST_HINTS[state.persistence] || PERSIST_HINTS.none));
	lines.push('');

	lines.push('# 权限与副作用');
	const perms = [];
	for (const [key, label] of PERMISSIONS) {
		if (state.permissions[key]) perms.push(label + '：' + (PERM_HINTS[key] || ''));
	}
	if (perms.length === 0) lines.push('- 只读，不修改文件，不调用 Agent。');
	else for (const perm of perms) lines.push('- ' + perm);
	if (state.permissions.agent) {
		const tools = AGENT_TOOLS.filter(([key]) => state.tools[key]).map(([, name]) => name);
		lines.push('- Agent 工具: ' + (tools.length ? tools.join('、') : '不启用内置工具，只使用 api.agent.quick'));
		if (state.tools.askApproval) {
			lines.push(
				'- askApproval: api.agent.runTool("askApproval", { title, description, questions: [{ id, label, type: "single" | "multi" | "text", options: [{ label, value }] | ["…"], required, placeholder }] })；返回 { ok, answers } 或 { ok:false, cancelled:true }。',
			);
		}
		lines.push('- Agent 调用必须处理未配置密钥、网络失败、超时与非 JSON 返回。');
	}
	lines.push('');

	lines.push('# 业务逻辑');
	lines.push(
		String(state.business || '').trim() ||
			'未填写：按数据源与交互能力实现最小可用版本，不要增加未要求的复杂功能。',
	);
	const examples = String(state.examples || '').trim();
	if (examples) {
		lines.push('');
		lines.push('# 输入 / 输出示例');
		lines.push(examples);
	}
	const extra = String(state.extra || '').trim();
	if (extra) {
		lines.push('');
		lines.push('# 额外要求');
		lines.push(extra);
	}

	if (reference) {
		lines.push('');
		lines.push('# 参考实现');
		if (reference.code) {
			lines.push('- 文件: ' + reference.path + (reference.truncated ? '（已截断）' : ''));
			lines.push('- 只参考结构、API 用法与清理方式，不要复制与本任务无关的业务逻辑。');
			lines.push('```js');
			lines.push(reference.code);
			lines.push('```');
		} else {
			lines.push('- 参考文件 ' + reference.path + ' 读取失败（' + (reference.error || '未知原因') + '），请忽略。');
		}
	}

	lines.push('');
	lines.push('# 质量要求');
	const quality = state.quality || [];
	if (quality.length === 0) lines.push('- 达到最小可用：能加载、能交互、不报错。');
	for (const key of quality) {
		const item = QUALITY.find(([value]) => value === key);
		if (!item) continue;
		lines.push('- ' + item[1] + '：' + (QUALITY_HINTS[key] || ''));
	}

	lines.push('');
	lines.push('# 硬性约束');
	for (const text of LOCKED) lines.push('- ' + text);
	lines.push('- 使用 ownerDocument / ownerWindow 处理跨窗口；不要假设全局 document/window。');
	lines.push('- 图标优先 api.render.icon(el, name)；图标名错误会静默失败，关键图标可用文本兜底。');
	lines.push('- 不要直接写 space.json；尺寸调整用 api.requestSize，用户手动尺寸优先。');
	lines.push('- 不要修改内核或其他插件的内部状态。');
	lines.push('');

	lines.push('# 可用 API');
	lines.push(
		'api.events / api.settings / api.effect / api.css / api.navigate / api.currentSpace / api.state / api.states / api.import / api.host / api.bus / api.render / api.open / api.agent / api.system / api.templates / api.daily / api.requestSize / api.register',
	);
	lines.push('');

	lines.push('# 输出要求');
	lines.push('- 只输出完整源码，不要解释，不要 Markdown 代码块，不要省略号，不要 TODO 占位。');
	lines.push('- 文件：' + path);
	lines.push(
		module
			? '- 导出: export function ' + fnName + '(container, api) { ... }；不要 default export。'
			: "- 导出: export default { id: '" + escapeSingle(id) + "', name: '" + escapeSingle(name) + "', icon: '" + escapeSingle(icon) + "', meta, mount(el, api) { ... } }。",
	);
	if (!module) {
		lines.push('- meta 必须包含 name / category；可选 previewType、description、version。');
		if (kind === 'background') lines.push('- 必须写 surfaces: { background: true }。');
	}
	lines.push('- 如果某个要求无法实现，选择最小可用实现并注释说明，不要臆造不存在的 API。');
	lines.push(
		'- 自检：导出形态正确 / 空数据与错误有兜底 / 监听与定时器已用 api.effect 清理 / 没有禁用 API / 样式只用 --sr-* 与 .sr-* / 宿主尺寸自适应。',
	);
	return lines.join('\n');
}

/* ---------------- 文案映射 ---------------- */

function scaleLabel(value) {
	if (value === 'medium') return '中（100–2000 条）';
	if (value === 'large') return '大（>2000 条）';
	return '小（<100 条）';
}

function scaleHint(value) {
	if (value === 'medium') return '先过滤/排序再渲染，必要时分页。';
	if (value === 'large') return '分批读取与渲染，搜索去抖，避免逐条重建 DOM。';
	return '可直接全量渲染。';
}
