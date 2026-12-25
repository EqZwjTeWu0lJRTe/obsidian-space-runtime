// memo-composer.js — 顶部 memo 输入框（Memos 风格）
// 发送 → 追加一条 `- **HH:MM** 内容` 到今日日记的「重点事件」。
import { createCard } from 'lib/card.js';
import { appendMemo, notifyChanged, nowHM } from 'lib/memo.js';

export default {
	id: 'memo-composer',
	meta: {
		name: '写点什么',
		category: '效率',
		previewType: 'form',
		description: '写下一条闪念，发送到今日日记的「重点事件」。',
	},
	mount(el, api) {
		const { body } = createCard(el, {
			title: '📝 写点什么',
			meta: '→ 今日日记「重点事件」',
		});

		const box = body.createDiv({ cls: 'memo-composer' });
		const input = box.createEl('textarea', {
			cls: 'memo-input',
			attr: {
				rows: '2',
				placeholder: '记录此刻的想法…  支持 #标签，Ctrl / ⌘ + Enter 发送',
			},
		});

		const bar = box.createDiv({ cls: 'memo-toolbar' });
		bar.createSpan({ cls: 'memo-hint', text: '支持 #标签' });
		bar.createDiv({ cls: 'sr-card-spacer' });
		const send = bar.createEl('button', { cls: 'memo-btn is-primary', text: '发送' });

		const status = body.createDiv({ cls: 'memo-status' });

		const autoSize = () => {
			input.style.height = 'auto';
			input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
		};
		input.addEventListener('input', autoSize);
		autoSize();

		let timer = 0;
		const flash = (msg, kind) => {
			status.setText(msg);
			status.toggleClass('is-ok', kind === 'ok');
			status.toggleClass('is-err', kind === 'err');
			window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				status.setText('');
				status.removeClass('is-ok');
				status.removeClass('is-err');
			}, 4000);
		};
		api.effect(() => window.clearTimeout(timer));

		const submit = async () => {
			const text = input.value.trim();
			if (!text) {
				input.focus();
				return;
			}
			send.disabled = true;
			try {
				const path = await appendMemo(api, `- **${nowHM()}** ${text}`);
				input.value = '';
				autoSize();
				flash(`已保存到 ${path}`, 'ok');
				notifyChanged(api);
			} catch (e) {
				console.error('[memo-composer] 保存失败', e);
				flash(`保存失败：${e.message}`, 'err');
			} finally {
				send.disabled = false;
			}
		};

		send.addEventListener('click', () => {
			void submit();
		});
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				void submit();
			}
		});
	},
};
