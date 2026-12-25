// 组件缩略图：纯 CSS 骨架。
// 与内核「+ 添加组件」的预览共用同一套 .sr-preview-* 样式（内核未暴露构建函数，
// 所以这里按 previewType 生成同样的结构，别再退回单图标）。

const PREVIEW_TYPES = new Set(['list', 'table', 'chart', 'kanban', 'heatmap', 'clock', 'form', 'text']);

export function normalizePreviewType(type) {
	return PREVIEW_TYPES.has(type) ? type : 'text';
}

export function renderWidgetPreview(container, type) {
	container.empty();
	const kind = normalizePreviewType(type);
	const el = container.createDiv({ cls: `sr-preview is-${kind}` });

	if (kind === 'list') {
		for (let i = 0; i < 3; i++) {
			const row = el.createDiv({ cls: 'sr-preview-row' });
			row.createSpan({ cls: 'sr-preview-dot' });
			row.createSpan({ cls: 'sr-preview-bar' });
		}
		return;
	}

	if (kind === 'table') {
		const grid = el.createDiv({ cls: 'sr-preview-grid' });
		for (let i = 0; i < 9; i++) grid.createDiv({ cls: i < 3 ? 'sr-preview-cell is-head' : 'sr-preview-cell' });
		return;
	}

	if (kind === 'chart') {
		const bars = el.createDiv({ cls: 'sr-preview-bars' });
		for (const h of [40, 70, 55, 90, 65]) {
			const bar = bars.createDiv({ cls: 'sr-preview-barcol' });
			bar.style.height = `${h}%`;
		}
		return;
	}

	if (kind === 'kanban') {
		const cols = el.createDiv({ cls: 'sr-preview-kanban' });
		for (let i = 0; i < 3; i++) {
			const col = cols.createDiv({ cls: 'sr-preview-kcol' });
			col.createDiv({ cls: 'sr-preview-kcard' });
			if (i !== 2) col.createDiv({ cls: 'sr-preview-kcard is-short' });
		}
		return;
	}

	if (kind === 'heatmap') {
		const grid = el.createDiv({ cls: 'sr-preview-heat' });
		for (let i = 0; i < 24; i++) {
			const cell = grid.createDiv({ cls: 'sr-preview-heat-cell' });
			cell.style.opacity = String(0.35 + (i % 5) * 0.15);
		}
		return;
	}

	if (kind === 'clock') {
		const clock = el.createDiv({ cls: 'sr-preview-clock' });
		clock.createDiv({ cls: 'sr-preview-hand is-hour' });
		clock.createDiv({ cls: 'sr-preview-hand is-minute' });
		return;
	}

	if (kind === 'form') {
		for (let i = 0; i < 3; i++) el.createDiv({ cls: i === 2 ? 'sr-preview-field is-short' : 'sr-preview-field' });
		return;
	}

	for (let i = 0; i < 3; i++) el.createDiv({ cls: i === 2 ? 'sr-preview-line is-short' : 'sr-preview-line' });
}
