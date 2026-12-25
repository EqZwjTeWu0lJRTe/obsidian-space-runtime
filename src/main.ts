import { MarkdownView, Notice, normalizePath, Plugin, WorkspaceLeaf, WorkspaceSplit } from 'obsidian';
import { VIEW_TYPE_SPACE_MAIN, SpaceRuntimeMainView } from './kernel/view';
import { SpaceRuntimeSidebarView } from './kernel/sidebar';
import { WidgetRenderChild, parseWidgetConfig } from './kernel/codeblock';
import { WidgetEditorSuggest } from './kernel/suggest';
import { SpaceLoader, sidebarWidgets } from './kernel/loader';
import { BindingEditorModal } from './kernel/binding-editor';
import { BindingsManagerModal } from './kernel/bindings-manager';
import { SpaceNavigator } from './kernel/navigate';
import {
	DEFAULT_SETTINGS,
	SpaceRuntimeSettingTab,
	normalizeSettings,
} from './kernel/settings';
import { StatesManager } from './kernel/states';
import { getAgentRuntime, prepareAgentRuntime } from './kernel/agent';
import { SurfaceRegistry } from './kernel/surfaces';
import { VIEW_TYPE_WIDGET_POPOUT, VIEW_TYPE_WIDGET_TAB, WidgetPopoutView } from './kernel/popout';
import { LauncherRegistry } from './kernel/launcher';
import { BackgroundServiceRegistry } from './kernel/background';
import { WidgetLauncherModal } from './kernel/launcher-modal';
import { WidgetModal } from './kernel/widget-modal';
import { WidgetSurfacePicker } from './kernel/surface-picker';
import { WidgetDoctorModal } from './kernel/widget-doctor';
import { createStyleSheet, type StyleSheetHandle } from './kernel/sheet';
import { ensureScaffold, ensureSystemSpace } from './kernel/scaffold';
import { scanTemplateUsage } from './kernel/template-usage';
import { normalizeWidgetMeta } from './kernel/widget-meta';
import { isSystemWidgetId } from './kernel/system-ids';
import { resolveTargetSpace } from './kernel/target-space';
import { autoPack, defaultSize, nextSlot, resolveCollisions, setLayoutMetrics } from './kernel/layout';
import { flowFromGrid, normalizeFlow } from './kernel/flow';
import { sanitizeWidgetId } from './kernel/new-widget';
import { matchesSidebarBinding } from './kernel/sidebar-match';
import { LayoutIoModal, buildLayoutExport } from './kernel/layout-io';
import {
	clearRegistry,
	listRegisteredWidgets,
	registerWidget as registerWidgetDef,
} from './kernel/widget-registry';
import {
	DEFAULT_SIDEBAR_POSITION,
	LEGACY_SIDEBAR_VIEW_TYPE,
	SIDEBAR_POSITIONS,
	normalizeSidebarPosition,
	sidebarPositionFromViewType,
	sidebarViewType,
} from './kernel/sidebar-positions';
import type {
	CanvasAgent,
	HostKind,
	KernelPlugin,
	FlowLayout,
	LayoutMode,
	LayoutRect,
	SpaceLayout,
	SpaceMeta,
	SpaceRuntimeSettings,
	StateDefinition,
	StateMeta,
	SizeRequest,
	Disposable,
	SidebarBinding,
	SidebarEntry,
	SidebarPosition,
	LauncherConfig,
	SpaceRuntimeHostApi,
	TemplateCollectResult,
	TemplateInfo,
	TemplateUsageInfo,
	UncollectedWidgetInfo,
	SystemSettingComponent,
	WidgetDefinition,
} from './kernel/types';

interface CommandsLike {
	commands?: Record<string, unknown>;
	removeCommand?(id: string): void;
}

interface ViewRegistryLike {
	unregisterView?(type: string): void;
}

const RELOAD_DEBOUNCE_MS = 250;
/** 外部数据变化后，看板整体重绘的去抖时间（期间若有输入聚焦则顺延）。 */
const DASHBOARD_REFRESH_DEBOUNCE_MS = 800;

export default class SpaceRuntimePlugin extends Plugin implements KernelPlugin {
	settings: SpaceRuntimeSettings = { ...DEFAULT_SETTINGS };
	loader!: SpaceLoader;
	navigator!: SpaceNavigator;
	suggest!: WidgetEditorSuggest;
	states!: StatesManager;

	private widgetSettings: Record<string, Record<string, unknown>> = {};
	private sidebarBindings: SidebarBinding[] = [];
	private lastSidebarKey: string | null = null;
	private sidebarRefreshTimer = 0;
	/** 记录上一个获得焦点的叶子：回到同一个空间视图时也需要刷新数据。 */
	private lastActiveLeaf: WorkspaceLeaf | null = null;
	private lastFocusRefreshAt = 0;
	private reloadTimers = new Map<string, number>();
	private dashboardRefreshTimer = 0;
	private recentWrites = new Map<string, number>();
	private saveTimer: number | null = null;
	private canvases = new Map<HostKind, CanvasAgent>();
	private canvasStates = new Map<string, { locked: boolean; mode?: LayoutMode }>();
	private spaceTitles = new Map<string, string>();
	private busChannels = new Map<string, Set<(payload: unknown) => void>>();
	/** 声明式 surfaces（command/ribbon/modal/floating）注册表。 */
	readonly surfaces = new SurfaceRegistry(this);
	/** 快捷呼出：全局快捷键 + 左侧面板按钮。 */
	readonly launchers = new LauncherRegistry(this);
	/** 后台无头服务（surfaces.background）。 */
	readonly background: BackgroundServiceRegistry = new BackgroundServiceRegistry(this);
	/** 对外宿主 API：其他插件注册 widget 用（也可通过 `space-runtime:ready` 事件获取）。 */
	readonly api: SpaceRuntimeHostApi = {
		version: 1,
		registerWidget: (def, provider) => this.registerWidget(def, provider),
		listWidgetIds: () => listRegisteredWidgets().map((entry) => entry.id),
		registerRibbonButton: (opts) => {
			const el = this.addRibbonIcon(opts.icon, opts.title, opts.callback);
			return () => el.remove();
		},
		refresh: () => {
			this.requestRender();
			void this.refreshSidebarIfChanged(true);
		},
	};
	private globalSheet: StyleSheetHandle | null = null;
	private metaChain: Promise<unknown> = Promise.resolve();

