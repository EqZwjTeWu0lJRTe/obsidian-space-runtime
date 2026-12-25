import { ItemView, Menu, WorkspaceLeaf, setIcon } from 'obsidian';
import { AddWidgetModal, type WidgetItem } from './add-widget';
import { NewSpaceModal } from './new-space';
import { inlineRename } from './inline-rename';
import { WidgetHost } from './loader';
import type { KernelPlugin, LayoutMode } from './types';

export const VIEW_TYPE_SPACE_MAIN = 'space-runtime-main';

export class SpaceRuntimeMainView extends ItemView {
	private host: WidgetHost | null = null;

	constructor(leaf: WorkspaceLeaf, private kernel: KernelPlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE_SPACE_MAIN;
	}

	getDisplayText(): string {
		return this.kernel.getSpaceTitle(this.kernel.navigator.current()) ?? '空间';
	}

	getIcon(): string {
		return 'home';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('sr-host', 'sr-host-main');
		this.addAction('plus', '添加 widget', () => void this.openAddWidget());
		this.addAction('filter', '侧栏绑定管理', () => this.kernel.openBindingsManager());
		this.addAction('panel-right', '打开侧边栏空间', () => void this.kernel.ensureSidebarOpen());
		const modeAction = this.addAction('columns', '切换为流式布局', () => void this.toggleLayoutMode());
		modeAction.setAttr('data-sr-layout-toggle', '');
		this.addAction('layout-grid', '整理布局', () => void this.kernel.arrangeLayout(this.kernel.navigator.current()));
		this.addAction('lock', '锁定/解锁画布', () => void this.kernel.toggleLock(this.kernel.navigator.current()));
		this.addAction('folder-plus', '新建空间', () => this.openNewSpace());
		this.addAction('chevrons-up-down', '切换空间', (evt) => void this.openSpaceMenu(evt));
		this.addAction('sliders-horizontal', '调节间距', () => this.kernel.openSpacing());
		this.addAction('layers', '打开状态面板', () => void this.kernel.openStatesView());
		this.host = new WidgetHost(this.kernel, {
			kind: 'main',
			spaceId: this.kernel.navigator.current(),
		});
		await this.host.render(this.contentEl);
		this.attachTitleRename();
		this.refreshHeader();
		this.refreshTitle();
	}

	onPaneMenu(menu: Menu, _source: string): void {
		super.onPaneMenu(menu, _source);
		const spaceId = this.kernel.navigator.current();
		menu.addSeparator();
		menu.addItem((item) =>
			item.setTitle('添加 widget…').setIcon('plus').onClick(() => void this.openAddWidget()),
		);
		menu.addItem((item) =>
			item.setTitle('整理布局').setIcon('layout-grid').onClick(() => void this.kernel.arrangeLayout(spaceId)),
		);
		menu.addItem((item) =>
			item.setTitle('切换布局模式（网格 / 流式）').setIcon('columns').onClick(() => void this.toggleLayoutMode()),
		);
		menu.addItem((item) => item.setTitle('导出布局（JSON）…').setIcon('download').onClick(() => this.kernel.openLayoutExport(spaceId)));
		menu.addItem((item) => item.setTitle('导入布局（JSON）…').setIcon('upload').onClick(() => this.kernel.openLayoutImport(spaceId)));
		menu.addItem((item) =>
			item.setTitle('重置布局').setIcon('rotate-ccw').onClick(() => void this.kernel.resetLayout(spaceId)),
		);
		menu.addItem((item) =>
			item.setTitle('调节间距…').setIcon('sliders-horizontal').onClick(() => this.kernel.openSpacing()),
		);
		menu.addItem((item) =>
			item.setTitle('侧栏绑定管理…').setIcon('filter').onClick(() => this.kernel.openBindingsManager()),
		);
		menu.addItem((item) =>
			item.setTitle('打开侧边栏空间').setIcon('panel-right').onClick(() => void this.kernel.ensureSidebarOpen()),
		);
		menu.addItem((item) =>
			item.setTitle('打开状态面板').setIcon('layers').onClick(() => void this.kernel.openStatesView()),
		);
	}

