import type { WidgetPreviewType } from './types';

/** 用纯 CSS 骨架渲染组件缩略图（@ 菜单与模板抽屉共用）。 */
export function buildWidgetPreview(container: HTMLElement, type: WidgetPreviewType): void {
	// 独立一层：外层控制尺寸，内层骨架撑满（避免 .sr-preview 的 100% 覆盖容器尺寸）。
	const el = container.createDiv({ cls: `sr-preview is-${type}` });
	if (type === 'list') {
		for (let i = 0; i < 3; i++) {
			const row = el.createDiv({ cls: 'sr-preview-row' });
			row.createSpan({ cls: 'sr-preview-dot' });
			row.createSpan({ cls: 'sr-preview-bar' });
		}
	} else if (type === 'table') {
		const grid = el.createDiv({ cls: 'sr-preview-grid' });
		for (let i = 0; i < 9; i++) grid.createDiv({ cls: i < 3 ? 'sr-preview-cell is-head' : 'sr-preview-cell' });
	} else if (type === 'chart') {
		const bars = el.createDiv({ cls: 'sr-preview-bars' });
		for (const h of [40, 70, 55, 90, 65]) {
			const bar = bars.createDiv({ cls: 'sr-preview-barcol' });
			bar.style.height = `${h}%`;
		}
	} else if (type === 'kanban') {
		const cols = el.createDiv({ cls: 'sr-preview-kanban' });
		for (let i = 0; i < 3; i++) {
			const col = cols.createDiv({ cls: 'sr-preview-kcol' });
			col.createDiv({ cls: 'sr-preview-kcard' });
			if (i !== 2) col.createDiv({ cls: 'sr-preview-kcard is-short' });
		}
	} else if (type === 'heatmap') {
		const grid = el.createDiv({ cls: 'sr-preview-heat' });
		for (let i = 0; i < 24; i++) {
			const cell = grid.createDiv({ cls: 'sr-preview-heat-cell' });
			cell.style.opacity = String(0.35 + (i % 5) * 0.15);
		}
	} else if (type === 'clock') {
		const clock = el.createDiv({ cls: 'sr-preview-clock' });
		clock.createDiv({ cls: 'sr-preview-hand is-hour' });
		clock.createDiv({ cls: 'sr-preview-hand is-minute' });
	} else if (type === 'form') {
		for (let i = 0; i < 3; i++) el.createDiv({ cls: i === 2 ? 'sr-preview-field is-short' : 'sr-preview-field' });
	} else {
		for (let i = 0; i < 3; i++) el.createDiv({ cls: i === 2 ? 'sr-preview-line is-short' : 'sr-preview-line' });
	}
}