	async onload(): Promise<void> {
		await this.loadSettings();
		setLayoutMetrics({ gap: this.settings.gridGap, padding: this.settings.canvasPadding });
		this.applyToolbarDelay();
		this.loader = new SpaceLoader(this);
		this.navigator = new SpaceNavigator(this, this.settings.lastSpace || this.settings.defaultSpace);
		this.states = new StatesManager({
			app: this.app,
			selfId: this.manifest.id,
			homeDir: () => this.loader.homeDir(),
			readJson: <T>(path: string) => this.loader.readJson<T>(path),
			persistActive: async (id: string) => {
				this.settings.activeState = id;
				await this.saveSettings();
			},
			onChange: () => this.requestRender(),
		});

		this.registerView(VIEW_TYPE_SPACE_MAIN, (leaf) => new SpaceRuntimeMainView(leaf, this));
		for (const pos of SIDEBAR_POSITIONS) {
			this.registerView(sidebarViewType(pos), (leaf) => new SpaceRuntimeSidebarView(leaf, this, pos));
		}
		// 兼容旧布局里保存的单一侧栏类型
		this.registerView(LEGACY_SIDEBAR_VIEW_TYPE, (leaf) => new SpaceRuntimeSidebarView(leaf, this, 'right-top'));
		this.registerView(VIEW_TYPE_WIDGET_POPOUT, (leaf) => new WidgetPopoutView(leaf, this, VIEW_TYPE_WIDGET_POPOUT));
		this.registerView(VIEW_TYPE_WIDGET_TAB, (leaf) => new WidgetPopoutView(leaf, this, VIEW_TYPE_WIDGET_TAB));

		this.registerMarkdownCodeBlockProcessor('space-widget', (source, el, ctx) => {
			const config = parseWidgetConfig(source);
			if (!config.id) {
				el.createDiv({ cls: 'sr-error', text: 'space-widget 缺少 id' });
				return;
			}
			ctx.addChild(new WidgetRenderChild(el, this, config, ctx.sourcePath));
		});

		this.suggest = new WidgetEditorSuggest(this.app, this);
		this.registerEditorSuggest(this.suggest);

		this.addCommand({
			id: 'open-main-space',
			name: '打开主空间',
			callback: () => void this.openMainView(),
		});
		this.addCommand({
			id: 'open-sidebar-space',
			name: '打开侧边栏空间',
			callback: () => void this.openSidebarView(),
		});
		this.addCommand({
			id: 'reload-widgets',
			name: '重新加载 widget',
			callback: () => this.requestRender(),
		});
		this.addCommand({
			id: 'arrange-layout',
			name: '整理当前空间布局',
			callback: () => void this.arrangeLayout(this.navigator.current()),
		});
		this.addCommand({
			id: 'reset-layout',
			name: '重置当前空间布局',
			callback: () => void this.resetLayout(this.navigator.current()),
		});
		this.addCommand({
			id: 'layout-mode-flow',
			name: '当前空间：切换为流式布局',
			callback: () => void this.setLayoutMode(this.navigator.current(), 'flow'),
		});
		this.addCommand({
			id: 'layout-mode-grid',
			name: '当前空间：切换为自由网格布局',
			callback: () => void this.setLayoutMode(this.navigator.current(), 'grid'),
		});
		this.addCommand({
			id: 'export-layout',
			name: '导出当前空间布局（JSON）',
			callback: () => this.openLayoutExport(this.navigator.current()),
		});
		this.addCommand({
			id: 'import-layout',
			name: '导入空间布局（JSON）',
			callback: () => this.openLayoutImport(this.navigator.current()),
		});
		this.addCommand({
			id: 'toggle-lock',
			name: '锁定/解锁画布',
			callback: () => void this.toggleLock(this.navigator.current()),
		});
		this.addCommand({
			id: 'open-states',
			name: '打开状态管理',
			callback: () => void this.openStatesView(),
		});
		this.addCommand({
			id: 'open-system-space',
			name: '打开 system 空间',
			callback: () => void this.openSystemSpace(),
		});
		this.addCommand({
			id: 'open-background-services',
			name: '打开后台服务面板',
			callback: () => void this.openBackgroundServicesView(),
		});
		this.addCommand({
			id: 'open-template-drawer',
			name: '打开模板仓库',
			callback: () => void this.openTemplateDrawer(),
		});
		this.addRibbonIcon('layout-template', '模板仓库', () => void this.openTemplateDrawer());
		this.addCommand({
			id: 'open-widget-modal',
			name: '以模态框打开组件…',
			callback: () => void this.pickSurface('modal'),
		});
		this.addCommand({
			id: 'open-widget-popout',
			name: '以独立窗口打开组件…',
			callback: () => void this.pickSurface('popout'),
		});
		this.addCommand({
			id: 'widget-doctor',
			name: '检查 widget（静态）',
			callback: () => new WidgetDoctorModal(this.app, this).open(),
		});
		this.addCommand({
			id: 'adjust-spacing',
			name: '调节布局间距',
			callback: () => this.openSpacing(),
		});

		this.addSettingTab(new SpaceRuntimeSettingTab(this.app, this));

		this.register(
			this.navigator.onChange((spaceId) => {
				void this.onSpaceChanged(spaceId);
			}),
		);

		// 返回「已打开的空间视图」时刷新：同一空间不会触发 navigator.change，
		// 因此笔记内嵌组件改动数据后点回原空间视图不会重渲染 → 靠焦点事件补刷新。
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => this.onActiveLeafChange(leaf)),
		);

		this.registerVaultEvents();
		this.register(() => this.clearReloadTimers());
		this.register(() => {
			this.flushSave();
			this.surfaces.dispose();
			this.launchers.dispose();
			this.background.dispose();
			this.app.workspace.getLeavesOfType(VIEW_TYPE_WIDGET_POPOUT).forEach((leaf) => leaf.detach());
			this.app.workspace.getLeavesOfType(VIEW_TYPE_WIDGET_TAB).forEach((leaf) => leaf.detach());
			this.states.release();
			this.busChannels.clear();
			clearRegistry();
			this.globalSheet?.remove();
			this.globalSheet = null;
		});

		// 通知晚于本插件加载 / 正在监听的插件：可以注册 widget 了。
		(this.app.workspace as unknown as { trigger(name: string, ...args: unknown[]): void }).trigger(
			'space-runtime:ready',
			this.api,
		);

		this.app.workspace.onLayoutReady(() => {
			void this.onLayoutReady();
		});
	}

	// ---- settings ----

	async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as
			| (Partial<SpaceRuntimeSettings> & {
					widgetSettings?: Record<string, Record<string, unknown>>;
					sidebarBindings?: SidebarBinding[];
			  })
			| null;
		this.settings = normalizeSettings(raw);
		this.widgetSettings = raw?.widgetSettings ?? {};
		const bindings = raw?.sidebarBindings;
		this.sidebarBindings = Array.isArray(bindings) ? bindings : [];
	}

	private payload(): Record<string, unknown> {
		return {
			...this.settings,
			widgetSettings: this.widgetSettings,
			sidebarBindings: this.sidebarBindings,
		};
	}

	/** 合并短时间内的多次保存（200ms 防抖）后写盘；本身立即 resolve，调用方无需等待落盘。 */
	saveSettings(): Promise<void> {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			this.saveData(this.payload()).catch((err) => console.error('[space-runtime] 保存设置失败', err));
		}, 200);
		return Promise.resolve();
	}

	/** 立即落盘未决的保存（卸载时用）。 */
	private flushSave(): void {
		if (this.saveTimer === null) return;
		window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		void this.saveData(this.payload()).catch((err) => console.error('[space-runtime] 保存设置失败', err));
	}

	getWidgetSetting(partition: string, key: string, defaultValue?: unknown): unknown {
		const bucket = this.widgetSettings[partition];
		return bucket && key in bucket ? bucket[key] : defaultValue;
	}

	async setWidgetSetting(partition: string, key: string, value: unknown): Promise<void> {
		const bucket = (this.widgetSettings[partition] ??= {});
		bucket[key] = value;
		await this.saveSettings();
	}

	getStateSnapshot(): Readonly<Record<string, unknown>> {
		return this.states.snapshot();
	}

	listStates(): StateMeta[] {
		return this.states.list();
	}

	readState(id: string): StateDefinition | null {
		return this.states.getRaw(id);
	}

	async saveState(id: string, def: StateDefinition): Promise<void> {
		const dir = `${this.loader.homeDir()}/states`;
		await this.ensureFolder(dir);
		await this.app.vault.adapter.write(`${dir}/${id}.json`, `${JSON.stringify({ ...def, id }, null, '\t')}\n`);
		await this.states.rescan();
		if (this.states.current() === id) await this.states.apply(id);
		this.requestRender();
	}

	async deleteState(id: string): Promise<void> {
		const path = `${this.loader.homeDir()}/states/${id}.json`;
		try {
			await this.app.vault.adapter.remove(path);
		} catch (err) {
			console.warn('[space-runtime] 删除状态失败', err);
		}
		if (this.states.current() === id) await this.states.clear();
		await this.states.rescan();
		this.requestRender();
	}

	async applyState(id: string): Promise<void> {
		await this.states.apply(id);
	}

	currentState(): string | null {
		return this.states.current();
	}

	isSpaceHiddenByState(spaceId: string): boolean {
		return this.states.isSpaceHidden(spaceId);
	}

	openSpacing(): void {
		void this.openSystemPanel('advanced-settings');
	}

	async applyMetrics(): Promise<void> {
		setLayoutMetrics({ gap: this.settings.gridGap, padding: this.settings.canvasPadding });
		this.applyToolbarDelay();
		this.requestRender();
	}

	private applyToolbarDelay(): void {
		activeDocument.body.style.setProperty('--sr-toolbar-delay', `${this.settings.toolbarDelay}ms`);
	}

	selfPluginId(): string {
		return this.manifest.id;
	}

	importWidgetModule(spec: string): Promise<unknown> {
		return this.loader.importModule(spec);
	}

	analyzeWidgets(): Promise<Array<{ file: string; issues: string[] }>> {
		return this.loader.analyzeAll();
	}

	busEmit(spaceId: string, event: string, payload?: unknown): void {
		const listeners = this.busChannels.get(`${spaceId}\u0000${event}`);
		if (!listeners) return;
		for (const cb of [...listeners]) {
			try {
				cb(payload);
			} catch (err) {
				console.error('[space-runtime] bus 回调失败', err);
			}
		}
	}

	busOn(spaceId: string, event: string, cb: (payload: unknown) => void): () => void {
		const key = `${spaceId}\u0000${event}`;
		let listeners = this.busChannels.get(key);
		if (!listeners) {
			listeners = new Set();
			this.busChannels.set(key, listeners);
		}
		listeners.add(cb);
		return () => {
			const set = this.busChannels.get(key);
			if (!set) return;
			set.delete(cb);
			if (set.size === 0) this.busChannels.delete(key);
		};
	}

	async requestSize(
		kind: HostKind,
		_spaceId: string,
		widgetId: string,
		req: SizeRequest,
	): Promise<boolean> {
		if (kind !== 'main') return false;
		const agent = this.canvases.get('main');
		if (!agent) return false;
		return agent.requestSize(widgetId, req);
	}

	async moveWidgetToSpace(spaceId: string, widgetId: string, targetSpaceId: string): Promise<void> {
		if (targetSpaceId === spaceId) return;
		await this.copyWidgetIfNeeded(targetSpaceId, widgetId, spaceId);
		await this.mutateMeta(spaceId, (meta) => {
			const widgets = sidebarWidgets(meta).filter((id) => id !== widgetId);
			if (widgets.length !== sidebarWidgets(meta).length) {
				meta.sidebar = { widgets, active: Math.min(meta.sidebar?.active ?? 0, Math.max(0, widgets.length - 1)) };
			}
			if (meta.layout && widgetId in meta.layout) {
				const layout = { ...meta.layout };
				delete layout[widgetId];
				meta.layout = layout;
			}
			meta.hidden = (meta.hidden ?? []).filter((item) => item !== widgetId);
		});
		await this.mutateMeta(targetSpaceId, (meta) => {
			const layout: SpaceLayout = { ...(meta.layout ?? {}) };
			if (!(widgetId in layout)) layout[widgetId] = nextSlot('main', layout);
			meta.layout = resolveCollisions('main', layout, widgetId);
			meta.hidden = (meta.hidden ?? []).filter((item) => item !== widgetId);
		});
		this.requestRender();
	}

	registerWidgetCommand(
		widgetId: string,
		opts: { id: string; name: string; callback: () => void },
	): Disposable {
		const shortId = `widget:${widgetId}:${opts.id}`;
		const fullId = `${this.manifest.id}:${shortId}`;
		const commands = (this.app as unknown as { commands?: CommandsLike }).commands;
		if (commands?.commands && fullId in commands.commands) {
			throw new Error(`命令 ID 冲突：${fullId}`);
		}
		this.addCommand({
			id: shortId,
			name: `[${widgetId}] ${opts.name}`,
			callback: opts.callback,
		});
		return {
			dispose: (): void => {
				try {
					commands?.removeCommand?.(fullId);
				} catch (err) {
					console.warn('[space-runtime] 注销命令失败', err);
				}
			},
		};
	}

	registerWidgetRibbon(widgetId: string, opts: { icon: string; title: string; callback: () => void }): Disposable {
		const el = this.addRibbonIcon(opts.icon, `[${widgetId}] ${opts.title}`, opts.callback);
		return { dispose: () => el.remove() };
	}

	registerWidgetViewType(
		widgetId: string,
		opts: { type: string; name: string; creator: (leaf: WorkspaceLeaf) => unknown },
	): Disposable {
		const type = `space-runtime-widget-${widgetId}-${opts.type}`;
		this.registerView(type, (leaf) => opts.creator(leaf) as never);
		return {
			dispose: (): void => {
				try {
					(this.app as unknown as { viewRegistry?: ViewRegistryLike }).viewRegistry?.unregisterView?.(type);
				} catch (err) {
					console.warn('[space-runtime] 注销视图类型失败', err);
				}
			},
		};
	}

	async clearState(): Promise<void> {
		await this.states.clear();
	}

	/** 运行期注册 widget（供其他插件调用）；返回注销函数。 */
	registerWidget(def: WidgetDefinition, provider?: string): () => void {
		const unregister = registerWidgetDef(def, provider);
		this.background.schedule();
		this.requestRender();
		void this.refreshSidebarIfChanged(true);
		return () => {
			unregister();
			this.background.schedule();
			this.requestRender();
			void this.refreshSidebarIfChanged(true);
		};
	}

	async listSettingsComponents(): Promise<SystemSettingComponent[]> {
		const out: SystemSettingComponent[] = [];
		for (const file of await this.loader.listWidgets('system')) {
			let def: WidgetDefinition;
			try {
				def = await this.loader.importWidget(file);
			} catch {
				continue;
			}
			const cfg = def.meta?.settings;
			if (!cfg?.component) continue;
			try {
				const mod = (await this.loader.importModule(cfg.component)) as Record<string, unknown>;
				const fn = mod[cfg.export ?? 'render'];
				if (typeof fn !== 'function') continue;
				const id = (file.split('/').pop() ?? file).replace(/\.(m?js|cjs)$/i, '');
				out.push({
					id,
					label: cfg.label?.trim() || def.meta?.name || def.name || id,
					icon: cfg.icon || def.icon || 'settings',
					order: typeof cfg.order === 'number' ? cfg.order : 100,
					launcher: cfg.launcher !== false,
					description: cfg.description?.trim() || def.meta?.description,
					render: (el, api) =>
						(fn as (el: HTMLElement, api: unknown) => void | Promise<void>).call(mod, el, api),
				});
			} catch (err) {
				console.warn('[space-runtime] 加载设置组件失败', file, err);
			}
		}
		return out.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label, 'zh-Hans-CN'));
	}

	async listAgentTools(): Promise<string[]> {
		try {
			await prepareAgentRuntime(this);
			return getAgentRuntime(this).getToolNames();
		} catch (err) {
			console.warn('[space-runtime] 读取 Agent 工具失败：', err);
			return [];
		}
	}

	async createState(name: string): Promise<void> {
		const id = sanitizeWidgetId(name) || 'state';
		const path = `${this.loader.homeDir()}/states/${id}.json`;
		const adapter = this.app.vault.adapter;
		await this.ensureFolder(`${this.loader.homeDir()}/states`);
		try {
			if (!(await adapter.exists(path))) {
				await adapter.write(
					path,
					`${JSON.stringify(
						{
							id,
							title: name.trim(),
							icon: 'circle-dot',
							appearance: { cssVars: {}, cssSnippets: { enable: [], disable: [] } },
							visibility: { hiddenPaths: [], visiblePaths: [], hiddenSpaces: [] },
							layout: { hideSidebar: false, hideStatusBar: false },
						},
						null,
						'\t',
					)}\n`,
				);
			}
		} catch (err) {
			console.error('[space-runtime] failed to create state', err);
			return;
		}
		await this.states.rescan();
		await this.states.apply(id);
	}

	// ---- serialized metadata mutations ----

	private mutateMeta(spaceId: string, fn: (meta: SpaceMeta) => void | Promise<void>): Promise<void> {
		const run = this.metaChain.then(async () => {
			const meta = await this.loader.readSpaceMeta(spaceId);
			await fn(meta);
			await this.saveMeta(spaceId, meta);
		});
		this.metaChain = run.catch(() => undefined);
		return run;
	}

	private async saveMeta(spaceId: string, meta: SpaceMeta): Promise<void> {
		const path = `${this.loader.spaceDir(spaceId)}/space.json`;
		this.recentWrites.set(path, Date.now());
		await this.loader.saveSpaceMeta(spaceId, meta);
	}

	// ---- layout runtime ----

	registerCanvas(agent: CanvasAgent): void {
		this.canvases.set(agent.kind, agent);
	}

	unregisterCanvas(kind: HostKind): void {
		this.canvases.delete(kind);
	}

	hitTestCanvas(x: number, y: number): CanvasAgent | null {
		for (const agent of this.canvases.values()) {
			const el = agent.getCanvasEl();
			if (!el || !el.isConnected) continue;
			const rect = el.getBoundingClientRect();
			if (rect.width === 0 || rect.height === 0) continue;
			if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return agent;
		}
		return null;
	}

	async commitLayout(spaceId: string, _kind: HostKind, layout: SpaceLayout): Promise<void> {
		await this.mutateMeta(spaceId, (meta) => {
			meta.layout = layout;
		});
	}

	async commitFlow(spaceId: string, flow: FlowLayout): Promise<void> {
		await this.mutateMeta(spaceId, (meta) => {
			meta.layoutMode = 'flow';
			meta.flowLayout = flow;
		});
	}

	async setLayoutMode(spaceId: string, mode: LayoutMode): Promise<void> {
		await this.mutateMeta(spaceId, (meta) => {
			meta.layoutMode = mode;
			if (mode === 'flow' && !(meta.flowLayout && meta.flowLayout.order.length > 0)) {
				meta.flowLayout = flowFromGrid(meta.layout ?? {}, Object.keys(meta.layout ?? {}));
			}
		});
		this.requestRender();
	}

	async arrangeLayout(spaceId: string): Promise<void> {
		const files = await this.loader.listWidgets(spaceId);
		await this.mutateMeta(spaceId, (meta) => {
			const side = new Set(sidebarWidgets(meta));
			const hidden = new Set(meta.hidden ?? []);
			const visible: string[] = [];
			for (const file of files) {
				const id = (file.split('/').pop() ?? file).replace(/\.js$/i, '');
				if (!side.has(id) && !hidden.has(id) && !visible.includes(id)) visible.push(id);
			}
			if (meta.layoutMode === 'flow') {
				// 流式的「整理」：按文件顺序重排，跨度回到默认半宽。
				meta.flowLayout = normalizeFlow(undefined, visible, { cols: 12 });
				return;
			}
			const size = defaultSize('main');
			const ids = Object.keys(meta.layout ?? {});
			for (const id of visible) {
				if (!ids.includes(id)) ids.push(id);
			}
			const preferred: SpaceLayout = {};
			for (const id of ids) {
				const rect = meta.layout?.[id];
				preferred[id] = rect ? { ...rect } : { x: 0, y: 0, w: size.w, h: size.h };
			}
			meta.layout = autoPack('main', preferred);
		});
		this.requestRender();
	}

	async resetLayout(spaceId: string): Promise<void> {
		await this.mutateMeta(spaceId, (meta) => {
			delete meta.layout;
			delete meta.flowLayout;
			delete meta.layoutMode;
			meta.sidebar = {};
			meta.hidden = [];
		});
		this.requestRender();
	}

	openLayoutExport(spaceId: string): void {
		void this.loader.readSpaceMeta(spaceId).then((meta) => {
			const payload = JSON.stringify(buildLayoutExport(spaceId, meta), null, 2);
			new LayoutIoModal(this.app, { mode: 'export', value: payload }).open();
		});
	}

	openLayoutImport(spaceId: string): void {
		new LayoutIoModal(this.app, {
			mode: 'import',
			onImport: (parsed) => {
				void this.mutateMeta(spaceId, (meta) => {
					meta.layout = parsed.layout;
					meta.names = { ...(meta.names ?? {}), ...parsed.names };
					meta.hidden = parsed.hidden;
					if (parsed.sidebar) meta.sidebar = parsed.sidebar;
					if (parsed.mode) meta.layoutMode = parsed.mode;
					if (parsed.flow) meta.flowLayout = parsed.flow;
				}).then(() => this.requestRender());
			},
		}).open();
	}

	async toggleLock(spaceId: string): Promise<void> {
		await this.mutateMeta(spaceId, (meta) => {
			meta.locked = !meta.locked;
		});
		this.requestRender();
	}

	async removeWidget(spaceId: string, host: HostKind, widgetId: string): Promise<void> {
		if (host === 'sidebar') {
			await this.removeSidebarBinding(spaceId, widgetId);
			return;
		}
		await this.mutateMeta(spaceId, (meta) => {
			const main: SpaceLayout = { ...(meta.layout ?? {}) };
			delete main[widgetId];
			meta.layout = main;
			if (meta.flowLayout) {
				meta.flowLayout = {
					order: meta.flowLayout.order.filter((id) => id !== widgetId),
					meta: { ...meta.flowLayout.meta },
				};
				delete meta.flowLayout.meta[widgetId];
			}
			const hidden = new Set(meta.hidden ?? []);
			hidden.add(widgetId);
			meta.hidden = [...hidden];
		});
		this.requestRender();
	}

	getSidebarBindings(): SidebarBinding[] {
		return this.sidebarBindings;
	}

	private scheduleSidebarRefresh(): void {
		if (this.sidebarRefreshTimer !== 0) window.clearTimeout(this.sidebarRefreshTimer);
		this.sidebarRefreshTimer = window.setTimeout(() => {
			this.sidebarRefreshTimer = 0;
			void this.refreshSidebarIfChanged();
		}, 120);
	}

	/** 仅在「当前匹配到的侧栏 widget 集合」变化时才重渲染侧栏，避免每次点击都抖动。 */
	private async refreshSidebarIfChanged(force = false): Promise<void> {
		const entries = await this.getSidebarEntries();
		const key = entries.map((e) => `${e.space}/${e.id}@${e.position}`).join('|');
		if (!force && key === this.lastSidebarKey) return;
		this.lastSidebarKey = key;

		// 命中集合发生变化 → 为每个有 widget 的位置确保有一个视图（关掉的话自动弹出）
		await this.ensureSidebarOpen();
		// 位置已无匹配 widget 的视图 → 关闭，避免残留空面板
		const positions = new Set<string>(entries.map((e) => e.position));
		for (const leaf of this.allSidebarLeaves()) {
			const pos = sidebarPositionFromViewType(leaf.view.getViewType()) ?? DEFAULT_SIDEBAR_POSITION;
			if (!positions.has(pos)) {
				leaf.detach();
				continue;
			}
			if (leaf.view instanceof SpaceRuntimeSidebarView) void leaf.view.rerender();
		}
	}

	async setSidebarBindings(list: SidebarBinding[]): Promise<void> {
		this.sidebarBindings = list;
		await this.saveSettings();
		this.lastSidebarKey = null;
		await this.refreshSidebarIfChanged(true);
	}

	private matchesSidebarBinding(binding: SidebarBinding): boolean {
		const activeSpace = this.navigator.current();
		const activeFile = this.app.workspace.getActiveFile()?.path ?? null;
		const leaf = this.app.workspace.getMostRecentLeaf();
		const view = leaf?.view as unknown as
			| { getViewType?(): string; getState?(): { url?: string; file?: string } }
			| undefined;
		const state = view?.getState?.() ?? {};
		const url = typeof state.url === 'string' ? state.url : null;
		const viewType = view?.getViewType?.() ?? '';
		return matchesSidebarBinding(binding, { activeSpace, activeFile, url, viewType });
	}

	async getSidebarEntries(): Promise<SidebarEntry[]> {
		const out: SidebarEntry[] = [];
		for (const binding of this.sidebarBindings) {
			if (!this.matchesSidebarBinding(binding)) continue;
			const file = `${this.loader.spaceDir(binding.space)}/widgets/${binding.id}.js`;
			let icon = 'square';
			let name = binding.id;
			try {
				const meta = await this.loader.readSpaceMeta(binding.space);
				name = meta.names?.[binding.id] ?? binding.id;
				const def = await this.loader.importWidget(file);
				if (def.icon) icon = def.icon;
			} catch {
				/* 文件缺失等 */
			}
			out.push({
				id: binding.id,
				space: binding.space,
				file,
				name,
				icon,
				position: normalizeSidebarPosition(binding.position),
			});
		}
		return out;
	}

	async addSidebarBinding(
		space: string,
		id: string,
		position?: SidebarPosition,
		conditionSpace: string = this.navigator.current(),
	): Promise<void> {
		const exists = this.sidebarBindings.some((b) => b.space === space && b.id === id);
		if (!exists) {
			this.sidebarBindings = [
				...this.sidebarBindings,
				{
					id,
					space,
					conditions: [{ type: 'space', value: conditionSpace }],
					position: position ?? DEFAULT_SIDEBAR_POSITION,
				},
			];
			await this.saveSettings();
		}
		await this.ensureSidebarOpen();
		this.lastSidebarKey = null;
		await this.refreshSidebarIfChanged(true);
	}

	async removeSidebarBinding(space: string, id: string): Promise<void> {
		this.sidebarBindings = this.sidebarBindings.filter((b) => !(b.space === space && b.id === id));
		await this.saveSettings();
		this.lastSidebarKey = null;
		await this.refreshSidebarIfChanged(true);
	}

	openBindingEditor(space: string, id: string): void {
		const binding = this.sidebarBindings.find((b) => b.space === space && b.id === id);
		if (!binding) return;
		new BindingEditorModal(this.app, this, binding, async (next) => {
			this.sidebarBindings = this.sidebarBindings.map((b) =>
				b.space === space && b.id === id ? next : b,
			);
			await this.saveSettings();
			this.lastSidebarKey = null;
			await this.refreshSidebarIfChanged(true);
		}).open();
	}

	openBindingsManager(): void {
		new BindingsManagerModal(this.app, this).open();
	}

	async moveWidgetToCanvas(
		spaceId: string,
		from: HostKind,
		to: HostKind,
		widgetId: string,
		rect?: LayoutRect,
	): Promise<void> {
		await this.mutateMeta(spaceId, (meta) => {
			const main: SpaceLayout = { ...(meta.layout ?? {}) };
			if (meta.layoutMode === 'flow') {
				const base =
					meta.flowLayout && meta.flowLayout.order.length > 0
						? meta.flowLayout
						: flowFromGrid(main, Object.keys(main));
				const order = base.order.filter((id) => id !== widgetId);
				const flowMeta = { ...base.meta };
				delete main[widgetId];
				if (to === 'sidebar') {
					delete flowMeta[widgetId];
				} else {
					order.push(widgetId);
					flowMeta[widgetId] = flowMeta[widgetId] ?? { colSpan: 6 };
				}
				meta.layout = main;
				meta.flowLayout = { order, meta: flowMeta };
			} else {
				if (to === 'sidebar') {
					delete main[widgetId];
				} else {
					delete main[widgetId];
					main[widgetId] = rect ?? nextSlot('main', main);
				}
				meta.layout = resolveCollisions(
					'main',
					main,
					to === 'main' ? widgetId : Object.keys(main)[0] ?? widgetId,
				);
			}
			meta.hidden = (meta.hidden ?? []).filter((id) => id !== widgetId);
		});
		if (to === 'sidebar') await this.addSidebarBinding(spaceId, widgetId, undefined, spaceId);
		this.requestRender();
	}

	async addWidgetToCanvas(spaceId: string, widgetId: string, fromSpace: string): Promise<void> {
		const targetSpace = resolveTargetSpace(spaceId, this.settings.defaultSpace);
		if (targetSpace !== spaceId) console.warn(`[space-runtime] 普通组件不能加入 system 空间，已改到 ${targetSpace}`);
		await this.copyWidgetIfNeeded(targetSpace, widgetId, fromSpace);
		await this.mutateMeta(targetSpace, (meta) => {
			const main: SpaceLayout = { ...(meta.layout ?? {}) };
			if (meta.layoutMode === 'flow') {
				const base =
					meta.flowLayout && meta.flowLayout.order.length > 0
						? meta.flowLayout
						: flowFromGrid(main, Object.keys(main));
				const order = base.order.includes(widgetId) ? base.order : [...base.order, widgetId];
				meta.flowLayout = {
					order,
					meta: { ...base.meta, [widgetId]: base.meta[widgetId] ?? { colSpan: 6 } },
				};
			} else {
				if (!(widgetId in main)) main[widgetId] = nextSlot('main', main);
				meta.layout = resolveCollisions('main', main, widgetId);
			}
			meta.hidden = (meta.hidden ?? []).filter((id) => id !== widgetId);
		});
		this.requestRender();
	}

	async addWidgetToSidebar(
		spaceId: string,
		widgetId: string,
		fromSpace: string,
		position?: SidebarPosition,
	): Promise<void> {
		const targetSpace = resolveTargetSpace(spaceId, this.settings.defaultSpace);
		if (targetSpace !== spaceId) console.warn(`[space-runtime] 普通组件不能加入 system 空间，已改到 ${targetSpace}`);
		await this.copyWidgetIfNeeded(targetSpace, widgetId, fromSpace);
		await this.mutateMeta(targetSpace, (meta) => {
			const main: SpaceLayout = { ...(meta.layout ?? {}) };
			delete main[widgetId];
			meta.layout = main;
			meta.hidden = (meta.hidden ?? []).filter((id) => id !== widgetId);
		});
		await this.addSidebarBinding(targetSpace, widgetId, position, targetSpace);
	}

	async createWidget(spaceId: string, widgetId: string, target: 'main' | 'sidebar'): Promise<void> {
		const targetSpace = resolveTargetSpace(spaceId, this.settings.defaultSpace);
		if (targetSpace !== spaceId) console.warn(`[space-runtime] 普通组件不能创建在 system 空间，已改到 ${targetSpace}`);
		const adapter = this.app.vault.adapter;
		const path = `${this.loader.spaceDir(targetSpace)}/widgets/${widgetId}.js`;
		try {
			if (!(await adapter.exists(path))) await adapter.write(path, widgetTemplate(widgetId));
		} catch (err) {
			console.error('[space-runtime] failed to create widget', err);
			return;
		}
		this.loader.invalidate(path);
		this.surfaces.schedule();
		this.background.schedule();
		if (this.settings.autoCollectTemplates) {
			const result = await this.collectTemplate(targetSpace, widgetId);
			if (result.ok) new Notice(`已收录到模板仓库：${widgetId}`);
			else if (result.reason === 'exists') new Notice(`模板已存在，未覆盖：${widgetId}`);
			else if (result.reason !== 'missing-source') new Notice(`模板收录失败：${widgetId}`);
		}
		if (target === 'sidebar') await this.addWidgetToSidebar(targetSpace, widgetId, targetSpace);
		else await this.addWidgetToCanvas(targetSpace, widgetId, targetSpace);
	}

	private async copyWidgetIfNeeded(spaceId: string, widgetId: string, fromSpace: string): Promise<void> {
		if (fromSpace === spaceId) return;
		const adapter = this.app.vault.adapter;
		const src = `${this.loader.spaceDir(fromSpace)}/widgets/${widgetId}.js`;
		const dst = `${this.loader.spaceDir(spaceId)}/widgets/${widgetId}.js`;
		try {
			if ((await adapter.exists(src)) && !(await adapter.exists(dst))) {
				await adapter.write(dst, await adapter.read(src));
			}
		} catch (err) {
			console.error('[space-runtime] failed to copy widget', err);
		}
	}

	async listAddableWidgets(
		spaceId: string,
		target: 'main' | 'sidebar',
	): Promise<Array<{ id: string; space: string }>> {
		const meta = await this.loader.readSpaceMeta(spaceId);
		const exclude = new Set(
			target === 'sidebar'
				? this.sidebarBindings.filter((b) => b.space === spaceId).map((b) => b.id)
				: Object.keys(meta.layout ?? {}),
		);
		const all = await this.loader.listAllWidgets();
		const seen = new Set<string>();
		const out: Array<{ id: string; space: string }> = [];
		for (const item of all) {
			const key = `${item.space}/${item.id}`;
			// 只排除当前空间里已经在画布/侧栏上的同 id；其他空间照常展示。
			if (item.space === spaceId && exclude.has(item.id)) continue;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(item);
		}
		return out;
	}

	listTemplates(): Promise<Array<{ id: string; file: string; def: WidgetDefinition }>> {
		return this.loader.listTemplates();
	}

	async listTemplateInfo(): Promise<TemplateInfo[]> {
		const out: TemplateInfo[] = [];
		for (const tpl of await this.listTemplates()) {
			if (tpl.def.meta?.system || isSystemWidgetId(tpl.id)) continue;
			const meta = normalizeWidgetMeta(tpl.def, tpl.id);
			out.push({
				id: tpl.id,
				file: tpl.file,
				name: meta.name,
				category: meta.category,
				previewType: meta.previewType,
				description: tpl.def.meta?.description,
				version: tpl.def.meta?.version,
				author: tpl.def.meta?.author,
			});
		}
		return out;
	}

	async listUncollectedWidgets(): Promise<UncollectedWidgetInfo[]> {
		const templates = await this.listTemplates();
		const tplFile = new Map(templates.filter((tpl) => !tpl.def.meta?.system).map((tpl) => [tpl.id, tpl.file]));
		const adapter = this.app.vault.adapter;
		const map = new Map<string, { spaces: Set<string>; conflict: boolean }>();
		for (const space of await this.loader.listSpaces()) {
			if (space === 'system') continue;
			for (const file of await this.loader.listWidgets(space)) {
				const id = (file.split('/').pop() ?? file).replace(/\.(m?js|cjs)$/i, '');
				let def: WidgetDefinition;
				try {
					def = await this.loader.importWidget(file);
				} catch {
					continue;
				}
				if (def.meta?.system || isSystemWidgetId(id)) continue;
				let entry = map.get(id);
				if (!entry) {
					entry = { spaces: new Set(), conflict: false };
					map.set(id, entry);
				}
				entry.spaces.add(space);
				const template = tplFile.get(id);
				if (!template) continue;
				try {
					const [sourceText, templateText] = await Promise.all([adapter.read(file), adapter.read(template)]);
					if (sourceText !== templateText) entry.conflict = true;
				} catch {
					/* 读不到就当作未收录 */
				}
			}
		}
		return [...map.entries()]
			.map(([id, entry]) => ({ id, spaces: [...entry.spaces], conflict: entry.conflict }))
			.filter((item) => !tplFile.has(item.id) || item.conflict);
	}

	scanTemplateUsage(ids: string[]): Promise<TemplateUsageInfo[]> {
		return scanTemplateUsage(this, ids);
	}

	async previewTemplate(templateId: string): Promise<void> {
		const tpl = (await this.listTemplates()).find((item) => item.id === templateId);
		if (!tpl) return;
		const meta = normalizeWidgetMeta(tpl.def, tpl.id);
		new WidgetModal(this.app, this, {
			spaceId: this.navigator.current(),
			id: templateId,
			def: tpl.def,
			title: meta.name,
		}).open();
	}

	async deleteTemplate(file: string): Promise<void> {
		const target = this.app.vault.getAbstractFileByPath(file);
		if (target) await this.app.fileManager.trashFile(target);
		this.loader.invalidate(file);
	}

	async setTemplateCategory(file: string, category: string): Promise<boolean> {
		const name = category.trim();
		if (!name) return false;
		const adapter = this.app.vault.adapter;
		try {
			const source = await adapter.read(file);
			const next = source.replace(
				/(\bmeta\s*:\s*\{[^}]*?\bcategory\s*:\s*)(['"])[^'"]*\2/s,
				`$1'${name.replace(/'/g, "\\'")}'`,
			);
			if (next === source) return false;
			await adapter.write(file, next);
			this.loader.invalidate(file);
			return true;
		} catch (err) {
			console.error('[space-runtime] 修改模板分类失败', err);
			return false;
		}
	}

	/** 把 <home>/widget-templates 里的模板复制进目标空间的 widgets/（已存在则不覆盖）。 */
	/** 模板相关的文件读写由 home/lib/template-service.js 负责；内核只传参。 */
	private async templateService(): Promise<Record<string, unknown> | null> {
		try {
			return (await this.loader.importModule('lib/template-service.js')) as Record<string, unknown>;
		} catch (err) {
			console.error('[space-runtime] 缺少 home/lib/template-service.js', err);
			return null;
		}
	}

	async insertTemplate(templateId: string, spaceId: string): Promise<string | null> {
		const targetSpace = resolveTargetSpace(spaceId, this.settings.defaultSpace);
		if (targetSpace !== spaceId) console.warn(`[space-runtime] 模板不能写入 system 空间，已改到 ${targetSpace}`);
		const svc = await this.templateService();
		const insert = svc?.insert as
			| ((app: unknown, opts: unknown) => Promise<{ ok: boolean; path?: string }>)
			| undefined;
		if (!insert) {
			new Notice('缺少 home/lib/template-service.js，无法复制模板');
			return null;
		}
		const result = await insert(this.app, { home: this.loader.homeDir(), spaceId: targetSpace, templateId });
		if (!result.ok || !result.path) return null;
		this.loader.invalidate(result.path);
		this.surfaces.schedule();
		this.background.schedule();
		return templateId;
	}

	async collectTemplate(
		spaceId: string,
		widgetId: string,
		options?: { asId?: string; overwrite?: boolean },
	): Promise<TemplateCollectResult> {
		if (spaceId === 'system' || isSystemWidgetId(widgetId)) return { ok: false, reason: 'system' };
		const svc = await this.templateService();
		const collect = svc?.collect as
			| ((app: unknown, opts: unknown) => Promise<TemplateCollectResult>)
			| undefined;
		if (!collect) return { ok: false, reason: 'service-missing' };
		const result = await collect(this.app, {
			home: this.loader.homeDir(),
			spaceId,
			id: widgetId,
			...options,
		});
		if (result.ok && result.path) this.loader.invalidate(result.path);
		return result;
	}

	// ---- spaces ----

	async listSpaceEntries(): Promise<Array<{ id: string; title: string }>> {
		const ids = await this.loader.listSpaces();
		const out: Array<{ id: string; title: string }> = [];
		for (const id of ids) {
			if (this.states.isSpaceHidden(id)) continue;
			const meta = await this.loader.readSpaceMeta(id);
			out.push({ id, title: meta.title ?? id });
		}
		return out;
	}

	async createSpace(parentId: string, title: string): Promise<string> {
		const base = sanitizeWidgetId(title) || 'space';
		const adapter = this.app.vault.adapter;
		let id = base;
		let n = 2;
		while (await adapter.exists(`${this.loader.spaceDir(id)}/space.json`)) {
			id = `${base}-${n++}`;
		}
		const dir = this.loader.spaceDir(id);
		await this.ensureFolder(dir);
		await this.ensureFolder(`${dir}/widgets`);
		const meta: SpaceMeta = { title: title.trim(), icon: 'file', parent: parentId, children: [] };
		await adapter.write(`${dir}/space.json`, `${JSON.stringify(meta, null, '\t')}\n`);
		if (parentId) {
			await this.mutateMeta(parentId, (parent) => {
				const children = new Set(parent.children ?? []);
				children.add(id);
				parent.children = [...children];
			});
		}
		await this.navigator.navigate(id);
		this.requestRender();
		return id;
	}

	private async ensureFolder(dir: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		let current = '';
		for (const part of dir.split('/').filter((seg) => seg !== '')) {
			current = current === '' ? part : `${current}/${part}`;
			if (!(await adapter.exists(current))) {
				try {
					await this.app.vault.createFolder(current);
				} catch (err) {
					console.warn('[space-runtime] createFolder failed', current, err);
				}
			}
		}
	}

	// ---- space title ----

	reportSpaceTitle(spaceId: string, title: string): void {
		this.spaceTitles.set(spaceId, title);
	}

	getSpaceTitle(spaceId: string): string | null {
		return this.spaceTitles.get(spaceId) ?? null;
	}

	async renameWidget(spaceId: string, widgetId: string, name: string): Promise<void> {
		await this.mutateMeta(spaceId, (meta) => {
			meta.names = { ...(meta.names ?? {}), [widgetId]: name };
		});
		this.requestRender();
	}

	async renameSpace(spaceId: string, title: string): Promise<void> {
		await this.mutateMeta(spaceId, (meta) => {
			meta.title = title;
		});
		this.spaceTitles.set(spaceId, title);
		this.requestRender();
	}

	// ---- canvas state ----

	reportCanvasState(spaceId: string, locked: boolean, mode?: LayoutMode): void {
		this.canvasStates.set(spaceId, { locked, mode });
	}

	getCanvasState(spaceId: string): { locked: boolean; mode?: LayoutMode } | null {
		return this.canvasStates.get(spaceId) ?? null;
	}

	/** 当前打开的所有侧栏视图叶子（含四个位置与旧类型）。 */
	private allSidebarLeaves(): WorkspaceLeaf[] {
		const types = [...SIDEBAR_POSITIONS.map(sidebarViewType), LEGACY_SIDEBAR_VIEW_TYPE];
		return types.flatMap((type) => this.app.workspace.getLeavesOfType(type));
	}

	isSidebarOpen(): boolean {
		return this.allSidebarLeaves().length > 0;
	}

	/** 为每个「当前有匹配 widget」的位置确保一个侧栏视图存在（左/右上/下共最多四个）。 */
	async ensureSidebarOpen(): Promise<void> {
		const entries = await this.getSidebarEntries();
		const positions = [...new Set(entries.map((e) => e.position))];
		for (const pos of positions) {
			if (!this.sidebarLeafForPosition(pos)) await this.openSidebarView(pos);
		}
		if (positions.length > 0) await new Promise((resolve) => window.setTimeout(resolve, 60));
	}

	// ---- lifecycle ----

	private async onLayoutReady(): Promise<void> {
		try {
			await ensureScaffold(this.app, this.loader.homeDir());
			await ensureSystemSpace(this.app, this.loader.homeDir());
			this.loader.invalidateAll();
			await this.surfaces.scan();
			await this.launchers.refresh();
			await this.background.scan();
			await this.reloadGlobalStyles();
			await this.states.init();
			if (this.settings.activeState) await this.states.apply(this.settings.activeState);
			await this.migrateSidebarBindings();
			await this.warnLegacySpaceStates();
			if (this.settings.openMainOnStart) await this.openMainView();
		} catch (err) {
			console.error('[space-runtime] layout ready failed', err);
		}
	}

	/** 把旧的「空间绑定侧栏」迁移为全局「条件绑定」（默认条件=该空间）。 */
	private async migrateSidebarBindings(): Promise<void> {
		let changed = false;
		for (const space of await this.loader.listSpaces()) {
			const meta = await this.loader.readSpaceMeta(space);
			const widgets = sidebarWidgets(meta);
			if (widgets.length === 0) continue;
			for (const id of widgets) {
				if (!this.sidebarBindings.some((b) => b.space === space && b.id === id)) {
					this.sidebarBindings.push({ id, space, conditions: [{ type: 'space', value: space }] });
				}
			}
			meta.sidebar = undefined;
			await this.loader.saveSpaceMeta(space, meta);
			changed = true;
		}
		if (changed) await this.saveSettings();
	}

	private async warnLegacySpaceStates(): Promise<void> {
		const adapter = this.app.vault.adapter;
		for (const spaceId of await this.loader.listSpaces()) {
			const legacy = `${this.loader.spaceDir(spaceId)}/state.json`;
			if (await adapter.exists(legacy)) {
				console.warn(`[space-runtime] 已废弃的空间状态被忽略：${legacy}（请迁移到 home/states/）`);
			}
		}
	}

	private async onSpaceChanged(spaceId: string): Promise<void> {
		// 模块应为无状态（空间差异靠 mount/unmount 处理）；公共 lib/vendor 必须跨空间复用，
		// 因此这里不再 invalidateAll()（仅在 lib/** 变更或布局就绪时整体失效）。
		this.requestRender();
		this.lastSidebarKey = null;
		void this.refreshSidebarIfChanged(true);
		const meta = await this.loader.readSpaceMeta(spaceId);
		const recommended = meta.recommendedState;
		if (recommended && recommended !== this.states.current()) {
			this.promptRecommendedState(recommended);
		}
	}

	private promptRecommendedState(id: string): void {
		const notice = new Notice(`该空间推荐状态：${id}（点击应用）`, 0);
		notice.messageEl.addClass('sr-state-notice');
		notice.messageEl.addEventListener('click', () => {
			void this.states.apply(id);
			notice.hide();
		});
	}

	// ---- global styles ----

	private async reloadGlobalStyles(): Promise<void> {
		const path = `${this.loader.homeDir()}/styles.css`;
		const adapter = this.app.vault.adapter;
		this.globalSheet ??= createStyleSheet();
		try {
			if (!(await adapter.exists(path))) {
				this.globalSheet?.set('');
				return;
			}
			this.globalSheet?.set(await adapter.read(path));
		} catch (err) {
			console.error('[space-runtime] failed to load styles.css', err);
		}
	}

	// ---- hot reload ----

	private registerVaultEvents(): void {
		this.registerEvent(this.app.vault.on('create', (file) => {
			this.scheduleReload(file.path);
			this.maybeScheduleDashboard(file.path);
		}));
		this.registerEvent(this.app.vault.on('modify', (file) => {
			this.scheduleReload(file.path);
			this.maybeScheduleDashboard(file.path);
		}));
		this.registerEvent(this.app.vault.on('delete', (file) => {
			this.scheduleReload(file.path);
			this.maybeScheduleDashboard(file.path);
		}));
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				this.scheduleReload(oldPath);
				this.scheduleReload(file.path);
				this.maybeScheduleDashboard(file.path);
			}),
		);
		// 中央视图切换（文件 / webview / 空间）→ 仅在匹配集合变化时刷新侧栏
		this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.scheduleSidebarRefresh()));
		this.registerEvent(this.app.workspace.on('file-open', () => this.scheduleSidebarRefresh()));
	}

	private scheduleReload(path: string): void {
		const existing = this.reloadTimers.get(path);
		if (existing !== undefined) window.clearTimeout(existing);
		const timer = window.setTimeout(() => {
			this.reloadTimers.delete(path);
			void this.handleFileChange(path);
		}, RELOAD_DEBOUNCE_MS);
		this.reloadTimers.set(path, timer);
	}

	private clearReloadTimers(): void {
		for (const timer of this.reloadTimers.values()) window.clearTimeout(timer);
		this.reloadTimers.clear();
		if (this.dashboardRefreshTimer !== 0) {
			window.clearTimeout(this.dashboardRefreshTimer);
			this.dashboardRefreshTimer = 0;
		}
	}

	/** 外部文件变化（笔记/数据/内嵌库）→ 若与本插件相关，安排一次看板整体重绘。 */
	private maybeScheduleDashboard(rawPath: string): void {
		const path = normalizePath(rawPath);
		if (path === '' || path.startsWith(`${this.app.vault.configDir}/`)) return;
		// home/** 内部（含 widget 私有数据文件如 data.db）不触发全局刷新，免得 widget 自写自毁；
		// 内核自管的 meta（space.json/widgets/lib/states）由 handleFileChange 精确处理。
		const home = this.loader.homeDir();
		if (path === home || path.startsWith(`${home}/`)) return;
		const writeAt = this.recentWrites.get(path);
		if (writeAt !== undefined && Date.now() - writeAt < 1500) return;
		const ext = path.includes('.') ? path.split('.').pop()!.toLowerCase() : '';
		if (!['md', 'base', 'canvas', 'duowei', 'json'].includes(ext)) return;
		this.scheduleDashboardRefresh();
	}

	/** 去抖后的看板重绘；若用户正在某个 widget 输入框里输入则顺延，避免销毁输入。 */
	private scheduleDashboardRefresh(): void {
		if (this.dashboardRefreshTimer !== 0) window.clearTimeout(this.dashboardRefreshTimer);
		this.dashboardRefreshTimer = window.setTimeout(() => {
			this.dashboardRefreshTimer = 0;
			if (this.isEditingWidgetInput()) {
				this.scheduleDashboardRefresh();
				return;
			}
			this.refreshLiveViews();
		}, DASHBOARD_REFRESH_DEBOUNCE_MS);
	}

	/** 非破坏式刷新所有空间视图：只重挂 liveRefresh 的 widget，保留有瞬时状态的 widget。 */
	private refreshLiveViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SPACE_MAIN)) {
			if (leaf.view instanceof SpaceRuntimeMainView) void leaf.view.refreshLive();
		}
		for (const leaf of this.allSidebarLeaves()) {
			if (leaf.view instanceof SpaceRuntimeSidebarView) void leaf.view.refreshLive();
		}
	}

	/** 当前焦点是否在某个 widget（主区/侧栏/内嵌）的输入框里。 */
	private isEditingWidgetInput(): boolean {
		const active = activeDocument.activeElement as HTMLElement | null;
		if (!active) return false;
		const tag = active.tagName;
		if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !active.isContentEditable) return false;
		return Boolean(active.closest('.sr-host'));
	}

	private async handleFileChange(rawPath: string): Promise<void> {
		const home = this.loader.homeDir();
		const path = normalizePath(rawPath);
		if (path !== home && !path.startsWith(`${home}/`)) return;

		const writeAt = this.recentWrites.get(path);
		if (writeAt !== undefined && Date.now() - writeAt < 1500) return;

		if (path === `${home}/styles.css`) {
			await this.reloadGlobalStyles();
			return;
		}
		if (path.startsWith(`${home}/states/`)) {
			await this.states.rescan();
			this.requestRender();
			return;
		}
		if (path === `${home}/base-state.json`) {
			await this.states.init();
			if (this.settings.activeState) await this.states.apply(this.settings.activeState);
			this.requestRender();
			return;
		}
		if (/\/space\.json$/.test(path)) {
			this.requestRender();
			return;
		}
		if (/\/state\.json$/.test(path)) {
			console.warn(`[space-runtime] 已废弃的空间状态被忽略：${path}（请迁移到 home/states/）`);
			return;
		}
		if (/\/widgets\/.*\.js$/i.test(path)) {
			this.loader.invalidate(path);
			this.surfaces.schedule();
			this.background.schedule();
			void this.launchers.refresh();
			this.requestRender();
			return;
		}
		if (path.startsWith(`${home}/widget-templates/`) && /\.(m?js|cjs)$/i.test(path)) {
			// 模板只影响 @ 菜单；失效缓存即可（下次打开菜单时重新读取）。
			this.loader.invalidate(path);
			return;
		}
		if (path.startsWith(`${home}/lib/`)) {
			this.loader.invalidateAll();
			this.requestRender();
			return;
		}
		if (path.startsWith(`${home}/system/components/`) && /\.(m?js|cjs)$/i.test(path)) {
			this.loader.invalidateAll();
			this.requestRender();
			this.background.schedule();
		}
	}

	// ---- render / navigation ----

	/** 焦点切到主区/侧栏空间视图时刷新，保证「返回已打开的空间」也能同步外部改动。 */
	private onActiveLeafChange(leaf: WorkspaceLeaf | null): void {
		const changed = leaf !== null && leaf !== this.lastActiveLeaf;
		this.lastActiveLeaf = leaf;
		if (!changed) return;
		const view = leaf.view;
		if (!(view instanceof SpaceRuntimeMainView) && !(view instanceof SpaceRuntimeSidebarView)) return;
		if (this.isEditingWidgetInput()) return; // 正在 widget 输入时不要抢刷新
		const now = Date.now();
		if (now - this.lastFocusRefreshAt < 250) return; // 简单去抖
		this.lastFocusRefreshAt = now;
		// 延后一拍，避免「点回空间视图」时吞掉落在组件上的首次点击
		window.setTimeout(() => void view.refreshLive(), 60);
	}

	requestRender(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SPACE_MAIN)) {
			if (leaf.view instanceof SpaceRuntimeMainView) void leaf.view.rerender();
		}
		for (const leaf of this.allSidebarLeaves()) {
			if (leaf.view instanceof SpaceRuntimeSidebarView) void leaf.view.rerender();
		}
		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		const preview = active as unknown as { previewMode?: { rerender?: () => void } } | null;
		preview?.previewMode?.rerender?.();
	}

	async openMainView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_SPACE_MAIN);
		const first = existing[0];
		if (first) {
			await this.app.workspace.revealLeaf(first);
			return;
		}
		const leaf = this.app.workspace.getLeaf(true);
		await leaf.setViewState({ type: VIEW_TYPE_SPACE_MAIN, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	/** 找到停靠在指定角落的侧栏视图叶子（没有则返回 null）。 */
	private sidebarLeafForPosition(position: SidebarPosition): WorkspaceLeaf | null {
		return this.app.workspace.getLeavesOfType(sidebarViewType(position))[0] ?? null;
	}

	/** 在指定角落打开侧栏视图（左上/左下/右上/右下）。 */
	async openSidebarView(position: SidebarPosition = DEFAULT_SIDEBAR_POSITION): Promise<void> {
		const existing = this.sidebarLeafForPosition(position);
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		const ws = this.app.workspace;
		const useLeft = position.startsWith('left');
		const split = useLeft ? ws.leftSplit : ws.rightSplit;
		(split as unknown as { expand?(): void }).expand?.();

		// 在该侧栏的布局树里找第一个叶子（优先用它当锚点/同 pane）
		const findFirstLeaf = (item: unknown): WorkspaceLeaf | null => {
			if (typeof (item as WorkspaceLeaf).getViewState === 'function') return item as WorkspaceLeaf;
			const kids = (item as { children?: unknown[] }).children ?? [];
			for (const kid of kids) {
				const found = findFirstLeaf(kid);
				if (found) return found;
			}
			return null;
		};

		let leaf: WorkspaceLeaf | null = null;
		if (!position.includes('-')) {
			// 左侧 / 右侧：作为该侧栏一个普通 tab（与文件列表/大纲等同处一个 pane 的 tab 行）
			const anchor = findFirstLeaf(split);
			if (anchor) {
				// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- leaf.parent 运行时为 tab 容器，需转成 WorkspaceSplit 传给 createLeafInParent
				const parent = anchor.parent as unknown as WorkspaceSplit;
				const siblings = (parent as unknown as { children?: unknown[] }).children ?? [];
				leaf = ws.createLeafInParent(parent, siblings.length);
			} else {
				leaf = ws.createLeafInParent(split, 0);
			}
		} else {
			// 左上/左下/右上/右下：在该侧栏内独立成一块上下分栏面板
			const isTop = position.endsWith('top');
			const anchor = findFirstLeaf(split) ?? ws.createLeafInParent(split, 0);
			leaf = anchor ? ws.createLeafBySplit(anchor, 'horizontal', isTop) : null;
		}
		if (!leaf) return;
		await leaf.setViewState({ type: sidebarViewType(position), active: true });
		await ws.revealLeaf(leaf);
	}

	async openStatesView(): Promise<void> {
		await this.openSystemPanel('states');
	}

	async openBackgroundServicesView(): Promise<void> {
		await this.openSystemPanel('services');
	}

	async openSystemSpace(): Promise<void> {
		await ensureSystemSpace(this.app, this.loader.homeDir());
		await this.navigator.navigate('system');
		await this.openMainView();
	}

	async openSystemPanel(id: string): Promise<void> {
		await ensureSystemSpace(this.app, this.loader.homeDir());
		await this.openWidgetModal('system', id);
	}

	systemSettings(): ReturnType<KernelPlugin['systemSettings']> {
		return {
			homePath: this.settings.homePath,
			defaultSpace: this.settings.defaultSpace,
			openMainOnStart: this.settings.openMainOnStart,
			gridGap: this.settings.gridGap,
			canvasPadding: this.settings.canvasPadding,
			toolbarDelay: this.settings.toolbarDelay,
			autoCollectTemplates: this.settings.autoCollectTemplates,
			templateDrawerPosition: this.settings.templateDrawerPosition,
			agentBaseUrl: this.settings.agentBaseUrl,
			agentModel: this.settings.agentModel,
		};
	}

	async patchSystemSettings(patch: Partial<ReturnType<KernelPlugin['systemSettings']>>): Promise<void> {
		const previous = this.settings;
		const next = normalizeSettings({ ...this.settings, ...patch });
		this.settings = next;
		setLayoutMetrics({ gap: next.gridGap, padding: next.canvasPadding });
		await this.saveSettings();
		await this.applyMetrics();
		if (next.templateDrawerPosition !== previous.templateDrawerPosition) {
			await this.moveTemplateDrawerToPreferredSide();
		}
		this.requestRender();
	}

	private async pickSurface(mode: 'modal' | 'popout'): Promise<void> {
		const items = await this.loader.listAllWidgets();
		new WidgetSurfacePicker(
			this.app,
			items,
			(item) => {
				if (mode === 'modal') void this.openWidgetModal(item.space, item.id);
				else void this.openWidgetPopout(item.space, item.id);
			},
			mode,
		).open();
	}

	getLaunchers(): Record<string, LauncherConfig> {
		return this.settings.launchers ?? {};
	}

	async setLauncher(spaceId: string, widgetId: string, config: LauncherConfig | null): Promise<void> {
		const key = `${spaceId}/${widgetId}`;
		if (config) this.settings.launchers[key] = config;
		else delete this.settings.launchers[key];
		await this.saveSettings();
		await this.launchers.refresh();
	}

	openLauncherEditor(spaceId: string, widgetId: string): void {
		new WidgetLauncherModal(this.app, this, spaceId, widgetId).open();
	}

	registerLauncherButton(opts: { icon: string; title: string; callback: () => void }): {
		el: HTMLElement;
		dispose: () => void;
	} {
		const el = this.addRibbonIcon(opts.icon, opts.title, opts.callback);
		return { el, dispose: () => el.remove() };
	}

	async openWidgetTab(spaceId: string, widgetId: string): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_WIDGET_TAB).find((leaf) => {
			const state = leaf.getViewState().state as { spaceId?: string; id?: string } | undefined;
			return state?.spaceId === spaceId && state?.id === widgetId;
		});
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_WIDGET_TAB, active: true, state: { spaceId, id: widgetId } });
	}

	/** 以原生模态框打开某个 widget。 */
	async openWidgetModal(spaceId: string, widgetId: string): Promise<void> {
		const file = `${this.loader.spaceDir(spaceId)}/widgets/${widgetId}.js`;
		try {
			const def = await this.loader.importWidget(file);
			const modal = def.surfaces?.modal;
			new WidgetModal(this.app, this, {
				spaceId,
				id: widgetId,
				def,
				title: modal?.title ?? def.name,
				width: modal?.width,
				height: modal?.height,
			}).open();
		} catch (err) {
			console.error('[space-runtime] open widget modal failed', err);
			new Notice(`无法打开组件：${widgetId}`);
		}
	}

	/** 以独立系统窗口（Pop-out）打开某个 widget；同空间/同 id 已开则聚焦。 */
	async openWidgetPopout(spaceId: string, widgetId: string): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_WIDGET_POPOUT).find((leaf) => {
			const state = leaf.getViewState().state as { spaceId?: string; id?: string } | undefined;
			return state?.spaceId === spaceId && state?.id === widgetId;
		});
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.app.workspace.getLeaf('window');
		await leaf.setViewState({ type: VIEW_TYPE_WIDGET_POPOUT, active: true, state: { spaceId, id: widgetId } });
	}

	/** 打开「模板仓库」侧栏（不劫持已有右栏叶子）。 */
	private templateLeaves(): WorkspaceLeaf[] {
		return this.app.workspace.getLeavesOfType(VIEW_TYPE_WIDGET_TAB).filter((leaf) => {
			const state = leaf.getViewState().state as { spaceId?: string; id?: string } | undefined;
			return state?.spaceId === 'system' && state.id === 'templates';
		});
	}

	async openTemplateDrawer(): Promise<void> {
		const ws = this.app.workspace;
		const position = normalizeSidebarPosition(this.settings.templateDrawerPosition);
		const existing = this.templateLeaves()[0];
		if (existing) {
			const current = normalizeSidebarPosition(
				(existing.getViewState().state as { position?: unknown } | undefined)?.position,
			);
			if (current === position) {
				await ws.revealLeaf(existing);
				return;
			}
			for (const leaf of this.templateLeaves()) leaf.detach();
		}
		const useLeft = position.startsWith('left');
		const split = useLeft ? ws.leftSplit : ws.rightSplit;
		(split as unknown as { expand?(): void }).expand?.();
		const findFirstLeaf = (item: unknown): WorkspaceLeaf | null => {
			if (typeof (item as WorkspaceLeaf).getViewState === 'function') return item as WorkspaceLeaf;
			const kids = (item as { children?: unknown[] }).children ?? [];
			for (const kid of kids) {
				const found = findFirstLeaf(kid);
				if (found) return found;
			}
			return null;
		};

		let leaf: WorkspaceLeaf | null = null;
		if (!position.includes('-')) {
			// 左/右：与文件列表同一 tab 行
			const anchor = findFirstLeaf(split);
			if (anchor) {
				// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- leaf.parent 运行时为 tab 容器，需转成 WorkspaceSplit 传给 createLeafInParent
				const parent = anchor.parent as unknown as WorkspaceSplit;
				const siblings = (parent as unknown as { children?: unknown[] }).children ?? [];
				leaf = ws.createLeafInParent(parent, siblings.length);
			} else {
				leaf = ws.createLeafInParent(split, 0);
			}
		} else {
			// 左上/左下/右上/右下：独立上下分栏
			const isTop = position.endsWith('top');
			const anchor = findFirstLeaf(split) ?? ws.createLeafInParent(split, 0);
			leaf = anchor ? ws.createLeafBySplit(anchor, 'horizontal', isTop) : null;
		}
		if (!leaf) return;
		await leaf.setViewState({
			type: VIEW_TYPE_WIDGET_TAB,
			active: true,
			state: {
				spaceId: 'system',
				id: 'templates',
				title: '模板仓库',
				icon: 'layout-template',
				position,
			},
		});
		await ws.revealLeaf(leaf);
	}

	async rescanBackgroundServices(): Promise<void> {
		await this.background.scan();
	}

	async moveTemplateDrawerToPreferredSide(): Promise<void> {
		const leaves = this.templateLeaves();
		if (leaves.length === 0) return;
		for (const leaf of leaves) leaf.detach();
		await this.openTemplateDrawer();
	}
}

function widgetTemplate(id: string): string {
	const name = JSON.stringify(id);
	return [
		'export default {',
		`\tid: ${name},`,
		'\tmount(el, api) {',
		"\t\tel.addClass('sr-new-widget');",
		`\t\tel.createEl('div', { cls: 'sr-new-widget-title', text: ${name} });`,
		"\t\tel.createEl('div', {",
		"\t\t\tcls: 'sr-new-widget-hint',",
		"\t\t\ttext: '这是自动生成的 widget，请在此实现内容（读 KERNEL.md / WIDGET_GUIDE.md）。',",
		'\t\t});',
		'\t\tvoid api;',
		'\t},',
		'};',
		'',
	].join('\n');
}
