// 内置 Agent 工具：只负责「怎么做事」，循环、切面、上下文策略由内核 agent.ts 提供。
// 内核在首次调用前执行 registerAgent(runtime)，本文件因此不需要知道设置与网络。
// 长期生效的切面（工具结果落盘、压缩、事件、插话）由 lib/agent/hooks.js 安装。

import { installAgentHooks } from './agent/hooks.js';
import { setAgentRuntime } from './agent/events.js';
import { diffText } from './agent/diff.js';
import { appendText, normalizeVaultPath } from './agent/vault-io.js';
import { runVaultShell } from './agent/vault-shell.js';
import { TOOL_GROUPS, TOOL_NAMES } from './agent/tool-registry.js';
import { captureToolCatalog } from './agent/progressive-tools.js';
import { registerRoleTools } from './agent/role-tools.js';

export function tools() {
	return [...TOOL_NAMES];
}

const FRONTMATTER_START = /^---\r?\n/;

/** 新建 .md 时补文件管理规则要求的 YAML 属性；调用方自带 frontmatter 时不重复加。 */
function shouldAddFrontmatter(app, path, text) {
	if (!/\.md$/i.test(path)) return false;
	if (FRONTMATTER_START.test(String(text ?? '').replace(/^\s+/, ''))) return false;
	return !app.vault.getAbstractFileByPath(path);
}

