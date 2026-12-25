import { App } from 'obsidian';
import { createStyleSheet } from './sheet';
import type { StateDefinition, StateMeta, StateSnapshot } from './types';

interface CustomCssLike {
	setCssEnabledStatus?(name: string, enabled: boolean): void;
	setTheme?(name: string): void;
	theme?: string;
}

interface PluginsApi {
	enabledPlugins?: Set<string>;
	enablePlugin?(id: string): Promise<void>;
	disablePlugin?(id: string): Promise<void>;
}

function pluginsApi(app: App): PluginsApi | null {
	return (app as unknown as { plugins?: PluginsApi }).plugins ?? null;
}

export interface StatesContext {
	app: App;
	selfId: string;
	homeDir(): string;
	readJson<T>(path: string): Promise<T | null>;
	persistActive(id: string): Promise<void>;
	onChange(): void;
}

function basename(path: string): string {
	const name = path.split('/').pop() ?? path;
	return name.replace(/\.json$/i, '');
}

function emptySnapshot(): StateSnapshot {
	return {
		cssVars: {},
		snippetsEnable: [],
		snippetsDisable: [],
		hiddenPaths: [],
		visiblePaths: [],
		hiddenSpaces: [],
		indexPaths: [],
		pluginHints: {},
		hideSidebar: false,
		hideStatusBar: false,
		theme: null,
		workspace: null,
		pluginsDisable: [],
		pluginsEnable: [],
	};
}

function normalize(raw: StateDefinition, id: string): { meta: StateMeta; snapshot: StateSnapshot } {
	const appearance = raw.appearance ?? {};
	const visibility = raw.visibility ?? {};
	const layout = raw.layout ?? {};

	let enable: string[] = [];
	let disable: string[] = [];
	const snippets = appearance.cssSnippets;
	if (Array.isArray(snippets)) {
		enable = snippets.map(String);
	} else if (snippets) {
		enable = (snippets.enable ?? []).map(String);
		disable = (snippets.disable ?? []).map(String);
	} else if (Array.isArray(raw.cssSnippets)) {
		enable = raw.cssSnippets.map(String);
	}

	const snapshot: StateSnapshot = {
		cssVars: { ...(raw.cssVars ?? {}), ...(appearance.cssVars ?? {}) },
		snippetsEnable: enable,
		snippetsDisable: disable,
		hiddenPaths: visibility.hiddenPaths ?? raw.hiddenPaths ?? [],
		visiblePaths: visibility.visiblePaths ?? raw.visiblePaths ?? [],
		hiddenSpaces: visibility.hiddenSpaces ?? [],
		indexPaths: raw.indexPaths ?? [],
		pluginHints: raw.pluginHints ?? {},
		hideSidebar: Boolean(layout.hideSidebar),
		hideStatusBar: Boolean(layout.hideStatusBar),
		theme: appearance.theme ?? null,
		workspace: raw.workspace ?? null,
		pluginsDisable: raw.plugins?.disable ?? [],
		pluginsEnable: raw.plugins?.enable ?? [],
	};

	const meta: StateMeta = {
		id,
		title: raw.title ?? id,
		icon: raw.icon,
		appliesTo: raw.appliesTo,
	};
	return { meta, snapshot };
}

function mergeSnapshot(base: StateSnapshot, state: StateSnapshot): StateSnapshot {
	const pick = <T>(a: T[], b: T[]): T[] => (b.length > 0 ? b : a);
	return {
		cssVars: { ...base.cssVars, ...state.cssVars },
		snippetsEnable: pick(base.snippetsEnable, state.snippetsEnable),
		snippetsDisable: pick(base.snippetsDisable, state.snippetsDisable),
		hiddenPaths: pick(base.hiddenPaths, state.hiddenPaths),
		visiblePaths: pick(base.visiblePaths, state.visiblePaths),
		hiddenSpaces: pick(base.hiddenSpaces, state.hiddenSpaces),
		indexPaths: pick(base.indexPaths, state.indexPaths),
		pluginHints: { ...base.pluginHints, ...state.pluginHints },
		hideSidebar: state.hideSidebar || base.hideSidebar,
		hideStatusBar: state.hideStatusBar || base.hideStatusBar,
		theme: state.theme ?? base.theme,
		workspace: state.workspace ?? base.workspace,
		pluginsDisable: pick(base.pluginsDisable, state.pluginsDisable),
		pluginsEnable: pick(base.pluginsEnable, state.pluginsEnable),
	};
}

export class StatesManager {
	private defs = new Map<string, { meta: StateMeta; snapshot: StateSnapshot }>();
	private raws = new Map<string, StateDefinition>();
	private base = emptySnapshot();
	private currentId: string | null = null;
	private hiddenSpaces = new Set<string>();
	private cleanups: Array<() => void> = [];
	private enabledByUs = new Set<string>();
	private home = '';

