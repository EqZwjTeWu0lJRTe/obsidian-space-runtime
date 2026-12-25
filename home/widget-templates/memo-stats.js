// memo-stats.js — 问候 + 统计 + 今日日记（参考 主页.md 的统计逻辑）
import { createCard } from 'lib/card.js';
import {
	dayStr,
	diaryPathFor,
	filesUnder,
	isDiaryName,
	nowHM,
	notifyChanged,
	onChanged,
	subfoldersOf,
	writeText,
} from 'lib/memo.js';

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function greeting(hour) {
	if (hour < 6) return '🌙 夜深了';
	if (hour < 9) return '🌅 早上好';
	if (hour < 12) return '☀️ 上午好';
	if (hour < 14) return '🌞 中午好';
	if (hour < 18) return '🌤️ 下午好';
	return '🌆 晚上好';
}

export default {
	id: 'memo-stats',
	meta: {
		name: '统计',
		category: '数据',
		previewType: 'chart',
		description: '汇总笔记、待处理、日记与领域的数量，并显示今日日记状态。',
	},
	mount(el, api) {
		const { titleEl, metaEl, body } = createCard(el);

		const grid = body.createDiv({ cls: 'memo-statgrid' });
		const diaryBox = body.createDiv({ cls: 'memo-card' });

		const stat = (label, value) => {
			const box = grid.createDiv({ cls: 'memo-stat' });
			box.createDiv({ cls: 'memo-stat-num', text: String(value) });
			box.createDiv({ cls: 'memo-stat-label', text: label });
		};

		const render = () => {
			const now = new Date();
			titleEl.setText(greeting(now.getHours()));
			metaEl.setText(`${dayStr(now)} 星期${WEEKDAYS[now.getDay()]}`);

			grid.empty();
			stat('📝 笔记', api.app.vault.getMarkdownFiles().length);
			stat('📥 待处理', filesUnder(api, 'inbox').length);
			stat('📓 日记', filesUnder(api, '日记').filter((f) => isDiaryName(f.basename)).length);
			stat('📂 领域', subfoldersOf(api, '领域').length);

			const path = diaryPathFor(now);
			const file = api.app.vault.getAbstractFileByPath(path);
			diaryBox.empty();
			const line = diaryBox.createDiv({ cls: 'sr-card-meta' });
			if (file) {
				line.appendText('今日日记已就绪 · ');
				const open = line.createSpan({ cls: 'memo-link', text: '打开 →' });
				open.onclick = () => {
					void api.app.workspace.openLinkText(path, '', false);
				};
			} else {
				line.appendText('今日日记尚未创建 · ');
				const create = line.createSpan({ cls: 'memo-link', text: '创建' });
				create.onclick = async () => {
					const seed =
						`---\n` +
						`date: ${dayStr(now)}\n` +
						`updated: ${dayStr(now)} ${nowHM()}\n` +
						`tags:\n` +
						`---\n\n` +
						`**📝 重点事件**\n\n` +
						`**💡 思考与感悟**\n`;
					await writeText(api, path, seed);
					render();
					notifyChanged(api);
					void api.app.workspace.openLinkText(path, '', false);
				};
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
