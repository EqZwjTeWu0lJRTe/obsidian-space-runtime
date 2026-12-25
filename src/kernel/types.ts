import type { App, WorkspaceLeaf } from 'obsidian';
import type {
	AgentHookMap,
	AgentHookName,
	AgentProvider,
	AgentRunInput,
	AgentRunResult,
	AgentSkillGroup,
	AgentToolDefinition,
	AgentUtils,
} from './agent';
import type { SpaceLoader } from './loader';
import type { SpaceNavigator } from './navigate';
import type { EffectScope } from './scope';
import type { SidebarPosition } from './sidebar-positions';

export type { SidebarPosition } from './sidebar-positions';

export type HostKind = 'main' | 'sidebar' | 'codeblock' | 'modal' | 'popout' | 'background';

/** 跨窗口宿主上下文：文档 / 窗口 / 模块缓存键。 */
export interface HostRealm {
	doc: Document;
	win: Window;
	key: string;
}

export interface Disposable {
	dispose(): void;
}

/** 主区网格信息（px）。 */
export interface GridInfo {
	cols: number;
	unitW: number;
	unitH: number;
	x: number;
	y: number;
	w: number;
	h: number;
	viewportW: number;
	viewportH: number;
}

/** requestSize 规格：可给 w/h，或坐标，或 fill（填满可视高度）。 */
export interface SizeRequest {
	w?: number;
	h?: number;
	x?: number;
	y?: number;
	fill?: boolean;
}

/** 内核→widget 的宿主桥（尺寸/布局）。 */
export interface HostBridge {
	grid(): GridInfo | null;
	onLayout(cb: () => void): () => void;
}

export interface SystemSettingsSnapshot {
	homePath: string;
	defaultSpace: string;
	openMainOnStart: boolean;
	gridGap: number;
	canvasPadding: number;
	toolbarDelay: number;
	autoCollectTemplates: boolean;
	templateDrawerPosition: SidebarPosition;
	agentBaseUrl: string;
	agentModel: string;
}

export interface SystemModalRenderApi {
	app: App;
	close(): void;
	setTitle(title: string): void;
	/** 注册弹窗关闭时的清理函数。 */
	effect(fn: () => void): void;
}

export interface SystemSettingComponent {
	id: string;
	label: string;
	icon: string;
	order: number;
	launcher: boolean;
	description?: string;
	render(container: HTMLElement, api: WidgetApi): void | Promise<void>;
}

export interface SystemModalOptions {
	title: string;
	width?: number;
	height?: number;
	render(el: HTMLElement, api: SystemModalRenderApi): void | Promise<void>;
}

export interface PermissionRequest {
	title: string;
	body: string;
	confirmText?: string;
	cancelText?: string;
	/** false 时确认按钮用主色；默认危险色。 */
	danger?: boolean;
}

