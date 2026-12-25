import { Keymap, Notice, TFile, TFolder, normalizePath, type App } from 'obsidian';

type InternalApp = App & {
	internalPlugins?: {
		getPluginById?: (id: string) => { enabled?: boolean; instance?: Record<string, unknown> } | undefined;
	};
};

type Moment = (input?: string, format?: string, strict?: boolean) => {
	isValid(): boolean;
	format(fmt: string): string;
};

export interface OpenPathOptions {
	/** 打开后定位到的行号（0 基）。 */
	line?: number;
	/** 触发事件；带则按 ctrl/cmd 决定是否新标签。 */
	event?: MouseEvent | KeyboardEvent;
	/** 强制新标签页。 */
	newLeaf?: boolean;
}

/** 打开库内文件；文件夹则在文件浏览器中定位。支持 mod 点击新标签与定位行。 */
export async function openPath(app: App, path: string, options: OpenPathOptions = {}): Promise<void> {
	const target = app.vault.getAbstractFileByPath(normalizePath(path));
	if (target instanceof TFolder) {
		revealFolder(app, target);
		return;
	}
	if (!(target instanceof TFile)) {
		new Notice(`文件不存在：${path}`);
		return;
	}
	const newLeaf = options.newLeaf ?? (options.event ? Keymap.isModEvent(options.event) : false);
	const leaf = app.workspace.getLeaf(newLeaf ? 'tab' : false);
	await leaf.openFile(target, options.line !== undefined ? { eState: { line: options.line } } : undefined);
}

/** 在文件浏览器中定位文件夹（拿不到内部插件时退化为提示）。 */
export function revealFolder(app: App, folder: TFolder): void {
	const explorer = (app as InternalApp).internalPlugins?.getPluginById?.('file-explorer');
	const instance = explorer?.instance as { revealInFolder?: (file: TFolder) => void } | undefined;
	if (instance?.revealInFolder) {
		instance.revealInFolder(folder);
		return;
	}
	new Notice(`文件夹：${folder.path}`);
}

/**
 * 接管自定义视图里 MarkdownRenderer 渲染出的内部链接点击。
 * 同一元素只绑定一次（委托监听）；随 scope 清理。
 */
export function bindInternalLinks(el: HTMLElement, app: App, sourcePath: string, registerCleanup?: (fn: () => void) => void): void {
	if (el.dataset.srLinksBound === '1') return;
	el.dataset.srLinksBound = '1';
	const onClick = (event: MouseEvent): void => {
		const target = event.target as HTMLElement | null;
		const link = target?.closest('a.internal-link');
		if (!link) return;
		event.preventDefault();
		const href = link.getAttribute('data-href') ?? link.getAttribute('href') ?? '';
		if (href) void app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(event));
	};
	el.addEventListener('click', onClick);
	registerCleanup?.(() => {
		el.removeEventListener('click', onClick);
		delete el.dataset.srLinksBound;
	});
}

/** 标准 ISO 日期（YYYY-MM-DD）。 */
export function toIsoDate(date: Date): string {
	const pad = (n: number): string => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

interface DailySettings {
	folder: string;
	format: string;
	template: string;
}

/** 读取核心 Daily Notes 插件的 folder / format / template 设置。 */
export function getDailyNoteSettings(app: App): DailySettings {
	const plugin = (app as InternalApp).internalPlugins?.getPluginById?.('daily-notes');
	const options = (plugin?.instance as { options?: Record<string, unknown> } | undefined)?.options ?? {};
	const folder = typeof options.folder === 'string' ? options.folder.trim().replace(/\/+$/g, '') : '';
	const format = typeof options.format === 'string' && options.format.trim() ? options.format.trim() : 'YYYY-MM-DD';
	const template = typeof options.template === 'string' ? options.template.trim() : '';
	return { folder, format, template };
}

function getMoment(): Moment | undefined {
	return (window as unknown as { moment?: Moment }).moment;
}

/** 某天日记「应有」的文件名（不含扩展名），跟随核心 Daily Notes 的日期格式。 */
export function dailyNoteBasename(app: App, isoDate: string): string {
	const { format } = getDailyNoteSettings(app);
	const moment = getMoment();
	if (!moment) return isoDate;
	const parsed = moment(isoDate, 'YYYY-MM-DD', true);
	return parsed.isValid() ? parsed.format(format) : isoDate;
}

/** 把 Date | 'YYYY-MM-DD' 归一成 ISO 日期。 */
function normalizeDate(date: Date | string): string {
	if (typeof date === 'string') return date.trim().slice(0, 10);
	return toIsoDate(date);
}

function dailyPath(app: App, isoDate: string): string {
	const { folder } = getDailyNoteSettings(app);
	const base = dailyNoteBasename(app, isoDate);
	return normalizePath(folder ? `${folder}/${base}.md` : `${base}.md`);
}

/** 查找某天的日记文件，返回路径（找不到返回 null）。 */
export function findDailyNote(app: App, date: Date | string): string | null {
	const iso = normalizeDate(date);
	const direct = app.vault.getAbstractFileByPath(dailyPath(app, iso));
	if (direct instanceof TFile) return direct.path;
	const base = dailyNoteBasename(app, iso);
	for (const file of app.vault.getMarkdownFiles()) {
		if (file.basename === base || file.basename === iso) return file.path;
	}
	return null;
}

async function ensureFolder(app: App, folder: string): Promise<void> {
	const normalized = normalizePath(folder);
	if (!normalized || normalized === '/') return;
	if (app.vault.getAbstractFileByPath(normalized)) return;
	try {
		await app.vault.createFolder(normalized);
	} catch {
		// 并发创建时忽略
	}
}

/** 取得某天日记文件路径；不存在则按模板创建后返回路径。 */
export async function getOrCreateDailyNote(app: App, date: Date | string): Promise<string> {
	const existing = findDailyNote(app, date);
	if (existing) return existing;
	const iso = normalizeDate(date);
	const path = dailyPath(app, iso);
	const { folder, template } = getDailyNoteSettings(app);
	await ensureFolder(app, folder);
	let content = '';
	if (template) {
		const templateFile = app.vault.getAbstractFileByPath(normalizePath(template.endsWith('.md') ? template : `${template}.md`));
		if (templateFile instanceof TFile) {
			try {
				content = await app.vault.cachedRead(templateFile);
			} catch {
				content = '';
			}
		}
	}
	try {
		await app.vault.create(path, content);
	} catch {
		// 已存在（并发）时用已有路径
	}
	return path;
}
