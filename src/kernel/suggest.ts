import {
	Editor,
	EditorPosition,
	EditorSuggest,
	EditorSuggestContext,
	EditorSuggestTriggerInfo,
	Notice,
	TFile,
	setIcon,
} from 'obsidian';
import type { KernelPlugin, WidgetPreviewType } from './types';
import { normalizeWidgetMeta } from './widget-meta';
import { buildWidgetPreview } from './widget-preview';
import { resolveTargetSpace, selectableSpaces } from './target-space';
import { showSystemModal } from './system-ui';

interface WidgetSuggestion {
	kind: 'widget';
	id: string;
	space?: string;
	template: boolean;
	name: string;
	category: string;
	previewType: WidgetPreviewType;
}

interface RootSuggestion {
	kind: 'root';
	root: 'spaces' | 'categories';
	label: string;
	count: number;
}

type Suggestion = RootSuggestion | WidgetSuggestion;

interface Captured {
	editor: Editor;
	start: EditorPosition;
	end: EditorPosition;
}

interface Group {
	key: string;
	label: string;
	count: number;
}

/** @ 菜单：空间 / 分类 → 分组 → 组件（三级右侧飞出）。 */
export class WidgetEditorSuggest extends EditorSuggest<Suggestion> {
	private items: WidgetSuggestion[] = [];
	private spaces: string[] = [];
	private captured: Captured | null = null;
	private rootFlyout: HTMLElement | null = null;
	private childFlyout: HTMLElement | null = null;
	private showRootTimer = 0;
	private showChildTimer = 0;
	private hideTimer = 0;

	constructor(
		app: KernelPlugin['app'],
		private kernel: KernelPlugin,
	) {
		super(app);
		this.limit = 60;
	}

	onTrigger(
		cursor: EditorPosition,
		editor: Editor,
		_file: TFile | null,
	): EditorSuggestTriggerInfo | null {
		const before = editor.getLine(cursor.line).slice(0, cursor.ch);
		const match = before.match(/(?:^|\s)@([^\s]*)\s?$/);
		const at = before.lastIndexOf('@');
		if (!match || at < 0) {
			this.hideFlyouts();
			return null;
		}
		return { start: { line: cursor.line, ch: at }, end: cursor, query: match[1] ?? '' };
	}

	private async collect(): Promise<WidgetSuggestion[]> {
		this.spaces = await this.kernel.loader.listSpaces();
		const out: WidgetSuggestion[] = [];
		const seenTemplates = new Set<string>();
		for (const tpl of await this.kernel.listTemplates()) {
			if (seenTemplates.has(tpl.id)) continue;
			seenTemplates.add(tpl.id);
			const meta = normalizeWidgetMeta(tpl.def, tpl.id);
			out.push({ kind: 'widget', id: tpl.id, template: true, ...meta });
		}
		for (const item of await this.kernel.loader.listAllWidgets()) {
			let meta = { name: item.id, category: '其他', previewType: 'text' as WidgetPreviewType };
			try {
				const def = await this.kernel.loader.importWidget(
					`${this.kernel.loader.spaceDir(item.space)}/widgets/${item.id}.js`,
				);
				meta = normalizeWidgetMeta(def, item.id);
			} catch {
				/* 缺失/加载失败：仍以 id 列出 */
			}
			out.push({ kind: 'widget', id: item.id, space: item.space, template: false, ...meta });
		}
		return out;
	}

	async getSuggestions(context: EditorSuggestContext): Promise<Suggestion[]> {
		this.items = await this.collect();
		const query = context.query.trim().toLowerCase();
		if (query !== '') {
			this.hideFlyouts();
			return this.items.filter(
				(item) => item.name.toLowerCase().includes(query) || item.id.toLowerCase().includes(query),
			);
		}
		return [
			{ kind: 'root', root: 'spaces', label: '空间', count: this.spaceGroups().length },
			{ kind: 'root', root: 'categories', label: '模板', count: this.categoryGroups().length },
		];
	}

