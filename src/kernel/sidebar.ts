import { ItemView, Menu, WorkspaceLeaf, setIcon } from 'obsidian';
import { AddWidgetModal, type WidgetItem } from './add-widget';
import { inlineRename } from './inline-rename';
import { WidgetHost } from './loader';
import {
	DEFAULT_SIDEBAR_POSITION,
	SIDEBAR_POSITION_LABELS,
	SIDEBAR_POSITIONS,
	sidebarViewType,
} from './sidebar-positions';
import type { KernelPlugin, SidebarEntry, SidebarPosition } from './types';

export class SpaceRuntimeSidebarView extends ItemView {
	private host: WidgetHost | null = null;
	private entries: SidebarEntry[] = [];
	private activeIndex = 0;
	private closed = false;
	/** 串行化渲染：打开侧栏与强制刷新可能同时触发，交错会残留两套卡片。 */
	private renderChain: Promise<void> = Promise.resolve();

	constructor(
		leaf: WorkspaceLeaf,
		private kernel: KernelPlugin,
		private position: SidebarPosition = DEFAULT_SIDEBAR_POSITION,
	) {
		super(leaf);
	}

	getViewType(): string {
		return sidebarViewType(this.position);
	}

	getDisplayText(): string {
		const title = this.kernel.getSpaceTitle(this.kernel.navigator.current());
		const pos = SIDEBAR_POSITION_LABELS[this.position];
		return title ? `空间 · ${title}（${pos}）` : `空间（侧栏·${pos}）`;
	}

	getIcon(): string {
		return 'sidebar';
	}

	async onOpen(): Promise<void> {
		this.closed = false;
		this.addAction('plus', '添加 widget', () => void this.openAddWidget());
		this.addAction('sliders-horizontal', '调节间距', () => this.kernel.openSpacing());
		await this.renderContent();
	}

	async onClose(): Promise<void> {
		this.closed = true;
		this.host?.dispose();
		this.host = null;
	}

	async rerender(): Promise<void> {
		await this.renderContent();
	}

	/** 非破坏式刷新：只重挂 liveRefresh 的 widget。 */
	async refreshLive(): Promise<void> {
		await this.host?.refreshLive();
	}

	private headerRoot(): Element | null {
		return this.containerEl.closest('.workspace-leaf-content');
	}

	private async openAddWidget(): Promise<void> {
		const spaceId = this.kernel.navigator.current();
		const items: WidgetItem[] = await this.kernel.listAddableWidgets(spaceId, 'sidebar');
		items.unshift({ id: '＋ 新建 widget…', space: '', isNew: true });
		new AddWidgetModal(this.kernel, spaceId, 'sidebar', items).open();
	}

	private renderContent(): Promise<void> {
		const run = this.renderChain.then(() => this.doRenderContent());
		this.renderChain = run.catch(() => undefined);
		return run;
	}

	/** 重新按条件匹配 → 渲染当前匹配到的 widget（多个时用视图头图标切换）。 */
	private async doRenderContent(): Promise<void> {
		if (this.closed) return;
		this.host?.dispose();
		this.host = null;
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sr-host', 'sr-host-sidebar');

		this.entries = (await this.kernel.getSidebarEntries()).filter((e) => e.position === this.position);
		if (this.closed) return;
		if (this.activeIndex >= this.entries.length) this.activeIndex = 0;

		if (this.entries.length === 0) {
			contentEl.createDiv({
				cls: 'sr-drop-hint',
				text: `当前没有匹配「${SIDEBAR_POSITION_LABELS[this.position]}」的 widget。用「移到侧栏」，或在标签页右键 → 添加 widget。`,
			});
			this.refreshSwitcher();
			return;
		}

		const entry = this.entries[this.activeIndex]!;
		this.host = new WidgetHost(this.kernel, {
			kind: 'sidebar',
			spaceId: this.kernel.navigator.current(),
			sidebar: { space: entry.space, id: entry.id, file: entry.file },
		});
		await this.host.render(contentEl);
		this.attachTitleRename();
		this.refreshSwitcher();
	}

