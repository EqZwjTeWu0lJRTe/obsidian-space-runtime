// 预算 / 压缩规划 / 系统提示修复 / 会话历史回查的纯逻辑测试。
// 不拉起真实 Agent：只验证配置解析、前缀指纹与降级路径。

import { DEFAULT_BUDGET, clampKeepRecent, loadAgentConfig, resolveBudget } from '../../lib/agent/budget.js';
import { completeCompaction, messageFingerprint, planCompaction } from '../../lib/agent/compaction.js';
import { rebuildContextAfterCompact } from '../../lib/agent/context.js';
import { run as searchSessionHistory } from '../../lib/agent-tools/search-session-history.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

section('预算：有效工作集与保留量上限');

const defaults = resolveBudget(DEFAULT_BUDGET);
check(
	'默认有效工作集锁在 64000',
	defaults.effectiveBudget === 64000 && defaults.backgroundTrigger === 0.85,
	JSON.stringify(defaults),
);
check(
	'默认保留量 15000 低于 40% 上限',
	defaults.keepRecentTokens === 15000 && defaults.keepLimit === 25600,
	`${defaults.keepRecentTokens}/${defaults.keepLimit}`,
);
const oversizedKeep = resolveBudget({ ...DEFAULT_BUDGET, keepRecentTokens: 50000 });
check('超限保留量被压到 40%', oversizedKeep.keepRecentTokens === oversizedKeep.keepLimit, String(oversizedKeep.keepRecentTokens));
const smallBudget = resolveBudget({ contextWindowTokens: 10000, maxWorkingTokens: 10000, bufferRatio: 0, keepRecentTokens: 9000 });
check(
	'小预算下保留量同样受限',
	smallBudget.effectiveBudget === 10000 && smallBudget.keepRecentTokens === 4000,
	JSON.stringify(smallBudget),
);
check('clampKeepRecent 不低于 1000', clampKeepRecent(10, 5000) === 1000, String(clampKeepRecent(10, 5000)));

section('预算：配置读取与缓存失效');

const app = makeApp();
const missing = await loadAgentConfig(app);
check('缺失配置退回默认值', missing.source === 'default' && missing.budget.effectiveBudget === 64000, JSON.stringify(missing));
await app.vault.adapter.write(
	'home/system/data/agent-config.json',
	JSON.stringify({ budget: { contextWindowTokens: 200000, maxWorkingTokens: 64000, bufferRatio: 0.15, keepRecentTokens: 15000 } }),
);
const loaded = await loadAgentConfig(app);
check(
	'读取 home/system/data/agent-config.json',
	loaded.source === 'config' && loaded.path === 'home/system/data/agent-config.json' && loaded.budget.effectiveBudget === 64000,
	JSON.stringify({ source: loaded.source, path: loaded.path }),
);
await app.vault.adapter.write(
	'home/system/data/agent-config.json',
	JSON.stringify({ budget: { contextWindowTokens: 100000, maxWorkingTokens: 40000, bufferRatio: 0, keepRecentTokens: 15000 } }),
);
const reloaded = await loadAgentConfig(app);
check(
	'配置改动后 mtime 缓存失效',
	reloaded.budget.effectiveBudget === 40000 && reloaded.budget.keepRecentTokens === 15000,
	JSON.stringify(reloaded.budget),
);
await app.vault.adapter.write('home/system/data/agent-config.json', '{bad json');
const broken = await loadAgentConfig(app);
check('配置损坏退回默认值并带原因', broken.source === 'default' && Boolean(broken.error), broken.error);

section('压缩规划：切点与前缀指纹');

const estimateTokens = (value) =>
	Array.isArray(value)
		? value.reduce((sum, message) => sum + Math.ceil(String(message.content ?? '').length / 4), 0)
		: Math.ceil(String(value ?? '').length / 4);
const runtime = {
	utils: { estimateTokens },
	quick: async () => '## 目标\n测试摘要\n\n## 进展\n- [x] 完成',
};
const history = [
	{ role: 'system', content: '系统提示' },
	{ role: 'user', content: '第一问'.repeat(800) },
	{ role: 'assistant', content: '第一答'.repeat(800) },
	{ role: 'user', content: '第二问'.repeat(800) },
	{ role: 'assistant', content: '第二答'.repeat(800) },
	{ role: 'user', content: '最近问题' },
	{ role: 'assistant', content: '最近回答' },
];
const plan = planCompaction({ runtime, messages: history, keepRecentTokens: 1000 });
check('规划找到切点并保留最近消息', plan.ok && plan.cut > 0 && plan.tail.length > 0, JSON.stringify({ cut: plan.cut, tail: plan.tail.length }));
check('前缀指纹稳定', Boolean(plan.fingerprint) && plan.fingerprint === messageFingerprint(plan.older), plan.fingerprint);
const changed = history.map((message, index) =>
	index === 1 ? { ...message, content: '用户改写了第一问' } : { ...message },
);
check('前缀被改写后指纹变化', plan.fingerprint !== messageFingerprint(changed.slice(1, plan.cut + 1)), '');
const appended = [...history, { role: 'user', content: '新追加' }];
const appendedPlan = planCompaction({ runtime, messages: appended, keepRecentTokens: 1000 });
check('尾部追加不使已规划前缀失效', appendedPlan.fingerprint === plan.fingerprint, `${plan.fingerprint} → ${appendedPlan.fingerprint}`);
const completed = await completeCompaction({ runtime, plan });
check(
	'摘要消息进入压缩后上下文',
	completed.compacted &&
		completed.summaryMessage.content.startsWith('[上下文摘要') &&
		completed.messages.filter((message) => message.role === 'system').length === 1,
	JSON.stringify({ compacted: completed.compacted, length: completed.messages.length }),
);
const shortPlan = planCompaction({ runtime, messages: history.slice(0, 3), keepRecentTokens: 1000 });
check('短对话不压缩', shortPlan.ok === false && shortPlan.reason === 'short', JSON.stringify(shortPlan.reason));

