import { Modal, Notice, setIcon } from 'obsidian';
import { NewWidgetModal } from './new-widget';
import { buildWidgetPreview } from './widget-preview';
import { normalizeWidgetMeta } from './widget-meta';
import type { KernelPlugin, WidgetPreviewType } from './types';

export interface WidgetItem {
	id: string;
	space: string;
	isNew?: boolean;
}

interface AddItem {
	id: string;
	space: string;
	template: boolean;
	name: string;
	category: string;
	previewType: WidgetPreviewType;
}

type Root = 'spaces' | 'categories';

/** 「＋ 添加组件」：三级导航（空间/分类 → 分组 → 组件）。 */
export class AddWidgetModal extends Modal {
	private all: AddItem[] = [];
	private spaces: string[] = [];
	private root: Root = 'categories';
	private group: string | null = null;
	private query = '';
	private loading = true;

	constructor(
		private kernel: KernelPlugin,
		private spaceId: string,
		private target: 'main' | 'sidebar',
		private items: WidgetItem[],
	) {
		super(kernel.app);
	}

	onOpen(): void {
		this.modalEl.addClass('sr-add-modal');
		this.titleEl.setText(this.target === 'main' ? '添加组件' : '添加到侧栏');
		this.renderShell();
		void this.load();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async load(): Promise<void> {
		this.spaces = await this.kernel.loader.listSpaces();
		const out: AddItem[] = [];
		const seen = new Set<string>();
		for (const item of this.items) {
			const key = `${item.space}/${item.id}`;
			if (item.isNew || seen.has(key)) continue;
			let meta = { name: item.id, category: '其他', previewType: 'text' as WidgetPreviewType };
			try {
				const def = await this.kernel.loader.importWidget(
					`${this.kernel.loader.spaceDir(item.space)}/widgets/${item.id}.js`,
				);
				meta = normalizeWidgetMeta(def, item.id);
			} catch {
				/* 缺失/加载失败：仍以 id 列出 */
			}
			seen.add(key);
			out.push({ id: item.id, space: item.space, template: false, ...meta });
		}
		const current = this.kernel.navigator.current();
		for (const tpl of await this.kernel.listTemplates()) {
			const key = `tpl/${tpl.id}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const meta = normalizeWidgetMeta(tpl.def, tpl.id);
			out.push({ id: tpl.id, space: current, template: true, ...meta });
		}
		this.all = out;
		this.loading = false;
		this.group = this.groups()[0]?.key ?? null;
		this.renderBody();
	}

	private renderShell(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sr-add');
		const head = contentEl.createDiv({ cls: 'sr-add-head' });
		const search = head.createEl('input', {
			cls: 'sr-add-search',
			attr: { placeholder: '搜索组件…', type: 'search' },
		});
		search.addEventListener('input', () => {
			this.query = search.value;
			this.renderBody();
		});
		const create = head.createEl('button', { cls: 'sr-btn is-secondary' });
		setIcon(create.createSpan({ cls: 'sr-add-new-icon' }), 'plus');
		create.createSpan({ text: '新建 widget' });
		create.addEventListener('click', () => {
			new NewWidgetModal(this.app, (id) => {
				void this.kernel.createWidget(this.spaceId, id, this.target).then(() => this.close());
			}).open();
		});
		this.contentEl.createDiv({
			cls: 'sr-add-note',
			text: '模板只复制代码，不含数据；新建实例拥有独立的数据分区。',
		});
	}

	private groups(): Array<{ key: string; label: string; count: number }> {
		if (this.root === 'spaces') {
			return [...this.spaces]
				.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
				.map((space) => ({
					key: space,
					label: space,
					count: this.all.filter((item) => !item.template && item.space === space).length,
				}));
		}
		const map = new Map<string, number>();
		for (const item of this.all) {
			if (!item.template) continue;
			map.set(item.category, (map.get(item.category) ?? 0) + 1);
		}
		return [...map.entries()]
			.sort(([a], [b]) => (a === '其他' ? 1 : b === '其他' ? -1 : a.localeCompare(b, 'zh-Hans-CN')))
			.map(([key, count]) => ({ key, label: key, count }));
	}

	private itemsFor(): AddItem[] {
		const q = this.query.trim().toLowerCase();
		if (q !== '') {
			return this.all.filter(
				(item) => item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q),
			);
		}
		if (this.root === 'spaces') {
			return this.all.filter((item) => !item.template && item.space === this.group);
		}
		return this.all.filter((item) => item.template && item.category === this.group);
	}

	private renderBody(): void {
		let body = this.contentEl.querySelector<HTMLElement>('.sr-add-body');
		if (!body) body = this.contentEl.createDiv({ cls: 'sr-add-body' });
		body.empty();
		if (this.loading) {
			body.createDiv({ cls: 'sr-empty', text: '正在加载组件…' });
			return;
		}
		const groups = this.groups();
		if (!this.group || !groups.some((g) => g.key === this.group)) this.group = groups[0]?.key ?? null;

		const roots = body.createDiv({ cls: 'sr-add-roots' });
		const groupCol = body.createDiv({ cls: 'sr-add-groups' });
		body.createDiv({ cls: 'sr-add-items' });

		const rootRow = (key: Root, label: string, icon: string): void => {
			const el = roots.createEl('button', {
				cls: `sr-add-root${this.root === key ? ' is-active' : ''}`,
			});
			setIcon(el.createSpan({ cls: 'sr-add-root-icon' }), icon);
			el.createSpan({ cls: 'sr-add-root-label', text: label });
			el.addEventListener('click', () => {
				this.root = key;
				this.group = null;
				this.query = '';
				this.renderBody();
			});
		};
		rootRow('spaces', '空间', 'folder');
		rootRow('categories', '模板', 'layout-template');

		if (this.query.trim() === '') {
			for (const group of groups) {
				const el = groupCol.createEl('button', {
					cls: `sr-add-group${this.group === group.key ? ' is-active' : ''}`,
				});
				el.createSpan({ cls: 'sr-add-group-name', text: group.label });
				el.createSpan({ cls: 'sr-add-group-count', text: String(group.count) });
				el.addEventListener('mouseenter', () => {
					this.group = group.key;
					this.renderItemsOnly();
				});
				el.addEventListener('click', () => {
					this.group = group.key;
					this.renderItemsOnly();
				});
			}
		}

		this.renderItemsOnly();
	}

	/** 只重绘右侧组件列（hover 分组时避免整块重建导致闪烁）。 */
	private renderItemsOnly(): void {
		const list = this.contentEl.querySelector<HTMLElement>('.sr-add-items');
		if (!list) return;
		list.empty();
		const items = this.itemsFor();
		if (items.length === 0) {
			list.createDiv({ cls: 'sr-empty', text: '没有匹配的组件' });
			return;
		}
		for (const item of items) {
			const row = list.createDiv({ cls: 'sr-add-item' });
			const thumb = row.createDiv({ cls: 'sr-add-thumb' });
			buildWidgetPreview(thumb, item.previewType);
			const text = row.createDiv({ cls: 'sr-add-text' });
			text.createDiv({ cls: 'sr-add-name', text: item.name });
			text.createDiv({
				cls: 'sr-add-sub',
				text: `${item.id} · ${item.template ? '模板' : item.space}`,
			});
			row.addEventListener('click', () => void this.choose(item));
		}
	}

	private async choose(item: AddItem): Promise<void> {
		const fromSpace = item.space;
		let id = item.id;
		if (item.template) {
			const inserted = await this.kernel.insertTemplate(item.id, this.spaceId);
			if (!inserted) {
				new Notice(`模板复制失败：${item.id}`);
				return;
			}
			id = inserted;
		}
		if (this.target === 'sidebar') await this.kernel.addWidgetToSidebar(this.spaceId, id, fromSpace);
		else await this.kernel.addWidgetToCanvas(this.spaceId, id, fromSpace);
		this.close();
	}
}
