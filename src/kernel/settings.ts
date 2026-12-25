import { App, PluginSettingTab, Setting } from 'obsidian';
import type { KernelPlugin, LauncherConfig, SpaceRuntimeSettings } from './types';
import { SIDEBAR_POSITIONS, type SidebarPosition } from './sidebar-positions';

/** 当前配置结构版本。改动 settings 结构时 +1，并在 MIGRATIONS 里补一步。 */
export const SETTINGS_VERSION = 6;

export const DEFAULT_SETTINGS: SpaceRuntimeSettings = {
	version: SETTINGS_VERSION,
	homePath: 'home',
	defaultSpace: 'home',
	openMainOnStart: false,
	lastSpace: 'home',
	activeState: '',
	gridGap: 8,
	canvasPadding: 8,
	toolbarDelay: 400,
	autoCollectTemplates: true,
	launchers: {},
	templateDrawerPosition: 'right',
	agentBaseUrl: 'https://api.deepseek.com/v1',
	agentApiKey: '',
	agentModel: 'deepseek-chat',
};

/** 迁移步骤：把 `< to` 版本的数据升级到 `to` 版本（就地修改 data）。 */
interface Migration {
	to: number;
	run(data: Record<string, unknown>): void;
}

// 未来示例：
//   { to: 2, run: (d) => { d.newField = d.oldField; delete d.oldField; } },
const MIGRATIONS: Migration[] = [
	{
		to: 2,
		run: (data) => {
			if (typeof data.autoCollectTemplates !== 'boolean') data.autoCollectTemplates = true;
		},
	},
	{
		to: 3,
		run: (data) => {
			if (!data.launchers || typeof data.launchers !== 'object') data.launchers = {};
		},
	},
	{
		to: 4,
		run: (data) => {
			if (data.templateDrawerSide !== 'left' && data.templateDrawerSide !== 'right') {
				data.templateDrawerSide = 'right';
			}
		},
	},
	{
		to: 5,
		run: (data) => {
			if ((SIDEBAR_POSITIONS as readonly string[]).includes(data.templateDrawerPosition as string)) return;
			data.templateDrawerPosition = data.templateDrawerSide === 'left' ? 'left' : 'right';
		},
	},
	{
		to: 6,
		run: (data) => {
			if (typeof data.agentBaseUrl !== 'string' || data.agentBaseUrl.trim() === '') {
				data.agentBaseUrl = 'https://api.deepseek.com/v1';
			}
			if (typeof data.agentModel !== 'string' || data.agentModel.trim() === '') {
				data.agentModel = 'deepseek-chat';
			}
			if (typeof data.agentApiKey !== 'string') data.agentApiKey = '';
		},
	},
];

function migrate(data: Record<string, unknown>): Record<string, unknown> {
	let version = typeof data.version === 'number' && Number.isFinite(data.version) ? data.version : 0;
	for (const step of MIGRATIONS) {
		if (version < step.to) {
			try {
				step.run(data);
			} catch (err) {
				console.error(`[space-runtime] 设置迁移到 v${step.to} 失败`, err);
			}
			version = step.to;
		}
	}
	return data;
}

export function normalizeSettings(raw: unknown): SpaceRuntimeSettings {
	const data = migrate({ ...((raw ?? {}) as Record<string, unknown>) });
	return {
		version: SETTINGS_VERSION,
		homePath:
			typeof data.homePath === 'string' && data.homePath.trim() !== ''
				? data.homePath.trim()
				: DEFAULT_SETTINGS.homePath,
		defaultSpace:
			typeof data.defaultSpace === 'string' && data.defaultSpace.trim() !== ''
				? data.defaultSpace.trim()
				: DEFAULT_SETTINGS.defaultSpace,
		openMainOnStart: Boolean(data.openMainOnStart),
		lastSpace:
			typeof data.lastSpace === 'string' && data.lastSpace.trim() !== ''
				? data.lastSpace.trim()
				: DEFAULT_SETTINGS.lastSpace,
		activeState: typeof data.activeState === 'string' ? data.activeState : DEFAULT_SETTINGS.activeState,
		gridGap: clampNum(data.gridGap, 0, 48, DEFAULT_SETTINGS.gridGap),
		canvasPadding: clampNum(data.canvasPadding, 0, 96, DEFAULT_SETTINGS.canvasPadding),
		toolbarDelay: clampNum(data.toolbarDelay, 0, 2000, DEFAULT_SETTINGS.toolbarDelay),
		autoCollectTemplates: data.autoCollectTemplates !== false,
		launchers: normalizeLaunchers(data.launchers),
		templateDrawerPosition: normalizeDrawerPosition(data.templateDrawerPosition),
		agentBaseUrl:
			typeof data.agentBaseUrl === 'string' && data.agentBaseUrl.trim() !== ''
				? data.agentBaseUrl.trim()
				: DEFAULT_SETTINGS.agentBaseUrl,
		agentApiKey: typeof data.agentApiKey === 'string' ? data.agentApiKey : DEFAULT_SETTINGS.agentApiKey,
		agentModel:
			typeof data.agentModel === 'string' && data.agentModel.trim() !== ''
				? data.agentModel.trim()
				: DEFAULT_SETTINGS.agentModel,
	};
}

function normalizeDrawerPosition(value: unknown): SidebarPosition {
	return (SIDEBAR_POSITIONS as readonly string[]).includes(value as string)
		? (value as SidebarPosition)
		: 'right';
}

function normalizeLaunchers(raw: unknown): Record<string, LauncherConfig> {
	const out: Record<string, LauncherConfig> = {};
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!key.includes('/') || !value || typeof value !== 'object' || Array.isArray(value)) continue;
		const item = value as { mode?: unknown; hotkey?: unknown };
		const mode = item.mode === 'tab' ? 'tab' : item.mode === 'popout' ? 'popout' : 'modal';
		const hotkey = typeof item.hotkey === 'string' ? item.hotkey.trim() : '';
		out[key] = { mode, hotkey };
	}
	return out;
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
	const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
	return Math.min(Math.max(Math.round(n), min), max);
}

export class SpaceRuntimeSettingTab extends PluginSettingTab {
	constructor(app: App, private kernel: KernelPlugin & { saveSettings(): Promise<void> }) {
		super(app, kernel as never);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('空间数据目录')
			.setDesc('空间数据与 widget 脚本所在的 vault 目录。修改后需要重新加载插件。')
			.addText((text) =>
				text
					.setPlaceholder('目录名')
					.setValue(this.kernel.settings.homePath)
					.onChange(async (value) => {
						this.kernel.settings.homePath = value.trim() || DEFAULT_SETTINGS.homePath;
						await this.kernel.saveSettings();
					}),
			);

		const keySetting = new Setting(containerEl)
			.setName('API 密钥')
			.setDesc('仅保存在本库插件 data.json；留空则禁用 api.agent。');
		keySetting.addText((text) => {
			text.inputEl.type = 'password';
			text.setValue(this.kernel.settings.agentApiKey).onChange(async (value) => {
				this.kernel.settings.agentApiKey = value.trim();
				await this.kernel.saveSettings();
			});
		});

		new Setting(containerEl)
			.setName('高级设置')
			.setDesc('布局、侧栏、AI 模型与系统面板已移至 system 空间。')
			.addButton((button) =>
				button.setButtonText('打开高级设置面板').onClick(() => {
					const setting = (this.app as unknown as { setting?: { close?(): void } }).setting;
					setting?.close?.();
					void this.kernel.openSystemSpace();
				}),
			);
	}
}