section('系统提示：压缩后选择性恢复');

const promptApp = makeApp();
await promptApp.vault.adapter.write(
	'.claude/skills/demo/SKILL.md',
	'---\nname: demo\ndescription: 演示技能\n---\n\n# 演示\n',
);
const system = '角色\n\n<memory_anchor>\n锚点\n</memory_anchor>\n\n<environment>\n环境\n</environment>';
const events = [];
const repaired = await rebuildContextAfterCompact({
	app: promptApp,
	messages: [{ role: 'system', content: system }, { role: 'user', content: '继续' }],
	emit: (event) => events.push(event),
});
const repairedSystem = repaired[0].content;
check(
	'缺失技能段时插回 <skills>',
	repairedSystem.includes('<memory_anchor>') &&
		repairedSystem.includes('<skills>') &&
		repairedSystem.includes('demo') &&
		repairedSystem.indexOf('<skills>') < repairedSystem.indexOf('<environment>'),
	repairedSystem.slice(0, 120),
);
check('只替换 system，对话不变', repaired.length === 2 && repaired[1].content === '继续', String(repaired.length));
check('恢复技能会发 context-repair', events.some((event) => event.type === 'context-repair' && event.restored === 'skills'), JSON.stringify(events));
const intact = [{ role: 'system', content: `${system}\n\n<skills>已有</skills>` }];
const untouched = await rebuildContextAfterCompact({ app: promptApp, messages: intact });
check('system 完好时原样返回', untouched === intact, '');
const nonStandard = [{ role: 'system', content: '自定义提示词' }];
check(
	'非标准 system 不重写',
	(await rebuildContextAfterCompact({ app: promptApp, messages: nonStandard })) === nonStandard,
	'',
);

section('会话历史回查：限流、摘录与路径');

const historyApp = makeApp();
const root = 'home/system/data/agent-sessions';
const currentId = 's-current-1';
const line = (role, content) => JSON.stringify({ type: 'message', message: { role, content } });
await historyApp.vault.adapter.write(
	`${root}/s-old.jsonl`,
	[
		line('user', `旧会话关键词 ${'长'.repeat(260)}`),
		'{"type":"other"}',
		line('assistant', '无关回答'),
	].join('\n'),
);
await historyApp.vault.adapter.write(
	`${root}/${currentId}.jsonl`,
	[line('user', '当前会话关键词'), line('assistant', '当前会话回答')].join('\n'),
);
historyApp.plugins.plugins['space-runtime'].agent = { sessionId: currentId };
const found = await searchSessionHistory(historyApp, { keyword: '关键词', limit: 5 });
const blocks = String(found).match(/\d+\. \[[^\]]+\] [^\n]*\n\s+[^\n]+/g) ?? [];
check('回查只命中 message 事件', blocks.length === 2, String(blocks.length));
// 当前会话的最近消息模型已经知道，先查历史才不会被自指命中占满额度。
check('历史会话排在当前会话前', Boolean(blocks[0]?.includes('s-old.jsonl')), blocks[0] ?? '');
check(
	'当前会话命中带标注',
	Boolean(blocks.find((block) => block.includes(`${currentId}.jsonl`))?.includes('当前会话')),
	blocks.map((block) => block.split('\n')[0]).join(' | '),
);
const oldBlock = blocks.find((block) => block.includes('s-old.jsonl'));
const snippetText = oldBlock?.split('\n')[0]?.replace(/^\d+\. \[[^\]]+\] /, '') ?? '';
check('摘录限制在 200 字左右', snippetText.length <= 205, String(snippetText.length));
const limited = await searchSessionHistory(historyApp, { keyword: '关键词', limit: 1 });
check(
	'limit 限制返回条数',
	String(limited).split('\n').filter((text) => /^\d+\. \[/.test(text)).length === 1,
	'',
);
const none = await searchSessionHistory(historyApp, { keyword: '不存在的词' });
check('无命中时给出可操作提示', String(none).includes('没有找到'), String(none).slice(0, 40));
