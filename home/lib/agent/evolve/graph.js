// 双链认知图谱：Core / Category / Basic 三层 Markdown 节点。
// 纵向 parent 指向上层，横向 related 携带 evidence；切片只取命中节点及一层邻居。

import { cap, flat, parseFrontmatter } from '../text.js';
import { ensureFolder } from '../vault-io.js';
import { basicDir, categoryDir, cognitionRoot, coreDir, nodePath, overviewPath } from './paths.js';
import { readActiveAnchor } from './state.js';

const LEVELS = ['core', 'category', 'basic'];
const LEVEL_LABEL = { core: 'Core', category: 'Category', basic: 'Basic' };
export const LEVEL_TAG = { core: 'core_cognition', category: 'category_rule', basic: 'basic_rule' };
const BODY_LIMIT = { core: 1400, category: 900, basic: 700 };
const SLICE_BODY_LIMIT = { core: 1200, category: 700, basic: 500 };
const DEFAULT_BUDGET = 6000;
const LINK_MARKER = '\n## 关联\n';

export function slugify(text) {
	return String(text ?? '')
		.toLowerCase()
		.replace(/[^a-z0-9一-鿿]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 36) || 'node';
}

export function levelDir(app, level) {
	if (level === 'core') return coreDir(app);
	if (level === 'category') return categoryDir(app);
	return basicDir(app);
}

export function fileFor(level, id, title) {
	return `${id}-${slugify(title)}.md`;
}

function parseJsonField(value, fallback) {
	if (Array.isArray(value)) return value;
	const text = String(value ?? '').trim();
	if (!text) return fallback;
	try {
		const parsed = JSON.parse(text);
		return Array.isArray(parsed) ? parsed : fallback;
	} catch {
		return fallback;
	}
}

function normalizeEvidenceItem(raw) {
	if (typeof raw === 'string') return { task: '', at: '', note: flat(raw, 200) };
	if (!raw || typeof raw !== 'object') return null;
	const note = flat(String(raw.note ?? raw.evidence ?? raw.reason ?? ''), 240);
	const task = String(raw.task ?? raw.taskId ?? '').trim();
	if (!note && !task) return null;
	return { task, at: String(raw.at ?? ''), note };
}

export function normalizeEvidence(list) {
	const out = [];
	for (const raw of Array.isArray(list) ? list : []) {
		const item = normalizeEvidenceItem(raw);
		if (!item) continue;
		const key = `${item.task}|${item.note}`;
		if (out.some((entry) => `${entry.task}|${entry.note}` === key)) continue;
		out.push(item);
	}
	return out.slice(-8);
}

function normalizeRelated(list) {
	const out = [];
	for (const raw of Array.isArray(list) ? list : []) {
		const id = String(raw?.id ?? raw ?? '').trim();
		if (!id) continue;
		const evidence = flat(String(raw?.evidence ?? ''), 240);
		if (out.some((item) => item.id === id)) continue;
		out.push({ id, ...(evidence ? { evidence } : {}) });
	}
	return out.slice(-8);
}

export function normalizeNode(raw = {}) {
	const level = LEVELS.includes(raw.level) ? raw.level : 'basic';
	const tags = (Array.isArray(raw.tags) ? raw.tags : [])
		.map((tag) => flat(String(tag ?? ''), 24))
		.filter(Boolean);
	if (!tags.includes(LEVEL_TAG[level])) tags.push(LEVEL_TAG[level]);
	return {
		id: String(raw.id ?? '').trim(),
		level,
		title: flat(String(raw.title ?? '未命名节点'), 80),
		parent: String(raw.parent ?? '').trim(),
		tags: [...new Set(tags)].slice(0, 12),
		body: String(raw.body ?? '').trim(),
		evidence: normalizeEvidence(raw.evidence),
		related: normalizeRelated(raw.related),
		version: String(raw.version ?? ''),
		createdAt: String(raw.createdAt ?? ''),
		updatedAt: String(raw.updatedAt ?? ''),
		path: String(raw.path ?? ''),
	};
}

function frontmatterValue(value) {
	if (value === undefined || value === null) return '""';
	if (typeof value === 'string') return JSON.stringify(value);
	return JSON.stringify(value);
}

