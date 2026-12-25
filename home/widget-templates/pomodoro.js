export default {
	id: 'pomodoro',
	name: '番茄钟',
	meta: {
		name: '番茄钟',
		category: '效率',
		previewType: 'clock',
		description: '可调时长的番茄钟，支持开始、暂停与重置，并显示进度。',
	},
	icon: 'timer',
	aspect: 1,
	mount(el, api) {
		api.css(`
			.sr-pomodoro { align-items: center; justify-content: center; height: 100%; }
			.sr-pomodoro-time { font-size: var(--sr-font-xxl); }
			.sr-pomodoro-bar { width: 80%; height: var(--sr-space-1); border-radius: 999px; background: var(--sr-border-color); overflow: hidden; }
			.sr-pomodoro-fill { height: 100%; width: 0; background: var(--interactive-accent); transition: width .25s linear; }
		`);
		const minutes = Math.max(1, Number(api.settings.get('minutes', 25)) || 25);
		const total = minutes * 60;
		let remain = total;
		let timer = 0;
		const wrap = el.createDiv({ cls: 'sr-stack sr-pomodoro' });
		const time = wrap.createDiv({ cls: 'sr-kpi-value sr-pomodoro-time sr-num' });
		const bar = wrap.createDiv({ cls: 'sr-pomodoro-bar' });
		const fill = bar.createDiv({ cls: 'sr-pomodoro-fill' });
		const btns = wrap.createDiv({ cls: 'sr-row' });
		const start = btns.createEl('button', { cls: 'sr-btn is-primary', text: '开始' });
		const reset = btns.createEl('button', { cls: 'sr-btn is-secondary', text: '重置' });
		const paint = () => {
			const m = String(Math.floor(remain / 60)).padStart(2, '0');
			const s = String(remain % 60).padStart(2, '0');
			time.setText(`${m}:${s}`);
			fill.style.width = `${((total - remain) / total) * 100}%`;
		};
		const stop = () => {
			if (timer) window.clearInterval(timer);
			timer = 0;
			start.setText('开始');
		};
		const tick = () => {
			remain = Math.max(0, remain - 1);
			paint();
			if (remain === 0) stop();
		};
		start.onclick = () => {
			if (timer) {
				stop();
				return;
			}
			start.setText('暂停');
			timer = window.setInterval(tick, 1000);
		};
		reset.onclick = () => {
			stop();
			remain = total;
			paint();
		};
		api.effect(() => stop());
		paint();
	},
	renderSettings(container, ctx) {
		container.createDiv({ cls: 'sr-muted', text: '专注时长（分钟）' });
		const input = container.createEl('input', { cls: 'sr-input', attr: { type: 'number', min: '1', max: '120' } });
		input.value = String(ctx.get('minutes', 25));
		input.addEventListener('change', () => {
			void ctx.set('minutes', Math.max(1, Math.min(120, Number(input.value) || 25)));
			ctx.rerender();
		});
	},
};
