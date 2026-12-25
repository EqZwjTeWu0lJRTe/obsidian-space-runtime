import { Menu, normalizePath, setIcon } from 'obsidian';
import { applySemanticColors, createApi, removeSemanticColors } from './api';
import { renderErrorCard, renderMissingCard } from './errors';
import { inlineRename } from './inline-rename';
import {
	applyRect,
	autoPack,
	columnWidth,
	containerHeight,
	defaultSize,
	getLayoutMetrics,
	gridFor,
	overlaps,
	resizeContinuousPx,
	resizeFromPointer,
	resolveCollisions,
	resolveLayout,
	snapFromPointer,
} from './layout';
import {
	clampHeightPx,
	clampSpan,
	FLOW_MIN_HEIGHT_PX,
	flowDefaultSpan,
	flowFromGrid,
	flowHeight,
	flowMinHeight,
	flowSpanFromPointer,
	moveInOrder,
	normalizeFlow,
	setFlowItem,
} from './flow';
import { EffectScope } from './scope';
import { blankComments } from './js-scan';
import { analyzeWidget } from './widget-lint';
import { WidgetSettingsModal } from './widget-settings';
import { getRegisteredWidget } from './widget-registry';
import { normalizeWidgetMeta } from './widget-meta';
import { isSystemWidgetId } from './system-ids';
import type {
	CanvasAgent,
	FlowLayout,
	GridInfo,
	HostBridge,
	KernelPlugin,
	LayoutRect,
	MountedWidget,
	MountContext,
	SizeRequest,
	SpaceLayout,
	SpaceMeta,
	HostRealm,
	WidgetDefinition,
	WidgetMeta,
} from './types';

type HostMode = 'canvas' | 'sidebar' | 'flow';

const EDGE_DROP_PX = 96;
/** 超过该像素才认为开始拖拽（避免误触/与点击冲突）。 */
const DRAG_THRESHOLD_PX = 5;

function importViaScript(
	url: string,
	label = '',
	doc: Document = activeDocument,
	winParam?: Window | null,
): Promise<unknown> {
	const tag = label ? `（${label}）` : '';
	const win = (winParam ?? doc.defaultView ?? activeWindow) as Window & Record<string, unknown>;
	return new Promise((resolve, reject) => {
		const key = `__sr_mod_${Math.random().toString(36).slice(2)}`;
		let script: HTMLScriptElement | null = null;
		let timer = 0;
		let done = false;

		function cleanup(): void {
			win.clearTimeout(timer);
			win.removeEventListener(key, onReady);
			win.removeEventListener('error', onError);
			script?.remove();
			delete win[key];
		}

		function finish(err: Error | null, mod?: unknown): void {
			if (done) return;
			done = true;
			cleanup();
			if (err) reject(err);
			else resolve(mod);
		}

		function onReady(): void {
			finish(null, win[key]);
		}

		// type=module 的脚本错误通常上报到该窗口的 error 事件（filename 为 blob: URL）。
		function onError(ev: ErrorEvent): void {
			if (ev.filename && !ev.filename.startsWith('blob:')) return; // 只认本模块的 blob 错误
			const where = ev.filename ? ` @ ${ev.filename}:${ev.lineno}:${ev.colno}` : '';
			finish(new Error(`模块加载失败${tag}：${ev.message || '脚本错误'}${where}`));
		}

		timer = win.setTimeout(() => finish(new Error(`module script timed out${label ? `: ${label}` : ''}`)), 5000);
		script = doc.createDocumentFragment().createEl('script');
		script.type = 'module';
		script.textContent = `import * as m from ${JSON.stringify(url)};window[${JSON.stringify(key)}]=m;window.dispatchEvent(new Event(${JSON.stringify(key)}));`;
		script.onerror = () => finish(new Error(`模块加载失败${tag}：script 加载失败`));
		win.addEventListener(key, onReady, { once: true });
		win.addEventListener('error', onError);
		doc.head.appendChild(script);
	});
}

function basename(path: string): string {
	const name = path.split('/').pop() ?? path;
	return name.replace(/\.(m?js|cjs)$/i, '');
}

export function sidebarWidgets(meta: SpaceMeta): string[] {	if (meta.sidebar?.widgets && meta.sidebar.widgets.length > 0) return meta.sidebar.widgets;
	if (meta.sidebar?.widget) return [meta.sidebar.widget];
	return [];
}

export function resolvePath(baseDir: string, spec: string): string {
	const combined = spec.startsWith('/') ? spec.replace(/^\/+/, '') : `${baseDir}/${spec}`;
	const parts: string[] = [];
	for (const segment of combined.split('/')) {
		if (segment === '' || segment === '.') continue;
		if (segment === '..') parts.pop();
		else parts.push(segment);
	}
	return parts.join('/');
}

/** 解析模块路径时按序尝试的候选文件（带扩展名则只试自身，否则补 .js 与 /index.js）。 */
export function moduleCandidates(abs: string): string[] {
	const candidates = [abs];
	if (!/\.(m?js|cjs)$/i.test(abs)) candidates.push(`${abs}.js`, `${abs}/index.js`);
	return candidates;
}

export class SpaceLoader {
	private moduleCache = new Map<string, WidgetDefinition>();
	private importCache = new Map<string, Promise<unknown>>();
	private realmCaches = new Map<string, Map<string, WidgetDefinition>>();
	private realmImportCaches = new Map<string, Map<string, Promise<unknown>>>();
	private issues = new Map<string, string[]>();

	constructor(private plugin: KernelPlugin) {}

	private defCacheFor(realm?: HostRealm): Map<string, WidgetDefinition> {
		if (!realm) return this.moduleCache;
		let cache = this.realmCaches.get(realm.key);
		if (!cache) {
			cache = new Map();
			this.realmCaches.set(realm.key, cache);
		}
		return cache;
	}

	private importCacheFor(realm?: HostRealm): Map<string, Promise<unknown>> {
		if (!realm) return this.importCache;
		let cache = this.realmImportCaches.get(realm.key);
		if (!cache) {
			cache = new Map();
			this.realmImportCaches.set(realm.key, cache);
		}
		return cache;
	}

	getIssues(path: string): string[] {
		return this.issues.get(path) ?? [];
	}

	async analyzeAll(): Promise<Array<{ file: string; issues: string[] }>> {
		const out: Array<{ file: string; issues: string[] }> = [];
		const adapter = this.plugin.app.vault.adapter;
		for (const space of await this.listSpaces()) {
			for (const file of await this.listWidgets(space)) {
				try {
					const issues = analyzeWidget(await adapter.read(file));
					this.issues.set(file, issues);
					if (issues.length > 0) out.push({ file, issues });
				} catch (err) {
					console.error('[space-runtime] 分析 widget 失败', file, err);
				}
			}
		}
		return out;
	}

	homeDir(): string {
		return normalizePath(this.plugin.settings.homePath || 'home');
	}

	spaceDir(spaceId: string): string {
		if (spaceId === 'system') return normalizePath(`${this.homeDir()}/system`);
		return normalizePath(`${this.homeDir()}/spaces/${spaceId}`);
	}

	async readJson<T>(path: string): Promise<T | null> {
		try {
			const adapter = this.plugin.app.vault.adapter;
			if (!(await adapter.exists(path))) return null;
			return JSON.parse(await adapter.read(path)) as T;
		} catch (err) {
			console.error('[space-runtime] failed to read json', path, err);
			return null;
		}
	}

	async readSpaceMeta(spaceId: string): Promise<SpaceMeta> {
		return (await this.readJson<SpaceMeta>(`${this.spaceDir(spaceId)}/space.json`)) ?? {};
	}

	async saveSpaceMeta(spaceId: string, meta: SpaceMeta): Promise<void> {
		const path = `${this.spaceDir(spaceId)}/space.json`;
		await this.plugin.app.vault.adapter.write(path, `${JSON.stringify(meta, null, '\t')}\n`);
	}

	async listWidgets(spaceId: string): Promise<string[]> {
		const dir = `${this.spaceDir(spaceId)}/widgets`;
		const adapter = this.plugin.app.vault.adapter;
		try {
			if (!(await adapter.exists(dir))) return [];
			const listing = await adapter.list(dir);
			return listing.files.filter((file) => /\.js$/i.test(file)).sort();
		} catch (err) {
			console.error('[space-runtime] failed to list widgets', dir, err);
			return [];
		}
	}

	async listSpaces(): Promise<string[]> {
		const root = `${this.homeDir()}/spaces`;
		const adapter = this.plugin.app.vault.adapter;
		const result: string[] = [];
		const walk = async (dir: string, prefix: string): Promise<void> => {
			if (!(await adapter.exists(dir))) return;
			try {
				const listing = await adapter.list(dir);
				for (const sub of listing.folders) {
					const name = sub.split('/').pop() ?? sub;
					const id = prefix === '' ? name : `${prefix}/${name}`;
					if (await adapter.exists(`${sub}/space.json`)) result.push(id);
					await walk(sub, id);
				}
			} catch (err) {
				console.error('[space-runtime] failed to list spaces', dir, err);
			}
		};
		await walk(root, '');
		if (await adapter.exists(`${this.homeDir()}/system/space.json`)) result.push('system');
		return [...new Set(result)].sort();
	}

	/** 扫描 <home>/widget-templates/ 下的通用组件模板（只是代码目录，不是空间）。 */
	async listTemplates(): Promise<Array<{ id: string; file: string; def: WidgetDefinition }>> {
		const dir = `${this.homeDir()}/widget-templates`;
		const adapter = this.plugin.app.vault.adapter;
		if (!(await adapter.exists(dir))) return [];
		let files: string[] = [];
		try {
			files = (await adapter.list(dir)).files;
		} catch {
			return [];
		}
		const out: Array<{ id: string; file: string; def: WidgetDefinition }> = [];
		for (const file of files) {
			if (!/\.(m?js|cjs)$/i.test(file)) continue;
			try {
				const def = await this.importWidget(file);
				const id = def.id ?? basename(file);
				if (def.meta?.system || isSystemWidgetId(id) || isSystemWidgetId(basename(file))) continue;
				out.push({ id, file, def });
			} catch (err) {
				console.warn('[space-runtime] 模板加载失败', file, err);
			}
		}
		return out.sort((a, b) =>
			normalizeWidgetMeta(a.def, a.id).name.localeCompare(normalizeWidgetMeta(b.def, b.id).name, 'zh-Hans-CN'),
		);
	}

	async listAllWidgets(): Promise<Array<{ id: string; space: string }>> {
		const out: Array<{ id: string; space: string }> = [];
		for (const space of await this.listSpaces()) {
			if (space === 'system') continue;
			for (const file of await this.listWidgets(space)) {
				const id = basename(file);
				if (isSystemWidgetId(id)) continue;
				out.push({ id, space });
			}
		}
		return out;
	}

	async importWidget(path: string, realm?: HostRealm): Promise<WidgetDefinition> {
		const cache = this.defCacheFor(realm);
		const cached = cache.get(path);
		if (cached) return cached;
		const def = await this.loadModule(path, realm);
		cache.set(path, def);
		return def;
	}

	invalidate(path: string): void {
		this.moduleCache.delete(path);
		this.importCache.delete(path);
		for (const cache of this.realmCaches.values()) cache.delete(path);
		for (const cache of this.realmImportCaches.values()) cache.delete(path);
	}

