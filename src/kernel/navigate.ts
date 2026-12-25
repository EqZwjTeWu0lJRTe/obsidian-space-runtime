import type { KernelPlugin } from './types';

export class SpaceNavigator {
	private spaceId: string;
	private listeners = new Set<(id: string) => void>();

	constructor(private plugin: KernelPlugin, initial: string) {
		this.spaceId = initial;
	}

	current(): string {
		return this.spaceId;
	}

	async navigate(spaceId: string): Promise<void> {
		const target = spaceId.trim();
		if (target === '' || target === this.spaceId) return;
		this.spaceId = target;
		this.plugin.settings.lastSpace = target;
		await this.plugin.saveSettings();
		this.emit();
	}

	onChange(cb: (id: string) => void): () => void {
		this.listeners.add(cb);
		return () => this.listeners.delete(cb);
	}

	private emit(): void {
		const id = this.spaceId;
		for (const cb of [...this.listeners]) {
			try {
				cb(id);
			} catch (err) {
				console.error('[space-runtime] space change listener failed', err);
			}
		}
	}
}
