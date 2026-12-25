import { FuzzySuggestModal, Modal, Setting, setIcon } from 'obsidian';
import { BindingEditorModal } from './binding-editor';
import { SIDEBAR_POSITION_LABELS, normalizeSidebarPosition } from './sidebar-positions';
import type { KernelPlugin, SidebarBinding } from './types';

class WidgetPickerModal extends FuzzySuggestModal<{ id: string; space: string }> {
	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private items: Array<{ id: string; space: string }>,
		private onPick: (item: { id: string; space: string }) => void,
	) {
		super(app);
		this.setPlaceholder('选择要加入侧栏的 widget');
	}
	getItems(): Array<{ id: string; space: string }> {
		return this.items;
	}
	getItemText(item: { id: string; space: string }): string {
		return `${item.id}  ·  ${item.space}`;
	}
	onChooseItem(item: { id: string; space: string }): void {
		this.onPick(item);
	}
}

export class BindingsManagerModal extends Modal {
	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private kernel: KernelPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText('侧栏绑定管理');
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private summary(binding: SidebarBinding): string {
		const conditions = binding.conditions ?? [];
		if (conditions.length === 0) return '总是显示';
		return conditions
			.map((c) =>
				c.type === 'always' ? '总是' : `${c.type === 'space' ? '空间' : c.type === 'file' ? '文件' : c.type === 'folder' ? '文件夹' : '网页'}: ${c.value || '（未填）'}`,
			)
			.join('  或  ');
	}

	private replace(old: SidebarBinding, next: SidebarBinding): SidebarBinding[] {
		return this.kernel
			.getSidebarBindings()
			.map((b) => (b.space === old.space && b.id === old.id ? next : b));
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sr-bindings-manager');
		contentEl.createDiv({
			cls: 'sr-states-empty',
			text: '条件满足时，对应 widget 显示在侧栏（多条件为“或”；无条件 = 总是）。',
		});

		const bindings = this.kernel.getSidebarBindings();
		if (bindings.length === 0) {
			contentEl.createDiv({ cls: 'sr-states-empty', text: '还没有绑定。点下面「添加 widget」。' });
		}

		for (const binding of bindings) {
			const row = contentEl.createDiv({ cls: 'sr-binding-row' });
			const info = row.createDiv({ cls: 'sr-binding-info' });
			info.createDiv({ cls: 'sr-binding-name', text: `${binding.id} · @${binding.space}` });
			info.createDiv({
				cls: 'sr-binding-cond',
				text: `位置 ${SIDEBAR_POSITION_LABELS[normalizeSidebarPosition(binding.position)]} · ${this.summary(binding)}`,
			});

			const actions = row.createDiv({ cls: 'sr-binding-actions' });
			const edit = actions.createEl('button', { cls: 'sr-icon-btn', attr: { 'aria-label': '编辑条件' } });
			setIcon(edit, 'pencil');
			edit.addEventListener('click', () => {
				new BindingEditorModal(this.app, this.kernel, binding, (next) => {
					void this.kernel.setSidebarBindings(this.replace(binding, next)).then(() => this.render());
				}).open();
			});
			const del = actions.createEl('button', {
				cls: 'sr-icon-btn sr-delete-widget',
				attr: { 'aria-label': '移除绑定' },
			});
			setIcon(del, 'trash-2');
			del.addEventListener('click', () => {
				void this.kernel.removeSidebarBinding(binding.space, binding.id).then(() => this.render());
			});
		}

		new Setting(contentEl).addButton((button) =>
			button
				.setButtonText('添加 widget…')
				.setCta()
				.onClick(() => void this.addWidget()),
		);
	}

	private async addWidget(): Promise<void> {
		const items = await this.kernel.loader.listAllWidgets();
		new WidgetPickerModal(this.app, items, (item) => {
			void this.kernel.addSidebarBinding(item.space, item.id).then(() => {
				this.render();
				const created = this.kernel
					.getSidebarBindings()
					.find((b) => b.space === item.space && b.id === item.id);
				if (created) {
					new BindingEditorModal(this.app, this.kernel, created, (next) => {
						void this.kernel.setSidebarBindings(this.replace(created, next)).then(() => this.render());
					}).open();
				}
			});
		}).open();
	}
}
