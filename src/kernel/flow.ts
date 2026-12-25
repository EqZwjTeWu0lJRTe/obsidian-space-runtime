import { gridFor } from './layout';
import type { FlowItem, FlowLayout, SpaceLayout } from './types';

/**
 * 流式布局纯函数：顺序即位置，colSpan 决定占几列。
 * 不读写 DOM、不碰文件，便于单测与后续 AI arrangement 复用。
 */

export interface FlowOptions {
	cols?: number;
	defaultSpan?: number;
}

export function flowDefaultSpan(cols: number): number {
	return Math.max(2, Math.floor(cols / 2));
}

export function clampSpan(span: number, cols: number): number {
	if (!Number.isFinite(span)) return flowDefaultSpan(cols);
	return Math.min(Math.max(Math.round(span), 1), Math.max(1, cols));
}

/** 与 `.sr-canvas-flow .sr-widget` 的 CSS min-height 保持一致。 */
export const FLOW_MIN_HEIGHT_PX = 160;
export const FLOW_MAX_HEIGHT_PX = 4000;

export function clampHeightPx(value: number): number | undefined {
	if (!Number.isFinite(value)) return undefined;
	return Math.min(Math.max(Math.round(value), FLOW_MIN_HEIGHT_PX), FLOW_MAX_HEIGHT_PX);
}

/** 去重、过滤不可见项、补齐缺失项，并 clamp 所有跨度。 */
export function normalizeFlow(
	stored: FlowLayout | undefined,
	visible: string[],
	options: FlowOptions = {},
): FlowLayout {
	const cols = Math.max(1, Math.round(options.cols ?? gridFor('main').cols));
	const fallback = clampSpan(options.defaultSpan ?? flowDefaultSpan(cols), cols);
	const allowed = new Set(visible);
	const order: string[] = [];
	for (const id of stored?.order ?? []) {
		if (!allowed.has(id) || order.includes(id)) continue;
		order.push(id);
	}
	for (const id of visible) {
		if (!order.includes(id)) order.push(id);
	}
	const meta: Record<string, FlowItem> = {};
	for (const id of order) {
		const src = stored?.meta?.[id];
		const item: FlowItem = { colSpan: clampSpan(src?.colSpan ?? fallback, cols) };
		if (typeof src?.rowSpan === 'number' && Number.isFinite(src.rowSpan) && src.rowSpan > 1) {
			item.rowSpan = Math.min(Math.round(src.rowSpan), 40);
		}
		if (src?.height === 'auto' || src?.height === 'fixed') item.height = src.height;
		const hpx = typeof src?.heightPx === 'number' ? clampHeightPx(src.heightPx) : undefined;
		if (hpx) item.heightPx = hpx;
		meta[id] = item;
	}
	return { order, meta };
}

/** 从自由网格生成等效顺序：先 y 后 x；w → colSpan。 */
export function flowFromGrid(layout: SpaceLayout, visible: string[], options: FlowOptions = {}): FlowLayout {
	const cols = Math.max(1, Math.round(options.cols ?? gridFor('main').cols));
	const fallback = clampSpan(options.defaultSpan ?? flowDefaultSpan(cols), cols);
	const rank = new Map(visible.map((id, index) => [id, index]));
	const ids = [...visible].sort((a, b) => {
		const ra = layout[a];
		const rb = layout[b];
		if (!ra && !rb) return (rank.get(a) ?? 0) - (rank.get(b) ?? 0);
		if (!ra) return 1;
		if (!rb) return -1;
		return ra.y - rb.y || ra.x - rb.x || (rank.get(a) ?? 0) - (rank.get(b) ?? 0);
	});
	const meta: Record<string, FlowItem> = {};
	for (const id of ids) {
		const rect = layout[id];
		meta[id] = { colSpan: clampSpan(rect?.w ?? fallback, cols) };
	}
	return { order: ids, meta };
}

/** 把 id 移到剩余顺序中的 index 位置（index 以移除自己后的数组计）。 */
export function moveInOrder(order: string[], id: string, index: number): string[] {
	const rest = order.filter((item) => item !== id);
	const at = Math.min(Math.max(Math.round(index), 0), rest.length);
	return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** 覆盖单项配置；未给出的 colSpan 保持原值。 */
export function setFlowItem(flow: FlowLayout, id: string, patch: FlowItem, cols = 12): FlowLayout {
	const prev = flow.meta[id] ?? {};
	const next: FlowItem = { ...prev, ...patch };
	next.colSpan = clampSpan(next.colSpan ?? flowDefaultSpan(cols), cols);
	if (next.rowSpan !== undefined) {
		next.rowSpan = Number.isFinite(next.rowSpan) ? Math.min(Math.max(Math.round(next.rowSpan), 1), 40) : undefined;
		if (next.rowSpan === 1) delete next.rowSpan;
	}
	if (next.heightPx !== undefined) {
		const hpx = clampHeightPx(next.heightPx);
		if (hpx) next.heightPx = hpx;
		else delete next.heightPx;
	}
	return { order: flow.order, meta: { ...flow.meta, [id]: next } };
}

/** 指针横向位置 → 跨度（用于拖拽缩放）。 */
export function flowSpanFromPointer(
	cols: number,
	containerRect: { left: number; width: number },
	clientX: number,
): number {
	const grid = gridFor('main');
	const usable = Math.max(containerRect.width, 120) - grid.padding * 2 - grid.gap * (cols - 1);
	const colW = Math.max(usable / cols, 8);
	const span = Math.round((clientX - containerRect.left - grid.padding + grid.gap) / (colW + grid.gap));
	return clampSpan(span, cols);
}

/** rowSpan → 最小像素高度（行高沿用主区网格）。 */
export function flowMinHeight(item: FlowItem | undefined): string {
	if (!item || item.heightPx || item.height !== 'fixed' || !item.rowSpan) return '';
	const grid = gridFor('main');
	return `${item.rowSpan * grid.rowH + (item.rowSpan - 1) * grid.gap}px`;
}

/** 手动高度 → 固定像素高度（优先于 rowSpan）。 */
export function flowHeight(item: FlowItem | undefined): string {
	if (!item?.heightPx) return '';
	return `${clampHeightPx(item.heightPx)}px`;
}
