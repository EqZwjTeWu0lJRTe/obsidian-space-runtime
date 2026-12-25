// heatmap.js — 笔记活跃热力图（月历版）
// 7 列正方形格子，只显示一个月；«/‹ 退，›/» 进，「今」回到本月。
// 「大/中/小」用 api.requestSize 申请网格占位（仅主区，内核可拒）；格子边长按 api.host 自适应。
// 颜色深浅 = 当天有新建或修改的笔记数；点某天可打开当天日记（若存在）。
export default {
	id: 'heatmap',
	meta: {
		name: '热力图',
		category: '数据',
		previewType: 'heatmap',
		description: '用日历热力图展示每日笔记活跃度，可切换月份与年份。',
	},
	mount(el, api) {
		el.addClass('heatmap-widget');

		// 纸墨审美层（home/UI_AESTHETIC.md）：热力色取 --ek-accent，结构色仍走主题
		api.css(`
			.heatmap-widget { --hm-gap: var(--sr-space-xs); --hm-cell: 30px; --hm-green: var(--ek-accent);
				display: flex; flex-direction: column; gap: var(--sr-space-sm); min-height: 0; height: 100%;
				font-size: var(--font-smaller); color: var(--ek-ink); }
			.heatmap-widget .hm-title { font-size: 14px; font-weight: 600; letter-spacing: -.01em; color: var(--ek-ink); }
			.heatmap-widget .hm-summary { color: var(--ek-ink-3); font-size: var(--font-smaller); }
			.heatmap-widget .hm-summary.is-warn { color: var(--ek-clay); }
			.heatmap-widget .hm-nav { display: flex; align-items: center; gap: var(--sr-space-xs); flex: 0 0 auto; }
			.heatmap-widget .hm-btn { padding: 0 9px; height: 24px; border-radius: var(--ek-radius-sm); line-height: 1;
				border: 1px solid var(--ek-line); background: var(--ek-paper);
				color: var(--ek-ink-3); cursor: pointer; font-size: var(--font-smaller);
				transition: background .15s ease, color .15s ease, border-color .15s ease; }
			.heatmap-widget .hm-btn:hover { color: var(--ek-ink); background: var(--ek-hover); border-color: var(--ek-line-strong); }
			.heatmap-widget .hm-period { flex: 1; text-align: center; font-weight: 600;
				color: var(--ek-ink); white-space: nowrap; font-variant-numeric: tabular-nums; }
			.heatmap-widget .hm-board { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column;
				align-items: center; gap: var(--hm-gap); overflow: auto; }
			.heatmap-widget .hm-weekdays { display: grid; grid-template-columns: repeat(7, var(--hm-cell));
				gap: var(--hm-gap); flex: 0 0 auto; }
			.heatmap-widget .hm-weekday { font-size: var(--font-smallest); color: var(--ek-faint); text-align: center; }
			.heatmap-widget .hm-grid { display: grid; grid-template-columns: repeat(7, var(--hm-cell)); gap: var(--hm-gap); }
			.heatmap-widget .hm-cell { width: var(--hm-cell); height: var(--hm-cell); border-radius: 6px;
				display: flex; align-items: center; justify-content: center;
				font-size: var(--font-smallest); color: var(--ek-ink-3);
				background: color-mix(in srgb, var(--ek-line-strong) 55%, transparent); }
			.heatmap-widget .hm-cell.is-empty { visibility: hidden; }
			.heatmap-widget .hm-num { pointer-events: none; }
			.heatmap-widget .hm-cell.l1 { background: color-mix(in srgb, var(--hm-green) 24%, transparent); }
			.heatmap-widget .hm-cell.l2 { background: color-mix(in srgb, var(--hm-green) 46%, transparent); }
			.heatmap-widget .hm-cell.l3 { background: color-mix(in srgb, var(--hm-green) 70%, transparent); color: var(--ek-ink); }
			.heatmap-widget .hm-cell.l4 { background: var(--hm-green); color: var(--ek-on-accent); }
			.heatmap-widget .hm-cell.is-active { cursor: pointer; }
			.heatmap-widget .hm-cell.is-active:hover,
			.heatmap-widget .hm-cell.is-today { outline: 2px solid var(--ek-accent); outline-offset: 1px; }
			.heatmap-widget .hm-legend { display: flex; align-items: center; gap: var(--sr-space-xs);
				color: var(--ek-faint); flex: 0 0 auto; }
			.heatmap-widget .hm-legend .hm-cell { width: 12px; height: 12px; border-radius: 4px; cursor: default; }
		`);

		const GAP = 4;
		const MIN_CELL = 16;
		const WD = ['一', '二', '三', '四', '五', '六', '日'];
		const p2 = (n) => String(n).padStart(2, '0');
		const dayKey = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
		const todayKey = dayKey(new Date());

		// 头部（沿用共享骨架的头部类；绿标题是本 widget 的数据色）
		const head = el.createDiv({ cls: 'sr-card-head' });
		head.createDiv({ cls: 'hm-title', text: '笔记活跃' });
		head.createDiv({ cls: 'sr-card-spacer' });
		const summary = head.createDiv({ cls: 'hm-summary', text: '' });

		// 导航
		const nav = el.createDiv({ cls: 'hm-nav' });
		const mkBtn = (text, label, act) => {
			const b = nav.createEl('button', { cls: 'hm-btn', text, attr: { title: label } });
			b.type = 'button';
			b.onclick = act;
			return b;
		};
		mkBtn('«', '上一年', () => shiftYear(-1));
		mkBtn('‹', '上一月', () => shiftMonth(-1));
		const period = nav.createDiv({ cls: 'hm-period', text: '' });
		mkBtn('›', '下一月', () => shiftMonth(1));
		mkBtn('»', '下一年', () => shiftYear(1));
		mkBtn('今', '回到本月', () => goToday());

		// 占位档位：只有主区能改（侧栏/笔记内嵌的尺寸是别人给的）
		const SIZES = [
			{ id: 'small', name: '小', w: 3, h: 5 },
			{ id: 'medium', name: '中', w: 4, h: 6 },
			{ id: 'large', name: '大', w: 5, h: 8 },
		];
		const canSize = api.host.type === 'main';
		let sizeId = api.settings.get('size', 'medium');
		if (!SIZES.some((s) => s.id === sizeId)) sizeId = 'medium';
		// 记录每档实测像素，凭 api.host 反查当前档位（拖拽改过占位也不至于标错）
		const pxOf = api.settings.get('px', {});
		const pxMap = pxOf && typeof pxOf === 'object' ? pxOf : {};
		let best = Infinity;
		for (const s of SIZES) {
			const r = pxMap[s.id];
			if (!r) continue;
			const d = Math.abs(r.w - api.host.width) + Math.abs(r.h - api.host.height);
			if (d < best) { best = d; sizeId = s.id; }
		}
		if (best > 48) sizeId = api.settings.get('size', 'medium');
		const sizeBtn = canSize ? mkBtn(nameOf(sizeId), '调整占位（小 / 中 / 大）', () => cycleSize()) : null;

		// 骨架
		const board = el.createDiv({ cls: 'hm-board' });
		const weekdays = board.createDiv({ cls: 'hm-weekdays' });
		WD.forEach((w) => weekdays.createDiv({ cls: 'hm-weekday', text: w }));
		const grid = board.createDiv({ cls: 'hm-grid' });

		// 图例
		const legend = el.createDiv({ cls: 'hm-legend' });
		legend.createSpan({ text: '少' });
		legend.createDiv({ cls: 'hm-cell' });
		[1, 2, 3, 4].forEach((l) => legend.createDiv({ cls: 'hm-cell l' + l }));
		legend.createSpan({ text: '多' });

		const now = new Date();
		let view = new Date(now.getFullYear(), now.getMonth(), 1);
		let rows = 6;

		function nameOf(id) {
			const s = SIZES.find((x) => x.id === id) || SIZES[1];
			return s.name;
		}
		function shiftMonth(delta) {
			view = new Date(view.getFullYear(), view.getMonth() + delta, 1);
			render();
		}
		function shiftYear(delta) {
			view = new Date(view.getFullYear() + delta, view.getMonth(), 1);
			render();
		}
		function goToday() {
			const t = new Date();
			view = new Date(t.getFullYear(), t.getMonth(), 1);
			render();
		}

		// 采集：day -> Set<path>，统计「当天有新建或修改的笔记」
		const collect = () => {
			const byDay = new Map();
			const add = (ts, path) => {
				if (!ts) return;
				const k = dayKey(new Date(ts));
				let set = byDay.get(k);
				if (!set) { set = new Set(); byDay.set(k, set); }
				set.add(path);
			};
			for (const f of api.app.vault.getMarkdownFiles()) {
				if (f.stat) { add(f.stat.ctime, f.path); add(f.stat.mtime, f.path); }
			}
			const counts = new Map();
			byDay.forEach((set, k) => counts.set(k, set.size));
			return counts;
		};

		const openDaily = async (key) => {
			const file = api.app.vault.getMarkdownFiles().find((f) => f.basename === key);
			if (!file) return;
			await api.app.workspace.openLinkText(file.path, '', false);
		};

		// 按宿主可用空间算格子边长：不留死白、不出滚动条
		const fitCells = () => {
			const availW = board.clientWidth;
			const availH = board.clientHeight - weekdays.offsetHeight - GAP;
			if (availW <= 0 || availH <= 0) return; // 还没布局好，保持默认
			const byW = (availW - 6 * GAP) / 7;
			const byH = (availH - (rows - 1) * GAP) / rows;
			el.style.setProperty('--hm-cell', Math.max(MIN_CELL, Math.floor(Math.min(byW, byH))) + 'px');
		};

		let warnTimer = 0;
		const flash = (msg) => {
			summary.setText(msg);
			summary.addClass('is-warn');
			window.clearTimeout(warnTimer);
			warnTimer = window.setTimeout(() => {
				summary.removeClass('is-warn');
				render();
			}, 2400);
		};

		// 光标独立于「当前档」：被拒也往前走，免得卡死在同一档上
		let cursor = Math.max(0, SIZES.findIndex((s) => s.id === sizeId));
		async function cycleSize() {
			cursor = (cursor + 1) % SIZES.length;
			const next = SIZES[cursor];
			const ok = await api.requestSize(next.w, next.h);
			if (!ok) {
				flash(`「${next.name}」放不下：周围格子被占了`);
				return;
			}
			sizeId = next.id;
			if (sizeBtn) sizeBtn.setText(next.name);
			pxMap[sizeId] = { w: api.host.width, h: api.host.height };
			void api.settings.set('size', sizeId);
			void api.settings.set('px', pxMap);
			// 成功后内核会触发 api.host.onResize → render()
		}

		function render() {
			const counts = collect();
			const Y = view.getFullYear();
			const M = view.getMonth();
			period.setText(`${Y}年${M + 1}月`);

			const nDays = new Date(Y, M + 1, 0).getDate();
			const lead = (new Date(Y, M, 1).getDay() + 6) % 7; // 周一起始
			rows = Math.ceil((lead + nDays) / 7);

			// 色阶：按本月有活动天数的四分位分档，保证四档都有货
			const vals = [];
			for (let d = 1; d <= nDays; d++) {
				const c = counts.get(dayKey(new Date(Y, M, d))) || 0;
				if (c > 0) vals.push(c);
			}
			vals.sort((a, b) => a - b);
			const q = (p) => (vals.length
				? vals[Math.min(vals.length - 1, Math.floor(p * vals.length))] : 0);
			const t1 = q(0.25), t2 = q(0.5), t3 = q(0.75);
			const levelOf = (c) => {
				if (c <= 0) return 0;
				if (c <= t1) return 1;
				if (c <= t2) return 2;
				if (c <= t3) return 3;
				return 4;
			};

			grid.empty();
			let activeDays = 0;
			let totalActivity = 0;

			for (let i = 0; i < rows * 7; i++) {
				const cell = grid.createDiv({ cls: 'hm-cell' });
				const day = i - lead + 1;
				if (day < 1 || day > nDays) { cell.addClass('is-empty'); continue; }

				const key = dayKey(new Date(Y, M, day));
				const c = counts.get(key) || 0;
				cell.createSpan({ cls: 'hm-num', text: String(day) });
				if (key === todayKey) cell.addClass('is-today');

				if (c > 0) {
					activeDays += 1;
					totalActivity += c;
					cell.addClass('l' + levelOf(c));
					cell.addClass('is-active');
					cell.title = `${key} · ${c} 篇笔记`;
					cell.onclick = () => { void openDaily(key); };
				} else {
					cell.title = `${key} · 无活动`;
				}
			}

			if (!summary.hasClass('is-warn')) {
				summary.setText(activeDays ? `${activeDays} 天 · ${totalActivity} 篇次` : '本月暂无记录');
			}
			fitCells();
		}

		// 尺寸变化就重排（注册时立即回调一次 → 首屏渲染；同时作为拖拽/改占位后的响应）
		api.host.onResize(() => render());
		render();

		let timer = 0;
		const schedule = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(render, 1500);
		};
		['create', 'modify', 'delete', 'rename'].forEach((name) => api.events.on(name, schedule));
		api.effect(() => {
			window.clearTimeout(timer);
			window.clearTimeout(warnTimer);
		});
	},
};