	constructor(private ctx: StatesContext) {}

	async init(): Promise<void> {
		this.home = this.ctx.homeDir();
		const raw = await this.ctx.readJson<StateDefinition>(`${this.home}/base-state.json`);
		this.base = raw ? normalize(raw, '_base').snapshot : emptySnapshot();
		await this.rescan();
	}

	async rescan(): Promise<void> {
		this.defs.clear();
		this.raws.clear();
		const dir = `${this.home}/states`;
		const adapter = this.ctx.app.vault.adapter;
		try {
			if (!(await adapter.exists(dir))) return;
			const listing = await adapter.list(dir);
			for (const file of listing.files.filter((f) => /\.json$/i.test(f)).sort()) {
				const raw = await this.ctx.readJson<StateDefinition>(file);
				if (!raw || typeof raw !== 'object') continue;
				const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : basename(file);
				const doc: StateDefinition = { ...raw, id };
				this.raws.set(id, doc);
				this.defs.set(id, normalize(doc, id));
			}
		} catch (err) {
			console.error('[space-runtime] failed to scan states', err);
		}
	}

	list(): StateMeta[] {
		return [...this.defs.values()].map((d) => d.meta).sort((a, b) => a.id.localeCompare(b.id));
	}

	listForSpace(spaceId: string): StateMeta[] {
		return this.list().filter(
			(meta) => !meta.appliesTo || meta.appliesTo.length === 0 || meta.appliesTo.includes(spaceId),
		);
	}

	current(): string | null {
		return this.currentId;
	}

	has(id: string): boolean {
		return this.defs.has(id);
	}

	isSpaceHidden(id: string): boolean {
		return this.hiddenSpaces.has(id);
	}

	async apply(id: string): Promise<void> {
		if (!this.defs.has(id)) await this.rescan();
		const def = this.defs.get(id);
		if (!def) {
			console.warn(`[space-runtime] 未找到状态：${id}`);
			return;
		}
		this.cleanupAll();
		this.applySnapshot(this.base);
		this.applySnapshot(def.snapshot);
		this.currentId = id;
		await this.ctx.persistActive(id);
		this.ctx.onChange();
	}

	async clear(): Promise<void> {
		this.cleanupAll();
		this.applySnapshot(this.base);
		this.currentId = null;
		await this.ctx.persistActive('');
		this.ctx.onChange();
	}

	release(): void {
		this.cleanupAll();
	}

	snapshot(): Record<string, unknown> {
		const merged = this.currentId
			? mergeSnapshot(this.base, this.defs.get(this.currentId)?.snapshot ?? emptySnapshot())
			: this.base;
		return {
			id: this.currentId,
			cssVars: merged.cssVars,
			cssSnippets: merged.snippetsEnable,
			hiddenPaths: merged.hiddenPaths,
			visiblePaths: merged.visiblePaths,
			hiddenSpaces: merged.hiddenSpaces,
			indexPaths: merged.indexPaths,
			pluginHints: merged.pluginHints,
			hideSidebar: merged.hideSidebar,
			hideStatusBar: merged.hideStatusBar,
			theme: merged.theme,
			workspace: merged.workspace,
		};
	}

	getRaw(id: string): StateDefinition | null {
		return this.raws.get(id) ?? null;
	}

	private customCss(): CustomCssLike | null {
		return (this.ctx.app as unknown as { customCss?: CustomCssLike }).customCss ?? null;
	}

	private applyTheme(theme: string | null): void {
		if (!theme) return;
		const customCss = (this.ctx.app as unknown as { customCss?: CustomCssLike }).customCss;
		if (!customCss?.setTheme) return;
		const previous = customCss.theme ?? '';
		try {
			customCss.setTheme(theme);
			this.cleanups.push(() => {
				if (previous) customCss.setTheme?.(previous);
			});
		} catch (err) {
			console.warn('[space-runtime] 切换主题失败', err);
		}
	}

	private applyWorkspace(name: string | null): void {
		if (!name) return;
		const instance = workspacesInstance(this.ctx.app);
		if (!instance?.loadWorkspace) return;
		try {
			instance.loadWorkspace(name);
		} catch (err) {
			console.warn('[space-runtime] 加载工作区布局失败', err);
		}
	}

	private applyPlugins(enable: string[], disable: string[]): void {
		const api = pluginsApi(this.ctx.app);
		if (!api?.enablePlugin || !api?.disablePlugin) return;
		const self = this.ctx.selfId;
		const isEnabled = (id: string): boolean => Boolean(api.enabledPlugins?.has(id));
		const previous = new Map<string, boolean>();

		for (const id of enable) {
			if (id === self || isEnabled(id)) continue;
			previous.set(id, false);
			void api.enablePlugin(id);
		}
		for (const id of disable) {
			if (id === self || !isEnabled(id)) continue;
			previous.set(id, true);
			void api.disablePlugin(id);
		}
		if (previous.size === 0) return;

		this.cleanups.push(() => {
			for (const [id, wasEnabled] of previous) {
				if (id === self) continue;
				if (wasEnabled) void api.enablePlugin?.(id);
				else void api.disablePlugin?.(id);
			}
		});
	}

