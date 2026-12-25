import { Notice } from 'obsidian';
import { createApi } from './api';
import { EffectScope } from './scope';
import { listRegisteredWidgets, onRegistryChange } from './widget-registry';
import type {
	BackgroundServiceInfo,
	BackgroundServicesHost,
	KernelPlugin,
	WidgetDefinition,
} from './types';

/** 外部插件注册的 widget 没有空间目录，用保留 id 区分。 */
export const PLUGIN_SERVICE_SPACE = '@plugins';

type ServiceStatus = 'running' | 'stopped' | 'error';

interface KnownService {
	key: string;
	spaceId: string;
	id: string;
	name: string;
	source: 'file' | 'plugin';
	provider?: string;
	file?: string;
	def: WidgetDefinition;
	autostart: boolean;
	restartCount: number;
	status: ServiceStatus;
	startTime?: number;
	lastRunTime?: number;
	lastRunDuration?: number;
	lastStatusAt?: number;
	lastStatus?: unknown;
	lastError?: string;
	lastErrorAt?: number;
}

interface RuntimeEntry {
	scope: EffectScope;
	el: HTMLElement;
}

interface DesiredService {
	spaceId: string;
	id: string;
	def: WidgetDefinition;
	file?: string;
	source: 'file' | 'plugin';
	provider?: string;
}

interface AutostartConfig {
	autostart?: boolean;
}

function serviceKey(spaceId: string, id: string): string {
	return `${spaceId}/${id}`;
}

function serviceName(id: string, def: WidgetDefinition): string {
	return def.meta?.name?.trim() || def.name?.trim() || id;
}

function nowMs(): number {
	return Date.now();
}

/**
 * 后台服务注册表：扫描 surfaces.background，维护运行态、统计与自启动配置。
 * UI 只消费 snapshot / API；业务面板不在内核渲染。
 */
export class BackgroundServiceRegistry implements BackgroundServicesHost {
	private known = new Map<string, KnownService>();
	private entries = new Map<string, RuntimeEntry>();
	private listeners = new Set<() => void>();
	private timer = 0;
	private chain: Promise<void> = Promise.resolve();
	private offRegistry: () => void;
	private config: Record<string, AutostartConfig> = {};
	/** 本会话手动启动/停止；重载后清空，自启动只看 services.json。 */
	private manualStarted = new Set<string>();
	private manualStopped = new Set<string>();
	private crashTimes = new Map<string, number[]>();

	constructor(private kernel: KernelPlugin) {
		this.offRegistry = onRegistryChange(() => this.schedule());
	}