	/** Pop-out 窗口关闭时释放该 realm 的模块缓存。 */
	releaseRealm(key: string): void {
		this.realmCaches.delete(key);
		this.realmImportCaches.delete(key);
	}

	invalidateAll(): void {
		this.moduleCache.clear();
		this.importCache.clear();
		this.realmCaches.clear();
		this.realmImportCaches.clear();
	}

	private async loadModule(path: string, realm?: HostRealm): Promise<WidgetDefinition> {
		const cache = new Map<string, string>();
		const urls: string[] = [];
		try {
			const code = await this.plugin.app.vault.adapter.read(path);
			const issues = analyzeWidget(code);
			this.issues.set(path, issues);
			if (issues.length > 0) {
				console.warn(`[space-runtime] widget 告警 ${path}:\n- ${issues.join('\n- ')}`);
			}
			const url = await this.buildModule(path, new Set([path]), cache, urls);
			const mod = await importViaScript(url, path, realm?.doc, realm?.win);
			const record = mod as { default?: WidgetDefinition; meta?: WidgetMeta } & Partial<WidgetDefinition>;
			const def = record.default ?? (record as WidgetDefinition);
			// 支持 `export const meta = { ... }` 作为默认导出 meta 的补充（meta 字段优先）。
			if (record.meta && typeof record.meta === 'object') {
				def.meta = { ...record.meta, ...(def.meta ?? {}) };
			}
			if (!def || typeof def.mount !== 'function') {
				throw new Error(`widget 缺少 mount()：${path}`);
			}
			return def;
		} finally {
			for (const created of urls) URL.revokeObjectURL(created);
		}
	}

	/** 供 api.import() 使用：动态加载 vault 内模块（相对 home 根，或绝对路径）。 */
	async importModule(spec: string, realm?: HostRealm): Promise<unknown> {
		const abs = spec.startsWith('/')
			? resolvePath('', spec.replace(/^\/+/, ''))
			: resolvePath(this.homeDir(), spec);
		const target = await this.findModuleFile(abs);
		if (!target) throw new Error(`无法解析模块：${spec}`);
		// 与 importWidget 一致：同一路径在同一次会话内只加载执行一次（保留单例状态、避免重复读盘）。
		const cache = this.importCacheFor(realm);
		const cached = cache.get(target);
		if (cached) return cached;
		const pending = this.loadNamespace(target, realm);
		cache.set(target, pending);
		try {
			return await pending;
		} catch (err) {
			cache.delete(target);
			throw err;
		}
	}

	private async loadNamespace(target: string, realm?: HostRealm): Promise<unknown> {
		const cache = new Map<string, string>();
		const urls: string[] = [];
		try {
			const url = await this.buildModule(target, new Set([target]), cache, urls);
			return await importViaScript(url, target, realm?.doc, realm?.win);
		} finally {
			for (const created of urls) URL.revokeObjectURL(created);
		}
	}

	private async findModuleFile(abs: string): Promise<string | null> {
		const adapter = this.plugin.app.vault.adapter;
		for (const candidate of moduleCandidates(abs)) {
			if (await adapter.exists(candidate)) return candidate;
		}
		return null;
	}

	private async buildModule(
		abs: string,
		stack: Set<string>,
		cache: Map<string, string>,
		urls: string[],
	): Promise<string> {
		const cached = cache.get(abs);
		if (cached) return cached;
		const code = await this.plugin.app.vault.adapter.read(abs);
		const rewritten = await this.rewriteImports(code, abs, stack, cache, urls);
		const url = URL.createObjectURL(new Blob([rewritten], { type: 'text/javascript' }));
		cache.set(abs, url);
		urls.push(url);
		return url;
	}