	private spaceGroups(): Group[] {
		return selectableSpaces(this.spaces)
			.map((space) => ({
				key: space,
				label: space,
				count: this.items.filter((item) => !item.template && item.space === space).length,
			}));
	}

	private categoryGroups(): Group[] {
		const map = new Map<string, number>();
		for (const item of this.items) {
			if (!item.template) continue;
			map.set(item.category, (map.get(item.category) ?? 0) + 1);
		}
		return [...map.entries()]
			.sort(([a], [b]) => (a === '其他' ? 1 : b === '其他' ? -1 : a.localeCompare(b, 'zh-Hans-CN')))
			.map(([key, count]) => ({ key, label: key, count }));
	}

	private itemsInGroup(kind: 'spaces' | 'categories', group: string): WidgetSuggestion[] {
		if (kind === 'spaces') {
			return this.items.filter((item) => !item.template && item.space === group);
		}
		return this.items.filter((item) => item.template && item.category === group);
	}

	renderSuggestion(value: Suggestion, el: HTMLElement): void {
		el.addClass('sr-sug');
		if (value.kind === 'root') {
			el.addClass('sr-sug-category', 'sr-sug-root');
			const icon = el.createSpan({ cls: 'sr-sug-cat-icon' });
			setIcon(icon, value.root === 'spaces' ? 'folder' : 'layout-template');
			el.createSpan({ cls: 'sr-sug-cat-name', text: value.label });
			el.createSpan({ cls: 'sr-sug-cat-count', text: String(value.count) });
			const chevron = el.createSpan({ cls: 'sr-sug-cat-chevron' });
			setIcon(chevron, 'chevron-right');
			el.addEventListener('mouseenter', () => this.scheduleRoot(value.root, el));
			el.addEventListener('mouseleave', () => this.scheduleHide());
			return;
		}
		const preview = el.createDiv({ cls: 'sr-sug-thumb' });
		buildWidgetPreview(preview, value.previewType);
		const text = el.createDiv({ cls: 'sr-sug-text' });
		text.createDiv({ cls: 'sr-sug-name', text: value.name });
		text.createDiv({
			cls: 'sr-sug-sub',
			text: `${value.id} · ${value.category}${value.template ? ' · 模板' : value.space ? ` · ${value.space}` : ''}`,
		});
	}

	private scheduleRoot(kind: 'spaces' | 'categories', anchor: HTMLElement): void {
		window.clearTimeout(this.showRootTimer);
		window.clearTimeout(this.hideTimer);
		this.showRootTimer = window.setTimeout(() => this.showRoot(kind, anchor), 30);
	}

	private scheduleChild(kind: 'spaces' | 'categories', group: string, anchor: HTMLElement): void {
		window.clearTimeout(this.showChildTimer);
		window.clearTimeout(this.hideTimer);
		this.showChildTimer = window.setTimeout(() => this.showChild(kind, group, anchor), 30);
	}

	private scheduleHide(): void {
		window.clearTimeout(this.hideTimer);
		this.hideTimer = window.setTimeout(() => {
			if (this.rootFlyout?.matches(':hover') || this.childFlyout?.matches(':hover')) return;
			this.hideFlyouts();
		}, 220);
	}

