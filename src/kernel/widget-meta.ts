import type { WidgetDefinition, WidgetMeta, WidgetPreviewType } from './types';

export const DEFAULT_CATEGORY = '其他';
export const DEFAULT_PREVIEW: WidgetPreviewType = 'text';

const PREVIEWS: readonly WidgetPreviewType[] = [
	'list',
	'table',
	'chart',
	'kanban',
	'heatmap',
	'clock',
	'form',
	'text',
];

export interface NormalizedWidgetMeta {
	name: string;
	category: string;
	previewType: WidgetPreviewType;
}

/** 把 widget 的 meta 归一化（名称回退 id，分类回退「其他」，未知预览回退 text）。 */
export function normalizeWidgetMeta(def: WidgetDefinition, fallbackId: string): NormalizedWidgetMeta {
	const meta: WidgetMeta = def.meta ?? {};
	const name = (meta.name ?? def.name ?? fallbackId).trim() || fallbackId;
	const category = (meta.category ?? DEFAULT_CATEGORY).trim() || DEFAULT_CATEGORY;
	const raw = meta.previewType;
	const previewType = raw && (PREVIEWS as readonly string[]).includes(raw) ? raw : DEFAULT_PREVIEW;
	return { name, category, previewType };
}

/** 按分类分组（分类按名称排序，「其他」置底）。 */
export function groupByCategory<T extends { meta: NormalizedWidgetMeta }>(
	items: T[],
): Array<{ category: string; items: T[] }> {
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const key = item.meta.category;
		const list = groups.get(key);
		if (list) list.push(item);
		else groups.set(key, [item]);
	}
	return [...groups.entries()]
		.sort(([a], [b]) => {
			if (a === DEFAULT_CATEGORY) return 1;
			if (b === DEFAULT_CATEGORY) return -1;
			return a.localeCompare(b, 'zh-Hans-CN');
		})
		.map(([category, list]) => ({ category, items: list }));
}
