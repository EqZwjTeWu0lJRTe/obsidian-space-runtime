/** 内核自有加载进度条：用于宿主挂载/插件加载，不接受外部覆盖。 */
export interface LoadingHandle {
	update(progress?: number, label?: string): void;
	done(): void;
}

export function renderLoadingProgress(
	el: HTMLElement,
	label = '加载中…',
	progress?: number,
): LoadingHandle {
	const root = el.createDiv({ cls: 'sr-loading' });
	const text = root.createDiv({ cls: 'sr-loading-label', text: label });
	const track = root.createDiv({ cls: 'sr-loading-track' });
	const bar = track.createDiv({ cls: 'sr-loading-bar' });
	const apply = (value?: number): void => {
		if (typeof value === 'number' && Number.isFinite(value)) {
			bar.removeClass('is-indeterminate');
			bar.setCssProps({ width: `${Math.max(0, Math.min(100, value))}%` });
		} else {
			bar.addClass('is-indeterminate');
			bar.setCssProps({ width: '100%' });
		}
	};
	apply(progress);
	return {
		update(value?: number, nextLabel?: string): void {
			if (nextLabel) text.setText(nextLabel);
			apply(value);
		},
		done(): void {
			root.remove();
		},
	};
}
