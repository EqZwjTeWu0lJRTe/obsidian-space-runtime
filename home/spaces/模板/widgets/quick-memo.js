export default {
	id: 'quick-memo',
	name: '闪念',
	meta: {
		name: '闪念',
		category: '效率',
		previewType: 'form',
		description: '随手记一条闪念并保存草稿，可从命令面板或侧边栏呼出。',
	},
	icon: 'pencil',
	surfaces: {
		command: { name: '闪念' },
		ribbon: { icon: 'pencil', title: '闪念' },
		modal: { title: '闪念', width: 420 },
		floating: { width: 420, height: 260 },
	},
	mount(el, api) {
		const wrap = el.createDiv({ cls: 'sr-stack' });
		const box = wrap.createDiv({ cls: 'memo-composer' });
		const area = box.createEl('textarea', {
			cls: 'memo-input',
			attr: { rows: '4', placeholder: '记一条闪念…' },
		});
		area.value = String(api.settings.get('draft', ''));
		const row = box.createDiv({ cls: 'memo-toolbar' });
		row.createDiv({ cls: 'sr-card-spacer' });
		const save = row.createEl('button', { cls: 'memo-btn is-primary', text: '保存' });
		const status = row.createEl('span', { cls: 'memo-status' });
		save.onclick = () => {
			void api.settings.set('draft', area.value).then(() => status.setText('已保存'));
		};
	},
};
