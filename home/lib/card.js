// home/lib/card.js — 卡片骨架（widget 层共用）
//
// 用法（静态 import）：
//   import { createCard } from 'lib/card.js';
//   const { titleEl, metaEl, actionsEl, body } = createCard(el, { title, meta, scroll });
//
// 产出的头部结构恒为：[title] [spacer] [meta] [actions]，下面是内容区 body。
// 只管骨架与语义 class，具体长相在 home/styles.css 的 .sr-card* / 尺度变量里。

export function createCard(el, opts = {}) {
	const { title = '', meta = '', scroll = false } = opts;

	el.addClass('sr-card');

	const head = el.createDiv({ cls: 'sr-card-head' });
	const titleEl = head.createSpan({ cls: 'sr-card-title', text: title });
	head.createDiv({ cls: 'sr-card-spacer' });
	const metaEl = head.createSpan({ cls: 'sr-card-meta', text: meta });
	const actionsEl = head.createDiv({ cls: 'sr-card-actions' });

	const body = el.createDiv({ cls: 'sr-card-body' + (scroll ? ' is-scroll' : '') });

	return { head, titleEl, metaEl, actionsEl, body };
}