/** 正文末尾的关联块：纯 Markdown 双链，供 Obsidian 图谱读取；解析时会被剥掉。 */
function relationBlock(links) {
	const lines = [];
	if (links?.up) lines.push(`- up:: [[${links.up}]]`);
	if (links?.parent) lines.push(`- parent:: [[${links.parent}]]`);
	for (const target of Array.isArray(links?.related) ? links.related : []) {
		if (target) lines.push(`- related:: [[${target}]]`);
	}
	if (!lines.length) return '';
	return `${LINK_MARKER}${lines.join('\n')}\n`;
}

export function serializeNode(node, links) {
	const value = normalizeNode(node);
	const body = value.body.startsWith('#') ? value.body : `# ${value.title}\n\n${value.body}`;
	return [
		'---',
		`id: ${frontmatterValue(value.id)}`,
		`level: ${frontmatterValue(value.level)}`,
		`title: ${frontmatterValue(value.title)}`,
		`parent: ${frontmatterValue(value.parent)}`,
		`tags: ${frontmatterValue(value.tags)}`,
		`related: ${frontmatterValue(value.related)}`,
		`evidence: ${frontmatterValue(value.evidence)}`,
		`version: ${frontmatterValue(value.version)}`,
		`created: ${frontmatterValue(value.createdAt)}`,
		`updated: ${frontmatterValue(value.updatedAt)}`,
		'---',
		'',
		body,
		relationBlock(links),
		'',
	].join('\n');
}

function stripRelationBlock(body) {
	const index = body.indexOf(LINK_MARKER);
	return index >= 0 ? body.slice(0, index).trim() : body;
}