	private cleanupAll(): void {
		for (let i = this.cleanups.length - 1; i >= 0; i--) {
			try {
				this.cleanups[i]!();
			} catch (err) {
				console.error('[space-runtime] state cleanup failed', err);
			}
		}
		this.cleanups = [];
		this.hiddenSpaces.clear();
		this.enabledByUs.clear();
	}

	private applySnapshot(snap: StateSnapshot): void {
		this.applyCssVars(snap.cssVars);
		this.applyPaths(snap.hiddenPaths, snap.visiblePaths);
		this.applySnippets(snap.snippetsEnable, snap.snippetsDisable);
		for (const space of snap.hiddenSpaces) this.hiddenSpaces.add(space);
		if (snap.hideSidebar) {
			activeDocument.body.addClass('sr-hide-sidebar');
			this.cleanups.push(() => activeDocument.body.removeClass('sr-hide-sidebar'));
		}
		if (snap.hideStatusBar) {
			activeDocument.body.addClass('sr-hide-statusbar');
			this.cleanups.push(() => activeDocument.body.removeClass('sr-hide-statusbar'));
		}
		this.applyTheme(snap.theme);
		this.applyWorkspace(snap.workspace);
		this.applyPlugins(snap.pluginsEnable, snap.pluginsDisable);
	}

	private applyCssVars(vars: Record<string, string>): void {
		const entries = Object.entries(vars).filter(([, value]) => typeof value === 'string');
		if (entries.length === 0) return;
		const sheet = createStyleSheet();
		// 注入到 body（而非 :root）：Obsidian 主题把调色板变量定义在 body 上，
		// 若在 :root 求值，var(--color-*) 会因未定义而使整条自定义属性链失效。
		sheet?.set(`:root,body{${entries.map(([key, value]) => `${key}:${value};`).join('')}}`);
		this.cleanups.push(() => sheet?.remove());
	}

	private applyPaths(hidden: string[], visible: string[]): void {
		const hiddenPaths = hidden.filter((p) => typeof p === 'string' && p !== '');
		const visiblePaths = visible.filter((p) => typeof p === 'string' && p !== '');
		if (hiddenPaths.length === 0 && visiblePaths.length === 0) return;
		activeDocument.body.toggleClass('sr-restrict-paths', visiblePaths.length > 0);
		this.cleanups.push(() => activeDocument.body.removeClass('sr-restrict-paths'));

		const rules: string[] = [];
		for (const path of hiddenPaths) {
			const sel = `[data-path="${cssEscape(path)}"],[data-path^="${cssEscape(path)}/"]`;
			rules.push(`.nav-file${sel},.nav-folder${sel}{display:none!important}`);
		}
		if (visiblePaths.length > 0) {
			const keep = visiblePaths
				.map((path) => `:not([data-path="${cssEscape(path)}"]):not([data-path^="${cssEscape(path)}/"])`)
				.join('');
			rules.push(`.sr-restrict-paths .nav-file${keep}{display:none!important}`);
		}
		const sheet = createStyleSheet();
		sheet?.set(rules.join('\n'));
		this.cleanups.push(() => sheet?.remove());
	}

	private applySnippets(enable: string[], disable: string[]): void {
		const customCss = this.customCss();
		if (!customCss?.setCssEnabledStatus) return;
		for (const raw of enable) {
			const name = raw.replace(/\.css$/i, '');
			if (name === '' || this.enabledByUs.has(name)) continue;
			customCss.setCssEnabledStatus(name, true);
			this.enabledByUs.add(name);
			this.cleanups.push(() => {
				customCss.setCssEnabledStatus?.(name, false);
				this.enabledByUs.delete(name);
			});
		}
		for (const raw of disable) {
			const name = raw.replace(/\.css$/i, '');
			if (name === '') continue;
			customCss.setCssEnabledStatus(name, false);
			this.cleanups.push(() => customCss.setCssEnabledStatus?.(name, true));
		}
	}
}

function cssEscape(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

interface WorkspacesInstance {
	getLayouts?(): Record<string, unknown>;
	loadWorkspace?(name: string): void;
}

export function workspacesInstance(app: App): WorkspacesInstance | null {
	const internal = (
		app as unknown as {
			internalPlugins?: { getPluginById?(id: string): { instance?: unknown } | null };
		}
	).internalPlugins;
	const instance = internal?.getPluginById?.('workspaces')?.instance;
	return (instance as WorkspacesInstance | undefined) ?? null;
}
