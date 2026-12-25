import { Modal, type App } from 'obsidian';
import type { PermissionRequest } from '../types';

/** 内核自有权限请求弹窗：用于危险操作确认，外部只能调用，不能替换。 */
export function requestPermission(app: App, options: PermissionRequest): Promise<boolean> {
	return new Promise((resolve) => {
		const modal = new Modal(app);
		let settled = false;
		const finish = (value: boolean): void => {
			if (settled) return;
			settled = true;
			resolve(value);
			modal.close();
		};
		modal.modalEl.addClass('sr-permission-modal');
		modal.titleEl.setText(options.title);
		modal.contentEl.createEl('p', { cls: 'sr-permission-body', text: options.body });
		const actions = modal.contentEl.createDiv({ cls: 'sr-permission-actions' });
		const cancel = actions.createEl('button', { cls: 'sr-btn is-secondary', text: options.cancelText ?? '取消' });
		cancel.addEventListener('click', () => finish(false));
		const confirm = actions.createEl('button', {
			cls: `sr-btn ${options.danger === false ? 'is-primary' : 'is-danger'}`,
			text: options.confirmText ?? '确认',
		});
		confirm.addEventListener('click', () => finish(true));
		modal.onClose = (): void => {
			if (!settled) {
				settled = true;
				resolve(false);
			}
			modal.contentEl.empty();
		};
		modal.open();
	});
}
