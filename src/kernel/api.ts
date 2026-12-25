import type { App, EventRef, Events } from 'obsidian';
import * as Obsidian from 'obsidian';
import { Component, MarkdownRenderer, getIcon } from 'obsidian';
import type { EffectScope } from './scope';
import { createStyleSheet } from './sheet';
import { bindInternalLinks, findDailyNote, getOrCreateDailyNote, openPath } from './vault-utils';
import type { HostBridge, KernelPlugin, MountContext, SizeRequest, StateDefinition, WidgetApi } from './types';
import { getAgentRuntime, prepareAgentRuntime } from './agent';
import type {
	AgentHookMap,
	AgentHookName,
	AgentProvider,
	AgentRunInput,
	AgentSkillGroup,
	AgentToolDefinition,
} from './agent';
import { requestPermission, showSystemModal } from './system-ui';

const EVENT_EMITTERS: Record<string, 'vault' | 'workspace' | 'metadataCache'> = {
	create: 'vault',
	modify: 'vault',
	delete: 'vault',
	rename: 'vault',
	'file-open': 'workspace',
	'active-leaf-change': 'workspace',
	'layout-change': 'workspace',
	changed: 'metadataCache',
	resolved: 'metadataCache',
	deleted: 'metadataCache',
	renamed: 'metadataCache',
};

function resolveEmitter(app: App, name: string): Events {
	const bucket = EVENT_EMITTERS[name];
	if (!bucket) {
		console.warn(
			`[space-runtime] 未知事件名："${name}"，将按 workspace 处理。合法取值：${Object.keys(EVENT_EMITTERS).join('、')}`,
		);
		return app.workspace;
	}
	switch (bucket) {
		case 'vault':
			return app.vault;
		case 'metadataCache':
			return app.metadataCache;
		default:
			return app.workspace;
	}
}

export function widgetPartition(ctx: MountContext, widgetId: string): string {
	if (ctx.kind === 'codeblock') {
		return `codeblock:${ctx.sourcePath ?? ''}#${widgetId}`;
	}
	if (ctx.kind === 'sidebar') {
		return `sidebar:${widgetId}`;
	}
	return `space:${ctx.spaceId}#${widgetId}`;
}

// 语义色：只给稳定语义名，值用 var() 间接引用主题变量 → 主题切换自动跟随，无需重算。
const SEMANTIC_COLORS: Record<string, string> = {
	'--sr-surface': 'var(--background-primary)',
	'--sr-surface-hover': 'var(--background-modifier-hover)',
	'--sr-divider': 'var(--background-modifier-border)',
	'--sr-text': 'var(--text-normal)',
	'--sr-text-muted': 'var(--text-muted)',
	'--sr-accent': 'var(--sr-space-accent, var(--interactive-accent))',
};

export function applySemanticColors(el: HTMLElement): void {
	for (const [name, value] of Object.entries(SEMANTIC_COLORS)) el.style.setProperty(name, value);
}

export function removeSemanticColors(el: HTMLElement): void {
	for (const name of Object.keys(SEMANTIC_COLORS)) el.style.removeProperty(name);
}

function normalizeRequest(a: number | SizeRequest, b?: number): SizeRequest {
	if (typeof a === 'number') return { w: a, h: typeof b === 'number' ? b : undefined };
	return a;
}

