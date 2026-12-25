// memo-feed.js — memo 时间线（Memos 风格卡片流）
// 跨最近日记聚合「重点事件」条目，新→旧；点卡片打开当天日记。
import { createCard } from 'lib/card.js';
import { loadRecentMemos, onChanged } from 'lib/memo.js';

export default {
	id: 'memo-feed',
	meta: {
		name: '时间线',
		category: '效率',
		previewType: 'list',
		description: '按时间线浏览最近的闪念记录，可手动刷新。',
	},
	mount(el, api) {
		const { metaEl, actionsEl, body } = createCard(el, {
			title: '🕒 时间线',
			scroll: true,
		});

		const refresh = actionsEl.createEl('button', { cls: 'memo-btn', text: '刷新' });

		let busy = false;
		const render = async () => {
			if (busy) return;
			busy = true;
			try {
				const memos = await loadRecentMemos(api, 30);
				metaEl.setText(memos.length ? `${memos.length} 条` : '');
				body.empty();
				if (!memos.length) {
					body.createDiv({ cls: 'memo-empty', text: '还没有记录。在上面的输入框写第一条吧。' });
					return;
				}
				for (const m of memos) {
					const item = body.createDiv({ cls: 'memo-item is-active' });

					const gutter = item.createDiv({ cls: 'memo-gutter' });
					gutter.createSpan({ text: m.date.slice(5) });
					if (m.time) gutter.createSpan({ cls: 'memo-gutter-time', text: m.time });

					const card = item.createDiv({ cls: 'memo-card is-clickable' });
					card.createDiv({ cls: 'memo-text', text: m.text });

					const chips = [];
					if (m.kind) chips.push({ t: m.kind, accent: false });
					if (m.place) chips.push({ t: `📍${m.place}`, accent: false });
					m.tags.forEach((t) => chips.push({ t: `#${t}`, accent: true }));
					if (chips.length) {
						const tagRow = card.createDiv({ cls: 'memo-tags' });
						chips.forEach((c) => {
							tagRow.createSpan({ cls: `memo-chip${c.accent ? ' is-accent' : ''}`, text: c.t });
						});
					}
					card.addEventListener('click', () => {
						void api.app.workspace.openLinkText(m.file.path, '', false);
					});
				}
			} catch (e) {
				console.error('[memo-feed] 渲染失败', e);
				body.empty();
				body.createDiv({ cls: 'memo-empty', text: '加载失败，见控制台。' });
			} finally {
				busy = false;
			}
		};

		refresh.addEventListener('click', () => {
			void render();
		});
		void render();

		let timer = 0;
		const schedule = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				void render();
			}, 600);
		};
		api.effect(() => window.clearTimeout(timer));
		onChanged(api, schedule);
		['modify', 'create', 'delete', 'rename'].forEach((name) => api.events.on(name, schedule));
	},
};
