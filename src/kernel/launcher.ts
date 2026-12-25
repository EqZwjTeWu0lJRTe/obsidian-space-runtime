import { Platform } from 'obsidian';
import { buildWidgetPreview } from './widget-preview';
import { normalizeWidgetMeta } from './widget-meta';
import type { KernelPlugin, LauncherConfig, WidgetDefinition } from './types';

interface Entry {
	key: string;
	spaceId: string;
	id: string;
	def: WidgetDefinition;
	config: LauncherConfig;
}

const isMac = Platform.isMacOS;

export function formatHotkey(combo: string): string {
	if (!combo) return '未绑定';
	return combo
		.split('+')
		.map((part) => {
			if (part === 'Mod') return isMac ? '⌘' : 'Ctrl';
			if (part === 'Alt') return isMac ? '⌥' : 'Alt';
			if (part === 'Shift') return isMac ? '⇧' : 'Shift';
			return part;
		})
		.join('+');
}

function normalizeKey(key: string): string {
	if (key === ' ') return 'Space';
	if (key.length === 1) return key.toUpperCase();
	return key;
}

function comboMatches(combo: string, ev: KeyboardEvent): boolean {
	const parts = combo.split('+');
	const main = parts.pop();
	if (!main) return false;
	const wantMod = parts.includes('Mod');
	const wantAlt = parts.includes('Alt');
	const wantShift = parts.includes('Shift');
	const mod = ev.ctrlKey || ev.metaKey;
	return (
		wantMod === mod &&
		wantAlt === ev.altKey &&
		wantShift === ev.shiftKey &&
		main === normalizeKey(ev.key)
	);
}

/** 快捷呼出：全局快捷键 + 左侧「一个按钮」悬停列出所有已绑定组件。 */
export class LauncherRegistry {
	private entries = new Map<string, Entry>();
	private button: { el: HTMLElement; dispose: () => void } | null = null;
	private flyout: HTMLElement | null = null;
	private showTimer = 0;
	private hideTimer = 0;

	constructor(private kernel: KernelPlugin) {
		window.addEventListener('keydown', this.onKeyDown, true);
	}

	async refresh(): Promise<void> {
		this.hideList();
		this.entries.clear();
		for (const [key, config] of Object.entries(this.kernel.getLaunchers())) {
			if (!config.hotkey) continue; // 只列已绑定快捷键的组件
			const slash = key.indexOf('/');
			if (slash <= 0) continue;
			const spaceId = key.slice(0, slash);
			const id = key.slice(slash + 1);
			const file = `${this.kernel.loader.spaceDir(spaceId)}/widgets/${id}.js`;
			let def: WidgetDefinition;
			try {
				def = await this.kernel.loader.importWidget(file);
			} catch {
				continue;
			}
			this.entries.set(key, { key, spaceId, id, def, config });
		}
		this.syncButton();
	}

	private syncButton(): void {
		const count = this.entries.size;
		if (count === 0) {
			if (this.button) {
				this.button.el.removeEventListener('mouseenter', this.showList);
				this.button.el.removeEventListener('mouseleave', this.scheduleHide);
				this.button.dispose();
				this.button = null;
			}
			return;
		}
		if (this.button) {
			this.button.el.setAttr('title', `快捷呼出（${count}）`);
			this.button.el.setAttr('aria-label', `快捷呼出（${count}）`);
			return;
		}
		this.button = this.kernel.registerLauncherButton({
			icon: 'zap',
			title: `快捷呼出（${count}）`,
			callback: () => this.showList(),
		});
		this.button.el.addEventListener('mouseenter', this.showList);
		this.button.el.addEventListener('mouseleave', this.scheduleHide);
	}

	private onKeyDown = (ev: KeyboardEvent): void => {
		if (ev.repeat) return;
		// 录制快捷键时不要触发已有全局热键（window capture 先于录制框）。
		if (activeDocument.querySelector('.sr-launcher-modal')) return;
		for (const entry of this.entries.values()) {
			if (!comboMatches(entry.config.hotkey, ev)) continue;
			ev.preventDefault();
			ev.stopPropagation();
			this.open(entry);
			return;
		}
	};

	private open(entry: Entry): void {
		this.hideList();
		if (entry.config.mode === 'modal') void this.kernel.openWidgetModal(entry.spaceId, entry.id);
		else if (entry.config.mode === 'tab') void this.kernel.openWidgetTab(entry.spaceId, entry.id);
		else void this.kernel.openWidgetPopout(entry.spaceId, entry.id);
	}

	private showList = (): void => {
		window.clearTimeout(this.showTimer);
		window.clearTimeout(this.hideTimer);
		this.showTimer = window.setTimeout(() => this.renderList(), 30);
	};

	private renderList(): void {
		this.hideList();
		if (!this.button) return;
		const flyout = activeDocument.body.createDiv({ cls: 'sr-ribbon-flyout is-list' });
		flyout.createDiv({ cls: 'sr-launcher-list-header', text: `快捷呼出（${this.entries.size}）` });
		for (const entry of this.entries.values()) {
			const meta = normalizeWidgetMeta(entry.def, entry.id);
			const row = flyout.createDiv({ cls: 'sr-launcher-list-item' });
			const thumb = row.createDiv({ cls: 'sr-launcher-thumb' });
			buildWidgetPreview(thumb, meta.previewType);
			const text = row.createDiv({ cls: 'sr-launcher-text' });
			text.createDiv({ cls: 'sr-launcher-name', text: meta.name });
			text.createDiv({ cls: 'sr-launcher-space', text: `空间：${entry.spaceId}` });
			row.createDiv({ cls: 'sr-launcher-hotkey', text: formatHotkey(entry.config.hotkey) });
			row.addEventListener('click', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				this.open(entry);
			});
		}
		const rect = this.button.el.getBoundingClientRect();
		flyout.style.left = `${rect.right + 10}px`;
		flyout.style.top = `${Math.min(Math.max(8, rect.top), Math.max(8, activeWindow.innerHeight - 200))}px`;
		flyout.addEventListener('mouseenter', () => window.clearTimeout(this.hideTimer));
		flyout.addEventListener('mouseleave', this.scheduleHide);
		this.flyout = flyout;
	}

	private scheduleHide = (): void => {
		window.clearTimeout(this.hideTimer);
		this.hideTimer = window.setTimeout(() => {
			if (this.flyout?.matches(':hover')) return;
			this.hideList();
		}, 180);
	};

	private hideList(): void {
		window.clearTimeout(this.showTimer);
		window.clearTimeout(this.hideTimer);
		this.flyout?.remove();
		this.flyout = null;
	}

	dispose(): void {
		window.removeEventListener('keydown', this.onKeyDown, true);
		this.hideList();
		if (this.button) {
			this.button.el.removeEventListener('mouseenter', this.showList);
			this.button.el.removeEventListener('mouseleave', this.scheduleHide);
			this.button.dispose();
			this.button = null;
		}
		this.entries.clear();
	}
}
