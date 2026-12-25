import type { KernelPlugin, TemplateUsageInfo } from './types';
import { isSystemWidgetId } from './system-ids';

/** 一次性扫描所有模板的使用情况（空间 widgets + 笔记里的 space-widget 代码块）。 */
export async function scanTemplateUsage(
	kernel: KernelPlugin,
	ids: string[],
): Promise<TemplateUsageInfo[]> {
	const wanted = new Set(ids);
	const usage = new Map<string, TemplateUsageInfo>();
	for (const id of ids) usage.set(id, { id, spaces: [], files: [] });

	for (const space of await kernel.loader.listSpaces()) {
		if (space === 'system') continue;
		for (const file of await kernel.loader.listWidgets(space)) {
			const id = (file.split('/').pop() ?? file).replace(/\.(m?js|cjs)$/i, '');
			if (isSystemWidgetId(id)) continue;
			const entry = usage.get(id);
			if (entry && !entry.spaces.includes(space)) entry.spaces.push(space);
		}
	}

	for (const file of kernel.app.vault.getMarkdownFiles()) {
		let text = '';
		try {
			text = await kernel.app.vault.cachedRead(file);
		} catch {
			continue;
		}
		if (!text.includes('space-widget')) continue;
		const lines = text.split('\n');
		for (let i = 0; i < lines.length; i++) {
			if (!lines[i]!.trim().startsWith('```space-widget')) continue;
			let id = '';
			let j = i + 1;
			for (; j < lines.length && !lines[j]!.trim().startsWith('```'); j++) {
				const m = lines[j]!.match(/^\s*id\s*:\s*(.+?)\s*$/);
				if (m) id = m[1]!.replace(/^["']|["']$/g, '').trim();
			}
			if (id && wanted.has(id)) usage.get(id)!.files.push({ path: file.path, line: i + 1 });
			i = j;
		}
	}
	return [...usage.values()];
}
