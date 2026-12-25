// widget-api.d.ts — space-runtime 的 widget 契约（机器可读参考）
//
// 这是给 AI agent / 编辑器看的类型契约；不是编译产物。
// 权威说明见 KERNEL.md；编写指南见 WIDGET_GUIDE.md。
//
// widget 是 vault 内的纯 JS（ES module），不能有类型标注、不经过构建。
// 本文件只用于让 agent 准确知道 api 的形状与语义。

import type { App, WorkspaceLeaf } from 'obsidian';

/** 可从 api.effect 清理、或由内核托管的可释放对象。 */
export interface Disposable {
	dispose(): void;
}

export interface StateMeta {
	id: string;
	title: string;
	icon?: string;
	appliesTo?: string[];
}

export interface WidgetApi {
	/** 原生 Obsidian app 对象（逃生舱）。 */
	app: App;

	/** 取其他插件实例；未安装/未启用返回 null。例：api.getPlugin('dataview') */
	getPlugin(id: string): unknown | null;

	/** 事件监听，widget 卸载时自动注销。内置映射：vault(create/modify/delete/rename)、
	 *  workspace(file-open/active-leaf-change/layout-change)、metadataCache(changed/resolved/…)。 */
	events: {
		on(name: string, cb: (...args: unknown[]) => void): void;
	};

	/** 按「宿主 + widget」分区的持久化（同一 widget 在不同宿主/笔记实例互不干扰）。 */
	settings: {
		get<T>(key: string, defaultValue?: T): T;
		set(key: string, value: unknown): Promise<void>;
	};

	/** 注册清理函数，widget 卸载时倒序执行（定时器、DOM、观察者……）。 */
	effect(fn: () => void): void;

	/** 注入 scoped 样式（构造式样式表；旧 iOS 自动降级 <style>），卸载时移除。 */
	css(text: string): void;

	/** 切换空间（加载目标空间的 widget）。 */
	navigate(spaceId: string): void;

	/** 当前空间标识。 */
	currentSpace(): string;

	/** 当前状态（独立于空间）的只读快照。常见键：
	 *  indexPaths / pluginHints / hiddenPaths / visiblePaths / hiddenSpaces / cssVars / cssSnippets。 */
	readonly state: Readonly<Record<string, unknown>>;

	/** 状态（独立维度）。 */
	states: {
		list(): StateMeta[];
		apply(id: string): Promise<void>;
		current(): string | null;
		read(id: string): StateDefinition | null;
		save(id: string, def: StateDefinition): Promise<void>;
		remove(id: string): Promise<void>;
	};

	/** 运行时按需 import vault 内模块。路径相对 home/ 根，或绝对（/ 开头）。
	 *  说明：静态 `import x from 'lib/utils.js'` 由 loader 自动解析，无需调用本方法。 */
	import(path: string): Promise<unknown>;

	/** 宿主尺寸（只读）+ 尺寸变化回调。用 onResize 响应尺寸，别写魔数。 */
	host: {
		readonly type: 'main' | 'sidebar' | 'codeblock';
		readonly width: number;
		readonly height: number;
		/** 主区网格信息（单位/坐标/可视区）；非主区为 null。 */
		readonly grid: {
			cols: number; unitW: number; unitH: number;
			x: number; y: number; w: number; h: number;
			viewportW: number; viewportH: number;
		} | null;
		/** 注册尺寸变化回调（自动清理）。注册时会立即回调一次当前尺寸。 */
		onResize(cb: (size: { width: number; height: number }) => void): void;
		/** 布局变化（自己/他人移动、整理、缩放）时回调；自动清理。 */
		onLayout(cb: () => void): void;
	};

