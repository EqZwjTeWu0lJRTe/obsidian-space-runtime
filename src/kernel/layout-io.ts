import { Modal, Setting, type App } from 'obsidian';
import { clampHeightPx } from './flow';
import type { FlowItem, FlowLayout, LayoutMode, LayoutRect, SpaceLayout, SpaceMeta } from './types';

export const LAYOUT_EXPORT_VERSION = 2;

export interface LayoutExport {
	version: number;
	space: string;
	layout: SpaceLayout;
	/** 布局引擎；v1 导出没有该字段，导入时按 grid 处理。 */
	mode: LayoutMode;
	flow: FlowLayout | null;
	names: Record<string, string>;
	hidden: string[];
	sidebar: SpaceMeta['sidebar'] | null;
}

export interface LayoutImport {
	layout: SpaceLayout;
	mode?: LayoutMode;
	flow?: FlowLayout;
	names: Record<string, string>;
	hidden: string[];
	sidebar?: SpaceMeta['sidebar'];
}

/** 把某空间的布局相关元数据打包成可分享的 JSON。 */
export function buildLayoutExport(spaceId: string, meta: SpaceMeta): LayoutExport {
	return {
		version: LAYOUT_EXPORT_VERSION,
		space: spaceId,
		layout: meta.layout ?? {},
		mode: meta.layoutMode ?? 'grid',
		flow: meta.flowLayout ?? null,
		names: meta.names ?? {},
		hidden: [...(meta.hidden ?? [])],
		sidebar: meta.sidebar ?? null,
	};
}

function validFlow(value: unknown): FlowLayout | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const src = value as Record<string, unknown>;
	const order: string[] = [];
	if (Array.isArray(src.order)) {
		for (const id of src.order) {
			if (typeof id === 'string' && !order.includes(id)) order.push(id);
		}
	}
	const meta: Record<string, FlowItem> = {};
	if (src.meta && typeof src.meta === 'object' && !Array.isArray(src.meta)) {
		for (const [id, raw] of Object.entries(src.meta as Record<string, unknown>)) {
			if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
			const r = raw as Record<string, unknown>;
			const item: FlowItem = {};
			if (typeof r.colSpan === 'number' && Number.isFinite(r.colSpan)) {
				item.colSpan = Math.min(Math.max(Math.round(r.colSpan), 1), 12);
			}
			if (typeof r.rowSpan === 'number' && Number.isFinite(r.rowSpan)) {
				item.rowSpan = Math.min(Math.max(Math.round(r.rowSpan), 1), 40);
			}
			if (r.height === 'auto' || r.height === 'fixed') item.height = r.height;
			if (typeof r.heightPx === 'number' && Number.isFinite(r.heightPx)) {
				const heightPx = clampHeightPx(r.heightPx);
				if (heightPx) item.heightPx = heightPx;
			}
			meta[id] = item;
		}
	}
	if (order.length === 0 && Object.keys(meta).length === 0) return null;
	return { order, meta };
}

function validRect(value: unknown): LayoutRect | null {
	if (!value || typeof value !== 'object') return null;
	const r = value as Record<string, unknown>;
	const nums = [r.x, r.y, r.w, r.h].map((n) => (typeof n === 'number' && Number.isFinite(n) ? n : NaN));
	if (nums.some((n) => Number.isNaN(n))) return null;
	const x = nums[0]!;
	const y = nums[1]!;
	const w = nums[2]!;
	const h = nums[3]!;
	if (w <= 0 || h <= 0) return null;
	return { x, y, w, h };
}

/** 解析 / 校验导入的布局 JSON；结构非法时抛错。 */
export function parseLayoutImport(text: string): LayoutImport {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error('不是合法的 JSON');
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('JSON 顶层需是对象');
	}
	const src = parsed as Record<string, unknown>;

	const layout: SpaceLayout = {};
	if (src.layout !== undefined) {
		if (typeof src.layout !== 'object' || src.layout === null || Array.isArray(src.layout)) {
			throw new Error('layout 需是对象');
		}
		for (const [id, value] of Object.entries(src.layout as Record<string, unknown>)) {
			const rect = validRect(value);
			if (rect) layout[id] = rect;
		}
	}

	const names: Record<string, string> = {};
	if (src.names && typeof src.names === 'object' && !Array.isArray(src.names)) {
		for (const [id, value] of Object.entries(src.names as Record<string, unknown>)) {
			if (typeof value === 'string') names[id] = value;
		}
	}

	const hidden: string[] = [];
	if (Array.isArray(src.hidden)) {
		for (const value of src.hidden) if (typeof value === 'string') hidden.push(value);
	}

	const out: LayoutImport = { layout, names, hidden };
	if (src.mode === 'flow' || src.mode === 'grid') out.mode = src.mode;
	// 即使当前是 grid 也保留 flow 配置，便于导出/导入往返后随时切回。
	const flow = validFlow(src.flow);
	if (flow) out.flow = flow;
	if (src.sidebar && typeof src.sidebar === 'object' && !Array.isArray(src.sidebar)) {
		const side = src.sidebar as Record<string, unknown>;
		const sanitized: NonNullable<SpaceMeta['sidebar']> = {};
		if (Array.isArray(side.widgets)) {
			sanitized.widgets = side.widgets.filter((w): w is string => typeof w === 'string');
		}
		if (typeof side.active === 'number') sanitized.active = side.active;
		if (typeof side.widget === 'string' || side.widget === null) sanitized.widget = side.widget;
		out.sidebar = sanitized;
	}
	return out;
}

type LayoutIoMode = 'export' | 'import';

/** 布局导入/导出弹窗（导出只读 + 复制；导入粘贴 + 校验后回调）。 */
export class LayoutIoModal extends Modal {
	constructor(
		app: App,
		private options: { mode: LayoutIoMode; value?: string; onImport?: (parsed: LayoutImport) => void },
	) {
		super(app);
	}

	onOpen(): void {
		const { mode, value } = this.options;
		this.titleEl.setText(mode === 'export' ? '导出当前空间布局' : '导入空间布局');
		if (mode === 'export') {
			this.contentEl.createEl('p', {
				cls: 'setting-item-description',
				text: '复制下面的 JSON，可在其他库/空间导入。',
			});
		}
		const area = this.contentEl.createEl('textarea', { cls: 'sr-layout-json' });
		area.rows = 16;
		area.value = value ?? '';
		if (mode === 'export') area.readOnly = true;

		const errorEl = this.contentEl.createDiv({ cls: 'sr-layout-error is-hidden' });

		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText('关闭').onClick(() => this.close()))
			.addButton((b) => {
				if (mode === 'export') {
					b.setButtonText('复制').setCta().onClick(async () => {
						try {
							await navigator.clipboard.writeText(area.value);
							b.setButtonText('已复制');
						} catch {
							area.select();
						}
					});
				} else {
					b.setButtonText('导入').setCta().onClick(() => {
						const text = area.value.trim();
						if (text === '') return;
						errorEl.addClass('is-hidden');
						try {
							const parsed = parseLayoutImport(text);
							this.options.onImport?.(parsed);
							this.close();
						} catch (err) {
							errorEl.setText(`导入失败：${err instanceof Error ? err.message : String(err)}`);
							errorEl.removeClass('is-hidden');
						}
					});
				}
			});
		if (mode === 'import') window.setTimeout(() => area.focus(), 30);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
