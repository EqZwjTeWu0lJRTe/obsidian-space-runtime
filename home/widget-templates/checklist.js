export default {
	id: 'checklist',
	name: '清单',
	meta: {
		name: '清单',
		category: '效率',
		previewType: 'list',
		description: '可勾选的清单，支持增删条目并自动保存完成状态。',
	},
	icon: 'check-square',
	mount(el, api) {
		api.css(`
			.sr-checklist { height: 100%; }
			.sr-checklist-item { display: flex; align-items: center; gap: var(--sr-space-2); padding: var(--sr-space-2); border-radius: var(--sr-radius-sm); background: var(--background-secondary); }
			.sr-checklist-item.is-done span { color: var(--sr-text-2); text-decoration: line-through; }
			.sr-checklist-text { flex: 1; }
			.sr-checklist-del { color: var(--sr-text-2); cursor: pointer; }
		`);
		const items = api.settings.get('items', ['写周报', '喝水']);
		const list = el.createDiv({ cls: 'sr-stack sr-checklist' });
		const persist = () => void api.settings.set('items', items);
		const render = () => {
			list.empty();
			items.forEach((item, index) => {
				const done = typeof item === 'string' ? false : Boolean(item.done);
				const text = typeof item === 'string' ? item : item.text;
				const row = list.createDiv({ cls: `sr-checklist-item${done ? ' is-done' : ''}` });
				const box = row.createEl('input', { attr: { type: 'checkbox' } });
				box.checked = done;
				box.onchange = () => {
					items[index] = { text, done: box.checked };
					persist();
					render();
				};
				row.createSpan({ cls: 'sr-checklist-text', text });
				const del = row.createSpan({ cls: 'sr-checklist-del', text: '×' });
				del.onclick = () => {
					items.splice(index, 1);
					persist();
					render();
				};
			});
		};
		render();
		const input = list.createEl('input', { cls: 'sr-input', attr: { placeholder: '回车添加…' } });
		input.addEventListener('keydown', (evt) => {
			if (evt.key !== 'Enter' || !input.value.trim()) return;
			items.push({ text: input.value.trim(), done: false });
			input.value = '';
			persist();
			render();
		});
	},
};