export interface WidgetApi {
	app: App;
	getPlugin(id: string): unknown;
	events: {
		on(name: string, cb: (...args: unknown[]) => void): void;
	};
	settings: {
		get<T>(key: string, defaultValue?: T): T;
		set(key: string, value: unknown): Promise<void>;
	};
	effect(fn: () => void): void;
	css(text: string): void;
	navigate(spaceId: string): void;
	currentSpace(): string;
	readonly state: Readonly<Record<string, unknown>>;
	states: {
		list(): StateMeta[];
		apply(id: string): Promise<void>;
		current(): string | null;
		read(id: string): StateDefinition | null;
		save(id: string, def: StateDefinition): Promise<void>;
		remove(id: string): Promise<void>;
	};
	/** 动态 import vault 内模块（相对 home/ 根或绝对路径）。 */
	import(path: string): Promise<unknown>;
	/** 宿主尺寸（只读）+ 尺寸变化回调。 */
	host: {
		readonly type: HostKind;
		readonly width: number;
		readonly height: number;
		/** 主区网格信息（单位/坐标/可视区）；非主区为 null。 */
		readonly grid: GridInfo | null;
		onResize(cb: (size: { width: number; height: number }) => void): void;
		/** 布局变化（自己/他人移动、整理、缩放）时回调；自动清理。 */
		onLayout(cb: () => void): void;
	};
	/** 跨 widget 事件总线（同空间内）。 */
	bus: {
		emit(event: string, payload?: unknown): void;
		on(event: string, cb: (payload: unknown) => void): void;
	};
	/** 渲染工具：markdown / 图标 / 净化 HTML（免去 require('obsidian')）。 */
	render: {
		/** 渲染 markdown；内部链接已自动接管点击（mod 点击新标签）。 */
		markdown(el: HTMLElement, text: string, sourcePath?: string): Promise<void>;
		icon(el: HTMLElement, name: string): void;
		sanitize(html: string): string;
	};
	/** 打开库内文件/文件夹（支持 mod 点击新标签、定位行）。 */
	open(path: string, options?: { line?: number; event?: MouseEvent | KeyboardEvent; newLeaf?: boolean }): Promise<void>;
	/** 本地 Agent 引擎（OpenAI 兼容循环 + 切面 + 注册表）。 */
	agent: {
		/** 单次推理；json=true 时解析并返回 JSON。 */
		quick(systemPrompt: string, text: string, options?: { json?: boolean; model?: string; temperature?: number }): Promise<unknown>;
		/** 完整请求循环：工具调用、切面、上下文压缩。 */
		run(input: AgentRunInput): Promise<AgentRunResult>;
		/** 直接执行单个已注册工具。 */
		runTool(toolName: string, args?: Record<string, unknown>): Promise<unknown>;
		/** 动态注册工具；返回注销函数（随 widget 卸载自动清理）。 */
		registerTool(tool: AgentToolDefinition): () => void;
		/** 注册技能组；组内工具可以是定义或已注册的名称。 */
		registerSkillGroup(group: AgentSkillGroup): () => void;
		/** 替换底层模型接口；返回恢复上一个 Provider 的函数。 */
		registerProvider(provider: AgentProvider): () => void;
		/** 绑定生命周期切面；返回注销函数。 */
		registerHook<K extends AgentHookName>(name: K, cb: AgentHookMap[K]): () => void;
		utils: AgentUtils;
		/** 是否已配置 API Key。 */
		isConfigured(): boolean;
		/** 可用工具名（home 内置 + 自动发现 + 动态注册），异步。 */
		tools(): Promise<string[]>;
	};
	/** 系统 UI / 系统空间：空壳弹窗、权限、高级设置、后台服务面板。 */
	system: {
		showModal(options: SystemModalOptions): { close(): void };
		requestPermission(options: PermissionRequest): Promise<boolean>;
		settings: {
			get(): SystemSettingsSnapshot;
			patch(patch: Partial<SystemSettingsSnapshot>): Promise<void>;
		};
		services: {
			snapshot(): BackgroundServiceInfo[];
			subscribe(cb: () => void): () => void;
			start(id: string): Promise<void>;
			stop(id: string): Promise<void>;
			restart(key: string): Promise<void>;
			setAutostart(id: string, value: boolean): Promise<void>;
			scan(): Promise<void>;
		};
		listAgentTools(): Promise<string[]>;
		isAgentConfigured(): boolean;
		openPanel(id: string): Promise<void>;
		openSystemSpace(): Promise<void>;
		/** 注册一个左侧 Ribbon 按钮；返回元素与注销函数（配合 api.effect 清理）。 */
		registerRibbonButton(opts: { icon: string; title: string; callback: () => void }): {
			el: HTMLElement;
			dispose: () => void;
		};
		settingsComponents(): Promise<SystemSettingComponent[]>;
	};
	/** 模板仓库：列表 / 收录 / 插入 / 绑定侧栏。 */
	templates: {
		list(): Promise<TemplateInfo[]>;
		uncollected(): Promise<UncollectedWidgetInfo[]>;
		usage(ids: string[]): Promise<TemplateUsageInfo[]>;
		collect(
			spaceId: string,
			widgetId: string,
			options?: { asId?: string; overwrite?: boolean },
		): Promise<TemplateCollectResult>;
		insert(templateId: string, spaceId: string): Promise<string | null>;
		addToCanvas(spaceId: string, widgetId: string, fromSpace: string): Promise<void>;
		addToSidebar(
			spaceId: string,
			widgetId: string,
			fromSpace: string,
			position: SidebarPosition,
		): Promise<void>;
		preview(templateId: string): Promise<void>;
		openSource(file: string): Promise<void>;
		remove(file: string): Promise<void>;
		setCategory(file: string, category: string): Promise<boolean>;
	};
	/** 日记助手：跟随核心 Daily Notes 的目录/日期格式/模板。 */
	daily: {
		/** 返回日记路径，找不到返回 null。 */
		find(date: string | Date): string | null;
		/** 返回日记路径；不存在则按模板创建。 */
		getOrCreate(date: string | Date): Promise<string>;
	};
	/** 申请改变本 widget 在网格中的占位（仅主区；内核有权拒绝）。 */
	requestSize(width: number, height: number): Promise<boolean>;
	requestSize(req: SizeRequest): Promise<boolean>;
	/** 声明式注册，widget 卸载时自动注销。 */
	register: {
		command(opts: { id: string; name: string; callback: () => void }): void;
		ribbon(opts: { icon: string; title: string; callback: () => void }): void;
		viewType(opts: { type: string; name: string; creator: (leaf: WorkspaceLeaf) => unknown }): void;
	};
}

