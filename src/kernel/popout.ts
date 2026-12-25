import { ItemView, WorkspaceLeaf, type ViewStateResult } from 'obsidian';
import { WidgetHost } from './loader';
import { renderErrorCard } from './system-ui';
import { realmFor } from './realm';
import type { KernelPlugin } from './types';

export const VIEW_TYPE_WIDGET_POPOUT = 'space-runtime-widget-popout';
export const VIEW_TYPE_WIDGET_TAB = 'space-runtime-widget-tab';

/** 独立系统窗口宿主：单 widget，按该窗口的 document/window 加载与渲染。 */
export class WidgetPopoutView extends ItemView {
	private host: WidgetHost | null = null;
	private cleanups: Array<() => void> = [];
	private disposed = false;
	private viewState: { spaceId?: string; id?: string; title?: string; icon?: string; position?: string } = {};
	private opened = false;
	private realmKey: string | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private kernel: KernelPlugin,
		private readonly viewType: string = VIEW_TYPE_WIDGET_POPOUT,
	) {
		super(leaf);
	}

	getViewType(): string {
		return this.viewType;
	}

	async setState(state: Record<string, unknown>, result: ViewStateResult): Promise<void> {
		this.viewState = {
			spaceId: typeof state.spaceId === 'string' ? state.spaceId : undefined,
			id: typeof state.id === 'string' ? state.id : undefined,
			title: typeof state.title === 'string' ? state.title : undefined,
			icon: typeof state.icon === 'string' ? state.icon : undefined,
			position: typeof state.position === 'string' ? state.position : undefined,
		};
		await super.setState(state, result);
		if (this.opened) await this.mountWidget();
	}

	getState(): Record<string, unknown> {
		return { ...this.viewState };
	}

	getDisplayText(): string {
		return this.viewState.title ?? (this.viewState.id ? `组件 · ${this.viewState.id}` : '空间组件');
	}

	getIcon(): string {
		return this.viewState.icon ?? 'app-window';
	}

	async onOpen(): Promise<void> {
		this.opened = true;
		this.contentEl.addClass('sr-host', 'sr-host-popout');
		await this.mountWidget();
		// setState 可能晚于 onOpen；给它一点时间再判断是否真的缺 id。
		window.setTimeout(() => {
			if (this.disposed || this.host) return;
			if (!this.viewState.id && this.contentEl.querySelector('.sr-empty') === null) {
				this.contentEl.createDiv({ cls: 'sr-empty', text: '缺少组件 id' });
			}
		}, 80);
	}

	private async mountWidget(): Promise<void> {
		if (this.disposed || this.host) return;
		const id = this.viewState.id;
		if (!id) return;
		const spaceId = this.viewState.spaceId ?? this.kernel.navigator.current();
		const doc = this.containerEl.ownerDocument;
		const win = doc.defaultView ?? activeWindow;
		const realm = realmFor(doc, win);
		this.realmKey = realm.key;
		const host = new WidgetHost(this.kernel, {
			kind: 'popout',
			spaceId,
			onlyWidgetId: id,
			realm,
		});
		this.host = host;

		const onWindowGone = (): void => this.dispose();
		win.addEventListener('beforeunload', onWindowGone);
		win.addEventListener('unload', onWindowGone);
		win.addEventListener('pagehide', onWindowGone);
		this.cleanups.push(() => {
			win.removeEventListener('beforeunload', onWindowGone);
			win.removeEventListener('unload', onWindowGone);
			win.removeEventListener('pagehide', onWindowGone);
		});

		try {
			await host.render(this.contentEl);
		} catch (err) {
			console.error('[space-runtime] popout render failed', err);
			renderErrorCard(this.contentEl, '组件加载失败', err);
		}
	}

	private dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const cleanup of this.cleanups) {
			try {
				cleanup();
			} catch (err) {
				console.warn('[space-runtime] popout cleanup failed', err);
			}
		}
		this.cleanups = [];
		this.host?.dispose();
		this.host = null;
		if (this.realmKey) {
			this.kernel.loader.releaseRealm(this.realmKey);
			this.realmKey = null;
		}
	}

	async onClose(): Promise<void> {
		this.dispose();
	}
}
