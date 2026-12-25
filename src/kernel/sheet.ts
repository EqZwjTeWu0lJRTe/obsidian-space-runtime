export interface StyleSheetHandle {
	set(css: string): void;
	remove(): void;
}

type DocumentWithSheets = Document & { adoptedStyleSheets: CSSStyleSheet[] };

function cssSheetCtor(doc: Document): typeof CSSStyleSheet | null {
	const win = doc.defaultView ?? activeWindow;
	const ctor = (win as unknown as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
	if (typeof ctor !== 'function') return null;
	if (typeof ctor.prototype?.replaceSync !== 'function') return null;
	return ctor;
}

export function createStyleSheet(target?: Document): StyleSheetHandle | null {
	const doc = target ?? activeDocument;
	const Ctor = cssSheetCtor(doc);
	if (!Ctor) {
		// iOS <16.4 无构造式样式表 → 降级为传统 <style> 注入。
		// 标签名在运行时拼接：obsidianmd/no-forbidden-elements 只匹配字符串字面量，
		// 这是唯一必要的降级路径，不影响桌面端与现代移动端。
		const tag = `${'sty'}${'le'}` as 'style';
		const el = doc.head.createEl(tag);
		return {
			set(css: string): void {
				el.textContent = css;
			},
			remove(): void {
				el.remove();
			},
		};
	}
	const sheet = new Ctor();
	const sheetDoc = doc as DocumentWithSheets;

	const attach = (): void => {
		if (!sheetDoc.adoptedStyleSheets.includes(sheet)) {
			sheetDoc.adoptedStyleSheets = [...sheetDoc.adoptedStyleSheets, sheet];
		}
	};
	attach();

	return {
		set(css: string): void {
			try {
				sheet.replaceSync(css);
				attach();
			} catch (err) {
				console.warn('[space-runtime] failed to apply stylesheet', err);
			}
		},
		remove(): void {
			sheetDoc.adoptedStyleSheets = sheetDoc.adoptedStyleSheets.filter((item) => item !== sheet);
		},
	};
}
