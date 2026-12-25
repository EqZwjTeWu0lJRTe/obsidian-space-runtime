import type { HostKind, LayoutRect, SpaceLayout } from './types';

export interface GridSpec {
	cols: number;
	rowH: number;
	gap: number;
	padding: number;
}

// 全局可调指标（由插件设置注入）：组件间距 gap、画布四周间距 padding。
let metricOverrides: { gap?: number; padding?: number } = {};

export function setLayoutMetrics(opts: { gap?: number; padding?: number }): void {
	metricOverrides = { ...metricOverrides, ...opts };
}

export function getLayoutMetrics(): { gap: number; padding: number } {
	const grid = gridFor('main');
	return { gap: grid.gap, padding: grid.padding };
}

export function gridFor(kind: HostKind): GridSpec {
	const base: GridSpec =
		kind === 'sidebar'
			? { cols: 6, rowH: 42, gap: 6, padding: 6 }
			: { cols: 12, rowH: 48, gap: 8, padding: 8 };
	return {
		...base,
		gap: metricOverrides.gap ?? base.gap,
		padding: metricOverrides.padding ?? base.padding,
	};
}

export function defaultSize(kind: HostKind): { w: number; h: number } {
	const grid = gridFor(kind);
	return kind === 'sidebar' ? { w: grid.cols, h: 3 } : { w: 4, h: 3 };
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

export function clampRect(kind: HostKind, rect: LayoutRect): LayoutRect {
	const grid = gridFor(kind);
	const w = clamp(Math.round(rect.w), 1, grid.cols);
	const h = Math.max(1, Math.round(rect.h));
	const x = clamp(Math.round(rect.x), 0, grid.cols - w);
	const y = Math.max(0, Math.round(rect.y));
	return { x, y, w, h };
}

export function autoLayout(kind: HostKind, ids: string[]): SpaceLayout {
	const grid = gridFor(kind);
	const size = defaultSize(kind);
	const layout: SpaceLayout = {};
	let x = 0;
	let y = 0;
	for (const id of ids) {
		if (x + size.w > grid.cols) {
			x = 0;
			y += size.h;
		}
		layout[id] = { x, y, w: size.w, h: size.h };
		x += size.w;
	}
	return layout;
}

export function maxRow(kind: HostKind, layout: SpaceLayout): number {
	let max = 0;
	for (const rect of Object.values(layout)) max = Math.max(max, rect.y + rect.h);
	return max;
}

function placeAfter(kind: HostKind, existing: SpaceLayout, ids: string[]): SpaceLayout {
	const auto = autoLayout(kind, ids);
	const baseY = maxRow(kind, existing);
	const out: SpaceLayout = {};
	for (const id of ids) {
		const rect = auto[id]!;
		out[id] = { ...rect, y: rect.y + baseY };
	}
	return out;
}

export interface ResolveOptions {
	autoAll: boolean;
	autoAdd: boolean;
	exclude?: string[];
}

export function resolveLayout(
	kind: HostKind,
	stored: SpaceLayout | undefined,
	available: string[],
	options: ResolveOptions,
): SpaceLayout {
	const layout: SpaceLayout = {};
	const exclude = new Set(options.exclude ?? []);
	const storedKeys = stored ? Object.keys(stored) : [];
	if (stored && storedKeys.length > 0) {
		for (const id of storedKeys) {
			const rect = stored[id];
			if (rect && available.includes(id)) layout[id] = clampRect(kind, rect);
		}
		if (options.autoAdd) {
			const missing = available.filter((id) => !(id in layout) && !exclude.has(id));
			if (missing.length > 0) Object.assign(layout, placeAfter(kind, layout, missing));
		}
	} else if (options.autoAll) {
		const ids = available.filter((id) => !exclude.has(id));
		Object.assign(layout, autoLayout(kind, ids));
	}
	return layout;
}

export interface PixelRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export function columnWidth(kind: HostKind, containerWidth: number): number {
	const grid = gridFor(kind);
	const usable = Math.max(containerWidth, 120) - grid.padding * 2 - grid.gap * (grid.cols - 1);
	return Math.max(usable / grid.cols, 8);
}

export function rectToPx(kind: HostKind, containerWidth: number, rect: LayoutRect): PixelRect {
	const grid = gridFor(kind);
	const colW = columnWidth(kind, containerWidth);
	return {
		left: grid.padding + rect.x * (colW + grid.gap),
		top: grid.padding + rect.y * (grid.rowH + grid.gap),
		width: Math.max(colW, rect.w * colW + (rect.w - 1) * grid.gap),
		height: Math.max(grid.rowH, rect.h * grid.rowH + (rect.h - 1) * grid.gap),
	};
}

export function applyRect(kind: HostKind, el: HTMLElement, containerWidth: number, rect: LayoutRect): void {
	const px = rectToPx(kind, containerWidth, rect);
	el.style.left = `${px.left}px`;
	el.style.top = `${px.top}px`;
	el.style.width = `${px.width}px`;
	el.style.height = `${px.height}px`;
}

export function containerHeight(kind: HostKind, layout: SpaceLayout, containerWidth: number): number {
	const grid = gridFor(kind);
	const rows = Math.max(maxRow(kind, layout), 1);
	return grid.padding * 2 + rows * grid.rowH + (rows - 1) * grid.gap + grid.rowH + 40;
}

export function overlaps(a: LayoutRect, b: LayoutRect): boolean {
	return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function nextSlot(kind: HostKind, layout: SpaceLayout): LayoutRect {
	const size = defaultSize(kind);
	const grid = gridFor(kind);
	const y = maxRow(kind, layout);
	return { x: 0, y, w: Math.min(size.w, grid.cols), h: size.h };
}

export function resolveCollisions(kind: HostKind, layout: SpaceLayout, movedId: string): SpaceLayout {
	const ids = Object.keys(layout);
	if (!ids.includes(movedId)) return layout;
	const ordered = [
		movedId,
		...ids
			.filter((id) => id !== movedId)
			.sort((a, b) => layout[a]!.y - layout[b]!.y || layout[a]!.x - layout[b]!.x),
	];
	const placed: SpaceLayout = {};
	for (const id of ordered) {
		let rect = { ...layout[id]! };
		let guard = 0;
		while (guard++ < 200) {
			const hit = Object.values(placed).find((other) => overlaps(other, rect));
			if (!hit) break;
			rect = { ...rect, y: hit.y + hit.h };
		}
		placed[id] = clampRect(kind, rect);
	}
	return placed;
}


export function autoPack(kind: HostKind, preferred: SpaceLayout): SpaceLayout {
	const grid = gridFor(kind);
	const cols = grid.cols;
	const ids = Object.keys(preferred);
	if (ids.length === 0) return {};
	const ratioOf = (id: string): number => {
		const r = preferred[id]!;
		return Math.max(1, r.w) / Math.max(1, r.h);
	};

	// 行分组（按偏好宽度贪心）
	const rows: string[][] = [];
	let current: string[] = [];
	let sumW = 0;
	for (const id of ids) {
		const pw = Math.min(cols, Math.max(2, Math.round(preferred[id]!.w)));
		if (current.length > 0 && sumW + pw > cols) {
			rows.push(current);
			current = [];
			sumW = 0;
		}
		current.push(id);
		sumW += pw;
	}
	if (current.length > 0) rows.push(current);

	const out: SpaceLayout = {};
	let y = 0;
	for (const row of rows) {
		// 行内统一高度 H，宽度 w_i = ratio_i * H，使 w_i/h = ratio_i（保持比例）
		const ratios = row.map(ratioOf);
		const sumR = ratios.reduce((a, b) => a + b, 0);
		const h = Math.max(1, Math.round(cols / sumR));
		const widths = ratios.map((r) => Math.max(1, Math.round(r * h)));
		// 调整宽度使恰好铺满 cols
		let diff = cols - widths.reduce((a, b) => a + b, 0);
		let guard = 0;
		while (diff !== 0 && guard++ < 10000) {
			const idx = guard % widths.length;
			if (diff > 0) {
				widths[idx] = widths[idx]! + 1;
				diff--;
			} else if (widths[idx]! > 1) {
				widths[idx] = widths[idx]! - 1;
				diff++;
			}
		}
		let x = 0;
		row.forEach((id, index) => {
			const w = widths[index]!;
			out[id] = { x, y, w, h };
			x += w;
		});
		y += h;
	}
	return out;
}

export function snapFromPointer(
	kind: HostKind,
	containerRect: DOMRect,
	clientX: number,
	clientY: number,
	offsetX: number,
	offsetY: number,
	w: number,
	h: number,
): LayoutRect {
	const grid = gridFor(kind);
	const colW = columnWidth(kind, containerRect.width);
	const left = clientX - containerRect.left - offsetX;
	const top = clientY - containerRect.top - offsetY;
	const x = Math.round((left - grid.padding) / (colW + grid.gap));
	const y = Math.round((top - grid.padding) / (grid.rowH + grid.gap));
	return clampRect(kind, { x, y, w, h });
}

export function resizeFromPointer(
	kind: HostKind,
	containerRect: DOMRect,
	clientX: number,
	clientY: number,
	origin: { x: number; y: number },
): { w: number; h: number } {
	const grid = gridFor(kind);
	const colW = columnWidth(kind, containerRect.width);
	const px = rectToPx(kind, containerRect.width, { ...origin, w: 1, h: 1 });
	const right = clientX - containerRect.left;
	const bottom = clientY - containerRect.top;
	const w = Math.round((right - px.left + grid.gap) / (colW + grid.gap));
	const h = Math.round((bottom - px.top + grid.gap) / (grid.rowH + grid.gap));
	return {
		w: clamp(w, 1, grid.cols - origin.x),
		h: Math.max(1, h),
	};
}

export function resizeContinuousPx(
	kind: HostKind,
	containerRect: DOMRect,
	clientX: number,
	clientY: number,
	origin: { x: number; y: number },
): { width: number; height: number } {
	const grid = gridFor(kind);
	const colW = columnWidth(kind, containerRect.width);
	const px = rectToPx(kind, containerRect.width, { ...origin, w: 1, h: 1 });
	return {
		width: Math.max(colW * 0.5, clientX - containerRect.left - px.left),
		height: Math.max(grid.rowH * 0.6, clientY - containerRect.top - px.top),
	};
}
