// home/lib/md.js — 轻量 markdown 渲染器（零依赖，够 memo 用）
//
// 支持的子集：围栏代码块 ```lang、行内代码 `x`、图片（![[vault图]] / ![](...)）、
// 任务清单 - [ ] / - [x]、引用 >、标题 #、粗体 **x**、斜体 *x*、#标签、段落内换行。
// 不吃：表格、数学、嵌套列表、HTML 直写。需要更全的用 Obsidian 自身的渲染器。
//
// 用法：
//   import { renderMarkdown } from 'lib/md.js';
//   renderMarkdown(container, text, api);
//   点击标签：容器上委托一次即可 ——
//   container.addEventListener('click', (e) => {
//     const a = e.target.closest && e.target.closest('.md-tag');
//     if (a) { /* a.dataset.tag */ }
//   });

const TAG_CHAR = "#([^\\s#，。！？、；：\"'“”（）【】]+)";

// 内联记号：图(vault) | 图(url) | 行内代码 | 粗体 | 斜体 | 标签
const INLINE_SRC =
	"!\\[\\[([^\\]|]+)(?:\\|([^\\]]+))?\\]\\]" +
	"|!\\[([^\\]]*)\\]\\(([^)]+)\\)" +
	"|`([^`]+)`" +
	"|\\*\\*([^*]+)\\*\\*" +
	"|\\*([^*]+)\\*" +
	"|" + TAG_CHAR;

const FENCE = /^\s*```(\S*)\s*$/;
const IMG_LINE = /^\s*(?:!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]+\))\s*$/;
const HEADING = /^\s*(#{1,6})\s+(.*)$/;
const TASK = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const BLOCK_START = /^\s*(#{1,6}\s|>|[-*]\s)/;

/** 把 `text` 渲染进 `root`（不清空 root，调用方负责先 empty）。 */
export function renderMarkdown(root, text, api) {
	const lines = String(text == null ? '' : text).split('\n');
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];

		if (!line.trim()) {
			i++;
			continue;
		}

		const fence = line.match(FENCE);
		if (fence) {
			i = renderCode(root, lines, i, fence[1]);
			continue;
		}

		if (IMG_LINE.test(line)) {
			i = renderImages(root, lines, i, api);
			continue;
		}

		const head = line.match(HEADING);
		if (head) {
			inlineInto(root.createDiv({ cls: `md-h md-h${head[1].length}` }), head[2], api);
			i++;
			continue;
		}

		if (TASK.test(line)) {
			i = renderTasks(root, lines, i, api);
			continue;
		}

		if (QUOTE.test(line)) {
			i = renderQuote(root, lines, i, api);
			continue;
		}

		if (BULLET.test(line)) {
			i = renderBullets(root, lines, i, api);
			continue;
		}

		// 段落：一路吃到空行或下一个块起点
		const buf = [];
		while (
			i < lines.length &&
			lines[i].trim() &&
			!FENCE.test(lines[i]) &&
			!IMG_LINE.test(lines[i]) &&
			!BLOCK_START.test(lines[i])
		) {
			buf.push(lines[i]);
			i++;
		}
		const p = root.createDiv({ cls: 'md-p' });
		buf.forEach((l, k) => {
			if (k) p.createEl('br');
			inlineInto(p, l, api);
		});
	}
}

function renderCode(root, lines, i, lang) {
	const buf = [];
	i += 1;
	while (i < lines.length && !FENCE.test(lines[i])) {
		buf.push(lines[i]);
		i++;
	}
	if (i < lines.length) i += 1;
	const pre = root.createEl('pre', { cls: 'md-code' });
	if (lang) pre.createEl('div', { cls: 'md-code-lang', text: lang });
	pre.createEl('code', { text: buf.join('\n') });
	return i;
}

function renderImages(root, lines, i, api) {
	const grid = root.createDiv({ cls: 'md-imgs' });
	while (i < lines.length && IMG_LINE.test(lines[i])) {
		inlineInto(grid, lines[i].trim(), api);
		i++;
	}
	return i;
}

function renderTasks(root, lines, i, api) {
	const wrap = root.createDiv({ cls: 'md-tasks' });
	while (i < lines.length) {
		const m = lines[i].match(TASK);
		if (!m) break;
		const done = m[1].toLowerCase() === 'x';
		const row = wrap.createDiv({ cls: done ? 'md-task is-done' : 'md-task' });
		row.createSpan({ cls: 'md-box', text: done ? '☑' : '☐' });
		inlineInto(row.createSpan({ cls: 'md-task-text' }), m[2], api);
		i += 1;
	}
	return i;
}

function renderQuote(root, lines, i, api) {
	const box = root.createEl('blockquote', { cls: 'md-quote' });
	while (i < lines.length) {
		const m = lines[i].match(QUOTE);
		if (!m) break;
		inlineInto(box.createDiv({ cls: 'md-p' }), m[1], api);
		i += 1;
	}
	return i;
}

function renderBullets(root, lines, i, api) {
	const ul = root.createEl('ul', { cls: 'md-ul' });
	while (i < lines.length) {
		const m = lines[i].match(BULLET);
		if (!m) break;
		inlineInto(ul.createEl('li'), m[1], api);
		i += 1;
	}
	return i;
}

function inlineInto(parent, text, api) {
	const re = new RegExp(INLINE_SRC, 'g');
	let last = 0;
	let m;
	while ((m = re.exec(text)) !== null) {
		if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
		last = re.lastIndex;

		if (m[1] !== undefined) {
			appendVaultImage(parent, api, m[1], m[2]);
		} else if (m[3] !== undefined) {
			const img = document.createElement('img');
			img.className = 'md-img';
			img.alt = m[3];
			img.src = m[4];
			parent.appendChild(img);
		} else if (m[5] !== undefined) {
			parent.createEl('code', { cls: 'md-inline-code', text: m[5] });
		} else if (m[6] !== undefined) {
			parent.createEl('strong', { text: m[6] });
		} else if (m[7] !== undefined) {
			parent.createEl('em', { text: m[7] });
		} else if (m[8] !== undefined) {
			parent.createEl('a', { cls: 'md-tag', text: `#${m[8]}`, attr: { 'data-tag': m[8] } });
		}
	}
	if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function appendVaultImage(parent, api, name, alias) {
	let file = null;
	try {
		file = api.app.metadataCache.getFirstLinkpathDest(name, '');
	} catch (e) {
		file = null;
	}
	if (!file) {
		parent.createEl('span', { cls: 'md-img-missing', text: `🖼 ${alias || name}` });
		return;
	}
	let src = '';
	try {
		src = api.app.vault.getResourcePath(file);
	} catch (e) {
		src = '';
	}
	if (!src) {
		parent.createEl('span', { cls: 'md-img-missing', text: `🖼 ${alias || name}` });
		return;
	}
	const img = document.createElement('img');
	img.className = 'md-img';
	img.alt = alias || name;
	img.src = src;
	img.dataset.link = name;
	parent.appendChild(img);
}
