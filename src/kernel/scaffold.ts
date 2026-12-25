import type { App } from 'obsidian';
import { SYSTEM_FILES, SYSTEM_SPACE_META } from './system-components';

const MEMO_FLOW = `export default {
  id: 'memo-flow',
  mount(el, api) {
    el.addClass('memo-flow');
    const notes = api.settings.get('notes', ['在这里写下第一条想法']);
    const list = el.createEl('ul', { cls: 'memo-flow-list' });
    const render = () => {
      list.empty();
      notes.forEach((text, i) => {
        const li = list.createEl('li', { cls: 'memo-flow-item' });
        li.createSpan({ text });
        const del = li.createEl('button', { cls: 'memo-flow-del', text: '\\u00d7' });
        del.onclick = () => {
          notes.splice(i, 1);
          void api.settings.set('notes', notes);
          render();
        };
      });
    };
    render();
    const input = el.createEl('input', {
      cls: 'memo-flow-input',
      attr: { placeholder: '回车添加\\u2026' },
    });
    input.addEventListener('keydown', (evt) => {
      if (evt.key !== 'Enter' || input.value.trim() === '') return;
      notes.push(input.value.trim());
      input.value = '';
      void api.settings.set('notes', notes);
      render();
    });
  },
};
`;

const FILES: Record<string, string> = {
	'base-state.json': '{}\n',
	'styles.css': '/* 空间运行时全局样式。修改后自动热重载。 */\n',
	'README.md':
		'# home\n\n这是空间运行时的用户空间（Claude 操作区）。\n契约见 `KERNEL.md`，编写指南见 `WIDGET_GUIDE.md`。\n',
	'spaces/home/space.json':
		'{\n\t"title": "主页",\n\t"icon": "home",\n\t"parent": null,\n\t"children": []\n}\n',
	'states/default.json':
		'{\n\t"id": "default",\n\t"title": "默认",\n\t"icon": "circle-dot",\n\t"appearance": { "cssVars": {}, "cssSnippets": { "enable": [], "disable": [] } },\n\t"visibility": { "hiddenPaths": [], "visiblePaths": [], "hiddenSpaces": [] },\n\t"layout": { "hideSidebar": false, "hideStatusBar": false }\n}\n',
	'spaces/home/widgets/memo-flow.js': MEMO_FLOW,
};

export async function ensureScaffold(app: App, homePath: string): Promise<boolean> {
	const adapter = app.vault.adapter;
	const root = homePath.replace(/\/+$/, '');
	if (await adapter.exists(root)) return false;

	for (const relative of Object.keys(FILES)) {
		const full = `${root}/${relative}`;
		const dir = full.slice(0, full.lastIndexOf('/'));
		await ensureFolder(app, dir);
		await adapter.write(full, FILES[relative]!);
	}
	return true;
}

/** system UI 默认结构版本；用于旧库迁移。 */
export const SYSTEM_UI_VERSION = 3;

/** system 空间：home/system（独立于 spaces/），组件缺失时补默认实现。 */
export async function ensureSystemSpace(app: App, homePath: string): Promise<void> {
	const root = `${homePath.replace(/\/+$/, '')}/system`;
	const adapter = app.vault.adapter;
	await ensureFolder(app, root);
	const files: Record<string, string> = { 'space.json': SYSTEM_SPACE_META, ...SYSTEM_FILES };
	const versionPath = `${root}/.ui-version`;
	let version = 0;
	try {
		if (await adapter.exists(versionPath)) version = Number((await adapter.read(versionPath)).trim()) || 0;
	} catch {
		version = 0;
	}
	if (version < SYSTEM_UI_VERSION) {
		// 旧版默认 advanced-settings 是单页；仅在未被替换过时升级为 Tab 容器。
		const advanced = `${root}/widgets/advanced-settings.js`;
		try {
			if (await adapter.exists(advanced)) {
				const text = await adapter.read(advanced);
				if (text.includes('sr-sys-settings') && !text.includes('sr-sys-console')) {
					await adapter.write(advanced, SYSTEM_FILES['widgets/advanced-settings.js']!);
				}
			}
		} catch {
			/* 迁移失败不阻塞 */
		}
	}
	for (const relative of Object.keys(files)) {
		const full = `${root}/${relative}`;
		if (await adapter.exists(full)) continue;
		await ensureFolder(app, full.slice(0, full.lastIndexOf('/')));
		await adapter.write(full, files[relative]!);
	}
	// 合并隐藏项与默认布局：只在版本升级时做一次，尊重用户后续手动调整。
	const metaPath = `${root}/space.json`;
	if (version < SYSTEM_UI_VERSION) {
		try {
			if (await adapter.exists(metaPath)) {
				const current = JSON.parse(await adapter.read(metaPath)) as Record<string, unknown>;
				const defaults = JSON.parse(SYSTEM_SPACE_META) as { hidden?: string[]; layout?: Record<string, unknown> };
				const hidden = new Set(Array.isArray(current.hidden) ? (current.hidden as string[]) : []);
				for (const id of defaults.hidden ?? []) hidden.add(id);
				const layout = { ...(defaults.layout ?? {}), ...((current.layout as Record<string, unknown>) ?? {}) };
				const next = { ...current, hidden: [...hidden], layout };
				if (JSON.stringify(next) !== JSON.stringify(current)) {
					await adapter.write(metaPath, `${JSON.stringify(next, null, '\t')}\n`);
				}
			}
		} catch (err) {
			console.warn('[space-runtime] 合并 system/space.json 失败', err);
		}
	}
	try {
		await adapter.write(versionPath, `${SYSTEM_UI_VERSION}\n`);
	} catch {
		/* 版本文件失败不影响使用 */
	}
}

async function ensureFolder(app: App, dir: string): Promise<void> {
	const parts = dir.split('/').filter((part) => part !== '');
	let current = '';
	for (const part of parts) {
		current = current === '' ? part : `${current}/${part}`;
		const adapter = app.vault.adapter;
		if (!(await adapter.exists(current))) {
			try {
				await app.vault.createFolder(current);
			} catch (err) {
				console.warn('[space-runtime] createFolder failed', current, err);
			}
		}
	}
}
