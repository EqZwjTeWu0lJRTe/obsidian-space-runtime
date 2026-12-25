import { Notice } from 'obsidian';
import { WidgetModal } from './widget-modal';
import type { Disposable, KernelPlugin, WidgetDefinition, WidgetSurfaces } from './types';

interface Desired {
	spaceId: string;
	id: string;
	file: string;
	def: WidgetDefinition;
	surfaces: WidgetSurfaces;
}

interface Entry extends Desired {
	key: string;
	disposables: Disposable[];
}

function basename(path: string): string {
	const name = path.split('/').pop() ?? path;
	return name.replace(/\.(m?js|cjs)$/i, '');
}

function surfaceKey(spaceId: string, id: string): string {
	return `${spaceId}\u0000${id}`;
}

/**
 * 扫描所有空间 widget 的 `surfaces` 声明，注册命令 / Ribbon。
 * 与加载器解耦：只读 def，文件复制等仍归 widget 自己的服务。
 */
export class SurfaceRegistry {
	private entries = new Map<string, Entry>();
	private timer = 0;

	constructor(private kernel: KernelPlugin) {}

	schedule(): void {
		if (this.timer !== 0) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = 0;
			void this.scan();
		}, 150);
	}

	async scan(): Promise<void> {
		const desired = new Map<string, Desired>();
		for (const spaceId of await this.kernel.loader.listSpaces()) {
			for (const file of await this.kernel.loader.listWidgets(spaceId)) {
				const id = basename(file);
				let def: WidgetDefinition;
				try {
					def = await this.kernel.loader.importWidget(file);
				} catch {
					continue;
				}
				const surfaces = def.surfaces;
				if (!surfaces || (!surfaces.modal && !surfaces.floating)) continue;
				if (!surfaces.command && !surfaces.ribbon) continue;
				desired.set(surfaceKey(spaceId, id), { spaceId, id, file, def, surfaces });
			}
		}

		// 同一 id 在多个空间都有 surfaces 时，标题追加空间名以便区分。
		const idCount = new Map<string, number>();
		for (const item of desired.values()) idCount.set(item.id, (idCount.get(item.id) ?? 0) + 1);

		for (const [key, entry] of [...this.entries]) {
			const next = desired.get(key);
			if (!next) {
				this.remove(key);
				continue;
			}
			if (JSON.stringify(next.surfaces) !== JSON.stringify(entry.surfaces)) {
				this.remove(key);
				continue;
			}
			// 保持注册不变，但刷新 def（文件内容可能已变）。
			entry.def = next.def;
			entry.file = next.file;
		}

		for (const [key, item] of desired) {
			if (this.entries.has(key)) continue;
			this.add(key, item, (idCount.get(item.id) ?? 0) > 1);
		}
	}

	private add(key: string, item: Desired, withSpace: boolean): void {
		const entry: Entry = { ...item, key, disposables: [] };
		const suffix = withSpace ? ` · ${item.spaceId}` : '';
		const open = (): void => this.open(entry);
		const commandId = `surface:${item.spaceId.replace(/[^\w-\u4e00-\u9fa5]/g, '-')}`;
		try {
			if (item.surfaces.command) {
				entry.disposables.push(
					this.kernel.registerWidgetCommand(item.id, {
						id: commandId,
						name: `${item.surfaces.command.name}${suffix}`,
						callback: open,
					}),
				);
			}
			if (item.surfaces.ribbon) {
				entry.disposables.push(
					this.kernel.registerWidgetRibbon(item.id, {
						icon: item.surfaces.ribbon.icon,
						title: `${item.surfaces.ribbon.title ?? item.surfaces.command?.name ?? item.id}${suffix}`,
						callback: open,
					}),
				);
			}
		} catch (err) {
			console.error('[space-runtime] 注册 surface 失败', item.spaceId, item.id, err);
		}
		this.entries.set(key, entry);
	}

	private open(entry: Entry): void {
		const { def, spaceId, id, surfaces } = entry;
		if (surfaces.modal) {
			new WidgetModal(this.kernel.app, this.kernel, {
				spaceId,
				id,
				def,
				title: surfaces.modal.title,
				width: surfaces.modal.width,
				height: surfaces.modal.height,
			}).open();
			return;
		}
		if (surfaces.floating) {
			void this.kernel.openWidgetPopout(spaceId, id);
			return;
		}
		new Notice('该组件没有可呼出的 surface');
	}

	private remove(key: string): void {
		const entry = this.entries.get(key);
		if (!entry) return;
		for (const disposable of entry.disposables) {
			try {
				disposable.dispose();
			} catch (err) {
				console.warn('[space-runtime] 注销 surface 失败', key, err);
			}
		}
		this.entries.delete(key);
	}

	dispose(): void {
		if (this.timer !== 0) {
			window.clearTimeout(this.timer);
			this.timer = 0;
		}
		for (const key of [...this.entries.keys()]) this.remove(key);
	}
}
