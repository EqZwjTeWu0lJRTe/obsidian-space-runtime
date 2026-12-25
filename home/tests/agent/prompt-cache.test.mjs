import { buildSystemPrompt } from '../../lib/agent/prompt.js';
import { behavioralAnchorText } from '../../lib/memory/anchor.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

section('提示词：上下文文件缓存');

const app = makeApp();
const adapter = app.vault.adapter;
adapter.files.set('AGENTS.md', '# AGENTS\n第一条规则\n');
adapter.files.set('.claude/CLAUDE.md', '# CLAUDE\n第二条规则\n');
adapter.files.set('agent_self.md', '# Self\n第三条规则\n');

const FILES = ['AGENTS.md', '.claude/CLAUDE.md', 'agent_self.md'];
const MULTI = [
	{ path: 'AGENTS.md', maxChars: 6000 },
	{ path: '.claude/CLAUDE.md', maxChars: 6000 },
	{ path: 'agent_self.md', maxChars: 4000 },
];
const count = (path) => adapter.readLog.filter((item) => item === path).length;
const counts = () => FILES.map((path) => count(path)).join(',');

const first = await buildSystemPrompt({ app, toolNames: ['readFile'], contextFiles: MULTI });
const afterFirst = counts();
const second = await buildSystemPrompt({ app, toolNames: ['readFile'], contextFiles: MULTI });
const afterSecond = counts();
adapter.files.set('AGENTS.md', '# AGENTS\n第一条规则改了\n');
const third = await buildSystemPrompt({ app, toolNames: ['readFile'], contextFiles: MULTI });
const afterThird = counts();

check('首轮各读一次', afterFirst === '1,1,1', afterFirst);
check('未改动时不重读', afterSecond === '1,1,1', afterSecond);
check('未改动时提示词一致', first === second, '');
check('改动后只重读该文件', afterThird === '2,1,1', afterThird);
check('改动后拿到新内容', third.includes('第一条规则改了') && first !== third, '');

section('提示词：多入口文件去重');
{
	const dedupeApp = makeApp();
	const files = dedupeApp.vault.adapter.files;
	files.set(
		'AGENTS.md',
		[
			'# AGENTS',
			'',
			'## 常用索引',
			'',
			'| 路径 | 用途 |',
			'| --- | --- |',
			'| `主页.md` | 仪表板 |',
			'| `日记/` | 日记 |',
		].join('\n'),
	);
	files.set(
		'.claude/CLAUDE.md',
		[
			'# CLAUDE',
			'',
			'## 常用索引',
			'',
			'| 路径 | 用途 |',
			'| --- | --- |',
			'| `主页.md` | 仪表板 |',
			'| `日记/` | 日记 |',
			'',
			'## 只有 Claude 有',
			'',
			'| 路径 | 用途 |',
			'| --- | --- |',
			'| `主页.md` | 仪表板 |',
			'| `.claude/` | Claude 规则与记忆 |',
			'',
			'这条段落两份文件一字不差。',
			'',
			'1. 同样的编号项保留',
			'',
			'这条段落只在后一份出现。',
		].join('\n'),
	);
	// 让第一份也包含那句完全相同、无列表结构的段落。
	files.set(
		'AGENTS.md',
		`${files.get('AGENTS.md')}\n\n这条段落两份文件一字不差。`,
	);
	const prompt = await buildSystemPrompt({ app: dedupeApp, toolNames: ['readFile'], contextFiles: MULTI });
	const agentsBlock = prompt.slice(prompt.indexOf('path="AGENTS.md"'), prompt.indexOf('path=".claude/CLAUDE.md"'));
	const claudeBlock = prompt.slice(prompt.indexOf('path=".claude/CLAUDE.md"'), prompt.indexOf('</project_context>'));
	const tableRows = (block) => block.split('\n').filter((line) => line.startsWith('| `'));
	check('首份文件保留全文', agentsBlock.includes('| `主页.md` | 仪表板 |') && agentsBlock.includes('| `日记/` | 日记 |'), agentsBlock);
	check('重复段落只出现一次', prompt.split('这条段落两份文件一字不差。').length === 2, String(prompt.split('这条段落两份文件一字不差。').length));
	check('后一份去掉重复表格行', !claudeBlock.includes('| `日记/` | 日记 |'), claudeBlock);
	check('后一份保留独有表格行', claudeBlock.includes('| `.claude/` | Claude 规则与记忆 |'), claudeBlock);
	check(
		'表格全重复时整表删除',
		!claudeBlock.includes('| `主页.md` | 仪表板 |') || claudeBlock.includes('| `.claude/`'),
		claudeBlock,
	);
	check('空标题被剪掉', !claudeBlock.includes('## 常用索引'), claudeBlock);
	check('父标题跟着子节保留', claudeBlock.includes('# CLAUDE'), claudeBlock);
	check('独有标题与段落保留', claudeBlock.includes('## 只有 Claude 有') && claudeBlock.includes('这条段落只在后一份出现。'), claudeBlock);
	check('编号列表项不被去重', claudeBlock.includes('1. 同样的编号项保留'), claudeBlock);
	check('两份文件块都还在', agentsBlock.length > 0 && claudeBlock.length > 0, `${agentsBlock.length}/${claudeBlock.length}`);
}

section('提示词：锚点只保留行为章节');
{
	const anchorText = [
		'# 模型',
		'',
		'## 用户画像',
		'',
		'偏好克制。',
		'',
		'## 未决问题',
		'',
		'1. 只服务记忆维护的内部问题。',
		'',
		'## 协作方式',
		'',
		'先核对事实。',
	].join('\n');
	const kept = behavioralAnchorText(anchorText);
	check('去掉未决问题', !kept.includes('内部维护') && kept.includes('偏好克制') && kept.includes('先核对事实'), kept);
	check('保留标题结构', kept.includes('## 用户画像') && !kept.includes('## 未决问题'), kept);
}

section('提示词：Agent 只读自己的入口');
{
	const ownApp = makeApp();
	const files = ownApp.vault.adapter.files;
	files.set('agent_self.md', '# Agent 入口\n\n这是 Agent 的规则。\n');
	files.set('AGENTS.md', '# AGENTS\n\n这是 opencode 的规则。\n');
	files.set('.claude/CLAUDE.md', '# CLAUDE\n\n这是 Claude 的规则。\n');
	const prompt = await buildSystemPrompt({ app: ownApp, toolNames: ['readFile'] });
	check('默认加载 agent_self.md', prompt.includes('这是 Agent 的规则。') && prompt.includes('path="agent_self.md"'), '');
	check(
		'不加载其他端入口',
		!prompt.includes('这是 opencode 的规则。') && !prompt.includes('这是 Claude 的规则。') && !prompt.includes('path="AGENTS.md"'),
		'',
	);
}