/** 组件在「@ 菜单」里的缩略图类型（纯 CSS 骨架）。 */
export type WidgetPreviewType = 'list' | 'table' | 'chart' | 'kanban' | 'heatmap' | 'clock' | 'form' | 'text';

/** 组件元的展示信息（分类 / 名称 / 缩略图）。 */
/** 呼出方式：模态框 / 标签页 / 独立窗口。 */
export type LauncherMode = 'modal' | 'tab' | 'popout';

/** 单个组件的「快捷呼出」配置（key = `${space}/${id}`）。 */
export interface LauncherConfig {
	mode: LauncherMode;
	/** 规范化组合键，如 `Mod+Alt+M`；空 = 未绑定。 */
	hotkey: string;
}

/** 声明式「呼出方式」：命令 / Ribbon / 模态框 / 悬浮窗（P2）。 */
export interface WidgetSurfaces {
	command?: { name: string };
	ribbon?: { icon: string; title?: string };
	modal?: { title?: string; width?: number; height?: number };
	floating?: { width?: number; height?: number };
	/** 后台无头服务：插件启动时挂载隐藏 DOM，不参与空间切换卸载。 */
	background?: boolean;
}

export interface WidgetMeta {
	name?: string;
	category?: string;
	previewType?: WidgetPreviewType;
	description?: string;
	version?: string;
	author?: string;
	/** 系统组件：不参与模板收录/使用统计。 */
	system?: boolean;
	/** 系统设置中心/快速呼出的元数据；由 renderXXX 组件发现。 */
	settings?: {
		order?: number;
		label?: string;
		icon?: string;
		description?: string;
		component: string;
		export?: string;
		launcher?: boolean;
	};
}

export interface WidgetDefinition {
	id?: string;
	/** 显示名称（缺省用空间 meta.names[id] 或 id）。 */
	name?: string;
	/** @ 菜单用的元信息：分类 / 名称 / 缩略图类型。 */
	meta?: WidgetMeta;
	/** 声明式呼出方式（命令/ribbon/模态框/悬浮窗）。 */
	surfaces?: WidgetSurfaces;
	chrome?: boolean;
	/** 固定宽高比（w/h，网格单位）。声明后：整理时按此比例、侧栏按此比例撑满。 */
	aspect?: number;
	/** 侧栏切换按钮用的 Lucide 图标名（可选，默认 square）。 */
	icon?: string;
	mount(el: HTMLElement, api: WidgetApi): void | Promise<void>;
	/** 可选：卡片刻度面板（齿轮）。配置读写走 ctx.get/set，等价于 api.settings。 */
	renderSettings?(container: HTMLElement, ctx: WidgetSettingsContext): void;
	/**
	 * 是否参与「看板自动刷新」（外部数据变化 / 返回空间视图时按 widget 重挂）。
	 * 默认 true；有内部瞬时状态（排序/搜索/滚动/输入）的 widget 设为 false 即可不被重挂。
	 */
	liveRefresh?: boolean;
	unmount?(): void | Promise<void>;
}

