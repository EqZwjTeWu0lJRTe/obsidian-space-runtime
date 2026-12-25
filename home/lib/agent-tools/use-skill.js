// use_skill：按名称或路径读取技能全文。
// 系统提示只给 name / description / location；命中后用本工具或 readFile 取全文。
// 长技能先给纲要与开头节选，再用 section 精确取某一节，避免整份全文进上下文后又被落盘。

import { readSkill } from '../agent/skills.js';

export const name = 'use_skill';
export const description =
	'读取一个技能（Skill）的完整说明与步骤。system prompt 的 available_skills 里列了名称、描述与路径；任务匹配时按 name 或 path 取全文，再按其中步骤执行。技能很长时先返回章节纲要与开头节选，用 section 取指定小节。';
export const group = 'skill';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么这个技能适用于当前任务。必填。' },
		name: { type: 'string', description: '技能名，如 obsidian-cli；与 path 二选一。' },
		path: { type: 'string', description: '技能文件路径，如 .claude/skills/obsidian-cli/SKILL.md。' },
		section: {
			type: 'string',
			description:
				'只读取某个小标题下的内容（写标题的一部分即可，如「命令示例」）；中文名也能匹配英文标题（Command Examples）。省略时小节过大只返回纲要与开头。',
		},
		expectedOutput: {
			type: 'string',
			description: '预期结果：例如「包含命令示例与路径约定」。结果为空时会被断言拦截。允许为空时写「可能为空」。',
		},
	},
	required: ['reason'],
	additionalProperties: false,
};

const SUMMARY_CHARS = 5000;
const PREVIEW_CHARS = 900;
const OUTLINE_LIMIT = 15;
const OUTPUT_CHARS = 6000;

function sectionsOf(content) {
	const out = [];
	String(content ?? '')
		.split('\n')
		.forEach((line, index) => {
			const match = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
			if (match) out.push({ line: index + 1, level: match[1].length, title: match[2] });
		});
	return out;
}

/** 章节纲要：行号 + 标题，控制在 OUTLINE_LIMIT 条。 */
export function skillOutline(content, limit = OUTLINE_LIMIT) {
	return sectionsOf(content)
		.slice(0, limit)
		.map((entry) => `${entry.line}: ${'#'.repeat(entry.level)} ${entry.title.slice(0, 40)}`);
}

/**
 * 中文小节名对英文标题的概念映射：技能多为英文（Commands / Examples），
 * 直接字面包含会让「命令示例」这类中文参数永远匹配不到。
 */
const SECTION_CONCEPTS = [
	{ zh: ['命令', '指令'], en: ['command', 'commands', 'usage', 'cli'] },
	{ zh: ['示例', '例子', '样例'], en: ['example', 'examples', 'sample', 'samples', 'demo'] },
	{ zh: ['用法', '使用'], en: ['usage', 'use', 'using'] },
	{ zh: ['步骤', '流程'], en: ['step', 'steps', 'workflow', 'process'] },
	{ zh: ['路径'], en: ['path', 'paths'] },
	{ zh: ['配置'], en: ['config', 'configuration', 'settings'] },
	{ zh: ['注意', '警告', '限制'], en: ['note', 'notes', 'caveat', 'caveats', 'warning', 'warnings', 'limitation', 'limitations', 'limit', 'limits'] },
	{ zh: ['概述', '概览', '介绍'], en: ['overview', 'introduction', 'intro', 'summary'] },
	{ zh: ['快速开始', '上手'], en: ['quickstart', 'quick start', 'getting started'] },
	{ zh: ['安装'], en: ['install', 'installation', 'setup'] },
	{ zh: ['接口', 'API'], en: ['api', 'interface', 'interfaces'] },
	{ zh: ['参数', '选项'], en: ['parameter', 'parameters', 'option', 'options', 'flag', 'flags'] },
	{ zh: ['输出'], en: ['output', 'outputs', 'return', 'returns'] },
	{ zh: ['错误', '故障'], en: ['error', 'errors', 'troubleshooting'] },
	{ zh: ['测试'], en: ['test', 'tests', 'testing'] },
];

/** 标题与查询的概念覆盖率：0–1；精确包含为 1。 */
export function sectionScore(title, wanted) {
	const head = String(title ?? '').toLowerCase();
	const key = String(wanted ?? '').trim().toLowerCase();
	if (!key || !head) return 0;
	if (head.includes(key)) return 1;
	const concepts = SECTION_CONCEPTS.filter((entry) => entry.zh.some((word) => key.includes(word)));
	if (concepts.length === 0) return 0;
	const hit = concepts.filter((entry) => entry.en.some((word) => head.includes(word))).length;
	return hit / concepts.length;
}

/** 取「section 命中标题」到下一个同级/更高级标题之间的正文。 */
export function extractSkillSection(content, wanted) {
	const key = String(wanted ?? '').trim().toLowerCase();
	if (!key) return null;
	const sections = sectionsOf(content);
	let hit = sections.find((entry) => entry.title.toLowerCase().includes(key));
	if (!hit) {
		// 中文小节名匹配英文标题；0.5 是「两个概念命中一个」这类弱匹配的下限。
		let best = null;
		for (const entry of sections) {
			const score = sectionScore(entry.title, key);
			if (score >= 0.5 && (!best || score > best.score)) best = { entry, score };
		}
		hit = best?.entry ?? null;
	}
	if (!hit) return null;
	const next = sections.find((entry) => entry.line > hit.line && entry.level <= hit.level);
	const lines = String(content ?? '').split('\n');
	return {
		title: hit.title,
		line: hit.line,
		text: lines.slice(hit.line - 1, (next?.line ?? lines.length + 1) - 1).join('\n').trim(),
	};
}

export async function run(app, args) {
	const skill = await readSkill(app, { name: args?.name, path: args?.path });
	const body = String(skill.content ?? '').trim();
	const header = [
		`技能：${skill.name}（${skill.path}）`,
		skill.description ? `描述：${skill.description}` : '',
	].filter(Boolean);
	const wanted = String(args?.section ?? '').trim();
	if (wanted) {
		const part = extractSkillSection(body, wanted);
		if (!part) {
			return [
				...header,
				'',
				`[未找到小节「${wanted}」；可用的小节：]`,
				...skillOutline(body),
			].join('\n');
		}
		return [...header, '', `[小节：${part.title}（第 ${part.line} 行起）]`, part.text].join('\n');
	}
	if (body.length <= SUMMARY_CHARS) return [...header, '', body || '（技能文件为空）'].join('\n');
	const out = [
		...header,
		`[技能全文 ${body.length} 字符，先给纲要；用 section 指定小节，或用 readFile 按 offset/limit 分段]`,
		'[章节]',
		...skillOutline(body),
		'',
		'[开头节选]',
		body.slice(0, PREVIEW_CHARS),
		'…（已截断）',
	].join('\n');
	return out.length <= OUTPUT_CHARS ? out : `${out.slice(0, OUTPUT_CHARS)}\n…（纲要已截断，请用 section 取小节）`;
}
