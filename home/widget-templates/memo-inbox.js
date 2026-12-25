// memo-inbox.js — 待处理收件箱（inbox/ 下的笔记，按创建时间倒序）
import { createCard } from 'lib/card.js';
import { formatRelative, onChanged } from 'lib/memo.js';

const LIMIT = 8;

export default {
	id: 'memo-inbox',
	meta: {
		name: '收件箱',
		category: '效率',
		previewType: 'list',
		description: '列出 inbox 目录中待整理的笔记，方便逐条处理。',
	},
	mount(el, api) {
		const { metaEl, body } = createCard(el, { title: '📥 待处理', scroll: true });
		body.addClass('memo-list');

		const render = () => {
			const all = api.app.vault
				.getMarkdownFiles()
				.filter((f) => f.path.startsWith('inbox/'))
				.sort((a, b) => b.stat.ctime - a.stat.ctime);

			metaEl.setText(all.length ? `${all.length} 条` : '');
			body.empty();

			if (!all.length) {
				body.createDiv({ cls: 'memo-empty', text: '🎉 收件箱已清空' });
				return;
			}

			for (const f of all.slice(0, LIMIT)) {
				const row = body.createDiv({ cls: 'memo-row' });
				row.createSpan({ cls: 'memo-row-name', text: f.basename });
				row.createSpan({ cls: 'memo-row-meta', text: formatRelative(f.stat.ctime) });
				row.onclick = () => {
					void api.app.workspace.openLinkText(f.path, '', false);
				};
			}
			if (all.length > LIMIT) {
				body.createDiv({ cls: 'sr-card-meta', text: `…另有 ${all.length - LIMIT} 条` });
			}
		};

		render();

		let timer = 0;
		const schedule = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(render, 800);
		};
		api.effect(() => window.clearTimeout(timer));
		onChanged(api, schedule);
		['create', 'delete', 'rename'].forEach((name) => api.events.on(name, schedule));
	},
};
