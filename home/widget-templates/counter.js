export default {
	id: 'counter',
	name: '计数器',
	meta: {
		name: '计数器',
		category: '数据',
		previewType: 'chart',
		description: '带加减按钮的计数器，数值自动保存。',
	},
	icon: 'hash',
	mount(el, api) {
		api.css(`
			.sr-counter { align-items: center; justify-content: center; height: 100%; }
			.sr-counter-num { font-size: var(--sr-font-xxl); }
		`);
		let value = Number(api.settings.get('value', 0));
		const wrap = el.createDiv({ cls: 'sr-stack sr-counter' });
		const num = wrap.createDiv({ cls: 'sr-kpi-value sr-counter-num sr-num' });
		const btns = wrap.createDiv({ cls: 'sr-row' });
		const minus = btns.createEl('button', { cls: 'sr-btn is-secondary', text: '−' });
		const plus = btns.createEl('button', { cls: 'sr-btn is-primary', text: '+' });
		const paint = () => num.setText(String(value));
		const persist = () => void api.settings.set('value', value);
		minus.onclick = () => {
			value -= 1;
			paint();
			persist();
		};
		plus.onclick = () => {
			value += 1;
			paint();
			persist();
		};
		paint();
	},
};