function noteFrontmatter(path, now = new Date()) {
	const pad = (value) => String(value).padStart(2, '0');
	const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
	const time = `${day} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
	return `---\ndate: ${day}\nupdated: ${time}\ntags: []\npermalink: ${path.replace(/\.md$/i, '')}\n---\n\n`;
}

const DEFS = [
	{
		name: 'readCurrentNote',
		description:
			'读取当前活动笔记的文件路径与完整正文；没有活动文件时返回 { error } 说明原因，而不是裸 null。',
		parameters: {
			type: 'object',
			properties: {
				reason: { type: 'string', description: '调用意图：为什么读当前笔记。必填。' },
				expectedOutput: {
					type: 'string',
					description:
						'预期结果：先预测会读到什么，例如「包含待办列表的日记」。没有活动文件或内容为空时会被断言拦截。允许为空时写「可能为空」。',
				},
			},
			required: ['reason'],
			additionalProperties: false,
		},
		async run(app) {
			const file = app.workspace.getActiveFile();
			if (!file) {
				return { error: '没有活动笔记：请先在 Obsidian 里打开一个文件，再读取当前笔记。' };
			}
			return { path: file.path, content: await app.vault.cachedRead(file) };
		},
	},
	{
		name: 'appendToNote',
		description:
			'向指定路径追加文本；文件或目录不存在时自动创建（新建 .md 会自动补 date/updated/tags/permalink 属性）。返回 { path, chars, added, created, diff }：chars 只算本次 text，added 含自动补的 frontmatter 与段落分隔空行。失败时返回 { error }。',
		parameters: {
			type: 'object',
			properties: {
				reason: { type: 'string', description: '调用意图：为什么追加这段内容。必填。' },
				path: { type: 'string', description: 'Vault 内相对路径，如 inbox/新.md' },
				text: { type: 'string', description: '要追加的文本' },
				reversible: {
					type: 'boolean',
					description:
						'这次追加能否撤销。默认 true；填 false 或追加超过 500 字时，执行前会自动保存原文件快照。',
				},
				confidence: {
					type: 'number',
					description: '对这次追加的置信度（0–1）。低于 0.6 会在执行轨迹里标黄，提示复核。',
				},
			},
			required: ['reason', 'path', 'text'],
			additionalProperties: false,
		},
		async run(app, args) {
			const raw = String(args.path ?? '').trim();
			if (!raw) throw new Error('appendToNote 需要 path');
			const path = normalizeVaultPath(raw);
			const text = String(args.text ?? '');
			// 与 writeFile/editFile 共用同一套路径归一与保护目录检查。
			const before = await readIfExists(app, path);
			const existed = Boolean(app.vault.getAbstractFileByPath(path));
			// 上一段没有以换行结尾时，直接追加会把两段粘成一行；只在这种情况补一个空行。
			const separator = existed && before && !/\n$/.test(before) && !/^\n/.test(text) ? '\n\n' : '';
			const content = `${separator}${text}`;
			const body = shouldAddFrontmatter(app, path, content) ? `${noteFrontmatter(path)}${content}` : content;
			const result = await appendText(app, path, body);
			return {
				path: result.path,
				chars: text.length,
				added: body.length,
				created: !existed,
				diff: diffText(before, before + body, { startLine: 1 }),
			};
		},
	},
	{
		name: 'run_vault_shell',
		description:
			'虚拟 Vault Shell（沙盒）：grep [选项] "关键词" [路径…] / tree [目录] [深度 1–5] / move 源文件 目标路径。grep 可给多个路径，结果合并。grep 选项：-E 正则、-l 只列文件、-c 按文件计数、-a 完整命中清单（-n/-r/-i/-F 为默认行为）。注意默认按字面量匹配：模式里用了 ^ $ | ( ) [ ] 等正则符号时必须加 -E，否则会被当普通字符、多半 0 命中。纯 JS 实现，不调用系统 shell、不执行任意脚本；路径参数禁止 .. 与 shell 元字符（作为搜索文本时不受限），输出自动截断。',
		parameters: {
			type: 'object',
			properties: {
				reason: { type: 'string', description: '调用意图：为什么执行这条命令。必填。' },
				command: {
					type: 'string',
					description:
						'命令文本，如 grep "复盘" 日记、grep -E "^export" home/lib/agent/evolve、grep -l "handleTaskEnd" home/lib、tree home 2 或 move inbox/a.md 归档/a.md',
				},
				expectedOutput: {
					type: 'string',
					description:
						'预期结果：例如「至少 3 处命中」「该目录约 20 个文件」。结果为空或形态严重不符时会被断言拦截。确知应为空时写「会 0 命中 / 为空」，确知应报错时写「路径不存在 / 应被拦截」；仅不确定时写「可能为空」。',
				},
				reversible: {
					type: 'boolean',
					description: 'move 会删除原路径，请填 false；执行前会自动保存源文件快照。grep / tree 不需要填。',
				},
				confidence: {
					type: 'number',
					description: '对这次命令的置信度（0–1）。低于 0.6 会在执行轨迹里标黄，提示复核。',
				},
			},
			required: ['reason', 'command'],
			additionalProperties: false,
		},
		async run(app, args) {
			try {
				return await runVaultShell(app, String(args?.command ?? ''));
			} catch (err) {
				return { error: `run_vault_shell 失败：${err?.message ?? String(err)}` };
			}
		},
	},
	{
		name: 'findBestMatch',
		description:
			'在候选字符串里找与 query 最接近的一项（完全相等 > 前缀 > 包含 > 分词 / 中文二元组 / 中英概念命中）。没有命中返回 null；query 为空或 candidates 为空返回 { error }（参数问题，不是「没找到」）；传 details=true 返回 { match, score, alternatives }，可看到分数与次优候选。',
		parameters: {
			type: 'object',
			properties: {
				reason: { type: 'string', description: '调用意图：为什么匹配这个名称。必填。' },
				query: { type: 'string', description: '要查找的词，可以是中文意图描述（如「运行仓库验证脚本」）' },
				candidates: { type: 'array', items: { type: 'string' }, description: '候选列表' },
				details: {
					type: 'boolean',
					description: '返回 { match, score, alternatives } 而不是单个字符串；调试或需要次优候选时用。',
				},
			},
			required: ['reason', 'query', 'candidates'],
			additionalProperties: false,
		},
		run(app, args) {
			void app;
			const query = String(args.query ?? '').trim();
			const raw = Array.isArray(args.candidates) ? args.candidates : [];
			const candidates = raw
				.map((item) => (typeof item === 'string' ? item : String(item?.name ?? item?.path ?? item)))
				.filter((item) => item && item !== 'undefined');
			// 参数问题返回结构化 error，与「没找到」的 null 区分开：否则调用方分不清是候选没写还是确实无匹配。
			if (!query) return { error: 'findBestMatch 需要非空 query（要查找的词）' };
			if (candidates.length === 0) {
				return { error: `findBestMatch 收到的 candidates 为空或全是无效值（原始 ${raw.length} 项）` };
			}
			const ranked = rankMatches(query, candidates);
			if (args?.details === true) {
				return {
					match: ranked[0]?.value ?? null,
					score: ranked[0]?.score ?? 0,
					alternatives: ranked.slice(0, 5),
				};
			}
			return ranked[0]?.value ?? null;
		},
	},
];

async function readIfExists(app, path) {
	try {
		const file = app.vault.getAbstractFileByPath(path);
		if (!file || 'children' in file) return '';
		return await app.vault.adapter.read(path);
	} catch {
		return '';
	}
}

/** 由内核在每次 Agent 调用前执行；重复注册会覆盖同名工具，切面只安装一次。 */
export function registerAgent(runtime) {
	setAgentRuntime(runtime);
	// 先包住 registerTool，再注册内置工具；内核随后自动发现的工具也会进入目录。
	captureToolCatalog(runtime);
	installAgentHooks(runtime);
	for (const def of DEFS) runtime.registerTool(def);
	// 副角色只读工具：注册进运行时供审查子 Agent 按名调用，但不出现在主 Agent 的可载入目录。
	registerRoleTools(runtime);
	for (const [name, group] of Object.entries(TOOL_GROUPS)) {
		runtime.registerSkillGroup({
			name,
			description: group.description,
			tools: [...group.tools],
		});
	}
}

export function bestMatch(query, candidates) {
	return rankMatches(query, candidates)[0]?.value ?? null;
}

/** 按分数倒序；同分时保留候选原顺序。 */
function rankMatches(query, candidates) {
	const q = String(query ?? '').toLowerCase();
	const ranked = [];
	for (let i = 0; i < candidates.length; i += 1) {
		const value = candidates[i];
		const score = matchScore(q, String(value).toLowerCase());
		if (score > 0) ranked.push({ value, score, index: i });
	}
	return ranked.sort((a, b) => b.score - a.score || a.index - b.index);
}

/**
 * 中英概念词典：候选多为 run_vault_check 这类英文标识符，查询常是中文意图。
 * 每条概念命中算 1 分，按概念覆盖率折算；否则逐字匹配英文标识符时会完全失效。
 */
const CONCEPT_LEXICON = [
	{ zh: ['读取', '读', '查看', '打开'], en: ['read', 'get', 'show', 'open'] },
	{ zh: ['写入', '写', '创建', '新建', '保存'], en: ['write', 'create', 'save'] },
	{ zh: ['编辑', '修改', '替换', '更新'], en: ['edit', 'modify', 'replace', 'update'] },
	{ zh: ['追加', '添加', '附加'], en: ['append', 'add'] },
	{ zh: ['删除', '移除', '回收站', '丢弃'], en: ['delete', 'remove', 'trash', 'discard'] },
	{ zh: ['移动', '重命名', '改名'], en: ['move', 'rename'] },
	{ zh: ['文件', '文档', '笔记'], en: ['file', 'files', 'note', 'notes'] },
	{ zh: ['列表', '列出', '目录', '清单', '文件夹'], en: ['list', 'dir', 'directory', 'folder', 'folders'] },
	{ zh: ['搜索', '查找', '检索', '查询', '找'], en: ['search', 'find', 'grep', 'query'] },
	{ zh: ['运行', '执行', '跑'], en: ['run', 'exec', 'execute'] },
	{ zh: ['仓库', '保险库'], en: ['vault'] },
	{ zh: ['验证', '校验', '检查', '测试'], en: ['check', 'verify', 'test'] },
	{ zh: ['脚本', '命令行', '终端', '命令'], en: ['script', 'shell', 'command', 'commands'] },
	{ zh: ['技能'], en: ['skill', 'skills'] },
	{ zh: ['工具'], en: ['tool', 'tools'] },
	{ zh: ['载入', '加载', '引入'], en: ['load'] },
	{ zh: ['会话', '历史', '记录'], en: ['session', 'history'] },
	{ zh: ['任务', '作业'], en: ['task', 'job', 'jobs'] },
	{ zh: ['状态', '进度'], en: ['status', 'progress'] },
	{ zh: ['自举', '生成工具'], en: ['create', 'agent', 'tool'] },
	{ zh: ['代码模式', '沙盒'], en: ['codemode', 'script', 'sandbox'] },
	{ zh: ['子代理', '子 agent'], en: ['subagent', 'spawn'] },
	{ zh: ['审批', '确认', '批准'], en: ['approval', 'approve', 'ask'] },
	{ zh: ['当前', '活动'], en: ['current', 'active'] },
];

function conceptCoverage(query, text) {
	const lower = String(query ?? '').toLowerCase();
	const words = String(text ?? '').toLowerCase();
	const concepts = CONCEPT_LEXICON.filter((entry) => entry.zh.some((word) => lower.includes(word)));
	if (concepts.length === 0) return 0;
	const hit = concepts.filter((entry) => entry.en.some((word) => words.includes(word))).length;
	return hit / concepts.length;
}

function matchScore(query, text) {
	if (text === query) return 100;
	if (text.startsWith(query)) return 80;
	if (text.includes(query)) return 60;
	let hits = 0;
	for (const part of query.split(/[\s\/\\_\-.]/)) {
		if (part && text.includes(part)) hits += 1;
	}
	if (hits) return 40 + hits;
	// 中文没有空格分词：先按「汉字二元组」覆盖率打分，「冒烟测试报告」这类多词查询也能命中。
	const grams = bigramsOfChinese(query);
	if (grams.length > 0) {
		const covered = grams.filter((gram) => text.includes(gram)).length;
		const ratio = covered / grams.length;
		if (ratio >= 0.5) return 20 + Math.round(ratio * 20);
	}
	// 中英概念匹配：查询「运行仓库验证脚本」对上 run_vault_check 这类英文标识符。
	const coverage = conceptCoverage(query, text);
	if (coverage >= 0.6) return 25 + Math.round(coverage * 20);
	// 二元组不足（单字查询）时再按汉字覆盖率兜底，阈值避免误命中。
	const chars = [...query].filter((ch) => /[\u4e00-\u9fa5]/.test(ch));
	if (chars.length >= 2) {
		const covered = chars.filter((ch) => text.includes(ch)).length;
		const ratio = covered / chars.length;
		if (ratio >= 0.8) return 20 + Math.round(ratio * 10);
	}
	return 0;
}

/** 中文二元组：每段连续汉字内取相邻两字；不足两字的段跳过。 */
function bigramsOfChinese(query) {
	const runs = String(query).match(/[\u4e00-\u9fa5]+/g) ?? [];
	const grams = [];
	for (const run of runs) {
		const chars = [...run];
		for (let i = 0; i < chars.length - 1; i += 1) grams.push(chars[i] + chars[i + 1]);
	}
	return grams;
}
