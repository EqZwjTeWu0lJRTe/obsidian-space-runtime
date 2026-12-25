import { Modal, type App } from 'obsidian';
import { EffectScope } from '../scope';
import type { SystemModalOptions, SystemModalRenderApi } from '../types';
import { renderErrorCard } from './error-card';

/** 空壳弹窗：只负责标题/尺寸/清理，内容全部由外部 render 提供。 */
class SystemModalShell extends Modal {
	private effectScope = new EffectScope();

	constructor(app: App, private options: SystemModalOptions) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass('sr-system-modal');
		this.titleEl.setText(this.options.title);
		const width = this.options.width;
		const height = this.options.height;
		this.modalEl.setCssProps({
			width: typeof width === 'number' ? `${Math.min(width, activeWindow.innerWidth - 32)}px` : '',
			height: typeof height === 'number' ? `${Math.min(height, activeWindow.innerHeight - 64)}px` : '',
			maxWidth: 'calc(100vw - 32px)',
			maxHeight: 'calc(100vh - 32px)',
		});
		const body = this.contentEl.createDiv({ cls: 'sr-system-modal-body' });
		if (typeof height === 'number') body.setCssProps({ height: '100%', overflowY: 'auto' });
		const api: SystemModalRenderApi = {
			app: this.app,
			close: () => this.close(),
			setTitle: (title: string) => this.titleEl.setText(title),
			effect: (fn: () => void) => this.effectScope.add(fn),
		};
		void Promise.resolve()
			.then(() => this.options.render(body, api))
			.catch((err) => renderErrorCard(body, '弹窗渲染失败', err));
	}

	onClose(): void {
		this.effectScope.dispose();
		this.contentEl.empty();
	}
}

export function showSystemModal(app: App, options: SystemModalOptions): { close(): void } {
	const modal = new SystemModalShell(app, options);
	modal.open();
	return { close: () => modal.close() };
}
