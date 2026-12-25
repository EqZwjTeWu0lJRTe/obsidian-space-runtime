import { Modal, type App } from 'obsidian';
import { createApi } from './api';
import { renderErrorCard } from './errors';
import { renderLoadingProgress } from './system-ui';
import { EffectScope } from './scope';
import type { KernelPlugin, WidgetDefinition } from './types';

export interface WidgetModalOptions {
	spaceId: string;
	id: string;
	def: WidgetDefinition;
	title?: string;
	width?: number;
	height?: number;
}

/** 用原生 Modal 呼出 widget：移动端自动全屏/底部滑出。 */
export class WidgetModal extends Modal {
	private effectScope = new EffectScope();
	private mounted = false;

	constructor(
		app: App,
		private kernel: KernelPlugin,
		private options: WidgetModalOptions,
	) {
		super(app);
	}

	onOpen(): void {
		const { def, id, spaceId, title, width, height } = this.options;
		this.modalEl.addClass('sr-widget-modal');
		this.titleEl.setText(title ?? def.name ?? id);
		if (typeof width === 'number') {
			this.modalEl.setCssProps({
				width: `${Math.min(width, activeWindow.innerWidth - 32)}px`,
				maxWidth: 'calc(100vw - 32px)',
			});
		}
		const body = this.contentEl.createDiv({ cls: 'sr-modal-body' });
		if (typeof height === 'number') body.setCssProps({ height: `${height}px` });
		const scope = new EffectScope();
		this.effectScope = scope;
		const api = createApi(this.kernel, scope, body, { kind: 'modal', spaceId }, id, {
			grid: () => null,
			onLayout: () => () => undefined,
		});
		this.mounted = true;
		const loading = renderLoadingProgress(body, '加载组件…');
		void Promise.resolve()
			.then(() => def.mount(body, api))
			.then(() => loading.done())
			.catch((err) => {
				loading.done();
				renderErrorCard(body, `运行失败：${id}`, err);
			});
	}

	onClose(): void {
		if (this.mounted) {
			this.mounted = false;
			try {
				void this.options.def.unmount?.();
			} catch (err) {
				console.error('[space-runtime] modal widget unmount failed', this.options.id, err);
			}
		}
		this.effectScope.dispose();
		this.contentEl.empty();
	}
}
