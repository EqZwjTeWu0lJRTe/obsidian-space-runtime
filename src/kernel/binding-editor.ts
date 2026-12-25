import { FuzzySuggestModal, Modal, Setting } from 'obsidian';
import type { KernelPlugin, SidebarBinding, SidebarCondition } from './types';
import {
	DEFAULT_SIDEBAR_POSITION,
	SIDEBAR_POSITION_LABELS,
	SIDEBAR_POSITIONS,
	normalizeSidebarPosition,
} from './sidebar-positions';

class PathPickerModal extends FuzzySuggestModal<string> {
	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private onPick: (path: string) => void,
	) {
		super(app);
		this.setPlaceholder('搜索文件 / 文件夹');
	}
	getItems(): string[] {
		return this.app.vault
			.getAllLoadedFiles()
			.map((f) => f.path)
			.filter((p) => p !== '')
			.sort();
	}
	getItemText(item: string): string {
		return item;
	}
	onChooseItem(item: string): void {
		this.onPick(item);
	}
}

const TYPE_LABEL: Record<SidebarCondition['type'], string> = {
	space: '空间',
	file: '文件',
	folder: '文件夹',
	webview: '网页 webview',
	always: '总是',
};

function valueLabel(cond: SidebarCondition): string {
	if (cond.type === 'always') return '总是显示';
	const v = (cond.value ?? '').trim();
	if (v === '') return cond.type === 'webview' ? '任一 webview' : '（未填）';
	return v;
}

export class BindingEditorModal extends Modal {
	private draft: SidebarBinding;
	private spaces: Array<{ id: string; title: string }> = [];

	constructor(
		app: ConstructorParameters<typeof Modal>[0],
		private kernel: KernelPlugin,
		binding: SidebarBinding,
		private onSave: (next: SidebarBinding) => void | Promise<void>,
	) {
		super(app);
		this.draft = { ...binding, conditions: (binding.conditions ?? []).map((c) => ({ ...c })) };
	}

	onOpen(): void {
		this.titleEl.setText(`绑定条件：${this.draft.id}`);
		void this.kernel.listSpaceEntries().then((spaces) => {
			this.spaces = spaces;
			this.render();
		});
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sr-binding-editor');
		contentEl.createDiv({
			cls: 'sr-states-empty',
			text: '任一条件满足时显示（多条件为“或”）。空条件 = 总是显示。',
		});

		new Setting(contentEl)
			.setName('显示位置')
			.setDesc('该 widget 在侧栏的停靠角落。')
			.addDropdown((dd) => {
				for (const pos of SIDEBAR_POSITIONS) dd.addOption(pos, SIDEBAR_POSITION_LABELS[pos]);
				dd.setValue(this.draft.position ?? DEFAULT_SIDEBAR_POSITION).onChange((value) => {
					this.draft.position = normalizeSidebarPosition(value);
				});
			});

		this.draft.conditions.forEach((cond, index) => {
			// 条件类型
			new Setting(contentEl).setName(`条件 ${index + 1} · 类型`).addDropdown((dd) => {
				dd.addOption('space', '空间');
				dd.addOption('file', '文件');
				dd.addOption('folder', '文件夹');
				dd.addOption('webview', '网页 webview');
				dd.addOption('always', '总是');
				dd.setValue(cond.type).onChange((value) => {
					cond.type = value as SidebarCondition['type'];
					if (cond.type === 'always') cond.value = '';
					this.render();
				});
			});

			// 条件值（可见的“选择结果”）
			if (cond.type === 'space') {
				new Setting(contentEl).setName('选择空间').addDropdown((dd) => {
					dd.addOption('', '（选择空间）');
					for (const s of this.spaces) dd.addOption(s.id, `${s.title}（${s.id}）`);
					dd.setValue(cond.value ?? '').onChange((value) => {
						cond.value = value;
						this.updateSummary(index, cond);
					});
				});
			} else if (cond.type === 'file' || cond.type === 'folder') {
				const setting = new Setting(contentEl).setName(cond.type === 'folder' ? '文件夹路径' : '文件路径');
				setting.addText((t) =>
					t.setValue(cond.value ?? '').setPlaceholder('路径').onChange((value) => {
						cond.value = value;
						this.updateSummary(index, cond);
					}),
				);
				setting.addButton((b) =>
					b.setButtonText('选择…').onClick(() =>
						new PathPickerModal(this.app, (path) => {
							cond.value = path;
							this.render();
						}).open(),
					),
				);
			} else if (cond.type === 'webview') {
				const setting = new Setting(contentEl).setName('网址（子串匹配）');
				setting.addText((t) =>
					t.setValue(cond.value ?? '').setPlaceholder('留空 = 任一 webview').onChange((value) => {
						cond.value = value;
						this.updateSummary(index, cond);
					}),
				);
			}

			// 结果行 + 删除
			const result = new Setting(contentEl).setName('结果');
			result.settingEl.addClass('sr-binding-result');
			result.descEl.setText(`${TYPE_LABEL[cond.type]}：${valueLabel(cond)}`);
			result.descEl.dataset.srIndex = String(index);
			result.addExtraButton((b) =>
				b.setIcon('trash-2').setTooltip('删除此条件').onClick(() => {
					this.draft.conditions.splice(index, 1);
					this.render();
				}),
			);
		});

		new Setting(contentEl)
			.addButton((b) =>
				b.setButtonText('添加条件').onClick(() => {
					this.draft.conditions.push({ type: 'space', value: '' });
					this.render();
				}),
			)
			.addButton((b) =>
				b.setButtonText('移除绑定').setWarning().onClick(() => {
					void this.kernel.removeSidebarBinding(this.draft.space, this.draft.id);
					this.close();
				}),
			)
			.addButton((b) =>
				b
					.setButtonText('保存')
					.setCta()
					.onClick(() => {
						void this.onSave(this.draft);
						this.close();
					}),
			);
	}

	/** 只更新对应「结果」行，避免整窗重绘导致输入框失焦。 */
	private updateSummary(index: number, cond: SidebarCondition): void {
		const el = this.contentEl.querySelector(`.sr-binding-result .setting-item-description[data-sr-index="${index}"]`);
		if (el instanceof HTMLElement) el.setText(`${TYPE_LABEL[cond.type]}：${valueLabel(cond)}`);
	}
}