	private showRoot(kind: 'spaces' | 'categories', anchor: HTMLElement): void {
		this.hideFlyouts();
		this.captureContext();
		const groups = kind === 'spaces' ? this.spaceGroups() : this.categoryGroups();
		const flyout = activeDocument.body.createDiv({ cls: 'sr-flyout' });
		flyout.createDiv({ cls: 'sr-flyout-title', text: kind === 'spaces' ? '空间' : '模板' });
		const list = flyout.createDiv({ cls: 'sr-flyout-list' });
		for (const group of groups) {
			const row = list.createDiv({ cls: 'sr-flyout-item' });
			row.createSpan({ cls: 'sr-flyout-name', text: group.label });
			row.createSpan({ cls: 'sr-flyout-count', text: String(group.count) });
			const chevron = row.createSpan({ cls: 'sr-flyout-chevron' });
			setIcon(chevron, 'chevron-right');
			row.addEventListener('mouseenter', () => this.scheduleChild(kind, group.key, row));
			row.addEventListener('click', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				this.showChild(kind, group.key, row);
			});
		}
		flyout.addEventListener('mouseenter', () => window.clearTimeout(this.hideTimer));
		flyout.addEventListener('mouseleave', () => this.scheduleHide());
		this.rootFlyout = flyout;
		this.positionFlyout(flyout, anchor, 240);
		this.bindDismiss();
	}

	private showChild(kind: 'spaces' | 'categories', group: string, anchor: HTMLElement): void {
		this.childFlyout?.remove();
		const items = this.itemsInGroup(kind, group);
		const flyout = activeDocument.body.createDiv({ cls: 'sr-flyout is-child' });
		flyout.createDiv({ cls: 'sr-flyout-title', text: group });
		const list = flyout.createDiv({ cls: 'sr-flyout-list' });
		for (const item of items) {
			const row = list.createDiv({ cls: 'sr-flyout-item' });
			const thumb = row.createDiv({ cls: 'sr-flyout-thumb' });
			buildWidgetPreview(thumb, item.previewType);
			const text = row.createDiv({ cls: 'sr-flyout-text' });
			text.createDiv({ cls: 'sr-flyout-name', text: item.name });
			text.createDiv({
				cls: 'sr-flyout-sub',
				text: `${item.id}${item.template ? ' · 模板' : item.space ? ` · ${item.space}` : ''}`,
			});
			row.addEventListener('click', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				void this.insertWidget(item);
			});
		}
		flyout.addEventListener('mouseenter', () => window.clearTimeout(this.hideTimer));
		flyout.addEventListener('mouseleave', () => this.scheduleHide());
		this.childFlyout = flyout;
		this.positionFlyout(flyout, anchor, 300);
	}

	private captureContext(): void {
		const ctx = this.context;
		if (ctx) this.captured = { editor: ctx.editor, start: ctx.start, end: ctx.end };
	}

	private positionFlyout(flyout: HTMLElement, anchor: HTMLElement, width: number): void {
		const rect = anchor.getBoundingClientRect();
		flyout.style.maxHeight = `${Math.min(520, activeWindow.innerHeight - 24)}px`;
		flyout.style.width = `${width}px`;
		let left = rect.right + 6;
		if (left + width > activeWindow.innerWidth - 8) left = Math.max(8, rect.left - width - 6);
		const height = flyout.offsetHeight;
		const top = Math.min(Math.max(8, rect.top), Math.max(8, activeWindow.innerHeight - height - 8));
		flyout.style.left = `${left}px`;
		flyout.style.top = `${top}px`;
	}

	private onDocDown = (evt: PointerEvent): void => {
		const target = evt.target as Node | null;
		if (
			target &&
			(this.rootFlyout?.contains(target) ||
				this.childFlyout?.contains(target) ||
				(target as HTMLElement).closest?.('.suggestion-container'))
		) {
			return;
		}
		this.hideFlyouts();
	};

	private onKeyDown = (evt: KeyboardEvent): void => {
		if (evt.key === 'Escape') this.hideFlyouts();
	};

	private bindDismiss(): void {
		activeDocument.removeEventListener('pointerdown', this.onDocDown, true);
		activeDocument.removeEventListener('keydown', this.onKeyDown, true);
		activeDocument.addEventListener('pointerdown', this.onDocDown, true);
		activeDocument.addEventListener('keydown', this.onKeyDown, true);
	}

	private hideFlyouts(): void {
		window.clearTimeout(this.showRootTimer);
		window.clearTimeout(this.showChildTimer);
		window.clearTimeout(this.hideTimer);
		this.rootFlyout?.remove();
		this.childFlyout?.remove();
		this.rootFlyout = null;
		this.childFlyout = null;
		activeDocument.removeEventListener('pointerdown', this.onDocDown, true);
		activeDocument.removeEventListener('keydown', this.onKeyDown, true);
	}

	private currentContext(): Captured | null {
		return (
			this.captured ??
			(this.context ? { editor: this.context.editor, start: this.context.start, end: this.context.end } : null)
		);
	}

	private insertCode(item: WidgetSuggestion, spaceId: string, ctx: Captured): void {
		const lines = ['```space-widget', `id: ${item.id}`, `space: ${spaceId}`, '```'];
		ctx.editor.replaceRange(lines.join('\n'), ctx.start, ctx.end);
		this.captured = null;
	}

	private chooseTemplateSpace(item: WidgetSuggestion, ctx: Captured): void {
		this.hideFlyouts();
		this.close();
		// ctx 已持有插入位置；清理 captured，避免取消弹窗后残留旧光标位置。
		this.captured = null;
		void this.openTemplateTargetModal(item, ctx);
	}

	private async openTemplateTargetModal(item: WidgetSuggestion, ctx: Captured): Promise<void> {
		const app = this.kernel.app;
		const spaces = (await this.kernel.listSpaceEntries()).filter((space) => space.id !== 'system');
		const current = this.kernel.navigator.current();
		const fallbackParent = current !== 'system' ? current : (this.kernel.settings.defaultSpace || 'home');
		showSystemModal(app, {
			title: `插入模板 · ${item.name}`,
			width: 460,
			render: (body, modal) => {
				body.createDiv({
					cls: 'sr-sys-hint',
					text: '选择模板复制到的空间；代码块会写入显式 space，避免在 system 空间打开时找不到组件。',
				});
				const list = body.createDiv({ cls: 'sr-sys-list' });
				if (spaces.length === 0) {
					list.createDiv({ cls: 'sr-sys-hint', text: '还没有普通空间，请在下方新建。' });
				}
				for (const space of spaces) {
					const row = list.createDiv({ cls: 'sr-sys-item' });
					row.createDiv({ cls: 'sr-sys-item-title', text: space.title });
					row.createSpan({ cls: 'sr-sys-item-id', text: space.id });
					row.addEventListener('click', () => {
						modal.close();
						void this.insertTemplateAt(item, space.id, ctx);
					});
				}
				const create = body.createDiv({ cls: 'sr-sys-section' });
				create.createDiv({ cls: 'sr-sys-section-title', text: '新建空间' });
				const input = create.createEl('input', { cls: 'sr-input' });
				input.placeholder = '新空间名称';
				const actions = create.createDiv({ cls: 'sr-sys-actions' });
				const createBtn = actions.createEl('button', { cls: 'sr-btn is-primary', text: '创建并插入' });
				createBtn.addEventListener('click', () => {
					const title = input.value.trim();
					if (!title) return;
					void this.kernel
						.createSpace(fallbackParent, title)
						.then((id) => {
							modal.close();
							void this.insertTemplateAt(item, id, ctx);
						})
						.catch((err: unknown) => {
							console.error('[space-runtime] 新建空间失败', err);
							new Notice('新建空间失败，见控制台。');
						});
				});
			},
		});
	}

	private async insertTemplateAt(item: WidgetSuggestion, spaceId: string, ctx: Captured): Promise<void> {
		const id = await this.kernel.insertTemplate(item.id, spaceId);
		if (!id) {
			new Notice(`模板复制失败：${item.id}`);
			return;
		}
		this.insertCode(item, spaceId, ctx);
		new Notice(`已插入模板：${id} → ${spaceId}`);
	}

	private insertWidget(item: WidgetSuggestion): void {
		const ctx = this.currentContext();
		if (!ctx) return;
		if (item.template) {
			this.captureContext();
			this.chooseTemplateSpace(item, ctx);
			return;
		}
		const current = this.kernel.navigator.current();
		const target = resolveTargetSpace(item.space ?? current, this.kernel.settings.defaultSpace || 'home');
		this.insertCode(item, target, ctx);
		this.hideFlyouts();
		this.close();
	}

	selectSuggestion(value: Suggestion): void {
		if (value.kind === 'root') {
			const anchor = activeDocument.querySelector<HTMLElement>('.suggestion-item.is-selected');
			if (anchor) this.showRoot(value.root, anchor);
			return;
		}
		void this.insertWidget(value);
	}
}
