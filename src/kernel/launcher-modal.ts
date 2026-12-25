import { Modal, Notice, Setting, type App } from 'obsidian';
import { buildWidgetPreview } from './widget-preview';
import { normalizeWidgetMeta } from './widget-meta';
import { formatHotkey } from './launcher';
import type { KernelPlugin, LauncherConfig, LauncherMode, WidgetDefinition } from './types';

/** 每个组件的「快捷呼出」设置：打开方式 + 录制快捷键。 */
export class WidgetLauncherModal extends Modal {
	private def: WidgetDefinition | null = null;
	private mode: LauncherMode;
	private hotkey: string;
	private error = '';

	constructor(
		app: App,
		private kernel: KernelPlugin,
		private spaceId: string,
		private widgetId: string,
	) {
		super(app);
		const key = `${spaceId}/${widgetId}`;
		const existing = kernel.getLaunchers()[key];
		this.mode = existing?.mode ?? 'modal';
		this.hotkey = existing?.hotkey ?? '';
	}

	onOpen(): void {
		this.titleEl.setText(`呼出设置 · ${this.widgetId}`);
		void this.load();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async load(): Promise<void> {
		const file = `${this.kernel.loader.spaceDir(this.spaceId)}/widgets/${this.widgetId}.js`;
		try {
			this.def = await this.kernel.loader.importWidget(file);
			if (!this.hotkey && this.def.surfaces?.floating && !this.def.surfaces?.modal) this.mode = 'popout';
		} catch {
			/* 缺失：仍显示设置 */
		}
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sr-launcher-modal');

		const meta = this.def ? normalizeWidgetMeta(this.def, this.widgetId) : null;
		const head = contentEl.createDiv({ cls: 'sr-launcher-head' });
		const thumb = head.createDiv({ cls: 'sr-launcher-thumb' });
		buildWidgetPreview(thumb, meta?.previewType ?? 'text');
		const info = head.createDiv({ cls: 'sr-launcher-info' });
		info.createDiv({ cls: 'sr-launcher-name', text: meta?.name ?? this.widgetId });
		info.createDiv({ cls: 'sr-launcher-space', text: `空间：${this.spaceId} · ${this.widgetId}` });

		new Setting(contentEl)
			.setName('打开方式')
			.setDesc('触发快捷键或点击左侧面板按钮时，以哪种容器打开。')
			.addDropdown((dd) => {
				dd.addOption('modal', '模态框');
				dd.addOption('tab', '标签页');
				dd.addOption('popout', '独立窗口');
				dd.setValue(this.mode).onChange((value) => {
					this.mode = value === 'tab' ? 'tab' : value === 'popout' ? 'popout' : 'modal';
				});
			});

		const hotkeySetting = new Setting(contentEl)
			.setName('快捷键')
			.setDesc('点击下方区域后按下组合键；只有绑定了快捷键的组件才会出现在左侧面板。');
		const recorder = hotkeySetting.controlEl.createDiv({
			cls: 'sr-hotkey-recorder',
			attr: { tabindex: '0', role: 'button', 'aria-label': '录制快捷键' },
		});
		const paint = (): void => {
			recorder.setText(this.hotkey ? formatHotkey(this.hotkey) : '点击后按下快捷键…');
			recorder.toggleClass('is-set', this.hotkey !== '');
			recorder.toggleClass('is-error', this.error !== '');
			recorder.setAttr('title', this.error || '录制快捷键');
		};
		paint();
		recorder.addEventListener('click', () => recorder.focus());
		recorder.addEventListener('keydown', (ev) => this.captureHotkey(ev, paint));
		hotkeySetting.addExtraButton((b) =>
			b.setIcon('trash-2').setTooltip('清除快捷键').onClick(() => {
				this.hotkey = '';
				this.error = '';
				paint();
			}),
		);

		if (this.error) contentEl.createDiv({ cls: 'sr-launcher-error', text: this.error });
		contentEl.createDiv({
			cls: 'sr-launcher-hint',
			text: '左侧面板只显示已绑定快捷键的组件；鼠标悬停会显示缩略图与所在空间。',
		});

		new Setting(contentEl)
			.addButton((b) =>
				b.setButtonText('测试呼出').onClick(() => {
					this.close();
					this.openByMode();
				}),
			)
			.addButton((b) =>
				b.setButtonText('移除呼出').setWarning().onClick(() => {
					void this.kernel.setLauncher(this.spaceId, this.widgetId, null).then(() => this.close());
				}),
			)
			.addButton((b) => b.setButtonText('取消').onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText('保存')
					.setCta()
					.onClick(() => void this.save()),
			);
	}

	private captureHotkey(ev: KeyboardEvent, paint: () => void): void {
		ev.preventDefault();
		ev.stopPropagation();
		if (['Control', 'Meta', 'Alt', 'Shift'].includes(ev.key)) return;
		const parts: string[] = [];
		if (ev.ctrlKey || ev.metaKey) parts.push('Mod');
		if (ev.altKey) parts.push('Alt');
		if (ev.shiftKey) parts.push('Shift');
		const key = ev.key === ' ' ? 'Space' : ev.key.length === 1 ? ev.key.toUpperCase() : ev.key;
		const isFunctionKey = /^F([1-9]|1[0-2])$/.test(key);
		if (parts.length === 0 && !isFunctionKey) {
			this.error = '请包含 Ctrl/Cmd 或 Alt（或 F1–F12）';
			paint();
			return;
		}
		this.hotkey = [...parts, key].join('+');
		this.error = '';
		paint();
	}

	private findConflict(): string | null {
		if (!this.hotkey) return null;
		const self = `${this.spaceId}/${this.widgetId}`;
		for (const [key, config] of Object.entries(this.kernel.getLaunchers())) {
			if (key !== self && config.hotkey === this.hotkey) return key;
		}
		return null;
	}

	private async save(): Promise<void> {
		const conflict = this.findConflict();
		if (conflict) {
			new Notice(`该快捷键已被 ${conflict} 使用`);
			return;
		}
		const config: LauncherConfig = { mode: this.mode, hotkey: this.hotkey };
		await this.kernel.setLauncher(this.spaceId, this.widgetId, config);
		new Notice(this.hotkey ? `已绑定 ${formatHotkey(this.hotkey)}` : '已保存（未绑定快捷键）');
		this.close();
	}

	private openByMode(): void {
		if (this.mode === 'modal') void this.kernel.openWidgetModal(this.spaceId, this.widgetId);
		else if (this.mode === 'tab') void this.kernel.openWidgetTab(this.spaceId, this.widgetId);
		else void this.kernel.openWidgetPopout(this.spaceId, this.widgetId);
	}
}