	/** 跨 widget 事件总线（同空间内；不持久化、不回放）。事件名建议加前缀如 `memo:changed`。 */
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
		quick(systemPrompt: string, text: string, options?: { json?: boolean; model?: string; temperature?: number }): Promise<unknown>;
		/** 完整请求循环：工具调用、5 个生命周期切面、上下文压缩。 */
		run(input: AgentRunInput): Promise<AgentRunResult>;
		/** 执行单个已注册工具（home 内置 + 自动发现 + 动态注册）。 */
		runTool(toolName: string, args?: Record<string, unknown>): Promise<unknown>;
		registerTool(tool: AgentToolDefinition): () => void;
		registerSkillGroup(group: AgentSkillGroup): () => void;
		/** 替换底层模型接口；返回恢复上一个 Provider 的函数。 */
		registerProvider(provider: AgentProvider): () => void;
		registerHook<K extends AgentHookName>(name: K, cb: AgentHookMap[K]): () => void;
		utils: AgentUtils;
		isConfigured(): boolean;
		tools(): Promise<string[]>;
	};

	/** 系统 UI / system 空间：空壳弹窗、权限、插件设置、后台服务面板。 */
	system: {
		showModal(options: {
			title: string;
			width?: number;
			height?: number;
			render(el: HTMLElement, api: { app: import('obsidian').App; close(): void; setTitle(title: string): void; effect(fn: () => void): void }): void | Promise<void>;
		}): { close(): void };
		requestPermission(options: { title: string; body: string; confirmText?: string; cancelText?: string; danger?: boolean }): Promise<boolean>;
		settings: {
			get(): {
				homePath: string;
				defaultSpace: string;
				openMainOnStart: boolean;
				gridGap: number;
				canvasPadding: number;
				toolbarDelay: number;
				autoCollectTemplates: boolean;
				templateDrawerPosition: 'left' | 'left-top' | 'left-bottom' | 'right' | 'right-top' | 'right-bottom';
				agentBaseUrl: string;
				agentModel: string;
			};
			patch(patch: Record<string, unknown>): Promise<void>;
		};
		services: {
			snapshot(): Array<{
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
				lastRunTime?: number;
				lastRunDuration?: number;
				restartCount: number;
				lastError?: string;
				lastErrorAt?: number;
				lastStatusAt?: number;
				lastStatus?: unknown;
				error?: string;
			}>;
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
		/** 注册一个左侧 Ribbon 按钮；返回元素与注销函数。 */
		registerRibbonButton(opts: { icon: string; title: string; callback: () => void }): {
			el: HTMLElement;
			dispose: () => void;
		};
		settingsComponents(): Promise<Array<{
			id: string;
			label: string;
			icon: string;
			order: number;
			launcher: boolean;
			description?: string;
			render(container: HTMLElement, api: WidgetApi): void | Promise<void>;
		}>>;
	};

	/** 模板仓库。 */
	templates: {
		list(): Promise<Array<{ id: string; file: string; name: string; category: string; previewType: string; description?: string; version?: string; author?: string }>>;
		uncollected(): Promise<Array<{ id: string; spaces: string[]; conflict: boolean }>>;
		usage(ids: string[]): Promise<Array<{ id: string; spaces: string[]; files: Array<{ path: string; line: number }> }>>;
		collect(spaceId: string, widgetId: string, options?: { asId?: string; overwrite?: boolean }): Promise<{ ok: boolean; reason?: string; path?: string }>;
		insert(templateId: string, spaceId: string): Promise<string | null>;
		addToCanvas(spaceId: string, widgetId: string, fromSpace: string): Promise<void>;
		addToSidebar(spaceId: string, widgetId: string, fromSpace: string, position: 'left' | 'left-top' | 'left-bottom' | 'right' | 'right-top' | 'right-bottom'): Promise<void>;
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

	/** 申请改变本 widget 在网格中的占位（仅主区；内核有权拒绝）。
	 *  - requestSize(w, h)
	 *  - requestSize({ w?, h?, x?, y?, fill?: true })  // fill=填满可视高度 */
	requestSize(width: number, height: number): Promise<boolean>;
	requestSize(req: { w?: number; h?: number; x?: number; y?: number; fill?: boolean }): Promise<boolean>;

	/** 声明式注册宿主级扩展；widget 卸载时自动注销。不要直接调 addCommand/addRibbonIcon/registerView。 */
	register: {
		/** 命令 ID 会加前缀 `space-runtime:widget:<widgetId>:`；重名报错。不提供默认快捷键。 */
		command(opts: { id: string; name: string; callback: () => void }): void;
		/** 左侧 ribbon 图标。 */
		ribbon(opts: { icon: string; title: string; callback: () => void }): void;
		/** 自定义视图类型；creator 由 widget 提供，内核负责注册/注销。 */
		viewType(opts: { type: string; name: string; creator: (leaf: WorkspaceLeaf) => unknown }): void;
	};
}

/** @ 菜单缩略图类型（纯 CSS 骨架）。 */
export type WidgetPreviewType = 'list' | 'table' | 'chart' | 'kanban' | 'heatmap' | 'clock' | 'form' | 'text';

/** 声明式呼出方式。 */
export interface WidgetSurfaces {
	command?: { name: string };
	ribbon?: { icon: string; title?: string };
	modal?: { title?: string; width?: number; height?: number };
	/** 独立系统窗口（Obsidian 1.13+ Pop-out）；数据与同 id 空间组件共享。 */
	floating?: { width?: number; height?: number };
	/** 后台无头服务：启动时挂载隐藏 DOM，不随空间切换卸载。 */
	background?: boolean;
}

/** 组件元信息：名称 / 分类 / 缩略图。 */
export interface WidgetMeta {
	name?: string;
	category?: string;
	previewType?: WidgetPreviewType;
	description?: string;
	version?: string;
	author?: string;
	/** 系统组件：不参与模板收录/使用统计。 */
	system?: boolean;
	/** 系统设置中心 / 「系统设置」悬浮列表的发现元数据。 */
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

/** widget 脚本默认导出。 */
/* ---------------- Agent 引擎（与内核 src/kernel/agent.ts 对齐） ---------------- */

export interface AgentToolCall {
	id: string;
	type?: string;
	function: { name: string; arguments: string };
}

export interface AgentMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string | null;
	tool_calls?: AgentToolCall[];
	tool_call_id?: string;
	name?: string;
	[key: string]: unknown;
}

export interface AgentToolSchema {
	type: 'function';
	function: { name: string; description?: string; parameters: Record<string, unknown> };
}

export interface AgentToolContext {
	step: number;
	call: AgentToolCall;
	messages: AgentMessage[];
	signal?: AbortSignal;
}

/** 自定义 Agent 工具模块（home/lib/agent-tools/*.js）。 */
export interface AgentToolDefinition {
	name: string;
	description?: string;
	parameters?: Record<string, unknown>;
	group?: string;
	run(app: import('obsidian').App, args: Record<string, unknown>, ctx: AgentToolContext): unknown;
}
export type AgentTool = AgentToolDefinition;

export interface AgentSkillGroup {
	name: string;
	description?: string;
	tools: Array<AgentToolDefinition | string>;
}

export interface AgentSkillGroupInfo {
	name: string;
	description?: string;
	tools: string[];
}

export interface AgentProviderRequest {
	model: string;
	temperature: number;
	messages: AgentMessage[];
	tools: AgentToolSchema[];
	json: boolean;
	stream: boolean;
	signal?: AbortSignal;
}

export interface AgentProviderResponse {
	content: string;
	/** 推理模型的思考文本（非流式响应）；不计入正文与会话历史。 */
	reasoning?: string;
	toolCalls?: AgentToolCall[];
	usage?: Record<string, unknown>;
	raw?: unknown;
}

export type AgentProviderChunk =
	| { type: 'text'; text: string }
	| { type: 'reasoning'; text: string }
	| { type: 'toolCall'; toolCall: AgentToolCall }
	| { type: 'done'; response?: AgentProviderResponse };

export interface AgentProvider {
	name: string;
	chat(request: AgentProviderRequest): Promise<AgentProviderResponse> | AsyncIterable<AgentProviderChunk>;
}

export interface AgentHookContext {
	step: number;
	model: string;
	stream: boolean;
	signal?: AbortSignal;
	groups: AgentSkillGroupInfo[];
	estimate?: number;
	budget?: number;
}

export interface AgentRequestSnapshot {
	messages: AgentMessage[];
	tools: AgentToolSchema[];
	model: string;
	temperature: number;
	json: boolean;
}

export interface AgentChunkEvent {
	text: string;
	done: boolean;
	/** 推理模型的思考片段；消费方应把它与正文分开显示，且不得写入会话。 */
	reasoning?: boolean;
}

export interface AgentToolEvent {
	id: string;
	name: string;
	args: Record<string, unknown>;
	call: AgentToolCall;
}

export interface AgentHookMap {
	onRequest(
		request: AgentRequestSnapshot,
		ctx: AgentHookContext,
	): void | { messages?: AgentMessage[]; tools?: AgentToolSchema[] } | Promise<void | { messages?: AgentMessage[]; tools?: AgentToolSchema[] }>;
	onChunk(chunk: AgentChunkEvent, ctx: AgentHookContext): void | Promise<void>;
	onToolCall(
		call: AgentToolEvent,
		ctx: AgentHookContext,
	): void | { block?: boolean; message?: string } | Promise<void | { block?: boolean; message?: string }>;
	onToolResult(call: AgentToolEvent, result: unknown, ctx: AgentHookContext): unknown;
	onCompactNeeded(
		messages: AgentMessage[],
		ctx: AgentHookContext,
	): void | AgentMessage[] | { messages: AgentMessage[] } | Promise<void | AgentMessage[] | { messages: AgentMessage[] }>;
}

export type AgentHookName = 'onRequest' | 'onChunk' | 'onToolCall' | 'onToolResult' | 'onCompactNeeded';

export interface AgentRunInput {
	messages?: AgentMessage[];
	system?: string;
	text?: string;
	tools?: string[];
	model?: string;
	temperature?: number;
	json?: boolean;
	stream?: boolean;
	maxSteps?: number;
	tokenBudget?: number;
	signal?: AbortSignal;
}

export interface AgentToolTrace {
	id: string;
	name: string;
	args: Record<string, unknown>;
	result: unknown;
	blocked?: boolean;
}

export interface AgentRunResult {
	content: string;
	messages: AgentMessage[];
	toolCalls: AgentToolTrace[];
	usage?: Record<string, unknown>;
	stopped: 'done' | 'max-steps';
}

export interface AgentUtils {
	estimateTokens(value: string | AgentMessage[] | null | undefined): number;
	trimText(text: string, maxLines: number, options?: { headRatio?: number; marker?: string }): string;
	toFilePointer(
		text: string,
		options?: { name?: string; previewLines?: number; dir?: string },
	): Promise<{ path: string; preview: string; chars: number }>;
}

export interface WidgetDefinition {
	/** 建议与文件名一致。 */
	id?: string;
	/** 显示名；缺省用空间 meta.names[id] 或 id。 */
	name?: string;
	/** @ 菜单用的元信息。 */
	meta?: WidgetMeta;
	/** 声明式呼出方式（命令/ribbon/模态框/悬浮窗）。 */
	surfaces?: WidgetSurfaces;
	/** false = 整页类：去卡片外框/圆角、body 去内边距（工具条仍为浮层，可管理）。默认 true。 */
	chrome?: boolean;
	/** 固定宽高比（w/h，网格单位）；整理时按此比例、侧栏按此比例撑满。 */
	aspect?: number;
	/** 侧栏切换按钮用的 Lucide 图标名（默认 square）。 */
	icon?: string;
	/** el 是干净的 DOM 容器；api 见上。 */
	mount(el: HTMLElement, api: WidgetApi): void | Promise<void>;
	/** 可选：卡片工具条齿轮按钮打开的设置面板。 */
	renderSettings?(container: HTMLElement, ctx: WidgetSettingsContext): void;
	/**
	 * 是否参与「看板自动刷新」（外部数据变化 / 返回空间视图时按 widget 重挂）。
	 * 默认 true；有内部瞬时状态（排序/搜索/滚动/输入）的 widget 设为 false 即不会被重挂。
	 */
	liveRefresh?: boolean;
	/** 可选；api 注册的副作用会自动清理，只有手动资源才需要写这里。 */
	unmount?(): void | Promise<void>;
}

/** renderSettings 的上下文：读写本 widget 配置（与 api.settings 同一分区）。 */
export interface WidgetSettingsContext {
	app: App;
	get<T = unknown>(key: string, defaultValue?: T): T;
	set(key: string, value: unknown): Promise<void>;
	/** 让本 widget 重新渲染（关闭设置面板时内核也会自动重渲染一次）。 */
	rerender(): void;
}

// ---------------------------------------------------------------
// 语义色（内核在 widget 挂载时注入到 widget 容器上，自动跟随主题）
//   --sr-surface       卡片/面板背景     ← var(--background-primary)
//   --sr-surface-hover 悬停背景          ← var(--background-modifier-hover)
//   --sr-divider       结构分隔线        ← var(--background-modifier-border)
//   --sr-text          主文本            ← var(--text-normal)
//   --sr-text-muted    次要文本          ← var(--text-muted)
//   --sr-accent        强调色            ← var(--sr-space-accent, var(--interactive-accent))
// widget 只用 --sr-*，不要直接依赖主题变量（主题可能把它们定义成意外颜色）。
// ---------------------------------------------------------------
