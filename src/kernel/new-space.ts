import { Modal, Setting } from 'obsidian';

export class NewSpaceModal extends Modal {
	private value = '';

	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private onCreate: (name: string) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText('新建空间');
		const { contentEl } = this;
		contentEl.empty();
		new Setting(contentEl)
			.setName('空间名')
			.setDesc('会作为目录名与空间 ID（支持中文）')
			.addText((text) => {
				text.setPlaceholder('例如：我的项目').onChange((value) => {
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
		const value = this.value.trim();
		if (value === '') return;
		this.close();
		this.onCreate(value);
	}
}