	async onClose(): Promise<void> {
		this.host?.dispose();
		this.host = null;
	}

	async rerender(): Promise<void> {
		await this.host?.rerender();
		this.refreshHeader();
		this.refreshTitle();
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
		const items: WidgetItem[] = await this.kernel.listAddableWidgets(spaceId, 'main');
		items.unshift({ id: '＋ 新建 widget…', space: '', isNew: true });
		new AddWidgetModal(this.kernel, spaceId, 'main', items).open();
	}

	private openNewSpace(): void {
		const parent = this.kernel.navigator.current();
		new NewSpaceModal(this.app, (name) => {
			void this.kernel.createSpace(parent, name);
		}).open();
	}

	private async openSpaceMenu(evt: MouseEvent): Promise<void> {
		const entries = await this.kernel.listSpaceEntries();
		const current = this.kernel.navigator.current();
		const menu = new Menu();
		menu.addItem((item) =>
			item.setTitle('新建空间…').setIcon('folder-plus').onClick(() => this.openNewSpace()),
		);
		menu.addSeparator();
		if (entries.length === 0) {
			menu.addItem((item) => item.setTitle('（暂无空间）').setDisabled(true));
		}
		for (const entry of entries) {
			menu.addItem((item) =>
				item
					.setTitle(entry.title)
					.setIcon(entry.id === current ? 'check' : 'folder')
					.onClick(() => void this.kernel.navigator.navigate(entry.id)),
			);
		}
		menu.showAtMouseEvent(evt);
	}

	private attachTitleRename(): void {
		const el = this.headerRoot()?.querySelector('.view-header-title');
		if (!(el instanceof HTMLElement)) return;
		el.addClass('sr-space-title');
		el.setAttr('title', '点击重命名空间');
		el.addEventListener('click', () => {
			const spaceId = this.kernel.navigator.current();
			const current = this.kernel.getSpaceTitle(spaceId) ?? this.getDisplayText();
			inlineRename(el, current, (value) => {
				void this.kernel.renameSpace(spaceId, value).then(() => this.refreshTitle());
			});
		});
	}

	private refreshTitle(): void {
		const el = this.headerRoot()?.querySelector('.view-header-title');
		if (el instanceof HTMLElement && !el.isContentEditable) {
			el.setText(this.getDisplayText());
		}
		// 标题文字由 getDisplayText() 动态读取当前空间，需同步刷新标签页标题。
		(this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
	}

	/** 横幅按钮：在 grid / flow 之间切换当前空间。 */
	private async toggleLayoutMode(): Promise<void> {
		const spaceId = this.kernel.navigator.current();
		const current = this.kernel.getCanvasState(spaceId)?.mode ?? 'grid';
		const next: LayoutMode = current === 'flow' ? 'grid' : 'flow';
		await this.kernel.setLayoutMode(spaceId, next);
		this.refreshHeader(next);
		// 重渲染是异步的；等它落定后再同步一次图标（避免读到旧状态）。
		window.setTimeout(() => this.refreshHeader(), 150);
	}

	private refreshHeader(modeHint?: LayoutMode): void {
		const root = this.headerRoot();
		if (!root) return;
		const spaceId = this.kernel.navigator.current();
		const state = this.kernel.getCanvasState(spaceId);
		const lockEl = root.querySelector('.view-action[aria-label="锁定/解锁画布"]');
		if (lockEl instanceof HTMLElement) setIcon(lockEl, state?.locked ? 'lock' : 'unlock');
		const modeEl = root.querySelector<HTMLElement>('.view-action[data-sr-layout-toggle]');
		if (modeEl) {
			const flow = (modeHint ?? state?.mode) === 'flow';
			const label = flow ? '切换为自由网格布局' : '切换为流式布局';
			setIcon(modeEl, flow ? 'grid-2x2' : 'columns');
			modeEl.setAttr('aria-label', label);
			modeEl.setAttr('data-tooltip', label);
		}
	}
}

