// 技能（Skills）：渐进式披露。
// 系统提示里只列 name / description / 路径；任务命中描述时，模型再用 readFile 或 use_skill 读全文。
// 启停状态写在 home/system/data/agent-skills.json，不改 .claude/skills 下的源文件。

import { ensureFolder } from './vault-io.js';
import { homeDir } from '../memory/paths.js';
import { parseFrontmatter, escapeXml, flat } from './text.js';

const DEFAULT_SKILLS_DIR = '.claude/skills';

export function skillConfigPath(app) {
	return `${homeDir(app)}/system/data/agent-skills.json`;
}

async function readSkillConfig(app) {
	try {
		const text = await app.vault.adapter.read(skillConfigPath(app));
		const data = JSON.parse(text);
		return { disabled: Array.isArray(data?.disabled) ? data.disabled.map(String) : [] };
	} catch {
		return { disabled: [] };
	}
}

async function writeSkillConfig(app, data) {
	await ensureFolder(app, `${homeDir(app)}/system/data`);
	await app.vault.adapter.write(skillConfigPath(app), `${JSON.stringify(data, null, '\t')}\n`);
}

// 技能索引缓存：系统提示每轮都要列出技能，但 SKILL.md 很少改。
// 按 mtime + size 缓存 frontmatter，文件没变就不重复读全文。
const INDEX_CACHE = new WeakMap();

function indexCacheFor(app) {
	let cache = INDEX_CACHE.get(app);
	if (!cache) {
		cache = new Map();
		INDEX_CACHE.set(app, cache);
	}
	return cache;
}

async function readSkillMeta(app, path, fallbackName, cache) {
	const adapter = app.vault.adapter;
	let stamp = '';
	try {
		const stat = await adapter.stat(path);
		if (!stat || stat.type === 'folder') {
			cache.delete(path);
			return null;
		}
		stamp = `${stat.mtime ?? 0}:${stat.size ?? 0}`;
	} catch {
		cache.delete(path);
		return null;
	}
	const cached = stamp ? cache.get(path) : null;
	if (cached && cached.stamp === stamp) return { ...cached.meta };
	let text = '';
	try {
		text = await adapter.read(path);
	} catch {
		cache.delete(path);
		return null;
	}
	const parsed = parseFrontmatter(text);
	const name = String(parsed.data.name ?? fallbackName ?? '').trim();
	if (!name) {
		cache.delete(path);
		return null;
	}
	const meta = { name, description: flat(parsed.data.description ?? '', 200), path };
	if (stamp) cache.set(path, { stamp, meta });
	return { ...meta };
}

/** 扫描 skills 目录：每个子目录里的 SKILL.md（也兼容目录下的单个 .md）。 */
export async function listSkills(app, options = {}) {
	const dir = String(options.dir ?? DEFAULT_SKILLS_DIR).replace(/\/+$/, '');
	const limit = Math.max(1, Math.min(Number(options.limit) || 60, 200));
	const adapter = app.vault.adapter;
	let listing;
	try {
		listing = await adapter.list(dir);
	} catch {
		return [];
	}
	const config = await readSkillConfig(app);
	const disabled = new Set(config.disabled);
	const cache = indexCacheFor(app);
	const live = new Set();
	const found = [];
	const push = (meta) => {
		live.add(meta.path);
		found.push({ ...meta, enabled: !disabled.has(meta.path) && !disabled.has(meta.name) });
	};

	for (const folder of (listing.folders ?? []).slice(0, limit)) {
		const path = `${folder}/SKILL.md`;
		const meta = await readSkillMeta(app, path, folder.slice(folder.lastIndexOf('/') + 1), cache);
		if (meta) push(meta);
	}
	for (const file of (listing.files ?? []).slice(0, limit)) {
		if (!/\.md$/i.test(file)) continue;
		const name = file.slice(file.lastIndexOf('/') + 1, -'.md'.length);
		const meta = await readSkillMeta(app, file, name, cache);
		if (meta) push(meta);
	}
	for (const key of [...cache.keys()]) {
		if (!live.has(key)) cache.delete(key);
	}
	const includeDisabled = options.includeDisabled === true;
	const rows = includeDisabled ? found : found.filter((skill) => skill.enabled);
	rows.sort((a, b) => a.name.localeCompare(b.name));
	return rows.slice(0, limit);
}

/** 设置页开关；按路径记录，技能改名后仍然有效。 */
export async function setSkillEnabled(app, pathOrName, enabled) {
	const key = String(pathOrName ?? '').trim();
	if (!key) return;
	const config = await readSkillConfig(app);
	const disabled = new Set(config.disabled);
	if (enabled) {
		disabled.delete(key);
		// disabled 里记的是路径；按名称重新启用时连同该技能的所有路径一起放开。
		if (!key.includes('/')) {
			const skills = await listSkills(app, { includeDisabled: true });
			for (const skill of skills) {
				if (skill.name === key) disabled.delete(skill.path);
			}
		}
	} else {
		disabled.add(key);
	}
	await writeSkillConfig(app, { disabled: [...disabled].sort() });
}

/** 按名称或路径读取技能全文；找不到时抛出带候选清单的错误。 */
export async function readSkill(app, options = {}) {
	const path = String(options.path ?? '').trim();
	const name = String(options.name ?? '').trim();
	const skills = await listSkills(app, { includeDisabled: true });
	let skill = path ? skills.find((item) => item.path === path) : null;
	if (!skill && name) {
		const lower = name.toLowerCase();
		const exact = skills.filter((item) => item.name.toLowerCase() === lower);
		if (exact.length === 1) skill = exact[0];
	}
	if (!skill && name) {
		const partial = skills.filter((item) => item.name.toLowerCase().includes(name.toLowerCase()));
		if (partial.length === 1) skill = partial[0];
	}
	if (!skill) {
		const names = skills.map((item) => item.name).filter(Boolean);
		throw new Error(
			`没有找到技能「${name || path || '未指定'}」。${names.length ? `可用技能：${names.join('、')}` : '当前没有可用技能。'}`,
		);
	}
	if (!skill.enabled && options.includeDisabled !== true) {
		throw new Error(`技能「${skill.name}」已停用，可在系统设置 → 能力里启用。`);
	}
	const content = await app.vault.adapter.read(skill.path);
	return { ...skill, content: String(content ?? '') };
}

/**
 * 渲染为系统提示里的技能索引；没有技能时返回空串。
 * 每行一个技能：名称、截断后的描述、路径。XML 脚手架占的字符比内容还多，直接用列表。
 */
export function formatSkills(skills, options = {}) {
	const items = (Array.isArray(skills) ? skills : []).filter((skill) => skill && skill.name && skill.enabled !== false);
	if (items.length === 0) return '';
	const readTool = String(options.readTool ?? 'readFile');
	const lines = [
		`以下技能提供特定任务的操作说明。任务与描述匹配时，用 use_skill(name) 读取全文，或用 ${readTool} 打开路径；技能里的相对路径相对于该技能文件所在目录。`,
		'<available_skills>',
	];
	for (const skill of items) {
		const description = skill.description ? `：${escapeXml(skill.description)}` : '';
		lines.push(`- ${escapeXml(skill.name)}${description}（${escapeXml(skill.path)}）`);
	}
	lines.push('</available_skills>');
	return `\n\n${lines.join('\n')}`;
}