	private async rewriteImports(
		code: string,
		fromPath: string,
		stack: Set<string>,
		cache: Map<string, string>,
		urls: string[],
	): Promise<string> {
		// 长度保留地屏蔽注释，避免把注释里的 import 示例当成真依赖（字符串/模板保持原样）。
		const source = blankComments(code);
		const fromRe = /(\bfrom\s*)(['"])([^'"]+)\2/g;
		const sideRe = /(\bimport\s*)(['"])([^'"]+)\2/g;

		const resolveAll = async (source: string, regex: RegExp): Promise<string> => {
			const map = new Map<string, string>();
			for (const match of source.matchAll(regex)) {
				const spec = match[3]!;
				if (map.has(spec)) continue;
				map.set(spec, await this.resolveSpecifier(spec, fromPath, stack, cache, urls));
			}
			return source.replace(regex, (_full, prefix: string, quote: string, spec: string) => {
				return `${prefix}${quote}${map.get(spec) ?? spec}${quote}`;
			});
		};

		let out = await resolveAll(source, fromRe);
		out = await resolveAll(out, sideRe);
		return out;
	}

	private async resolveSpecifier(
		spec: string,
		fromPath: string,
		stack: Set<string>,
		cache: Map<string, string>,
		urls: string[],
	): Promise<string> {
		if (/^(https?:|data:|blob:)/i.test(spec)) return spec;
		const fromDir = fromPath.split('/').slice(0, -1).join('/');
		let abs: string;
		if (spec.startsWith('.')) abs = resolvePath(fromDir, spec);
		else if (spec.startsWith('/')) abs = resolvePath('', spec.replace(/^\/+/, ''));
		else abs = resolvePath(this.homeDir(), spec);

		const target = await this.findModuleFile(abs);
		if (!target) {
			throw new Error(`无法解析 import：${fromPath} 中的 "${spec}"（候选：${abs}）`);
		}
		if (stack.has(target)) throw new Error(`循环依赖：${target}`);
		return this.buildModule(target, new Set([...stack, target]), cache, urls);
	}
}

export class WidgetHost implements CanvasAgent {
	private scope = new EffectScope();
	private mounts: MountedWidget[] = [];
	private wraps = new Map<string, HTMLElement>();
	private hostEl: HTMLElement | null = null;
	private container: HTMLElement | null = null;
	private mountTarget: HTMLElement | null = null;
	private layout: SpaceLayout | null = null;
	private flow: FlowLayout | null = null;
	private meta: SpaceMeta = {};
	private observer: ResizeObserver | null = null;
	private placeholder: HTMLElement | null = null;
	private edgeIndicator: HTMLElement | null = null;
	private locked = false;
	private layoutListeners = new Map<string, Set<() => void>>();
	private renderChain: Promise<unknown> = Promise.resolve();
	private closed = false;
	/** 本轮渲染的首次布局不做 FLIP 动画（避免从 (0,0) 飞入）。 */
	private pendingFirstLayout = true;
	/** 正在运行的 FLIP 动画；重排前先取消，避免测量到动画中间位置。 */
	private flipAnims = new Map<string, Animation>();
	/** flow 模式下并排卡片之间的拖动条（布局落定后重建）。 */
	private flowSplitters: HTMLElement[] = [];
	private flowSplitBadge: HTMLElement | null = null;
	private flowSplitterTimer = 0;
	/** 拖拽中不重建拖动条：期间布局持续变化，量到的位置没有意义。 */
	private flowDragging = false;
	/** 缩放手柄拖动中同样不重建拖动条。 */
	private flowResizing = false;
	/** flow 指标变量缓存，避免每次重排都写一遍容器样式。 */
	private flowGapCache = -1;
	private flowPaddingCache = -1;

	constructor(private plugin: KernelPlugin, private ctx: MountContext) {}

	get kind(): CanvasAgent['kind'] {
		return this.ctx.kind;
	}

	getCanvasEl(): HTMLElement | null {
		return this.container;
	}

	getSpaceId(): string {
		return this.ctx.spaceId;
	}

	async requestSize(widgetId: string, req: SizeRequest): Promise<boolean> {
		if (this.ctx.kind !== 'main' || this.locked || !this.container) return false;
		if (this.flow) return this.requestFlowSize(widgetId, req);
		if (!this.layout) return false;
		const rect = this.layout[widgetId];
		if (!rect) return false;
		const grid = gridFor('main');
		let { x, y, w, h } = rect;
		if (req.fill) {
			const viewportH = this.container.clientHeight;
			h = Math.max(
				1,
				Math.floor(
					(viewportH - grid.padding - y * (grid.rowH + grid.gap) + grid.gap) / (grid.rowH + grid.gap),
				),
			);
		}
		if (typeof req.w === 'number') w = req.w;
		if (typeof req.h === 'number') h = req.h;
		if (typeof req.x === 'number') x = req.x;
		if (typeof req.y === 'number') y = req.y;
		if (![x, y, w, h].every((n) => Number.isFinite(n))) return false;
		x = Math.round(x);
		y = Math.round(y);
		w = Math.round(w);
		h = Math.round(h);
		if (w < 1 || h < 1 || w > grid.cols || h > 80) return false;
		if (x < 0 || y < 0 || x + w > grid.cols) return false;
		const next: LayoutRect = { x, y, w, h };
		if (next.x === rect.x && next.y === rect.y && next.w === rect.w && next.h === rect.h) return true;
		for (const [otherId, other] of Object.entries(this.layout)) {
			if (otherId !== widgetId && overlaps(other, next)) return false;
		}
		this.layout[widgetId] = next;
		this.applyRects();
		await this.plugin.commitLayout(this.ctx.spaceId, 'main', this.layout);
		return true;
	}

	/** flow 下 w → colSpan、h → rowSpan；fill = 满宽 + 按可视高固定行数。 */
	private async requestFlowSize(widgetId: string, req: SizeRequest): Promise<boolean> {
		if (!this.flow || !this.container) return false;
		if (!this.flow.order.includes(widgetId)) return false;
		const grid = gridFor('main');
		const prev = this.flow.meta[widgetId] ?? {};
		let span = prev.colSpan ?? flowDefaultSpan(grid.cols);
		let rowSpan = prev.rowSpan;
		let height = prev.height ?? 'auto';
		if (req.fill) {
			span = grid.cols;
			const rows = Math.floor(
				(this.container.clientHeight - grid.padding * 2 + grid.gap) / (grid.rowH + grid.gap),
			);
			rowSpan = Math.max(1, rows);
			height = rowSpan > 1 ? 'fixed' : 'auto';
		}
		if (typeof req.w === 'number') span = req.w;
		if (typeof req.h === 'number') {
			rowSpan = req.h;
			height = req.h > 1 ? 'fixed' : 'auto';
		}
		span = clampSpan(span, grid.cols);
		if (!Number.isFinite(span) || (rowSpan !== undefined && !Number.isFinite(rowSpan))) return false;
		const next = setFlowItem(this.flow, widgetId, { colSpan: span, rowSpan, height }, grid.cols);
		if (JSON.stringify(next.meta[widgetId]) === JSON.stringify(this.flow.meta[widgetId])) return true;
		this.flow = next;
		this.applyFlow(true);
		await this.plugin.commitFlow(this.ctx.spaceId, this.flow);
		return true;
	}

	private gridInfoFor(id: string): GridInfo | null {
		if (this.ctx.kind !== 'main' || !this.container) return null;
		const gridSpec = gridFor('main');
		if (this.flow) {
			const index = this.flow.order.indexOf(id);
			if (index < 0) return null;
			const item = this.flow.meta[id];
			return {
				cols: gridSpec.cols,
				unitW: Math.round(columnWidth('main', this.container.clientWidth)),
				unitH: gridSpec.rowH,
				x: 0,
				y: index,
				w: item?.colSpan ?? flowDefaultSpan(gridSpec.cols),
				h: item?.rowSpan ?? 1,
				viewportW: this.container.clientWidth,
				viewportH: this.container.clientHeight,
			};
		}
		if (!this.layout) return null;
		const rect = this.layout[id];
		if (!rect) return null;
		const grid = gridFor('main');
		const cw = this.container.clientWidth;
		return {
			cols: grid.cols,
			unitW: Math.round(columnWidth('main', cw)),
			unitH: grid.rowH,
			x: rect.x,
			y: rect.y,
			w: rect.w,
			h: rect.h,
			viewportW: cw,
			viewportH: this.container.clientHeight,
		};
	}

	private addLayoutListener(id: string, cb: () => void): () => void {
		let set = this.layoutListeners.get(id);
		if (!set) {
			set = new Set();
			this.layoutListeners.set(id, set);
		}
		set.add(cb);
		return () => {
			const listeners = this.layoutListeners.get(id);
			if (!listeners) return;
			listeners.delete(cb);
			if (listeners.size === 0) this.layoutListeners.delete(id);
		};
	}

	private notifyLayout(): void {
		for (const set of this.layoutListeners.values()) {
			for (const cb of [...set]) {
				try {
					cb();
				} catch (err) {
					console.error('[space-runtime] onLayout 回调失败', err);
				}
			}
		}
	}

	private addMoveSpaceButton(actions: HTMLElement, id: string): void {
		const btn = actions.createEl('button', { cls: 'sr-icon-btn sr-move-space' });
		setIcon(btn, 'folder-input');
		btn.setAttr('aria-label', '移动到其他空间');
		btn.addEventListener('click', (evt) => {
			evt.stopPropagation();
			void this.openMoveSpaceMenu(evt, id);
		});
	}

	/** 「呼出设置」：打开方式 + 录制快捷键（左侧面板只显示已绑定的）。 */
	private addOpenSurfaceButton(actions: HTMLElement, id: string): void {
		const btn = actions.createEl('button', { cls: 'sr-icon-btn sr-open-surface' });
		setIcon(btn, 'app-window');
		btn.setAttr('aria-label', '呼出设置（快捷键/打开方式）');
		btn.addEventListener('click', (evt) => {
			evt.stopPropagation();
			this.plugin.openLauncherEditor(this.ctx.spaceId, id);
		});
	}

	/** 组件定义了 renderSettings 时，在工具条加一个齿轮按钮。 */
	private addSettingsButton(actions: HTMLElement, def: WidgetDefinition, id: string): void {
		if (!def.renderSettings) return;
		const btn = actions.createEl('button', { cls: 'sr-icon-btn sr-widget-settings' });
		setIcon(btn, 'settings');
		btn.setAttr('aria-label', '设置');
		btn.addEventListener('click', (evt) => {
			evt.stopPropagation();
			new WidgetSettingsModal(this.plugin.app, this.plugin, this.ctx, id, def, () => void this.rerender()).open();
		});
	}

	private async openMoveSpaceMenu(evt: MouseEvent, id: string): Promise<void> {
		const entries = await this.plugin.listSpaceEntries();
		const current = this.ctx.spaceId;
		const menu = new Menu();
		let count = 0;
		for (const entry of entries) {
			if (entry.id === current) continue;
			count++;
			menu.addItem((item) =>
				item
					.setTitle(entry.title)
					.setIcon('folder')
					.onClick(() => void this.plugin.moveWidgetToSpace(current, id, entry.id)),
			);
		}
		if (count === 0) menu.addItem((item) => item.setTitle('（没有其他空间）').setDisabled(true));
		menu.showAtMouseEvent(evt);
	}

	private mode(): HostMode {
		if (this.ctx.kind === 'main') return 'canvas';
		if (this.ctx.kind === 'sidebar') return 'sidebar';
		return 'flow';
	}

	private resolveSpaceId(): string {
		return this.ctx.kind === 'codeblock' || this.ctx.kind === 'popout'
			? this.ctx.spaceId
			: this.plugin.navigator.current();
	}

	async render(hostEl: HTMLElement): Promise<void> {
		const run = this.renderChain.then(() => this.doRender(hostEl));
		this.renderChain = run.catch(() => undefined);
		await run;
	}

	private async doRender(hostEl: HTMLElement): Promise<void> {
		if (this.closed) return;
		this.destroy();
		this.scope = new EffectScope();
		this.hostEl = hostEl;
		this.container = hostEl;
		this.pendingFirstLayout = true;
		const spaceId = this.resolveSpaceId();
		this.ctx.spaceId = spaceId;
		hostEl.empty();
		hostEl.dataset.srSpace = spaceId;
		// 容器是新建的，缓存的指标变量已随旧元素一起消失，必须重新写入。
		this.flowGapCache = -1;
		this.flowPaddingCache = -1;

		let files = await this.plugin.loader.listWidgets(spaceId);
		if (this.ctx.onlyWidgetId) {
			// 只保留指定 widget；找不到就为空（下方渲染缺失占位），不再回退成“挂载全部”。
			files = files.filter((file) => basename(file) === this.ctx.onlyWidgetId);
		}
		this.meta = await this.plugin.loader.readSpaceMeta(spaceId);
		this.plugin.reportSpaceTitle(spaceId, this.meta.title ?? '空间');
		if (this.closed || this.hostEl !== hostEl) return;
		const mode = this.mode();

		if (mode === 'canvas') {
			this.locked = Boolean(this.meta.locked);
			const flowMode = this.meta.layoutMode === 'flow';
			this.plugin.reportCanvasState(spaceId, this.locked, flowMode ? 'flow' : 'grid');
			const container = hostEl.createDiv({
				cls: flowMode ? 'sr-canvas sr-canvas-flow' : 'sr-canvas',
			});
			this.container = container;
			if (this.locked) container.addClass('sr-locked-canvas');
			if (container.clientWidth === 0) {
				// 首帧容器尚未布局 → 等一帧，保证 widget 挂载时尺寸正确
				await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
			}

			const available = files.map(basename);
			const sideWidgets = sidebarWidgets(this.meta);
			const hidden = this.meta.hidden ?? [];
			const visible = available.filter((id) => !sideWidgets.includes(id) && !hidden.includes(id));
			if (flowMode) {
				const cols = gridFor('main').cols;
				container.setCssProps({ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` });
				const stored = this.meta.flowLayout;
				const seed =
					stored && (stored.order?.length ?? 0) > 0
						? stored
						: flowFromGrid(this.meta.layout ?? {}, visible, { cols });
				this.flow = normalizeFlow(seed, visible, { cols });
				this.layout = null;
				this.plugin.registerCanvas(this);
			} else {
				this.flow = null;
				if (Object.keys(this.meta.layout ?? {}).length > 0) {
					this.layout = resolveLayout(this.ctx.kind, this.meta.layout ?? {}, available, {
						autoAll: false,
						autoAdd: true,
						exclude: [...sideWidgets, ...hidden],
					});
				} else {
					this.layout = autoPack(this.ctx.kind, this.preferredLayout(visible));
				}
				this.plugin.registerCanvas(this);
			}
			this.observer = new ResizeObserver(() => {
				window.requestAnimationFrame(() => {
					if (this.flow) {
						// FLIP 途中量到的是 transform 中间位置，等动画结束再重建拖动条。
						if (this.flipAnims.size === 0) this.scheduleFlowSplitters();
					} else this.applyRects();
				});
			});
			this.observer.observe(container);
			this.scope.add(() => this.observer?.disconnect());

			for (const file of files) await this.mountFile(file, 'canvas');
			if (this.wraps.size === 0) {
				container.createDiv({ cls: 'sr-drop-hint', text: '把 widget 拖到这里' });
			}
			if (this.flow) this.applyFlow();
			else this.applyRects();
			return;
		}

		if (mode === 'sidebar') {
			hostEl.addClass('sr-sidebar-flow');
			this.plugin.registerCanvas(this);
			const current = this.ctx.sidebar;
			if (!current) {
				hostEl.createDiv({
					cls: 'sr-drop-hint',
					text: '把 widget 拖到窗口右缘 / 用「移到侧栏」，或在标签页右键 → 添加 widget',
				});
				return;
			}
			const cardArea = hostEl.createDiv({ cls: 'sr-sidebar-cards' });
			this.mountTarget = cardArea;
			await this.mountFile(current.file, 'sidebar');
			this.mountTarget = null;
			return;
		}

		hostEl.addClass('sr-host-codeblock');
		if (this.ctx.onlyWidgetId && files.length === 0) {
			const registered = getRegisteredWidget(this.ctx.onlyWidgetId);
			if (registered) {
				const pseudo = `${this.plugin.loader.spaceDir(spaceId)}/widgets/${this.ctx.onlyWidgetId}.js`;
				await this.mountFile(pseudo, 'flow', registered.def);
			} else {
				renderMissingCard(hostEl, {
					title: `未找到组件：${this.ctx.onlyWidgetId}`,
					message: `空间「${spaceId}」下没有 widgets/${this.ctx.onlyWidgetId}.js，也没有插件注册该组件。可在代码块里加 space: <其他空间> 指定来源。`,
				});
			}
			return;
		}
		for (const file of files) await this.mountFile(file, 'flow');
	}

	private placedOnCanvas(id: string): boolean {
		if (this.flow) return this.flow.order.includes(id);
		return Boolean(this.layout && id in this.layout);
	}

	private preferredLayout(ids: string[]): SpaceLayout {
		const size = defaultSize(this.ctx.kind);
		const stored = this.meta.layout ?? {};
		const out: SpaceLayout = {};
		for (const id of ids) {
			const rect = stored[id];
			out[id] = rect ? { ...rect } : { x: 0, y: 0, w: size.w, h: size.h };
		}
		return out;
	}

	private async mountFile(file: string, mode: HostMode, defOverride?: WidgetDefinition): Promise<boolean> {
		const host = this.mountTarget ?? this.container;
		if (!host) return false;
		const wrap = host.createDiv({ cls: 'sr-widget' });
		wrap.dataset.srFile = file;

		let def: WidgetDefinition;
		if (defOverride) {
			def = defOverride;
		} else {
			try {
				def = await this.plugin.loader.importWidget(file, this.ctx.realm);
			} catch (err) {
				const registered = getRegisteredWidget(basename(file));
				if (registered) {
					def = registered.def;
				} else {
					const exists = await this.plugin.app.vault.adapter.exists(file).catch(() => true);
					if (!exists) {
						renderMissingCard(wrap, {
							title: `组件缺失：${basename(file)}`,
							message: `找不到脚本 ${file}，也没有插件注册该组件。绑定与配置仍保留，放回同名文件或注册同名 widget 即可恢复。`,
						});
					} else {
						renderErrorCard(wrap, `加载失败：${basename(file)}`, err);
					}
					return false;
				}
			}
		}
		const id = def.id ?? basename(file);
		if (this.ctx.onlyWidgetId && id !== this.ctx.onlyWidgetId) {
			wrap.remove();
			return false;
		}
		if (mode === 'canvas' && !this.placedOnCanvas(id)) {
			wrap.remove();
			return false;
		}
		wrap.dataset.srWidgetId = id;
		if (mode === 'canvas' && this.flow) wrap.addClass('sr-flow-item');
		if (mode === 'canvas' && this.layout && this.container) {
			const rect = this.layout[id];
			if (rect) applyRect(this.ctx.kind, wrap, this.container.clientWidth, rect);
		}
		if (this.locked) wrap.addClass('sr-locked');
		if (mode === 'sidebar') {
			if (typeof def.aspect === 'number' && def.aspect > 0) {
				wrap.setCssProps({ aspectRatio: String(def.aspect), maxHeight: '100%' });
			} else {
				wrap.setCssProps({ height: '100%' });
			}
		}
		// 语义色也注入到卡片壳上，widget 才能控制卡片外框
		applySemanticColors(wrap);
		this.scope.add(() => removeSemanticColors(wrap));

		const name = this.meta.names?.[id] ?? def.name ?? id;
		const bare = mode === 'canvas' && def.chrome === false;
		if (bare) wrap.addClass('is-bare');

		let body: HTMLElement = wrap;
		if (mode === 'canvas') {
			// 无论是否 is-bare，都建工具条（绝对定位浮层，不占版面）与拖拽/缩放手柄，
			// 保证整页 widget 也能被重命名 / 移动 / 删除 / 拖拽 / 缩放。
			const toolbar = wrap.createDiv({ cls: 'sr-widget-toolbar' });
			const title = toolbar.createSpan({ cls: 'sr-widget-title', text: name });
			title.setAttr('title', '点击重命名');
			title.addEventListener('click', (evt) => {
				evt.stopPropagation();
				inlineRename(title, name, (value) => {
					void this.plugin.renameWidget(this.ctx.spaceId, id, value);
				});
			});
			const actions = toolbar.createDiv({ cls: 'sr-widget-actions' });
			this.addMoveSpaceButton(actions, id);
			this.addSettingsButton(actions, def, id);
			this.addOpenSurfaceButton(actions, id);
			const toSide = actions.createEl('button', { cls: 'sr-icon-btn sr-to-sidebar' });
			setIcon(toSide, 'sidebar');
			toSide.setAttr('aria-label', '移到侧栏');
			toSide.addEventListener('click', (evt) => {
				evt.stopPropagation();
				void this.plugin.moveWidgetToCanvas(this.ctx.spaceId, 'main', 'sidebar', id);
			});
			const del = actions.createEl('button', { cls: 'sr-icon-btn sr-delete-widget' });
			setIcon(del, 'trash-2');
			del.setAttr('aria-label', '从画布移除');
			del.addEventListener('click', (evt) => {
				evt.stopPropagation();
				void this.plugin.removeWidget(this.ctx.spaceId, 'main', id);
			});
			body = wrap.createDiv({ cls: 'sr-widget-body' });
			if (!this.locked) {
				const drag = toolbar.createSpan({ cls: 'sr-drag sr-drag-center', text: '\u22ee\u22ee' });
				drag.setAttr('aria-label', '拖动');
				const rz = wrap.createDiv({ cls: 'sr-resize' });
				rz.setAttr('role', 'button');
				rz.setAttr('tabindex', '0');
				rz.setAttr('aria-label', '调整尺寸（方向键逐格，Esc 取消）');
				this.wireDrag(id, wrap, toolbar, toolbar);
				this.wireResize(id, wrap);
			}
		} else if (mode === 'sidebar') {
			wrap.addClass('sr-sidebar-item');
			const toolbar = wrap.createDiv({ cls: 'sr-widget-toolbar' });
			const title = toolbar.createSpan({ cls: 'sr-widget-title', text: name });
			title.setAttr('title', '点击重命名');
			title.addEventListener('click', (evt) => {
				evt.stopPropagation();
				inlineRename(title, name, (value) => {
					void this.plugin.renameWidget(this.ctx.spaceId, id, value);
				});
			});
			const actions = toolbar.createDiv({ cls: 'sr-widget-actions' });
			this.addMoveSpaceButton(actions, id);
			this.addSettingsButton(actions, def, id);
			this.addOpenSurfaceButton(actions, id);
			const out = actions.createEl('button', { cls: 'sr-move-out', text: '移到主区' });
			out.addEventListener('click', (evt) => {
				evt.stopPropagation();
				void this.plugin.moveWidgetToCanvas(this.ctx.spaceId, 'sidebar', 'main', id);
			});
			const del = actions.createEl('button', { cls: 'sr-icon-btn sr-delete-widget' });
			setIcon(del, 'trash-2');
			del.setAttr('aria-label', '从侧栏移除');
			del.addEventListener('click', (evt) => {
				evt.stopPropagation();
				void this.plugin.removeWidget(this.ctx.spaceId, 'sidebar', id);
			});
			body = wrap.createDiv({ cls: 'sr-widget-body' });
		}

		const bridge: HostBridge = {
			grid: () => this.gridInfoFor(id),
			onLayout: (cb) => this.addLayoutListener(id, cb),
		};
		const wscope = new EffectScope();
		const api = createApi(this.plugin, wscope, body, this.ctx, id, bridge);
		try {
			await def.mount(body, api);
			this.mounts.push({ def, el: body, file, id, scope: wscope });
			this.wraps.set(id, wrap);
			const issues = this.plugin.loader.getIssues(file);
			if (issues.length > 0) {
				const badge = wrap.createDiv({ cls: 'sr-widget-badge' });
				setIcon(badge, 'alert-triangle');
				badge.setAttr('aria-label', `静态检查告警：\n- ${issues.join('\n- ')}`);
			}
			return true;
		} catch (err) {
			wscope.dispose();
			renderErrorCard(body, `运行失败：${id}`, err);
			return false;
		}
	}

	private applyRects(): void {
		if (!this.layout || !this.container) return;
		const cw = this.container.clientWidth;
		const first = this.flipCapture();
		for (const [id, wrap] of this.wraps) {
			const rect = this.layout[id];
			if (rect) applyRect(this.ctx.kind, wrap, cw, rect);
		}
		this.container.setCssProps({
			minHeight: `${containerHeight(this.ctx.kind, this.layout, cw)}px`,
		});
		this.flipPlay(first);
		this.pendingFirstLayout = false;
		this.notifyLayout();
	}

	/** 应用流式布局：顺序 → order，跨度 → grid-column，rowSpan → min-height。 */
	private applyFlow(animate = false): void {
		if (!this.flow || !this.container) return;
		const first = animate ? this.flipCapture() : null;
		this.applyFlowDom();
		this.flipPlay(first);
		this.pendingFirstLayout = false;
		this.notifyLayout();
		// FLIP 期间量到的是 transform 中间位置，等动画落定再摆拖动条；
		// 首帧没有动画时也给字体/内容一点落定时间，避免行缝测量差几像素。
		this.scheduleFlowSplitters(first ? 220 : 350);
	}

	/** 只写 DOM，不测量、不动画；供 applyFlow 与拖拽预览复用。 */
	private applyFlowDom(): void {
		if (!this.flow || !this.container) return;
		const cols = gridFor('main').cols;
		const metrics = getLayoutMetrics();
		if (metrics.gap !== this.flowGapCache || metrics.padding !== this.flowPaddingCache) {
			this.flowGapCache = metrics.gap;
			this.flowPaddingCache = metrics.padding;
			this.container.setCssProps({
				'--sr-flow-gap': `${metrics.gap}px`,
				'--sr-flow-padding': `${metrics.padding}px`,
			});
		}
		const position = new Map(this.flow.order.map((id, index) => [id, index]));
		for (const [id, wrap] of this.wraps) {
			const index = position.get(id);
			if (index === undefined) continue;
			const item = this.flow.meta[id];
			const order = String(index);
			const gridColumn = `span ${clampSpan(item?.colSpan ?? flowDefaultSpan(cols), cols)}`;
			const minHeight = flowMinHeight(item);
			const height = flowHeight(item);
			// 只在真的变了才写，避免每次重排都让整排卡片样式失效。
			if (wrap.style.order !== order) wrap.style.order = order;
			if (wrap.style.gridColumn !== gridColumn) wrap.style.gridColumn = gridColumn;
			if (wrap.style.minHeight !== minHeight) wrap.style.minHeight = minHeight;
			if (wrap.style.height !== height) wrap.style.height = height;
		}
	}

	/**
	 * 拖拽中的实时预览：被拖卡片跟手（transform 幽灵，见 followFlowGhost），
	 * 其余卡片用 FLIP 平滑让位。返回顺序是否真的变了（调用方据此重算幽灵基准）。
	 * 预览期间不发 onLayout：位置还在动，松手提交时才通知一次。
	 */
	private previewFlowOrder(id: string, index: number): boolean {
		if (!this.flow) return false;
		if (index === this.flow.order.indexOf(id)) return false;
		const next = moveInOrder(this.flow.order, id, index);
		const except = new Set([id]);
		const first = this.flipCapture(except);
		this.flow = { ...this.flow, order: next };
		this.applyFlowDom();
		this.flipPlay(first, except, 160);
		return true;
	}

	/** 清掉并排卡片之间的拖动条（布局在变时先撤掉，落定后重建）。 */
	private clearFlowSplitters(): void {
		if (this.flowSplitterTimer) {
			window.clearTimeout(this.flowSplitterTimer);
			this.flowSplitterTimer = 0;
		}
		for (const el of this.flowSplitters) el.remove();
		this.flowSplitters = [];
		this.flowSplitBadge?.remove();
		this.flowSplitBadge = null;
	}

	private scheduleFlowSplitters(delay = 16): void {
		if (this.flowDragging || this.flowResizing) return;
		if (this.flowSplitterTimer) window.clearTimeout(this.flowSplitterTimer);
		this.flowSplitterTimer = window.setTimeout(() => {
			this.flowSplitterTimer = 0;
			this.updateFlowSplitters();
		}, delay);
	}

	/**
	 * 为同一行里紧挨着的卡片对生成竖直拖动条：拖它调整左右两张卡的 colSpan，
	 * 两卡跨度之和保持不变（一行总宽不变）。
	 */
	private updateFlowSplitters(): void {
		this.clearFlowSplitters();
		if (!this.flow || !this.container || this.locked || this.flowDragging || this.flowResizing || this.flow.order.length < 2) {
			return;
		}
		const cols = gridFor('main').cols;
		const gap = getLayoutMetrics().gap;
		const cRect = this.container.getBoundingClientRect();
		const entries: Array<{ id: string; rect: DOMRect; span: number }> = [];
		for (const [id, wrap] of this.wraps) {
			if (!this.flow.order.includes(id)) continue;
			const rect = wrap.getBoundingClientRect();
			if (rect.width < 2 || rect.height < 2) continue;
			entries.push({
				id,
				rect,
				span: clampSpan(this.flow.meta[id]?.colSpan ?? flowDefaultSpan(cols), cols),
			});
		}
		entries.sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
		const rows: Array<typeof entries> = [];
		for (const entry of entries) {
			const row = rows.find((r) => Math.abs(r[0]!.rect.top - entry.rect.top) <= 1.5);
			if (row) row.push(entry);
			else rows.push([entry]);
		}
		rows.sort((a, b) => a[0]!.rect.top - b[0]!.rect.top);
		for (const row of rows) {
			row.sort((a, b) => a.rect.left - b.rect.left);
			for (let i = 0; i < row.length - 1; i++) {
				const left = row[i]!;
				const right = row[i + 1]!;
				const seam = right.rect.left - left.rect.right;
				if (seam < 1 || seam > gap + 8) continue;
				if (left.span + right.span < 3) continue;
				const top = Math.max(left.rect.top, right.rect.top);
				const bottom = Math.min(left.rect.bottom, right.rect.bottom);
				if (bottom - top < 24) continue;
				const width = Math.max(12, seam);
				const el = this.container.createDiv({ cls: 'sr-flow-splitter' });
				el.dataset.axis = 'x';
				el.dataset.left = left.id;
				el.dataset.right = right.id;
				el.setAttr('role', 'separator');
				el.setAttr('aria-orientation', 'vertical');
				el.setAttr('aria-label', '拖动调整左右宽度（Esc 取消）');
				el.setCssProps({
					width: `${width}px`,
					left: `${(left.rect.right + right.rect.left) / 2 - cRect.left - width / 2}px`,
					top: `${top - cRect.top}px`,
					height: `${bottom - top}px`,
				});
				el.addEventListener('pointerdown', (evt) => this.beginFlowSplit(evt, el));
				this.flowSplitters.push(el);
			}
		}
		// 行与行之间的横向拖动条：上下两行平分高度（同一行所有卡片一起变）。
		for (let i = 0; i < rows.length - 1; i++) {
			const upper = rows[i]!;
			const lower = rows[i + 1]!;
			const bottomUpper = Math.max(...upper.map((e) => e.rect.bottom));
			const topLower = Math.min(...lower.map((e) => e.rect.top));
			const seam = topLower - bottomUpper;
			// 行间距可能因卡片 margin/拉伸与 grid gap 差几像素，阈值放宽避免漏掉行缝。
			if (seam < 1 || seam > gap + 8) continue;
			// 横向重叠 = 两行各自横向范围的交集，不能逐卡取 max/min。
			const left = Math.max(Math.min(...upper.map((e) => e.rect.left)), Math.min(...lower.map((e) => e.rect.left)));
			const right = Math.min(Math.max(...upper.map((e) => e.rect.right)), Math.max(...lower.map((e) => e.rect.right)));
			if (right - left < 24) continue;
			const height = Math.max(12, seam);
			const el = this.container.createDiv({ cls: 'sr-flow-splitter sr-flow-splitter-y' });
			el.dataset.axis = 'y';
			el.dataset.top = upper.map((e) => e.id).join('|');
			el.dataset.bottom = lower.map((e) => e.id).join('|');
			el.setAttr('role', 'separator');
			el.setAttr('aria-orientation', 'horizontal');
			el.setAttr('aria-label', '拖动调整上下两行高度（Esc 取消）');
			el.setCssProps({
				left: `${left - cRect.left}px`,
				width: `${right - left}px`,
				top: `${(bottomUpper + topLower) / 2 - cRect.top - height / 2}px`,
				height: `${height}px`,
			});
			el.addEventListener('pointerdown', (evt) => this.beginFlowSplit(evt, el));
			this.flowSplitters.push(el);
		}
	}

	/** 拖动条位置实时跟随（横向改列宽、纵向改行高）。 */
	private repositionFlowSplitters(): void {
		if (!this.container) return;
		const box = this.container.getBoundingClientRect();
		for (const el of this.flowSplitters) {
			if (el.dataset.axis === 'y') {
				const tops = (el.dataset.top ?? '').split('|').filter(Boolean);
				const bottoms = (el.dataset.bottom ?? '').split('|').filter(Boolean);
				const upper = tops.map((id) => this.wraps.get(id)?.getBoundingClientRect()).filter(Boolean) as DOMRect[];
				const lower = bottoms.map((id) => this.wraps.get(id)?.getBoundingClientRect()).filter(Boolean) as DOMRect[];
				if (upper.length === 0 || lower.length === 0) continue;
				const bottomUpper = Math.max(...upper.map((r) => r.bottom));
				const topLower = Math.min(...lower.map((r) => r.top));
				const left = Math.max(Math.min(...upper.map((r) => r.left)), Math.min(...lower.map((r) => r.left)));
				const right = Math.min(Math.max(...upper.map((r) => r.right)), Math.max(...lower.map((r) => r.right)));
				if (right - left < 24) continue;
				const height = Math.max(12, topLower - bottomUpper);
				el.setCssProps({
					left: `${left - box.left}px`,
					width: `${right - left}px`,
					top: `${(bottomUpper + topLower) / 2 - box.top - height / 2}px`,
					height: `${height}px`,
				});
				continue;
			}
			const left = el.dataset.left;
			const right = el.dataset.right;
			if (!left || !right) continue;
			const l = this.wraps.get(left)?.getBoundingClientRect();
			const r = this.wraps.get(right)?.getBoundingClientRect();
			if (!l || !r) continue;
			const width = el.offsetWidth || 12;
			const top = Math.max(l.top, r.top);
			const height = Math.min(l.bottom, r.bottom) - top;
			if (height < 24) continue;
			el.setCssProps({
				left: `${(l.right + r.left) / 2 - box.left - width / 2}px`,
				top: `${top - box.top}px`,
				height: `${height}px`,
			});
		}
	}

	private ensureFlowSplitBadge(): HTMLElement | null {
		if (!this.container) return null;
		if (this.flowSplitBadge?.isConnected) return this.flowSplitBadge;
		this.flowSplitBadge = this.container.createDiv({ cls: 'sr-flow-split-badge' });
		return this.flowSplitBadge;
	}

	private beginFlowSplit(evt: PointerEvent, el: HTMLElement): void {
		if (!this.flow || !this.container || this.locked || this.ctx.kind !== 'main') return;
		if (el.dataset.axis === 'y') this.beginFlowRowSplit(evt, el);
		else this.beginFlowColumnSplit(evt, el);
	}

	/** 列间隙拖动：拖动过程中两卡宽度连续跟手，松手才吸附到整数格。 */
	private beginFlowColumnSplit(evt: PointerEvent, el: HTMLElement): void {
		const leftId = el.dataset.left;
		const rightId = el.dataset.right;
		if (!this.flow || !this.container || !leftId || !rightId) return;
		const lWrap = this.wraps.get(leftId);
		const rWrap = this.wraps.get(rightId);
		if (!lWrap || !rWrap) return;
		evt.preventDefault();
		evt.stopPropagation();
		const cols = gridFor('main').cols;
		const startFlow = this.flow;
		const spanLeft = startFlow.meta[leftId]?.colSpan ?? flowDefaultSpan(cols);
		const spanRight = startFlow.meta[rightId]?.colSpan ?? flowDefaultSpan(cols);
		const sum = spanLeft + spanRight;
		if (sum < 3) return;
		const gap = getLayoutMetrics().gap;
		const colW = (this.container.clientWidth - getLayoutMetrics().padding * 2 - (cols - 1) * gap) / cols;
		const step = Math.max(1, colW + gap);
		const lRect = lWrap.getBoundingClientRect();
		const rRect = rWrap.getBoundingClientRect();
		const pairLeft = lRect.left;
		const leftW0 = lRect.width;
		const rightW0 = rRect.width;
		const total = leftW0 + gap + rightW0;
		const minW = 80;
		let leftW = leftW0;
		let changed = false;
		const spanFor = (width: number): number => Math.min(Math.max(Math.round((width + gap) / step), 1), sum - 1);
		const doc = el.ownerDocument;
		const win = doc.defaultView ?? window;
		el.addClass('is-active');
		this.container.addClass('sr-flow-splitting');
		lWrap.addClass('is-split-preview-x');
		rWrap.addClass('is-split-preview-x');

		const paint = (clientX: number): void => {
			const next = Math.min(Math.max(clientX - pairLeft - gap / 2, minW), total - gap - minW);
			if (Math.abs(next - leftW) < 0.5) return;
			leftW = next;
			changed = true;
			const delta = leftW - leftW0;
			lWrap.setCssProps({ width: `${leftW}px` });
			rWrap.setCssProps({ width: `${rightW0 - delta}px`, transform: `translateX(${delta}px)` });
			this.repositionFlowSplitters();
			const badge = this.ensureFlowSplitBadge();
			const box = this.container!.getBoundingClientRect();
			if (badge) {
				const leftSpan = spanFor(leftW);
				badge.setText(`${leftSpan} / ${sum - leftSpan}`);
				badge.setCssProps({
					left: `${clientX - box.left}px`,
					top: `${lRect.top - box.top + 8}px`,
				});
			}
		};
		const clearPreview = (): void => {
			lWrap.removeClass('is-split-preview-x');
			rWrap.removeClass('is-split-preview-x');
			lWrap.style.removeProperty('width');
			rWrap.style.removeProperty('width');
			rWrap.style.removeProperty('transform');
		};
		let frame = 0;
		let pendingX = 0;
		const teardown = (): void => {
			if (frame) {
				win.cancelAnimationFrame(frame);
				frame = 0;
			}
			win.removeEventListener('pointermove', onMove);
			win.removeEventListener('pointerup', onUp);
			win.removeEventListener('pointercancel', onCancel);
			doc.removeEventListener('keydown', onKey, true);
		};
		const stop = (): void => {
			teardown();
			el.removeClass('is-active');
			this.container?.removeClass('sr-flow-splitting');
			this.flowSplitBadge?.remove();
			this.flowSplitBadge = null;
		};
		const onMove = (move: PointerEvent): void => {
			if (move.pointerId !== evt.pointerId) return;
			pendingX = move.clientX;
			if (frame) return;
			frame = win.requestAnimationFrame(() => {
				frame = 0;
				paint(pendingX);
			});
		};
		const onUp = (up: PointerEvent): void => {
			if (up.pointerId !== evt.pointerId) return;
			paint(up.clientX);
			stop();
			if (!changed) {
				clearPreview();
				this.scheduleFlowSplitters();
				return;
			}
			const before = {
				lw: lWrap.getBoundingClientRect().width,
				rw: rWrap.getBoundingClientRect().width,
				rl: rWrap.getBoundingClientRect().left,
			};
			clearPreview();
			const leftSpan = spanFor(leftW);
			const rightSpan = sum - leftSpan;
			this.flow = setFlowItem(
				setFlowItem(this.flow!, leftId, { colSpan: leftSpan }, cols),
				rightId,
				{ colSpan: rightSpan },
				cols,
			);
			this.applyFlowDom();
			this.settleFlowPair(lWrap, rWrap, before);
			this.scheduleFlowSplitters(180);
			void this.plugin.commitFlow(this.ctx.spaceId, this.flow);
		};
		const onCancel = (ev: PointerEvent): void => {
			if (ev.pointerId !== evt.pointerId) return;
			stop();
			clearPreview();
			this.flow = startFlow;
			this.applyFlowDom();
			this.scheduleFlowSplitters();
		};
		const onKey = (key: KeyboardEvent): void => {
			if (key.key !== 'Escape') return;
			key.preventDefault();
			key.stopPropagation();
			onCancel(evt);
		};
		win.addEventListener('pointermove', onMove);
		win.addEventListener('pointerup', onUp);
		win.addEventListener('pointercancel', onCancel);
		doc.addEventListener('keydown', onKey, true);
		this.scope.add(teardown);
	}

	/** 松手吸附时，用宽度/位移动画把连续宽度过渡到整数格。 */
	private settleFlowPair(
		lWrap: HTMLElement,
		rWrap: HTMLElement,
		before: { lw: number; rw: number; rl: number },
	): void {
		if (this.prefersReducedMotion()) return;
		const lr = lWrap.getBoundingClientRect();
		const rr = rWrap.getBoundingClientRect();
		const options = { duration: 160, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };
		if (Math.abs(before.lw - lr.width) > 1) {
			lWrap.animate([{ width: `${before.lw}px` }, { width: `${lr.width}px` }], options);
		}
		const shift = before.rl - rr.left;
		if (Math.abs(before.rw - rr.width) > 1 || Math.abs(shift) > 1) {
			rWrap.animate(
				[
					{ width: `${before.rw}px`, transform: `translateX(${shift}px)` },
					{ width: `${rr.width}px`, transform: 'none' },
				],
				options,
			);
		}
	}

	/** 行间隙拖动：上下两行一起改高（同一行所有卡片），拖动过程为连续像素。 */
	private beginFlowRowSplit(evt: PointerEvent, el: HTMLElement): void {
		if (!this.flow || !this.container) return;
		const topIds = (el.dataset.top ?? '').split('|').filter(Boolean);
		const bottomIds = (el.dataset.bottom ?? '').split('|').filter(Boolean);
		const topWraps = topIds.map((id) => this.wraps.get(id)).filter(Boolean) as HTMLElement[];
		const bottomWraps = bottomIds.map((id) => this.wraps.get(id)).filter(Boolean) as HTMLElement[];
		if (topWraps.length === 0 || bottomWraps.length === 0) return;
		evt.preventDefault();
		evt.stopPropagation();
		const cols = gridFor('main').cols;
		const startFlow = this.flow;
		const topH = Math.max(...topWraps.map((w) => w.getBoundingClientRect().height));
		const bottomH = Math.max(...bottomWraps.map((w) => w.getBoundingClientRect().height));
		const total = Math.round(topH + bottomH);
		const minH = Math.min(FLOW_MIN_HEIGHT_PX, Math.floor(total / 2));
		const originY = evt.clientY;
		let lastTop = Math.round(topH);
		let changed = false;
		const doc = el.ownerDocument;
		const win = doc.defaultView ?? window;
		el.addClass('is-active');
		this.container.addClass('sr-flow-splitting', 'sr-flow-splitting-y');
		for (const w of topWraps) w.addClass('is-split-preview-y');
		for (const w of bottomWraps) w.addClass('is-split-preview-y');

		const paint = (clientY: number): void => {
			const next = Math.round(
				Math.min(Math.max(topH + (clientY - originY), minH), topH + bottomH - minH),
			);
			if (next === lastTop) return;
			changed = true;
			lastTop = next;
			const bottom = total - next;
			for (const w of topWraps) {
				w.setCssProps({ height: `${next}px` });
			}
			for (const w of bottomWraps) {
				w.setCssProps({ height: `${bottom}px` });
			}
			this.repositionFlowSplitters();
			const badge = this.ensureFlowSplitBadge();
			const rect = el.getBoundingClientRect();
			const box = this.container!.getBoundingClientRect();
			if (badge) {
				badge.setText(`${next} / ${bottom}`);
				badge.setCssProps({
					left: `${rect.left + rect.width / 2 - box.left}px`,
					top: `${rect.top - box.top - 18}px`,
				});
			}
		};
		const clearPreview = (): void => {
			for (const w of [...topWraps, ...bottomWraps]) {
				w.removeClass('is-split-preview-y');
				w.style.removeProperty('height');
			}
		};
		let frame = 0;
		let pendingY = 0;
		const teardown = (): void => {
			if (frame) {
				win.cancelAnimationFrame(frame);
				frame = 0;
			}
			win.removeEventListener('pointermove', onMove);
			win.removeEventListener('pointerup', onUp);
			win.removeEventListener('pointercancel', onCancel);
			doc.removeEventListener('keydown', onKey, true);
		};
		const stop = (): void => {
			teardown();
			el.removeClass('is-active');
			this.container?.removeClass('sr-flow-splitting', 'sr-flow-splitting-y');
			this.flowSplitBadge?.remove();
			this.flowSplitBadge = null;
		};
		const commitRows = (): void => {
			if (!this.flow) return;
			let next = this.flow;
			const topPx = lastTop;
			const bottomPx = total - lastTop;
			for (const id of topIds) {
				next = setFlowItem(next, id, { heightPx: topPx, rowSpan: undefined, height: 'auto' }, cols);
			}
			for (const id of bottomIds) {
				next = setFlowItem(next, id, { heightPx: bottomPx, rowSpan: undefined, height: 'auto' }, cols);
			}
			this.flow = next;
			this.applyFlowDom();
			this.scheduleFlowSplitters();
			void this.plugin.commitFlow(this.ctx.spaceId, this.flow);
		};
		const onMove = (move: PointerEvent): void => {
			if (move.pointerId !== evt.pointerId) return;
			pendingY = move.clientY;
			if (frame) return;
			frame = win.requestAnimationFrame(() => {
				frame = 0;
				paint(pendingY);
			});
		};
		const onUp = (up: PointerEvent): void => {
			if (up.pointerId !== evt.pointerId) return;
			paint(up.clientY);
			stop();
			clearPreview();
			if (changed) commitRows();
			else {
				this.flow = startFlow;
				this.applyFlowDom();
				this.scheduleFlowSplitters();
			}
		};
		const onCancel = (ev: PointerEvent): void => {
			if (ev.pointerId !== evt.pointerId) return;
			stop();
			clearPreview();
			this.flow = startFlow;
			this.applyFlowDom();
			this.scheduleFlowSplitters();
		};
		const onKey = (key: KeyboardEvent): void => {
			if (key.key !== 'Escape') return;
			key.preventDefault();
			key.stopPropagation();
			onCancel(evt);
		};
		win.addEventListener('pointermove', onMove);
		win.addEventListener('pointerup', onUp);
		win.addEventListener('pointercancel', onCancel);
		doc.addEventListener('keydown', onKey, true);
		this.scope.add(teardown);
	}

	/**
	 * 在「移除自己后」的顺序里计算插入下标。
	 * - 有 draggedRect 时用「拖动卡片与目标卡片的最大重叠面积」判断，指针在空隙中不重排；
	 * - rects 用拖拽开始时的冻结几何，避免实时重排后指针下卡片来回跳导致抖动。
	 */
	private flowInsertionIndex(
		clientX: number,
		clientY: number,
		selfId: string,
		rects?: Map<string, DOMRect>,
		draggedRect?: { left: number; top: number; right: number; bottom: number },
	): number {
		if (!this.flow) return 0;
		const rest = this.flow.order.filter((id) => id !== selfId);
		const selfPos = this.flow.order.indexOf(selfId);
		const current = selfPos < 0 ? rest.length : Math.min(selfPos, rest.length);
		if (draggedRect) {
			let index = current;
			let bestArea = 0;
			const draggedCx = (draggedRect.left + draggedRect.right) / 2;
			const draggedCy = (draggedRect.top + draggedRect.bottom) / 2;
			for (let i = 0; i < rest.length; i++) {
				const rect = rects?.get(rest[i]!) ?? this.wraps.get(rest[i]!)?.getBoundingClientRect();
				if (!rect || (rect.width === 0 && rect.height === 0)) continue;
				const w = Math.min(draggedRect.right, rect.right) - Math.max(draggedRect.left, rect.left);
				const h = Math.min(draggedRect.bottom, rect.bottom) - Math.max(draggedRect.top, rect.top);
				const area = Math.max(0, w) * Math.max(0, h);
				if (area <= bestArea) continue;
				bestArea = area;
				const cx = rect.left + rect.width / 2;
				const after = draggedCy > rect.bottom || (draggedCy >= rect.top && draggedCx > cx);
				index = after ? i + 1 : i;
			}
			return bestArea > 4 ? index : current;
		}
		let index = rest.length;
		let best = Infinity;
		for (let i = 0; i < rest.length; i++) {
			const rect = rects?.get(rest[i]!) ?? this.wraps.get(rest[i]!)?.getBoundingClientRect();
			if (!rect || (rect.width === 0 && rect.height === 0)) continue;
			const cx = rect.left + rect.width / 2;
			const cy = rect.top + rect.height / 2;
			const after = clientY > rect.bottom || (clientY >= rect.top && clientX > cx);
			const distance = Math.hypot(clientX - cx, clientY - cy);
			if (distance < best) {
				best = distance;
				index = after ? i + 1 : i;
			}
		}
		return index;
	}

	/**
	 * FLIP 第一步：记录每张卡片当前的视觉位置，并取消上一轮仍在跑的动画。
	 * 先量再取消，才能从中途位置继续滑，而不是先跳回终点。
	 * 返回 null 表示当前不该动画（首帧 / 用户要求减少动态）。
	 */
	private flipCapture(except?: Set<string>): Map<string, DOMRect> | null {
		if (this.pendingFirstLayout || this.prefersReducedMotion()) return null;
		const first = new Map<string, DOMRect>();
		// 先把所有卡片量完再统一取消动画：交替「量一个 / 取消一个」会反复触发同步排版。
		for (const [id, wrap] of this.wraps) first.set(id, wrap.getBoundingClientRect());
		for (const id of this.wraps.keys()) this.cancelFlip(id);
		if (except) for (const id of except) first.delete(id);
		return first;
	}

	private cancelFlip(id: string): void {
		const anim = this.flipAnims.get(id);
		if (!anim) return;
		anim.cancel();
		this.flipAnims.delete(id);
	}

	/** FLIP 第二步：布局变化后，让移动了的卡片从旧位置平滑滑到新位置。 */
	private flipPlay(first: Map<string, DOMRect> | null, except?: Set<string>, duration = 200): void {
		if (!first) return;
		// 先统一量终点，再统一起动画；边量边起也会让每次 getBoundingClientRect 都等样式。
		const after = new Map<string, DOMRect>();
		for (const [id, wrap] of this.wraps) {
			if (except?.has(id) || !first.has(id)) continue;
			after.set(id, wrap.getBoundingClientRect());
		}
		for (const [id, wrap] of this.wraps) {
			const before = first.get(id);
			const end = after.get(id);
			if (!before || !end) continue;
			const dx = before.left - end.left;
			const dy = before.top - end.top;
			if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
			this.cancelFlip(id);
			const anim = wrap.animate(
				[{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
				{ duration, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
			);
			this.flipAnims.set(id, anim);
			anim.addEventListener('finish', () => {
				if (this.flipAnims.get(id) === anim) this.flipAnims.delete(id);
				// 最后一帧动画结束、位置落定后再摆拖动条。
				if (this.flow && this.flipAnims.size === 0) this.scheduleFlowSplitters(0);
			});
		}
	}

	private prefersReducedMotion(): boolean {
		const win = this.container?.ownerDocument.defaultView ?? activeWindow;
		return win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
	}

	private setRect(id: string, rect: LayoutRect): void {
		if (!this.layout) return;
		this.layout = resolveCollisions(this.ctx.kind, { ...this.layout, [id]: rect }, id);
		this.applyRects();
	}

	private wireDrag(id: string, wrap: HTMLElement, toolbar: HTMLElement, handle: HTMLElement): void {
		handle.addEventListener('pointerdown', (evt: PointerEvent) => {
			if (evt.button !== 0 || (!this.layout && !this.flow) || this.locked) return;
			const target = evt.target as HTMLElement | null;
			if (target?.closest('button') || target?.closest('.sr-widget-title') || target?.isContentEditable) {
				return;
			}
			evt.preventDefault();
			evt.stopPropagation();
			const rect = this.layout?.[id] ?? null;
			if (!this.flow && !rect) return;
			// 上一轮布局动画若还在跑，先落定再量，冻结几何才对得上。
			for (const otherId of this.wraps.keys()) this.cancelFlip(otherId);
			const flowStart = this.flow ? [...this.flow.order] : null;
			const flowRects = flowStart ? new Map<string, DOMRect>() : null;
			if (flowRects) {
				for (const [otherId, other] of this.wraps) {
					if (otherId !== id) flowRects.set(otherId, other.getBoundingClientRect());
				}
			}
			const start = wrap.getBoundingClientRect();
			const offsetX = evt.clientX - start.left;
			const offsetY = evt.clientY - start.top;
			const originX = evt.clientX;
			const originY = evt.clientY;
			const draggedAt = (x: number, y: number) => ({
				left: start.left + (x - originX),
				top: start.top + (y - originY),
				right: start.right + (x - originX),
				bottom: start.bottom + (y - originY),
			});
			// 被拖卡片用 transform 幽灵跟手；换槽后重算一次基准，指针移动时不再读 DOM
			// （每次 move 都 getBoundingClientRect 会强制同步布局，是卡顿的主要来源）。
			let ghostX = 0;
			let ghostY = 0;
			let ghostBaseLeft = start.left;
			let ghostBaseTop = start.top;
			const syncGhostBase = (): void => {
				const now = wrap.getBoundingClientRect();
				ghostBaseLeft = now.left - ghostX;
				ghostBaseTop = now.top - ghostY;
			};
			const followFlowGhost = (x: number, y: number): void => {
				ghostX = start.left + (x - originX) - ghostBaseLeft;
				ghostY = start.top + (y - originY) - ghostBaseTop;
				wrap.setCssProps({ transform: `translate(${ghostX}px, ${ghostY}px)` });
			};
			const doc = wrap.ownerDocument;
			const win = doc.defaultView ?? window;
			let started = false;
			let frame = 0;
			let pendingX = 0;
			let pendingY = 0;

			const restoreFlow = (): void => {
				// 先量（含幽灵位移）再清 transform，最后回到原顺序并让所有卡片滑回去。
				wrap.removeClass('sr-dragging');
				toolbar.removeClass('sr-active');
				this.clearPlaceholder();
				if (!this.flow || !flowStart) {
					wrap.setCssProps({ transform: '' });
					return;
				}
				const first = this.flipCapture();
				wrap.setCssProps({ transform: '' });
				this.flow = { ...this.flow, order: flowStart };
				this.applyFlowDom();
				this.flipPlay(first);
				this.pendingFirstLayout = false;
				this.notifyLayout();
				this.scheduleFlowSplitters(first ? 220 : 0);
			};
			const reset = (): void => {
				wrap.removeClass('sr-dragging');
				toolbar.removeClass('sr-active');
				wrap.setCssProps({ transform: '' });
				this.clearPlaceholder();
			};
			const teardown = (): void => {
				if (frame) {
					win.cancelAnimationFrame(frame);
					frame = 0;
				}
				this.flowDragging = false;
				win.removeEventListener('pointermove', onMove);
				win.removeEventListener('pointerup', onUp);
				win.removeEventListener('pointercancel', onCancel);
				doc.removeEventListener('keydown', onKey, true);
			};
			const applyFlowMove = (x: number, y: number): void => {
				const index = this.flowInsertionIndex(x, y, id, flowRects ?? undefined, draggedAt(x, y));
				if (this.previewFlowOrder(id, index)) syncGhostBase();
				followFlowGhost(x, y);
			};
			const onMove = (move: PointerEvent): void => {
				if (move.pointerId !== evt.pointerId) return;
				if (!started) {
					if (Math.hypot(move.clientX - originX, move.clientY - originY) < DRAG_THRESHOLD_PX) return;
					started = true;
					wrap.addClass('sr-dragging');
					toolbar.addClass('sr-active');
					if (this.flow) {
						this.flowDragging = true;
						this.clearFlowSplitters();
					}
				}
				if (this.flow) {
					// 指针事件频率可能远高于帧率：合并到每帧一次，避免重复排版。
					pendingX = move.clientX;
					pendingY = move.clientY;
					if (frame) return;
					frame = win.requestAnimationFrame(() => {
						frame = 0;
						applyFlowMove(pendingX, pendingY);
					});
					return;
				}
				if (!rect) return;
				wrap.setCssProps({ transform: `translate(${move.clientX - originX}px, ${move.clientY - originY}px)` });
				this.updateDropIndicator(move.clientX, move.clientY, rect, offsetX, offsetY);
			};
			const onUp = (up: PointerEvent): void => {
				if (up.pointerId !== evt.pointerId) return;
				teardown();
				if (!started) {
					reset();
					return;
				}
				if (this.flow) {
					void this.finishFlowDrag(
						id,
						up.clientX,
						up.clientY,
						flowRects ?? undefined,
						draggedAt(up.clientX, up.clientY),
					);
					return;
				}
				reset();
				if (rect) void this.finishDrag(id, rect, offsetX, offsetY, up.clientX, up.clientY);
			};
			const onCancel = (ev: PointerEvent): void => {
				if (ev.pointerId !== evt.pointerId) return;
				teardown();
				if (started) restoreFlow();
				else reset();
			};
			const onKey = (key: KeyboardEvent): void => {
				if (key.key !== 'Escape') return;
				key.preventDefault();
				key.stopPropagation();
				teardown();
				if (started) restoreFlow();
				else reset();
			};
			win.addEventListener('pointermove', onMove);
			win.addEventListener('pointerup', onUp);
			win.addEventListener('pointercancel', onCancel);
			doc.addEventListener('keydown', onKey, true);
			this.scope.add(teardown);
		});
	}

	private async finishDrag(
		id: string,
		rect: LayoutRect,
		offsetX: number,
		offsetY: number,
		clientX: number,
		clientY: number,
	): Promise<void> {
		if (!this.container || !this.layout) return;
		const target = this.plugin.hitTestCanvas(clientX, clientY);
		const targetEl = target?.getCanvasEl();
		if (target && targetEl && targetEl !== this.container) {
			await this.plugin.moveWidgetToCanvas(this.ctx.spaceId, this.ctx.kind, target.kind, id);
			return;
		}
		if (this.isEdgeDrop(clientX)) {
			await this.plugin.ensureSidebarOpen();
			await this.plugin.moveWidgetToCanvas(this.ctx.spaceId, this.ctx.kind, 'sidebar', id);
			return;
		}
		const next = snapFromPointer(
			this.ctx.kind,
			this.container.getBoundingClientRect(),
			clientX,
			clientY,
			offsetX,
			offsetY,
			rect.w,
			rect.h,
		);
		this.setRect(id, next);
		await this.plugin.commitLayout(this.ctx.spaceId, this.ctx.kind, this.layout);
	}

	/** 清除拖拽幽灵（transform / 高亮 / 占位），把卡片交还给流式布局。 */
	private releaseFlowGhost(id: string): void {
		const wrap = this.wraps.get(id);
		if (!wrap) return;
		wrap.setCssProps({ transform: '' });
		wrap.removeClass('sr-dragging');
		wrap.querySelector<HTMLElement>('.sr-widget-toolbar.sr-active')?.removeClass('sr-active');
		this.clearPlaceholder();
	}

	private async finishFlowDrag(
		id: string,
		clientX: number,
		clientY: number,
		rects?: Map<string, DOMRect>,
		draggedRect?: { left: number; top: number; right: number; bottom: number },
	): Promise<void> {
		if (!this.container || !this.flow) return;
		const target = this.plugin.hitTestCanvas(clientX, clientY);
		const targetEl = target?.getCanvasEl();
		if (target && targetEl && targetEl !== this.container) {
			this.releaseFlowGhost(id);
			await this.plugin.moveWidgetToCanvas(this.ctx.spaceId, this.ctx.kind, target.kind, id);
			return;
		}
		if (this.isEdgeDrop(clientX)) {
			this.releaseFlowGhost(id);
			await this.plugin.ensureSidebarOpen();
			await this.plugin.moveWidgetToCanvas(this.ctx.spaceId, this.ctx.kind, 'sidebar', id);
			return;
		}
		// 先量当前视觉位置（含幽灵位移），再清除位移落位，最后从旧位置滑到最终槽位。
		const first = this.flipCapture();
		this.releaseFlowGhost(id);
		const index = this.flowInsertionIndex(clientX, clientY, id, rects, draggedRect);
		this.flow = { ...this.flow, order: moveInOrder(this.flow.order, id, index) };
		this.applyFlowDom();
		this.flipPlay(first);
		this.pendingFirstLayout = false;
		this.notifyLayout();
		this.scheduleFlowSplitters(first ? 220 : 0);
		await this.plugin.commitFlow(this.ctx.spaceId, this.flow);
	}

	private wireResize(id: string, wrap: HTMLElement): void {
		const handle = wrap.querySelector('.sr-resize');
		if (!(handle instanceof HTMLElement)) return;

		// 键盘：聚焦手柄后用方向键逐格调整。
		handle.addEventListener('keydown', (evt: KeyboardEvent) => {
			if (this.locked) return;
			const flow = this.flow;
			if (flow) {
				if (evt.key !== 'ArrowLeft' && evt.key !== 'ArrowRight' && evt.key !== 'ArrowUp' && evt.key !== 'ArrowDown') {
					return;
				}
				evt.preventDefault();
				evt.stopPropagation();
				const cols = gridFor('main').cols;
				if (evt.key === 'ArrowLeft' || evt.key === 'ArrowRight') {
					const current = flow.meta[id]?.colSpan ?? flowDefaultSpan(cols);
					const span = current + (evt.key === 'ArrowRight' ? 1 : -1);
					this.flow = setFlowItem(flow, id, { colSpan: span }, cols);
				} else {
					const grid = gridFor('main');
					const step = grid.rowH + grid.gap;
					const current = flow.meta[id]?.heightPx ?? wrap.getBoundingClientRect().height;
					const heightPx = clampHeightPx(current + (evt.key === 'ArrowDown' ? step : -step));
					if (!heightPx) return;
					this.flow = setFlowItem(flow, id, { heightPx, rowSpan: undefined, height: 'auto' }, cols);
				}
				this.applyFlow(true);
				void this.plugin.commitFlow(this.ctx.spaceId, this.flow);
				return;
			}
			if (!this.layout) return;
			const rect = this.layout[id];
			if (!rect) return;
			const steps: Record<string, [number, number]> = {
				ArrowLeft: [-1, 0],
				ArrowRight: [1, 0],
				ArrowUp: [0, -1],
				ArrowDown: [0, 1],
			};
			const delta = steps[evt.key];
			if (!delta) return;
			evt.preventDefault();
			evt.stopPropagation();
			this.setRect(id, { ...rect, w: Math.max(1, rect.w + delta[0]), h: Math.max(1, rect.h + delta[1]) });
			if (this.layout) void this.plugin.commitLayout(this.ctx.spaceId, this.ctx.kind, this.layout);
		});

		handle.addEventListener('pointerdown', (evt: PointerEvent) => {
			if (evt.button !== 0 || !this.container || this.locked) return;
			if (this.flow) {
				this.wireFlowResize(id, evt, wrap);
				return;
			}
			if (!this.layout) return;
			evt.preventDefault();
			evt.stopPropagation();
			const rect = this.layout[id];
			if (!rect) return;
			const containerRect = this.container.getBoundingClientRect();
			const doc = wrap.ownerDocument;
			const win = doc.defaultView ?? window;
			wrap.addClass('sr-resizing');
			const badge = wrap.createDiv({ cls: 'sr-resize-badge' });
			const paint = (w: number, h: number): void => badge.setText(`${w} × ${h}`);
			paint(rect.w, rect.h);

			const restore = (): void => {
				wrap.removeClass('sr-resizing');
				wrap.setCssProps({ width: '', height: '' });
				badge.remove();
				if (this.layout) this.applyRects();
			};
			const teardown = (): void => {
				win.removeEventListener('pointermove', onMove);
				win.removeEventListener('pointerup', onUp);
				win.removeEventListener('pointercancel', onCancel);
				doc.removeEventListener('keydown', onKey, true);
			};
			const onMove = (move: PointerEvent): void => {
				if (move.pointerId !== evt.pointerId) return;
				const px = resizeContinuousPx(this.ctx.kind, containerRect, move.clientX, move.clientY, {
					x: rect.x,
					y: rect.y,
				});
				wrap.setCssProps({ width: `${px.width}px`, height: `${px.height}px` });
				const snap = resizeFromPointer(this.ctx.kind, containerRect, move.clientX, move.clientY, {
					x: rect.x,
					y: rect.y,
				});
				paint(snap.w, snap.h);
			};
			const onUp = (up: PointerEvent): void => {
				if (up.pointerId !== evt.pointerId) return;
				teardown();
				wrap.removeClass('sr-resizing');
				badge.remove();
				const next = resizeFromPointer(this.ctx.kind, containerRect, up.clientX, up.clientY, {
					x: rect.x,
					y: rect.y,
				});
				this.setRect(id, { ...rect, w: next.w, h: next.h });
				if (this.layout) void this.plugin.commitLayout(this.ctx.spaceId, this.ctx.kind, this.layout);
			};
			const onCancel = (ev: PointerEvent): void => {
				if (ev.pointerId !== evt.pointerId) return;
				teardown();
				restore();
			};
			const onKey = (key: KeyboardEvent): void => {
				if (key.key !== 'Escape') return;
				key.preventDefault();
				key.stopPropagation();
				teardown();
				restore();
			};
			win.addEventListener('pointermove', onMove);
			win.addEventListener('pointerup', onUp);
			win.addEventListener('pointercancel', onCancel);
			doc.addEventListener('keydown', onKey, true);
			this.scope.add(teardown);
		});
	}

	/** flow 下的缩放手柄：横向改 colSpan，纵向改连续像素高度（heightPx）。 */
	private wireFlowResize(id: string, evt: PointerEvent, wrap: HTMLElement): void {
		const flow = this.flow;
		if (!this.container || !flow) return;
		evt.preventDefault();
		evt.stopPropagation();
		const containerRect = this.container.getBoundingClientRect();
		const cols = gridFor('main').cols;
		const doc = wrap.ownerDocument;
		const win = doc.defaultView ?? window;
		const startSpan = flow.meta[id]?.colSpan ?? flowDefaultSpan(cols);
		const startH = wrap.getBoundingClientRect().height;
		const originY = evt.clientY;
		let lastSpan = startSpan;
		let lastH = Math.round(startH);
		let changed = false;
		wrap.addClass('sr-resizing');
		const badge = wrap.createDiv({ cls: 'sr-resize-badge' });
		const paint = (): void => badge.setText(`${lastSpan} 格 × ${lastH}px`);
		paint();

		this.flowResizing = true;
		this.clearFlowSplitters();
		let frame = 0;
		let pendingX = 0;
		let pendingY = 0;
		const applyPreview = (clientX: number, clientY: number): void => {
			const span = flowSpanFromPointer(cols, containerRect, clientX);
			const height = clampHeightPx(startH + (clientY - originY)) ?? FLOW_MIN_HEIGHT_PX;
			if (span === lastSpan && height === lastH) return;
			lastSpan = span;
			lastH = height;
			changed = changed || span !== startSpan || Math.abs(height - startH) >= 1;
			wrap.style.gridColumn = `span ${span}`;
			wrap.setCssProps({ height: `${height}px` });
			paint();
		};
		const restore = (): void => {
			this.flowResizing = false;
			wrap.removeClass('sr-resizing');
			badge.remove();
			this.applyFlowDom();
			this.scheduleFlowSplitters();
		};
		const teardown = (): void => {
			if (frame) {
				win.cancelAnimationFrame(frame);
				frame = 0;
			}
			win.removeEventListener('pointermove', onMove);
			win.removeEventListener('pointerup', onUp);
			win.removeEventListener('pointercancel', onCancel);
			doc.removeEventListener('keydown', onKey, true);
		};
		const onMove = (move: PointerEvent): void => {
			if (move.pointerId !== evt.pointerId) return;
			pendingX = move.clientX;
			pendingY = move.clientY;
			if (frame) return;
			frame = win.requestAnimationFrame(() => {
				frame = 0;
				applyPreview(pendingX, pendingY);
			});
		};
		const onUp = (up: PointerEvent): void => {
			if (up.pointerId !== evt.pointerId) return;
			applyPreview(up.clientX, up.clientY);
			teardown();
			this.flowResizing = false;
			wrap.removeClass('sr-resizing');
			badge.remove();
			if (!changed) {
				this.applyFlowDom();
				this.scheduleFlowSplitters();
				return;
			}
			this.flow = setFlowItem(
				flow,
				id,
				{ colSpan: lastSpan, heightPx: lastH, rowSpan: undefined, height: 'auto' },
				cols,
			);
			this.applyFlow(true);
			this.scheduleFlowSplitters(180);
			void this.plugin.commitFlow(this.ctx.spaceId, this.flow);
		};
		const onCancel = (ev: PointerEvent): void => {
			if (ev.pointerId !== evt.pointerId) return;
			teardown();
			restore();
		};
		const onKey = (key: KeyboardEvent): void => {
			if (key.key !== 'Escape') return;
			key.preventDefault();
			key.stopPropagation();
			teardown();
			restore();
		};
		win.addEventListener('pointermove', onMove);
		win.addEventListener('pointerup', onUp);
		win.addEventListener('pointercancel', onCancel);
		doc.addEventListener('keydown', onKey, true);
		this.scope.add(teardown);
	}

	private isEdgeDrop(x: number): boolean {
		const win = this.container?.ownerDocument.defaultView ?? activeWindow;
		return x >= win.innerWidth - EDGE_DROP_PX;
	}

	private updateDropIndicator(
		clientX: number,
		clientY: number,
		rect: LayoutRect,
		offsetX: number,
		offsetY: number,
	): void {
		const target = this.plugin.hitTestCanvas(clientX, clientY);
		const el = target?.getCanvasEl();
		if (!target || !el) {
			if (this.isEdgeDrop(clientX) && !this.plugin.isSidebarOpen()) {
				this.showEdgeIndicator(clientX);
				return;
			}
			this.clearPlaceholder();
			return;
		}
		this.clearEdgeIndicator();
		const wantSidebar = target.kind === 'sidebar';
		const current = this.placeholder;
		const wrongHost = !current || current.parentElement !== el;
		const wrongKind = current?.hasClass('sr-drop-placeholder-sidebar') !== wantSidebar;
		if (wrongHost || wrongKind) {
			this.clearPlaceholder();
			this.placeholder = el.createDiv({
				cls: wantSidebar ? 'sr-drop-placeholder sr-drop-placeholder-sidebar' : 'sr-drop-placeholder',
			});
		}
		el.addClass('sr-drop-active');
		if (!wantSidebar && this.placeholder) {
			const pos = snapFromPointer(
				target.kind,
				el.getBoundingClientRect(),
				clientX,
				clientY,
				offsetX,
				offsetY,
				rect.w,
				rect.h,
			);
			applyRect(target.kind, this.placeholder, el.clientWidth, pos);
		}
	}

	private showEdgeIndicator(x: number): void {
		if (!this.edgeIndicator) {
			const doc = this.container?.ownerDocument ?? activeDocument;
			this.edgeIndicator = doc.body.createDiv({ cls: 'sr-edge-drop' });
		}
		const win = this.edgeIndicator.ownerDocument.defaultView ?? activeWindow;
		this.edgeIndicator.toggleClass('sr-edge-drop-left', x < win.innerWidth / 2);
	}

	private clearEdgeIndicator(): void {
		this.edgeIndicator?.remove();
		this.edgeIndicator = null;
	}

	private clearPlaceholder(): void {
		this.placeholder?.remove();
		this.placeholder = null;
		this.clearEdgeIndicator();
		(this.container?.ownerDocument ?? activeDocument)
			.querySelectorAll('.sr-drop-placeholder, .sr-drop-active')
			.forEach((el) => el.removeClass('sr-drop-active'));
	}

	async rerender(): Promise<void> {
		const host = this.hostEl;
		if (host) await this.render(host);
	}

	/**
	 * 非破坏式刷新：只重挂 `liveRefresh !== false` 的 widget；其余（有瞬时状态的）保留 DOM。
	 * 用于「外部数据变化 / 返回空间视图」的自动刷新，避免整宿主重建丢状态。
	 */
	async refreshLive(): Promise<void> {
		if (this.mode() === 'flow') return;
		for (const mount of [...this.mounts]) {
			if (mount.def.liveRefresh === false) continue;
			await this.remountWidget(mount);
		}
	}

	private async remountWidget(mount: MountedWidget): Promise<void> {
		if (!this.wraps.has(mount.id)) return;
		try {
			await mount.def.unmount?.();
		} catch (err) {
			console.error('[space-runtime] widget unmount failed', mount.file, err);
		}
		mount.scope.dispose();
		this.mounts = this.mounts.filter((m) => m !== mount);
		mount.el.empty();
		const bridge: HostBridge = {
			grid: () => this.gridInfoFor(mount.id),
			onLayout: (cb) => this.addLayoutListener(mount.id, cb),
		};
		const wscope = new EffectScope();
		const api = createApi(this.plugin, wscope, mount.el, this.ctx, mount.id, bridge);
		try {
			await mount.def.mount(mount.el, api);
			this.mounts.push({ def: mount.def, el: mount.el, file: mount.file, id: mount.id, scope: wscope });
		} catch (err) {
			wscope.dispose();
			renderErrorCard(mount.el, `运行失败：${mount.id}`, err);
		}
	}

	private destroy(): void {
		this.plugin.unregisterCanvas(this.ctx.kind);
		this.clearPlaceholder();
		this.clearFlowSplitters();
		for (const mount of [...this.mounts].reverse()) {
			try {
				void mount.def.unmount?.();
			} catch (err) {
				console.error('[space-runtime] widget unmount failed', mount.file, err);
			}
			mount.scope.dispose();
		}
		this.mounts = [];
		for (const anim of this.flipAnims.values()) anim.cancel();
		this.flipAnims.clear();
		this.wraps.clear();
		this.flowDragging = false;
		this.flowResizing = false;
		this.layout = null;
		this.flow = null;
		this.meta = {};
		this.scope.dispose();
		if (this.hostEl) {
			this.hostEl.empty();
			this.hostEl.removeClass('sr-sidebar-flow', 'sr-host-codeblock');
			this.hostEl = null;
		}
		this.container = null;
	}

	dispose(): void {
		this.closed = true;
		this.destroy();
	}
}
