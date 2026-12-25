import { setIcon } from 'obsidian';

/** 内核自有错误卡片：外部组件无法覆盖（静态打包，不读取 vault 模块）。 */
export function renderErrorCard(el: HTMLElement, title: string, err: unknown): void {
	el.empty();
	const card = el.createDiv({ cls: 'sr-error' });
	card.createDiv({ cls: 'sr-error-title', text: title });
	const message = err instanceof Error ? err.stack ?? err.message : String(err);
	card.createEl('pre', { cls: 'sr-error-body', text: message });
}

/** 引用的 widget 不存在时的友好占位（保留绑定/配置，不报错栈）。 */
export function renderMissingCard(el: HTMLElement, opts: { title: string; message: string; icon?: string }): void {
	el.empty();
	const card = el.createDiv({ cls: 'sr-missing' });
	setIcon(card.createDiv({ cls: 'sr-missing-icon' }), opts.icon ?? 'puzzle');
	card.createDiv({ cls: 'sr-missing-title', text: opts.title });
	card.createDiv({ cls: 'sr-missing-text', text: opts.message });
}