/** renderSettings 的上下文：读写本 widget 的配置（与 api.settings 同一分区）。 */
export interface WidgetSettingsContext {
	app: App;
	get<T = unknown>(key: string, defaultValue?: T): T;
	set(key: string, value: unknown): Promise<void>;
	/** 保存后让本 widget 重新渲染。 */
	rerender(): void;
}

/** 模板收录结果（由 home/lib/template-service.js 返回）。 */
export interface TemplateCollectResult {
	ok: boolean;
	reason?: 'missing-source' | 'exists' | 'rename-failed' | 'error' | 'service-missing' | 'system';
	path?: string;
}

export interface TemplateInfo {
	id: string;
	file: string;
	name: string;
	category: string;
	previewType: WidgetPreviewType;
	description?: string;
	version?: string;
	author?: string;
}

export interface TemplateUsageInfo {
	id: string;
	spaces: string[];
	files: Array<{ path: string; line: number }>;
}

export interface UncollectedWidgetInfo {
	id: string;
	spaces: string[];
	conflict: boolean;
}

/** 供其他插件使用的宿主 API（通过 plugin.api 或 `space-runtime:ready` 事件获取）。 */
export interface SpaceRuntimeHostApi {
	version: number;
	/** 运行期注册 widget（同 id 覆盖）；返回注销函数。 */
	registerWidget(def: WidgetDefinition, provider?: string): () => void;
	/** 已注册（运行期）的 widget id 列表。 */
	listWidgetIds(): string[];
	/** 注册左侧 Ribbon 按钮；返回注销函数。 */
	registerRibbonButton(opts: { icon: string; title: string; callback: () => void }): () => void;
	/** 让所有空间视图重绘（可选指定 widget id）。 */
	refresh(id?: string): void;
}

export interface MountedWidget {
	def: WidgetDefinition;
	el: HTMLElement;
	file: string;
	/** 该 widget 的独立作用域（api 的 effect / 事件 / 定时器随它清理）。 */
	id: string;
	scope: EffectScope;
}

export interface SpaceMeta {
	title?: string;
	icon?: string;
	parent?: string | null;
	children?: string[];
	layout?: SpaceLayout;
	/** 画布布局引擎：缺省 = grid（自由网格）。 */
	layoutMode?: LayoutMode;
	/** flow 引擎的排序与跨度（仅 layoutMode === 'flow' 时使用）。 */
	flowLayout?: FlowLayout;
	locked?: boolean;
	hidden?: string[];
	names?: Record<string, string>;
	recommendedState?: string;
	sidebar?: { widgets?: string[]; active?: number; widget?: string | null };
}

export type LayoutMode = 'grid' | 'flow';

export interface LayoutRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface SpaceLayout {
	[widgetId: string]: LayoutRect;
}

/** 流式布局中的单项配置。 */
export interface FlowItem {
	/** 占几列；主区 1..12，默认 6（半宽）。 */
	colSpan?: number;
	/** 最小高度占几行（可选）。 */
	rowSpan?: number;
	/** auto = 内容撑开（默认）；fixed = 采用 rowSpan 高度。 */
	height?: 'auto' | 'fixed';
	/** 手动拉高后的固定像素高度；优先于 rowSpan，留空 = 跟随内容。 */
	heightPx?: number;
}

/** 流式布局：顺序即位置，跨度决定占宽。 */
export interface FlowLayout {
	order: string[];
	meta: Record<string, FlowItem>;
}

export interface CanvasAgent {
	readonly kind: HostKind;
	getCanvasEl(): HTMLElement | null;
	getSpaceId(): string;
	requestSize(widgetId: string, req: SizeRequest): Promise<boolean>;
}