	private attachTitleRename(): void {
		const el = this.headerRoot()?.querySelector('.view-header-title');
		if (!(el instanceof HTMLElement) || el.hasClass('sr-space-title')) return;
		el.addClass('sr-space-title');
		el.setAttr('title', '点击重命名空间');
		el.addEventListener('click', () => {
			const spaceId = this.kernel.navigator.current();
			const current = this.kernel.getSpaceTitle(spaceId) ?? '空间';
			inlineRename(el, current, (value) => {
				void this.kernel.renameSpace(spaceId, value).then(() => {
					const t = this.headerRoot()?.querySelector('.view-header-title');
					if (t instanceof HTMLElement && !t.isContentEditable) t.setText(this.getDisplayText());
				});
			});
		});
	}

	/** 视图头图标切换（匹配到多个 widget 时）。 */
	private refreshSwitcher(): void {
		const actionsEl = this.headerRoot()?.querySelector('.view-actions');
		if (!actionsEl) return;
		actionsEl.querySelectorAll('.sr-sidebar-switch').forEach((el) => el.remove());
		if (this.entries.length <= 1) return;
		for (let i = this.entries.length - 1; i >= 0; i--) {
			const entry = this.entries[i]!;
			const btn = actionsEl.createEl('a', {
				cls: 'view-action sr-sidebar-switch',
				attr: { 'aria-label': entry.name, href: '#' },
			});
			if (i === this.activeIndex) btn.addClass('is-active');
			setIcon(btn, entry.icon);
			btn.addEventListener('click', (evt) => {
				evt.preventDefault();
				this.activeIndex = i;
				void this.renderContent();
			});
			actionsEl.prepend(btn);
		}
	}

	/** 把当前显示的 widget 改停靠到另一角落。 */
	private async moveActiveTo(pos: SidebarPosition): Promise<void> {
		const active = this.entries[this.activeIndex];
		if (!active || active.position === pos) return;
		const next = this.kernel
			.getSidebarBindings()
			.map((b) => (b.space === active.space && b.id === active.id ? { ...b, position: pos } : b));
		await this.kernel.setSidebarBindings(next);
	}

	onPaneMenu(menu: Menu, _source: string): void {
		super.onPaneMenu(menu, _source);
		menu.addSeparator();
		if (this.entries.length > 1) {
			this.entries.forEach((entry, i) => {
				menu.addItem((item) =>
					item
						.setTitle(`切换到：${entry.name}`)
						.setIcon(i === this.activeIndex ? 'check' : entry.icon)
						.onClick(() => {
							this.activeIndex = i;
							void this.renderContent();
						}),
				);
			});
			menu.addSeparator();
		}
		menu.addItem((item) =>
			item.setTitle('添加 widget…').setIcon('plus').onClick(() => void this.openAddWidget()),
		);
		const active = this.entries[this.activeIndex];
		if (active) {
			menu.addSeparator();
			for (const pos of SIDEBAR_POSITIONS) {
				menu.addItem((item) =>
					item
						.setTitle(`停靠到：${SIDEBAR_POSITION_LABELS[pos]}`)
						.setIcon(pos === this.position ? 'check' : 'move')
						.onClick(() => void this.moveActiveTo(pos)),
				);
			}
			menu.addSeparator();
		}
		menu.addItem((item) =>
			item.setTitle('调节间距…').setIcon('sliders-horizontal').onClick(() => this.kernel.openSpacing()),
		);
		menu.addItem((item) =>
			item.setTitle('侧栏绑定管理…').setIcon('filter').onClick(() => this.kernel.openBindingsManager()),
		);
		menu.addItem((item) =>
			item.setTitle('打开主空间').setIcon('home').onClick(() => void this.kernel.openMainView()),
		);
		menu.addItem((item) =>
			item.setTitle('打开状态面板').setIcon('layers').onClick(() => void this.kernel.openStatesView()),
		);
	}
}