function parseNode(text, path, level) {
	const parsed = parseFrontmatter(text);
	const data = parsed.data ?? {};
	const body = String(parsed.body ?? '').trim();
	const heading = /^#\s+(.+)$/m.exec(body);
	return normalizeNode({
		id: data.id || path.slice(path.lastIndexOf('/') + 1, -'.md'.length),
		level: data.level || level,
		title: data.title || (heading ? heading[1] : '未命名节点'),
		parent: data.parent,
		tags: parseJsonField(data.tags, []),
		related: parseJsonField(data.related, []),
		evidence: parseJsonField(data.evidence, []),
		body: stripRelationBlock(body.replace(/^#\s+.+\n+/, '')),
		version: data.version,
		createdAt: data.created,
		updatedAt: data.updated,
		path,
	});
}

async function listMarkdown(app, dir) {
	try {
		const listing = await app.vault.adapter.list(dir);
		return (listing?.files ?? []).filter((path) => /\.md$/i.test(path));
	} catch {
		return [];
	}
}

export async function readGraph(app) {
	const nodes = [];
	for (const level of LEVELS) {
		const files = await listMarkdown(app, levelDir(app, level));
		for (const path of files.sort()) {
			try {
				const text = await app.vault.adapter.read(path);
				const node = parseNode(text, path, level);
				if (node.id) nodes.push(node);
			} catch (err) {
				console.warn('[evolve] 读取认知节点失败', path, err);
			}
		}
	}
	return nodes;
}

export function findNode(nodes, id) {
	const key = String(id ?? '');
	return (Array.isArray(nodes) ? nodes : []).find((node) => node.id === key) ?? null;
}

export async function writeNode(app, node, links) {
	const value = normalizeNode(node);
	if (!value.id) throw new Error('认知节点缺少 id');
	const folder = levelDir(app, value.level);
	await ensureFolder(app, folder);
	const path = value.path || nodePath(app, value.level, fileFor(value.level, value.id, value.title));
	const next = { ...value, path };
	await app.vault.adapter.write(path, serializeNode(next, links));
	return next;
}

/** 节点在 Obsidian 里的双链目标：文件名去掉 .md。 */
export function linkTarget(node) {
	if (!node) return '';
	if (node.path) {
		const name = node.path.slice(node.path.lastIndexOf('/') + 1);
		return name.replace(/\.md$/i, '');
	}
	return fileFor(node.level, node.id, node.title).replace(/\.md$/i, '');
}

export function appendEvidence(node, evidence) {
	return {
		...node,
		evidence: normalizeEvidence([...(node.evidence ?? []), ...(Array.isArray(evidence) ? evidence : [evidence])]),
	};
}

function queryTokens(text) {
	const raw = String(text ?? '').toLowerCase();
	const tokens = new Set();
	for (const word of raw.split(/[\s，。；、：！？,.;:!?()[\]{}"'“”‘’/\\|+*~=<>`]+/)) {
		const value = word.trim();
		if (value.length >= 2) tokens.add(value);
	}
	// 中文长句没有空格：补 2 字滑窗，避免完全召回不到。
	const compact = raw.replace(/[^一-鿿]/g, '');
	for (let i = 0; i + 2 <= compact.length && i < 40; i += 1) tokens.add(compact.slice(i, i + 2));
	return [...tokens];
}

function scoreNode(node, tokens) {
	const haystack = `${node.title}\n${node.tags.join(' ')}\n${node.body}`.toLowerCase();
	let score = 0;
	for (const token of tokens) {
		if (token.length < 2) continue;
		if (haystack.includes(token)) score += Math.min(6, token.length);
	}
	return score;
}

function renderNode(node, limit) {
	const body = cap(String(node.body ?? '').trim(), limit);
	return `### ${node.title}\n\n${body}`;
}

function renderGroup(title, nodes, limit) {
	if (!nodes.length) return '';
	const blocks = nodes.map((node) => renderNode(node, limit));
	return `## ${title}\n\n${blocks.join('\n\n')}`;
}

/** 核心锚点：Agent 设定与用户画像仍走旧锚点文档，作为切片的第一层。 */
async function readAnchorText(app) {
	try {
		const anchor = await readActiveAnchor(app);
		const path = String(anchor?.path ?? '').trim();
		if (!path) return '';
		return String(await app.vault.adapter.read(path)).trim();
	} catch {
		return '';
	}
}

/**
 * 切片：Core 全取 + 命中的 Basic 及其父 Category + 一层横向邻居。
 * 预算按字符数控制，优先级 Core > Category > Basic。
 */
export async function buildSlice(app, options = {}) {
	const budget = Math.max(800, Number(options.budgetChars) || DEFAULT_BUDGET);
	const text = String(options.text ?? '');
	const graph = await readGraph(app);
	// system 里已经有完整 <memory_anchor> 时不再往切片里复制一份（调用方显式传 false）。
	const anchorText =
		options.includeAnchor === false
			? ''
			: cap(await readAnchorText(app), Math.min(2400, Math.floor(budget * 0.45)));
	if (graph.length === 0 && !anchorText) return { text: '', ids: [], chars: 0 };
	const tokens = queryTokens(text);
	const byId = new Map(graph.map((node) => [node.id, node]));
	const cores = graph.filter((node) => node.level === 'core');
	const scored = graph
		.filter((node) => node.level !== 'core')
		.map((node) => ({ node, score: scoreNode(node, tokens) }))
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score);
	const picked = new Map();
	for (const node of cores) picked.set(node.id, node);
	const basics = scored.filter((item) => item.node.level === 'basic').slice(0, options.maxBasics ?? 6);
	const explicitCategories = scored.filter((item) => item.node.level === 'category').slice(0, 3);
	for (const item of explicitCategories) picked.set(item.node.id, item.node);
	for (const item of basics) {
		picked.set(item.node.id, item.node);
		if (item.node.parent && byId.has(item.node.parent)) picked.set(item.node.parent, byId.get(item.node.parent));
	}
	// 一层横向邻居：同一 parent 的兄弟节点，或 related 明确指向的节点。
	for (const item of basics) {
		const node = item.node;
		if (node.parent) {
			for (const sibling of graph) {
				if (sibling.level === 'basic' && sibling.parent === node.parent && !picked.has(sibling.id) && picked.size < 24) {
					picked.set(sibling.id, sibling);
				}
			}
		}
		for (const related of node.related ?? []) {
			if (related.id && byId.has(related.id) && !picked.has(related.id) && picked.size < 24) picked.set(related.id, byId.get(related.id));
		}
	}
	const ordered = [...picked.values()].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
	const blocks = [];
	const ids = [];
	let chars = 0;
	const push = (block, nodeIds = []) => {
		if (!block) return;
		if (chars > 0 && chars + block.length > budget) return;
		blocks.push(block);
		ids.push(...nodeIds);
		chars += block.length;
	};
	if (anchorText) push(`## 核心认知（Agent 设定与用户画像）\n\n${anchorText}`);
	for (const level of LEVELS) {
		const nodes = ordered.filter((node) => node.level === level);
		push(
			renderGroup(level === 'core' ? '核心原则' : level === 'category' ? '类规则' : '基础规则', nodes, SLICE_BODY_LIMIT[level] ?? 500),
			nodes.map((node) => node.id),
		);
	}
	return { text: blocks.join('\n\n'), ids, chars };
}

function overviewLine(node, byId) {
	const summary = flat(String(node.body ?? ''), 80);
	const parentNode = node.parent ? byId.get(node.parent) : null;
	const parent = parentNode ? ` ↑ [[${linkTarget(parentNode)}|${parentNode.title}]]` : '';
	const related = (node.related ?? [])
		.map((item) => byId.get(item.id))
		.filter(Boolean)
		.map((target) => `[[${linkTarget(target)}|${target.title}]]`);
	const lines = [`- [[${linkTarget(node)}|${node.title}]]${parent}${summary ? ` — ${summary}` : ''}`];
	if (related.length) lines.push(`  - 相关：${related.join('、')}`);
	return lines.join('\n');
}

/** 认知总览：三层节点按多级标题串成一份可读笔记，供人和本地图谱查看。 */
export function buildOverviewText(graph, meta = {}) {
	const byId = new Map(graph.map((node) => [node.id, node]));
	const counts = { core: 0, category: 0, basic: 0 };
	for (const node of graph) if (counts[node.level] != null) counts[node.level] += 1;
	const lines = [
		'---',
		'type: "cognition_overview"',
		`version: ${JSON.stringify(String(meta.version ?? ''))}`,
		`updated: ${JSON.stringify(String(meta.updated ?? new Date().toISOString()))}`,
		'tags: ["cognition_overview"]',
		'---',
		'',
		'# 认知图谱总览',
		'',
		'> 由演化引擎自动生成，请勿手改；打开本地图谱即可看到 Core / Category / Basic 的上下左右连接。',
		`> v${meta.version ?? '—'} · 核心 ${counts.core} · 类规则 ${counts.category} · 基础规则 ${counts.basic}`,
		'',
	];
	for (const [level, heading] of [
		['core', '核心认知'],
		['category', '类规则'],
		['basic', '基础规则'],
	]) {
		const nodes = graph.filter((node) => node.level === level);
		lines.push(`## ${heading}（${nodes.length}）`, '');
		if (!nodes.length) {
			lines.push('_暂无_', '');
			continue;
		}
		for (const node of nodes) lines.push(overviewLine(node, byId));
		lines.push('');
	}
	return lines.join('\n');
}

export async function writeOverview(app, graph, meta = {}) {
	await ensureFolder(app, cognitionRoot(app));
	const path = overviewPath(app);
	await app.vault.adapter.write(path, buildOverviewText(graph, meta));
	return path;
}

/** 给管理者 Actor 的图谱概览：包含各层标题、父节点与正文节选。 */
export function formatGraph(graph, options = {}) {
	const limit = Math.max(1000, Number(options.maxChars) || 9000);
	const lines = [];
	for (const level of LEVELS) {
		const nodes = graph.filter((node) => node.level === level);
		if (!nodes.length) continue;
		lines.push(`## ${LEVEL_LABEL[level]}（${nodes.length}）`);
		for (const node of nodes) {
			lines.push(`- ${node.id}｜${node.title}${node.parent ? `｜parent=${node.parent}` : ''}`);
			if (node.tags.length) lines.push(`  tags: ${node.tags.join(', ')}`);
			if (node.body) lines.push(`  ${cap(flat(node.body, 300), 300)}`);
		}
	}
	return cap(lines.join('\n'), limit);
}
