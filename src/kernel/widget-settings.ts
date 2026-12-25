import { Modal, type App } from 'obsidian';
import { widgetPartition } from './api';
import type { KernelPlugin, MountContext, WidgetDefinition, WidgetSettingsContext } from './types';

/** 组件刻度面板（齿轮）：把 def.renderSettings 显示在一个弹窗里，配置读写与 api.settings 同分区。 */
export class WidgetSettingsModal extends Modal {
	constructor(
		app: App,
		private kernel: KernelPlugin,
		private ctx: MountContext,
		private widgetId: string,
		private def: WidgetDefinition,
		private onSaved: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(`设置 · ${this.def.name ?? this.widgetId}`);
		const partition = widgetPartition(this.ctx, this.widgetId);
		const context: WidgetSettingsContext = {
			app: this.app,
			get: <T,>(key: string, defaultValue?: T): T =>
				this.kernel.getWidgetSetting(partition, key, defaultValue) as T,
			set: (key: string, value: unknown): Promise<void> =>
				this.kernel.setWidgetSetting(partition, key, value),
			rerender: () => this.onSaved(),
		};
		this.def.renderSettings?.(this.contentEl, context);
	}

	onClose(): void {
		this.contentEl.empty();
		this.onSaved();
	}
}
