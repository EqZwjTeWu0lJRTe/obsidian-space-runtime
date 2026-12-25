import { Modal, Setting } from 'obsidian';

export class NewWidgetModal extends Modal {
	private value = '';

	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private onCreate: (id: string) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText('新建 widget');
		const { contentEl } = this;
		contentEl.empty();
		new Setting(contentEl)
			.setName('名称')
			.setDesc('作为文件名与 widget ID（支持中文）')
			.addText((text) => {
				text.setPlaceholder('我的小组件').onChange((value) => {
					this.value = value;
				});
				window.setTimeout(() => text.inputEl.focus(), 0);
				text.inputEl.addEventListener('keydown', (evt) => {
					if (evt.key === 'Enter') {
						evt.preventDefault();
						this.submit();
					}
				});
			});
		new Setting(contentEl).addButton((button) =>
			button
				.setButtonText('创建')
				.setCta()
				.onClick(() => this.submit()),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private submit(): void {
		const id = sanitize(this.value);
		if (id === '') return;
		this.close();
		this.onCreate(id);
	}
}

export function sanitizeWidgetId(value: string): string {
	return value
		.trim()
		.replace(/[\\/:*?"<>|]+/g, '')
		.replace(/\s+/g, '-')
		.replace(/^-+|-+$/g, '');
}

function sanitize(value: string): string {
	return sanitizeWidgetId(value);
}