export interface SpaceState {
	cssSnippets?: string[];
	cssVars?: Record<string, string>;
	indexPaths?: string[];
	visiblePaths?: string[];
	hiddenPaths?: string[];
	pluginHints?: Record<string, unknown>;
	[key: string]: unknown;
}

// ---- 状态（独立维度）----

export interface StateDefinition {
	id?: string;
	title?: string;
	icon?: string;
	appliesTo?: string[];
	plugins?: { disable?: string[]; enable?: string[] };
	appearance?: {
		cssVars?: Record<string, string>;
		cssSnippets?: { enable?: string[]; disable?: string[] } | string[];
		theme?: string | null;
	};
	visibility?: { hiddenPaths?: string[]; visiblePaths?: string[]; hiddenSpaces?: string[] };
	layout?: { hideSidebar?: boolean; hideStatusBar?: boolean };
	workspace?: string | null;
	// 兼容旧扁平格式
	cssVars?: Record<string, string>;
	cssSnippets?: string[];
	indexPaths?: string[];
	visiblePaths?: string[];
	hiddenPaths?: string[];
	pluginHints?: Record<string, unknown>;
}

export interface StateSnapshot {
	cssVars: Record<string, string>;
	snippetsEnable: string[];
	snippetsDisable: string[];
	hiddenPaths: string[];
	visiblePaths: string[];
	hiddenSpaces: string[];
	indexPaths: string[];
	pluginHints: Record<string, unknown>;
	hideSidebar: boolean;
	hideStatusBar: boolean;
	theme: string | null;
	workspace: string | null;
	pluginsDisable: string[];
	pluginsEnable: string[];
}

export interface StateMeta {
	id: string;
	title: string;
	icon?: string;
	appliesTo?: string[];
}

export interface MountContext {
	kind: HostKind;
	spaceId: string;
	sourcePath?: string;
	onlyWidgetId?: string;
	/** 侧栏宿主：当前要渲染的（已匹配条件的）widget。 */
	sidebar?: { space: string; id: string; file: string };
	/** 跨窗口（Pop-out）时的文档/窗口；用于模块与样式注入。 */
	realm?: HostRealm;
}

/** 侧栏 widget 的显隐条件（多条为 OR）。 */
export interface SidebarCondition {
	type: 'space' | 'file' | 'folder' | 'webview' | 'always';
	value?: string;
}

export interface SidebarBinding {
	id: string;
	space: string;
	conditions: SidebarCondition[];
	/** 停靠位置（左上/左下/右上/右下）。缺省视为 right-top。 */
	position?: SidebarPosition;
}

export interface SidebarEntry {
	id: string;
	space: string;
	file: string;
	name: string;
	icon: string;
	position: SidebarPosition;
}

export interface SpaceRuntimeSettings {
	/** 配置结构版本，用于未来迁移。 */
	version: number;
	homePath: string;
	defaultSpace: string;
	openMainOnStart: boolean;
	lastSpace: string;
	activeState: string;
	gridGap: number;
	canvasPadding: number;
	toolbarDelay: number;
	/** 新建空间 widget 时自动收录到 home/widget-templates（同名模板存在则不覆盖）。 */
	autoCollectTemplates: boolean;
	/** 快捷呼出配置：${space}/${id} → { mode, hotkey }。 */
	launchers: Record<string, LauncherConfig>;
	/** 模板仓库的停靠位置（左/左上/左下/右/右上/右下）。 */
	templateDrawerPosition: SidebarPosition;
	/** 轻量本地 Agent（OpenAI 兼容）。 */
	agentBaseUrl: string;
	agentApiKey: string;
	agentModel: string;
}

export interface BackgroundServiceInfo {
	key: string;
	spaceId: string;
	id: string;
	name: string;
	source: 'file' | 'plugin';
	provider?: string;
	sourcePath?: string;
	running: boolean;
	state?: 'running' | 'stopped' | 'error';
	autostart: boolean;
	startTime?: number;
	mountedAt?: number;
	lastRunTime?: number;
	lastRunDuration?: number;
	restartCount: number;
	lastError?: string;
	lastErrorAt?: number;
	lastStatusAt?: number;
	lastStatus?: unknown;
	error?: string;
}