export function createApi(
	plugin: KernelPlugin,
	scope: EffectScope,
	container: HTMLElement,
	ctx: MountContext,
	widgetId: string,
	bridge: HostBridge,
): WidgetApi {
	const app = plugin.app;
	const partition = widgetPartition(ctx, widgetId);
	const doc = container.ownerDocument ?? activeDocument;

	// ---- api.host：监听 widget 容器尺寸 ----
	const size = { width: container.clientWidth, height: container.clientHeight };
	const resizeCallbacks = new Set<(s: { width: number; height: number }) => void>();
	if (typeof ResizeObserver !== 'undefined') {
		const observer = new ResizeObserver((entries) => {
			const entry = entries[0];
			if (!entry) return;
			size.width = Math.round(entry.contentRect.width);
			size.height = Math.round(entry.contentRect.height);
			const payload = { width: size.width, height: size.height };
			// 延迟到下一帧再通知，避免读-写反馈触发 ResizeObserver 循环告警
			window.requestAnimationFrame(() => {
				for (const cb of [...resizeCallbacks]) {
					try {
						cb(payload);
					} catch (err) {
						console.error('[space-runtime] host.onResize 回调失败', err);
					}
				}
			});
		});
		observer.observe(container);
		scope.add(() => observer.disconnect());
	}

	// Agent 运行时是插件级单例；每次调用前重新执行 home 侧注册，热重载后立即生效。
	const agentRuntime = getAgentRuntime(plugin);
	const prepareAgent = () => prepareAgentRuntime(plugin);

	// ---- 语义色（注入到 widget 内容元素）----
	applySemanticColors(container);
	scope.add(() => removeSemanticColors(container));

	return {
		app,
		getPlugin(id: string): unknown {
			const registry = (app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins;
			const instance = registry?.plugins?.[id];
			return instance ?? null;
		},
		events: {
			on(name: string, cb: (...args: unknown[]) => void): void {
				const emitter = resolveEmitter(app, name);
				const ref: EventRef = emitter.on(name, cb);
				scope.add(() => emitter.offref(ref));
			},
		},
		settings: {
			get<T>(key: string, defaultValue?: T): T {
				const value = plugin.getWidgetSetting(partition, key, defaultValue);
				return (value === undefined ? defaultValue : value) as T;
			},
			set(key: string, value: unknown): Promise<void> {
				return plugin.setWidgetSetting(partition, key, value);
			},
		},
		effect(fn: () => void): void {
			scope.add(fn);
		},
		css(text: string): void {
			const sheet = createStyleSheet(doc);
			if (!sheet) return;
			sheet.set(text);
			scope.add(() => sheet.remove());
		},
		navigate(spaceId: string): void {
			void plugin.navigator.navigate(spaceId);
		},
		currentSpace(): string {
			return ctx.spaceId;
		},
		get state(): Readonly<Record<string, unknown>> {
			return plugin.getStateSnapshot();
		},
		states: {
			list() {
				return plugin.listStates();
			},
			apply(id: string): Promise<void> {
				return plugin.applyState(id);
			},
			current(): string | null {
				return plugin.currentState();
			},
			read(id: string): StateDefinition | null {
				return plugin.readState(id);
			},
			save(id: string, def: StateDefinition): Promise<void> {
				return plugin.saveState(id, def);
			},
			remove(id: string): Promise<void> {
				return plugin.deleteState(id);
			},
		},
		import(path: string): Promise<unknown> {
			return plugin.importWidgetModule(path);
		},
		host: {
			type: ctx.kind,
			get width(): number {
				return size.width;
			},
			get height(): number {
				return size.height;
			},
			get grid() {
				return bridge.grid();
			},
			onResize(cb: (s: { width: number; height: number }) => void): void {
				resizeCallbacks.add(cb);
				scope.add(() => resizeCallbacks.delete(cb));
				try {
					cb({ width: size.width, height: size.height });
				} catch (err) {
					console.error('[space-runtime] host.onResize 回调失败', err);
				}
			},
			onLayout(cb: () => void): void {
				scope.add(bridge.onLayout(cb));
			},
		},
		bus: {
			emit(event: string, payload?: unknown): void {
				plugin.busEmit(ctx.spaceId, event, payload);
			},
			on(event: string, cb: (payload: unknown) => void): void {
				scope.add(plugin.busOn(ctx.spaceId, event, cb));
			},
		},
		render: {
			async markdown(el: HTMLElement, text: string, sourcePath?: string): Promise<void> {
				// 主题样式依赖 .markdown-rendered
				el.addClass('markdown-rendered');
				const component = new Component();
				component.load();
				scope.add(() => component.unload());
				await MarkdownRenderer.render(app, text, el, sourcePath ?? '', component);
				// 自定义视图里的内部链接需要接管点击才能跳转。
				bindInternalLinks(el, app, sourcePath ?? '', (fn) => scope.add(fn));
			},
			icon(el: HTMLElement, name: string): void {
				const svg = getIcon(name);
				if (svg) {
					el.appendChild(svg);
					return;
				}
				// 未知图标名：给可见回退，别静默留空
				el.addClass('sr-icon-missing');
				el.setText('?');
				el.setAttr('aria-label', `未知图标：${name}`);
				console.warn(`[space-runtime] render.icon 未知图标名：${name}`);
			},
			sanitize(html: string): string {
				const fn = (Obsidian as unknown as { sanitizeHTML?: (s: string) => string }).sanitizeHTML;
				return fn ? fn(html) : html;
			},
		},
		open(path: string, options?: { line?: number; event?: MouseEvent | KeyboardEvent; newLeaf?: boolean }): Promise<void> {
			return openPath(app, path, options);
		},
		agent: {
			async quick(
				systemPrompt: string,
				text: string,
				options?: { json?: boolean; model?: string; temperature?: number },
			): Promise<unknown> {
				await prepareAgent();
				return agentRuntime.quick(systemPrompt, text, options);
			},
			async run(input: AgentRunInput) {
				await prepareAgent();
				return agentRuntime.run(input);
			},
			async runTool(toolName: string, args?: Record<string, unknown>): Promise<unknown> {
				await prepareAgent();
				return agentRuntime.runTool(toolName, args ?? {});
			},
			registerTool(tool: AgentToolDefinition): () => void {
				const dispose = agentRuntime.registerTool(tool);
				scope.add(dispose);
				return dispose;
			},
			registerSkillGroup(group: AgentSkillGroup): () => void {
				const dispose = agentRuntime.registerSkillGroup(group);
				scope.add(dispose);
				return dispose;
			},
			registerProvider(provider: AgentProvider): () => void {
				const dispose = agentRuntime.registerProvider(provider);
				scope.add(dispose);
				return dispose;
			},
			registerHook<K extends AgentHookName>(name: K, cb: AgentHookMap[K]): () => void {
				const dispose = agentRuntime.registerHook(name, cb);
				scope.add(dispose);
				return dispose;
			},
			utils: agentRuntime.utils,
			isConfigured(): boolean {
				return Boolean(String(plugin.settings.agentApiKey ?? '').trim());
			},
			async tools(): Promise<string[]> {
				await prepareAgent();
				return agentRuntime.getToolNames();
			},
		},
		system: {
			showModal(options) {
				return showSystemModal(app, options);
			},
			requestPermission(options) {
				return requestPermission(app, options);
			},
			settings: {
				get(): ReturnType<KernelPlugin['systemSettings']> {
					return plugin.systemSettings();
				},
				patch(patch): Promise<void> {
					return plugin.patchSystemSettings(patch);
				},
			},
			services: {
				snapshot() {
					return plugin.background.snapshot();
				},
				subscribe(cb: () => void): () => void {
					return plugin.background.subscribe(cb);
				},
				start(id: string): Promise<void> {
					return plugin.background.start(id);
				},
				stop(id: string): Promise<void> {
					return plugin.background.stop(id);
				},
				restart(key: string): Promise<void> {
					return plugin.background.restart(key);
				},
				setAutostart(id: string, value: boolean): Promise<void> {
					return plugin.background.setAutostart(id, value);
				},
				scan(): Promise<void> {
					return plugin.background.scan();
				},
			},
			listAgentTools(): Promise<string[]> {
				return plugin.listAgentTools();
			},
			isAgentConfigured(): boolean {
				return Boolean(String(plugin.settings.agentApiKey ?? '').trim());
			},
			openPanel(id: string): Promise<void> {
				return plugin.openSystemPanel(id);
			},
			openSystemSpace(): Promise<void> {
				return plugin.openSystemSpace();
			},
			registerRibbonButton(opts: { icon: string; title: string; callback: () => void }): {
				el: HTMLElement;
				dispose: () => void;
			} {
				return plugin.registerLauncherButton(opts);
			},
			settingsComponents() {
				return plugin.listSettingsComponents();
			},
		},
		templates: {
			list() {
				return plugin.listTemplateInfo();
			},
			uncollected() {
				return plugin.listUncollectedWidgets();
			},
			usage(ids: string[]) {
				return plugin.scanTemplateUsage(ids);
			},
			collect(spaceId: string, widgetId: string, options) {
				return plugin.collectTemplate(spaceId, widgetId, options);
			},
			insert(templateId: string, spaceId: string) {
				return plugin.insertTemplate(templateId, spaceId);
			},
			addToCanvas(spaceId: string, widgetId: string, fromSpace: string) {
				return plugin.addWidgetToCanvas(spaceId, widgetId, fromSpace);
			},
			addToSidebar(spaceId: string, widgetId: string, fromSpace: string, position) {
				return plugin.addWidgetToSidebar(spaceId, widgetId, fromSpace, position);
			},
			preview(templateId: string) {
				return plugin.previewTemplate(templateId);
			},
			openSource(file: string) {
				return openPath(app, file);
			},
			remove(file: string) {
				return plugin.deleteTemplate(file);
			},
			setCategory(file: string, category: string) {
				return plugin.setTemplateCategory(file, category);
			},
		},
		daily: {
			find(date: string | Date): string | null {
				return findDailyNote(app, date);
			},
			getOrCreate(date: string | Date): Promise<string> {
				return getOrCreateDailyNote(app, date);
			},
		},
		requestSize(a: number | SizeRequest, b?: number): Promise<boolean> {
			return plugin.requestSize(ctx.kind, ctx.spaceId, widgetId, normalizeRequest(a, b));
		},
		register: {
			command(opts): void {
				const disposable = plugin.registerWidgetCommand(widgetId, opts);
				scope.add(() => disposable.dispose());
			},
			ribbon(opts): void {
				const disposable = plugin.registerWidgetRibbon(widgetId, opts);
				scope.add(() => disposable.dispose());
			},
			viewType(opts): void {
				const disposable = plugin.registerWidgetViewType(widgetId, opts);
				scope.add(() => disposable.dispose());
			},
		},
	};
}