	schedule(): void {
		if (this.timer !== 0) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = 0;
			void this.scan();
		}, 150);
	}

	async scan(): Promise<void> {
		const run = this.chain.then(() => this.doScan());
		this.chain = run.catch(() => undefined);
		await run;
	}

	subscribe(cb: () => void): () => void {
		this.listeners.add(cb);
		return () => this.listeners.delete(cb);
	}

	snapshot(): BackgroundServiceInfo[] {
		const list: BackgroundServiceInfo[] = [];
		for (const service of this.known.values()) {
			const running = this.entries.has(service.key);
			const error = service.status === 'error' ? (service.lastError ?? '未知错误') : undefined;
			list.push({
				key: service.key,
				spaceId: service.spaceId,
				id: service.id,
				name: service.name,
				source: service.source,
				provider: service.provider,
				sourcePath: service.file,
				running,
				state: running ? 'running' : service.status === 'error' ? 'error' : 'stopped',
				autostart: service.autostart,
				startTime: service.startTime,
				mountedAt: service.startTime,
				lastRunTime: service.lastRunTime,
				lastRunDuration: service.lastRunDuration,
				restartCount: service.restartCount,
				lastError: service.lastError,
				lastErrorAt: service.lastErrorAt,
				error,
				lastStatusAt: service.lastStatusAt,
				lastStatus: service.lastStatus,
			});
		}
		return list.sort((a, b) => a.spaceId.localeCompare(b.spaceId) || a.id.localeCompare(b.id));
	}

	async start(idOrKey: string): Promise<void> {
		let key = this.resolveKey(idOrKey);
		if (!key) {
			await this.scan();
			key = this.resolveKey(idOrKey);
		}
		if (!key) return;
		const service = this.known.get(key);
		if (!service || this.entries.has(key)) return;
		this.manualStopped.delete(key);
		this.manualStarted.add(key);
		await this.startKnown(service);
		this.notify();
	}

	async stop(idOrKey: string): Promise<void> {
		const key = this.resolveKey(idOrKey);
		if (!key) return;
		const service = this.known.get(key);
		if (!service) return;
		this.manualStarted.delete(key);
		this.manualStopped.add(key);
		const entry = this.entries.get(key);
		if (entry) this.disposeEntry(key, entry);
		service.status = 'stopped';
		service.startTime = undefined;
		this.notify();
	}

	async restart(keyOrId: string): Promise<void> {
		const key = this.resolveKey(keyOrId);
		if (!key) return;
		const service = this.known.get(key);
		if (!service) return;
		const entry = this.entries.get(key);
		if (entry) this.disposeEntry(key, entry);
		service.restartCount += 1;
		service.status = 'stopped';
		service.startTime = undefined;
		this.manualStarted.add(key);
		this.manualStopped.delete(key);
		await this.startKnown(service);
		this.notify();
	}

	async setAutostart(id: string, value: boolean): Promise<void> {
		await this.loadConfig();
		this.config[id] = { ...(this.config[id] ?? {}), autostart: value };
		await this.writeConfig();
		for (const service of this.known.values()) {
			if (service.id === id) service.autostart = value;
		}
		this.notify();
	}

	private resolveKey(idOrKey: string): string | null {
		if (this.known.has(idOrKey)) return idOrKey;
		const matches = [...this.known.values()].filter((service) => service.id === idOrKey);
		if (matches.length === 1) return matches[0]!.key;
		if (matches.length > 1) {
			console.warn(`[space-runtime] 服务 id 重名：${idOrKey}，请使用 key`);
			return matches[0]!.key;
		}
		return null;
	}

	private async doScan(): Promise<void> {
		await this.loadConfig();
		const desired: DesiredService[] = [];
		for (const spaceId of await this.kernel.loader.listSpaces()) {
			for (const file of await this.kernel.loader.listWidgets(spaceId)) {
				const id = (file.split('/').pop() ?? file).replace(/\.(m?js|cjs)$/i, '');
				let def: WidgetDefinition;
				try {
					def = await this.kernel.loader.importWidget(file);
				} catch {
					continue;
				}
				if (!def.surfaces?.background) continue;
				desired.push({ spaceId, id, def, file, source: 'file' });
			}
		}
		for (const entry of listRegisteredWidgets()) {
			if (!entry.def.surfaces?.background) continue;
			desired.push({
				spaceId: PLUGIN_SERVICE_SPACE,
				id: entry.id,
				def: entry.def,
				source: 'plugin',
				provider: entry.provider,
			});
		}

		const seen = new Set<string>();
		for (const item of desired) {
			const key = serviceKey(item.spaceId, item.id);
			seen.add(key);
			let service = this.known.get(key);
			const changed = service !== undefined && service.def !== item.def;
			if (!service) {
				service = {
					key,
					spaceId: item.spaceId,
					id: item.id,
					name: serviceName(item.id, item.def),
					source: item.source,
					provider: item.provider,
					file: item.file,
					def: item.def,
					autostart: this.autostartFor(item.id),
					restartCount: 0,
					status: 'stopped',
				};
				this.known.set(key, service);
			} else {
				service.name = serviceName(item.id, item.def);
				service.source = item.source;
				service.provider = item.provider;
				service.file = item.file;
				service.def = item.def;
				service.autostart = this.autostartFor(item.id);
			}
			if (changed) {
				const entry = this.entries.get(key);
				if (entry) this.disposeEntry(key, entry);
				service.status = 'stopped';
				service.startTime = undefined;
			}
		}

		for (const key of [...this.known.keys()]) {
			if (seen.has(key)) continue;
			const entry = this.entries.get(key);
			if (entry) this.disposeEntry(key, entry);
			this.known.delete(key);
			this.manualStarted.delete(key);
			this.manualStopped.delete(key);
			this.crashTimes.delete(key);
		}

		for (const item of desired) {
			const key = serviceKey(item.spaceId, item.id);
			const service = this.known.get(key);
			if (!service || this.entries.has(key)) continue;
			const shouldStart =
				this.manualStarted.has(key) || (service.autostart && !this.manualStopped.has(key));
			if (shouldStart) {
				await this.startKnown(service);
			} else if (service.status !== 'error') {
				service.status = 'stopped';
			}
		}
		this.notify();
	}

	private async startKnown(service: KnownService): Promise<void> {
		if (this.entries.has(service.key)) return;
		const el = activeDocument.body.createDiv({ cls: 'sr-service-host' });
		el.setCssProps({ display: 'none' });
		const scope = new EffectScope();
		const api = createApi(
			this.kernel,
			scope,
			el,
			{ kind: 'background', spaceId: service.spaceId },
			service.id,
			{ grid: () => null, onLayout: () => () => undefined },
		);
		const emit = api.bus.emit.bind(api.bus);
		api.bus.emit = (event: string, payload?: unknown): void => {
			if (event === 'service:status') {
				service.lastStatus = payload;
				service.lastStatusAt = nowMs();
				if (payload && typeof payload === 'object' && 'error' in payload) {
					const error = (payload as { error?: unknown }).error;
					service.lastError = typeof error === 'string' ? error : String(error);
					service.lastErrorAt = nowMs();
				}
				this.notify();
			}
			emit(event, payload);
		};

		const started = nowMs();
		const perfStart = typeof performance !== 'undefined' ? performance.now() : started;
		try {
			await service.def.mount(el, api);
		} catch (err) {
			scope.dispose();
			el.remove();
			service.lastError = err instanceof Error ? err.message : String(err);
			service.lastErrorAt = nowMs();
			service.status = 'error';
			service.startTime = undefined;
			service.lastRunDuration =
				(typeof performance !== 'undefined' ? performance.now() : nowMs()) - perfStart;
			this.recordCrash(service);
			this.notify();
			return;
		}
		const done = nowMs();
		service.status = 'running';
		service.startTime = started;
		service.lastRunTime = done;
		service.lastRunDuration = (typeof performance !== 'undefined' ? performance.now() : done) - perfStart;
		this.crashTimes.delete(service.key);
		this.entries.set(service.key, { scope, el });
	}

	private recordCrash(service: KnownService): void {
		const now = nowMs();
		const recent = (this.crashTimes.get(service.key) ?? []).filter((time) => now - time <= 5000);
		recent.push(now);
		this.crashTimes.set(service.key, recent);
		if (recent.length < 3 || !service.autostart) return;
		void this.setAutostart(service.id, false).then(() => {
			new Notice(`后台服务「${service.name}」5 秒内连续崩溃 3 次，已关闭自启动。`);
		});
	}

	private disposeEntry(key: string, entry: RuntimeEntry): void {
		const service = this.known.get(key);
		try {
			void service?.def.unmount?.();
		} catch (err) {
			console.error('[space-runtime] 后台服务卸载失败', key, err);
		}
		entry.scope.dispose();
		entry.el.remove();
		this.entries.delete(key);
	}

	private async loadConfig(): Promise<void> {
		const path = `${this.kernel.loader.homeDir()}/system/services.json`;
		const adapter = this.kernel.app.vault.adapter;
		try {
			if (!(await adapter.exists(path))) await adapter.write(path, '{}\n');
			const data = JSON.parse(await adapter.read(path)) as unknown;
			if (!data || typeof data !== 'object' || Array.isArray(data)) {
				this.config = {};
				return;
			}
			const next: Record<string, AutostartConfig> = {};
			for (const [id, value] of Object.entries(data as Record<string, unknown>)) {
				if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
				const autostart = (value as { autostart?: unknown }).autostart;
				next[id] = typeof autostart === 'boolean' ? { autostart } : {};
			}
			this.config = next;
		} catch (err) {
			console.warn('[space-runtime] 读取 system/services.json 失败', err);
			this.config = {};
		}
	}

	private autostartFor(id: string): boolean {
		return this.config[id]?.autostart !== false;
	}

	private async writeConfig(): Promise<void> {
		const path = `${this.kernel.loader.homeDir()}/system/services.json`;
		try {
			await this.kernel.app.vault.adapter.write(path, `${JSON.stringify(this.config, null, '\t')}\n`);
		} catch (err) {
			console.error('[space-runtime] 写入 system/services.json 失败', err);
		}
	}

	private disposeAll(): void {
		for (const key of [...this.entries.keys()]) {
			const entry = this.entries.get(key);
			if (entry) this.disposeEntry(key, entry);
		}
		this.known.clear();
		this.manualStarted.clear();
		this.manualStopped.clear();
		this.crashTimes.clear();
	}

	private notify(): void {
		for (const cb of [...this.listeners]) {
			try {
				cb();
			} catch (err) {
				console.error('[space-runtime] 后台服务面板刷新失败', err);
			}
		}
	}

	dispose(): void {
		if (this.timer !== 0) {
			window.clearTimeout(this.timer);
			this.timer = 0;
		}
		this.disposeAll();
		this.listeners.clear();
		this.offRegistry();
	}
}