/** 后台服务注册表对外只读视图（供管理面板）。 */
export interface BackgroundServicesHost {
	snapshot(): BackgroundServiceInfo[];
	subscribe(cb: () => void): () => void;
	start(id: string): Promise<void>;
	stop(id: string): Promise<void>;
	restart(key: string): Promise<void>;
	setAutostart(id: string, value: boolean): Promise<void>;
	scan(): Promise<void>;
}

export interface KernelPlugin {
	app: App;
	settings: SpaceRuntimeSettings;
	loader: SpaceLoader;
	navigator: SpaceNavigator;
	getStateSnapshot(): Readonly<Record<string, unknown>>;
	listStates(): StateMeta[];
	readState(id: string): StateDefinition | null;
	saveState(id: string, def: StateDefinition): Promise<void>;
	deleteState(id: string): Promise<void>;
	applyState(id: string): Promise<void>;
	currentState(): string | null;
	createState(name: string): Promise<void>;
	clearState(): Promise<void>;
	isSpaceHiddenByState(spaceId: string): boolean;
	selfPluginId(): string;
	openStatesView(): Promise<void>;
	openBackgroundServicesView(): Promise<void>;
	openSpacing(): void;
	background: BackgroundServicesHost;
	listAgentTools(): Promise<string[]>;
	listSettingsComponents(): Promise<SystemSettingComponent[]>;
	/** 打开 system 空间（高级设置面板）。 */
	openSystemSpace(): Promise<void>;
	/** 以弹窗打开 home/system/widgets/<id>.js。 */
	openSystemPanel(id: string): Promise<void>;
	systemSettings(): SystemSettingsSnapshot;
	patchSystemSettings(patch: Partial<SystemSettingsSnapshot>): Promise<void>;
	applyMetrics(): Promise<void>;
	getSidebarEntries(): Promise<SidebarEntry[]>;
	getSidebarBindings(): SidebarBinding[];
	setSidebarBindings(list: SidebarBinding[]): Promise<void>;
	addSidebarBinding(space: string, id: string): Promise<void>;
	removeSidebarBinding(space: string, id: string): Promise<void>;
	openBindingEditor(space: string, id: string): void;
	openBindingsManager(): void;
	importWidgetModule(spec: string): Promise<unknown>;
	analyzeWidgets(): Promise<Array<{ file: string; issues: string[] }>>;
	busEmit(spaceId: string, event: string, payload?: unknown): void;
	busOn(spaceId: string, event: string, cb: (payload: unknown) => void): () => void;
	requestSize(
		kind: HostKind,
		spaceId: string,
		widgetId: string,
		req: SizeRequest,
	): Promise<boolean>;
	moveWidgetToSpace(spaceId: string, widgetId: string, targetSpaceId: string): Promise<void>;
	registerWidgetCommand(
		widgetId: string,
		opts: { id: string; name: string; callback: () => void },
	): Disposable;
	registerWidgetRibbon(
		widgetId: string,
		opts: { icon: string; title: string; callback: () => void },
	): Disposable;
	registerWidgetViewType(
		widgetId: string,
		opts: { type: string; name: string; creator: (leaf: WorkspaceLeaf) => unknown },
	): Disposable;
	/** 运行期注册一个 widget（供其他插件调用，不落盘）；返回注销函数。 */
	registerWidget(def: WidgetDefinition, provider?: string): () => void;
	getWidgetSetting(partition: string, key: string, defaultValue?: unknown): unknown;
	setWidgetSetting(partition: string, key: string, value: unknown): Promise<void>;
	registerCanvas(agent: CanvasAgent): void;
	unregisterCanvas(kind: HostKind): void;
	hitTestCanvas(x: number, y: number): CanvasAgent | null;
	commitLayout(spaceId: string, kind: HostKind, layout: SpaceLayout): Promise<void>;
	commitFlow(spaceId: string, flow: FlowLayout): Promise<void>;
	arrangeLayout(spaceId: string): Promise<void>;
	setLayoutMode(spaceId: string, mode: LayoutMode): Promise<void>;
	resetLayout(spaceId: string): Promise<void>;
	openLayoutExport(spaceId: string): void;
	openLayoutImport(spaceId: string): void;
	toggleLock(spaceId: string): Promise<void>;
	reportCanvasState(spaceId: string, locked: boolean, mode?: LayoutMode): void;
	getCanvasState(spaceId: string): { locked: boolean; mode?: LayoutMode } | null;
	reportSpaceTitle(spaceId: string, title: string): void;
	getSpaceTitle(spaceId: string): string | null;
	renameWidget(spaceId: string, widgetId: string, name: string): Promise<void>;
	renameSpace(spaceId: string, title: string): Promise<void>;
	listAddableWidgets(spaceId: string, target: 'main' | 'sidebar'): Promise<Array<{ id: string; space: string }>>;
	/** <home>/widget-templates 下的通用组件模板。 */
	listTemplates(): Promise<Array<{ id: string; file: string; def: WidgetDefinition }>>;
	listTemplateInfo(): Promise<TemplateInfo[]>;
	listUncollectedWidgets(): Promise<UncollectedWidgetInfo[]>;
	scanTemplateUsage(ids: string[]): Promise<TemplateUsageInfo[]>;
	previewTemplate(templateId: string): Promise<void>;
	deleteTemplate(file: string): Promise<void>;
	setTemplateCategory(file: string, category: string): Promise<boolean>;
	/** 把模板复制进指定空间的 widgets/（已存在则不覆盖），返回 widget id。 */
	insertTemplate(templateId: string, spaceId: string): Promise<string | null>;
	/** 把空间里的 widget 收录为模板（文件操作由 home/lib/template-service.js 执行）。 */
	collectTemplate(
		spaceId: string,
		widgetId: string,
		options?: { asId?: string; overwrite?: boolean },
	): Promise<TemplateCollectResult>;
	listSpaceEntries(): Promise<Array<{ id: string; title: string }>>;
	createSpace(parentId: string, title: string): Promise<string>;
	addWidgetToCanvas(spaceId: string, widgetId: string, fromSpace: string): Promise<void>;
	addWidgetToSidebar(spaceId: string, widgetId: string, fromSpace: string, position?: SidebarPosition): Promise<void>;
	createWidget(spaceId: string, widgetId: string, target: 'main' | 'sidebar'): Promise<void>;
	isSidebarOpen(): boolean;
	ensureSidebarOpen(): Promise<void>;
	openMainView(): Promise<void>;
	/** 快捷呼出配置。 */
	getLaunchers(): Record<string, LauncherConfig>;
	/** 保存/移除（null）某个组件的快捷呼出配置。 */
	setLauncher(spaceId: string, widgetId: string, config: LauncherConfig | null): Promise<void>;
	/** 打开「呼出设置」弹窗。 */
	openLauncherEditor(spaceId: string, widgetId: string): void;
	/** 把已打开的模板仓库移动到设置中的侧栏。 */
	moveTemplateDrawerToPreferredSide(): Promise<void>;
	/** 重新扫描并挂载后台服务（测试/手动用）。 */
	rescanBackgroundServices(): Promise<void>;
	/** 在标签页中打开某个 widget。 */
	openWidgetTab(spaceId: string, widgetId: string): Promise<void>;
	/** 左侧「快捷呼出」单按钮，返回元素以便挂悬停列表。 */
	registerLauncherButton(opts: { icon: string; title: string; callback: () => void }): {
		el: HTMLElement;
		dispose: () => void;
	};
	/** 以模态框打开某个 widget。 */
	openWidgetModal(spaceId: string, widgetId: string): Promise<void>;
	/** 以独立系统窗口（Pop-out）打开某个 widget。 */
	openWidgetPopout(spaceId: string, widgetId: string): Promise<void>;
	moveWidgetToCanvas(
		spaceId: string,
		from: HostKind,
		to: HostKind,
		widgetId: string,
		rect?: LayoutRect,
	): Promise<void>;
	removeWidget(spaceId: string, host: HostKind, widgetId: string): Promise<void>;
	requestRender(): void;
	saveSettings(): Promise<void>;
}
