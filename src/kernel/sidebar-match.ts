import type { SidebarBinding } from './types';

/** 绑定条件匹配所需的运行期上下文（由宿主从 app/workspace 采集）。 */
export interface SidebarMatchContext {
	/** 当前空间 id。 */
	activeSpace: string;
	/** 当前激活文件路径（无则 null）。 */
	activeFile: string | null;
	/** 最近叶子的 webview url（无则 null）。 */
	url: string | null;
	/** 最近叶子的 view type。 */
	viewType: string;
}

/**
 * 绑定是否命中：多条条件为「或」；空条件 = 总是命中。
 * 纯函数，便于单测；宿主只负责采集 context。
 */
export function matchesSidebarBinding(binding: SidebarBinding, ctx: SidebarMatchContext): boolean {
	const conditions = binding.conditions ?? [];
	if (conditions.length === 0) return true;
	const { activeSpace, activeFile, url, viewType } = ctx;
	for (const cond of conditions) {
		const value = (cond.value ?? '').trim();
		switch (cond.type) {
			case 'always':
				return true;
			case 'space':
				if (value !== '' && activeSpace === value) return true;
				break;
			case 'file':
				if (value !== '' && activeFile && (activeFile === value || activeFile === `${value}.md`)) return true;
				break;
			case 'folder': {
				if (value === '') break;
				const prefix = value.endsWith('/') ? value : `${value}/`;
				if (activeFile && activeFile.startsWith(prefix)) return true;
				break;
			}
			case 'webview':
				if (value !== '' && (url === value || (url ?? '').startsWith(value))) return true;
				if (value === '' && (viewType === 'webviewer' || url !== null)) return true;
				break;
		}
	}
	return false;
}
