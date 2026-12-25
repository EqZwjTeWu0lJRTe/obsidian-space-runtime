import type { App } from 'obsidian';
import type { SpaceLoader } from './loader';

/** 自定义 Agent 工具：放在 home/lib/agent-tools/*.js，无需改插件。 */
export interface AgentTool {
	name: string;
	description?: string;
	/** OpenAI function.parameters（JSON Schema）。 */
	parameters?: Record<string, unknown>;
	/** 可选：技能组名，供渐进式加载。 */
	group?: string;
	run(app: App, args: Record<string, unknown>, ctx?: unknown): unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 校验一个工具模块；支持 `export default {name, run}` 或 `export const name` + `export function run`。 */
export function normalizeAgentTool(mod: unknown, source?: string): AgentTool | null {
	if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) return null;
	const candidate = (mod as { default?: unknown }).default ?? mod;
	if (!candidate || typeof candidate !== 'object') return null;
	const raw = candidate as { name?: unknown; description?: unknown; parameters?: unknown; group?: unknown; run?: unknown };
	const name = typeof raw.name === 'string' ? raw.name.trim() : '';
	if (!/^[A-Za-z0-9_.-]+$/.test(name) || typeof raw.run !== 'function') {
		if (source) console.warn(`[space-runtime] Agent 工具无效：${source}`);
		return null;
	}
	const description = typeof raw.description === 'string' ? raw.description.trim() : undefined;
	const parameters = isRecord(raw.parameters) ? raw.parameters : undefined;
	const group = typeof raw.group === 'string' && raw.group.trim() ? raw.group.trim() : undefined;
	const fn = raw.run as (this: unknown, app: App, args: Record<string, unknown>, ctx?: unknown) => unknown;
	return {
		name,
		description: description || undefined,
		parameters,
		group,
		run: (app, args, ctx) => fn.call(candidate, app, args, ctx),
	};
}

/** 扫描 home/lib/agent-tools/*.js；单个工具损坏只跳过，不影响其它工具。 */
export async function discoverAgentTools(
	app: App,
	home: string,
	loader: SpaceLoader,
): Promise<AgentTool[]> {
	const root = home.replace(/\/+$/, '');
	const dir = `${root}/lib/agent-tools`;
	let files: string[];
	try {
		const listing = await app.vault.adapter.list(dir);
		files = listing.files.filter((file) => /\.(m?js|cjs)$/i.test(file)).sort();
	} catch {
		return [];
	}
	const tools: AgentTool[] = [];
	const names = new Set<string>();
	for (const full of files) {
		const relative = full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full;
		try {
			const mod = await loader.importModule(relative);
			const tool = normalizeAgentTool(mod, full);
			if (!tool) continue;
			if (names.has(tool.name)) {
				console.warn(`[space-runtime] Agent 工具重名，已跳过：${tool.name}（${full}）`);
				continue;
			}
			names.add(tool.name);
			tools.push(tool);
		} catch (err) {
			console.warn(`[space-runtime] Agent 工具加载失败：${full}`, err);
		}
	}
	return tools.sort((a, b) => a.name.localeCompare(b.name));
}
