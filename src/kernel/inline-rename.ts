export function inlineRename(el: HTMLElement, current: string, commit: (value: string) => void): void {
	if (el.isContentEditable) return;
	el.contentEditable = 'true';
	el.addClass('sr-renaming');

	const range = activeDocument.createRange();
	range.selectNodeContents(el);
	const selection = activeWindow.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);

	const onBlur = (): void => done(true);
	const onKey = (evt: KeyboardEvent): void => {
		if (evt.key === 'Enter') {
			evt.preventDefault();
			done(true);
		} else if (evt.key === 'Escape') {
			evt.preventDefault();
			done(false);
		}
	};

	function done(save: boolean): void {
		el.contentEditable = 'false';
		el.removeClass('sr-renaming');
		el.removeEventListener('blur', onBlur);
		el.removeEventListener('keydown', onKey);
		const value = (el.textContent ?? '').trim();
		if (save && value !== '' && value !== current) {
			commit(value);
		} else {
			el.textContent = current;
		}
	}

	el.addEventListener('blur', onBlur);
	el.addEventListener('keydown', onKey);
}
