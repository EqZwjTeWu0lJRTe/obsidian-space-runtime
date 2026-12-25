import { MarkdownRenderChild } from 'obsidian';
import { WidgetHost } from './loader';
import type { KernelPlugin } from './types';

export interface WidgetBlockConfig {
	id?: string;
	space?: string;
}

export function parseWidgetConfig(source: string): WidgetBlockConfig {
	const config: WidgetBlockConfig = {};
	for (const rawLine of source.split('\n')) {
		const line = rawLine.trim();
		if (line === '' || line.startsWith('#')) continue;
		const idx = line.indexOf(':');
		if (idx < 0) continue;
		const key = line.slice(0, idx).trim();
		const value = line
			.slice(idx + 1)
			.trim()
			.replace(/^["']|["']$/g, '');
		if (key === 'id') config.id = value;
		else if (key === 'space') config.space = value;
	}
	return config;
}

export class WidgetRenderChild extends MarkdownRenderChild {
	private host: WidgetHost | null = null;

	constructor(
		containerEl: HTMLElement,
		private kernel: KernelPlugin,
		private config: WidgetBlockConfig,
		private sourcePath: string,
	) {
		super(containerEl);
	}

	onload(): void {
		void this.mountHost();
	}

	private async mountHost(): Promise<void> {
		this.containerEl.addClass('sr-host', 'sr-host-codeblock');
		const spaceId = this.config.space ?? this.kernel.navigator.current();
		this.host = new WidgetHost(this.kernel, {
			kind: 'codeblock',
			spaceId,
			sourcePath: this.sourcePath,
			onlyWidgetId: this.config.id,
		});
		try {
			await this.host.render(this.containerEl);
		} catch (err) {
			console.error('[space-runtime] codeblock widget failed', err);
		}
	}

	onunload(): void {
		this.host?.dispose();
		this.host = null;
	}

	async rerender(): Promise<void> {
		await this.host?.rerender();
	}
}
