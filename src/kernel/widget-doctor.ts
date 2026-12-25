import { Modal, setIcon } from 'obsidian';
import type { KernelPlugin } from './types';

export class WidgetDoctorModal extends Modal {
	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private kernel: KernelPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText('Widget 检查');
		void this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async render(): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sr-doctor');

		const results = await this.kernel.analyzeWidgets();
		if (results.length === 0) {
			const ok = contentEl.createDiv({ cls: 'sr-doctor-ok' });
			const icon = ok.createSpan({ cls: 'sr-doctor-ok-icon' });
			setIcon(icon, 'check-circle');
			ok.createSpan({ text: '未发现问题' });
			return;
		}

		contentEl.createDiv({
			cls: 'sr-states-empty',
			text: `发现 ${results.length} 个 widget 有告警：`,
		});
		for (const result of results) {
			const box = contentEl.createDiv({ cls: 'sr-doctor-item' });
			box.createDiv({ cls: 'sr-doctor-file', text: result.file });
			const list = box.createEl('ul', { cls: 'sr-doctor-issues' });
			for (const message of result.issues) list.createEl('li', { text: message });
		}
	}
}
