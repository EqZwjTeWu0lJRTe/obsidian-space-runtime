import { FuzzySuggestModal, type FuzzyMatch } from 'obsidian';

export interface SurfacePickerItem {
	id: string;
	space: string;
}

/** 命令面板用：选择一个组件，再以模态框/独立窗口打开。 */
export class WidgetSurfacePicker extends FuzzySuggestModal<SurfacePickerItem> {
	constructor(
		app: ConstructorParameters<typeof FuzzySuggestModal>[0],
		private items: SurfacePickerItem[],
		private onPick: (item: SurfacePickerItem) => void,
		mode: 'modal' | 'popout',
	) {
		super(app);
		this.setPlaceholder(mode === 'modal' ? '选择要以模态框打开的组件' : '选择要在独立窗口打开的组件');
	}

	getItems(): SurfacePickerItem[] {
		return this.items;
	}

	getItemText(item: SurfacePickerItem): string {
		return `${item.id} · ${item.space}`;
	}

	renderSuggestion(match: FuzzyMatch<SurfacePickerItem>, el: HTMLElement): void {
		el.createSpan({ cls: 'sr-suggest-id', text: match.item.id });
		el.createSpan({ cls: 'sr-suggest-space', text: match.item.space });
	}

	onChooseItem(item: SurfacePickerItem): void {
		this.onPick(item);
	}
}
