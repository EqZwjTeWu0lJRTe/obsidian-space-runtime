// Agent 记忆投喂：配置解析、影子日志、增量注入、钩子接线。
// 全部使用内存假 Vault，不碰真实记忆文件。

import {
	collectMemoryState,
	lastUserText,
	planMemoryPack,
} from '../../lib/memory-contract/pipeline.js';
import { resolveMemoryPack } from '../../lib/memory-contract/policy.js';
import { loadAgentConfig } from '../../lib/agent/budget.js';
import { installAgentHooks } from '../../lib/agent/hooks.js';
import { setActiveRun } from '../../lib/agent/events.js';
import { applyMemoryPack } from '../../lib/agent/memory-pack.js';
import { buildSystemPrompt } from '../../lib/agent/prompt.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

const INDEX_FILE = 'home/agent-memory/context-index.json';
const MODULE_FILE = 'home/agent-memory/rules/文件管理.md';
const CONFIG_FILE = 'home/system/data/agent-config.json';
const LOG_FILE = 'home/system/memory/memory-route.jsonl';

const index = {
	version: 1,
	store: 'agent',
	root: 'home/agent-memory',
	sourceHash: 'fnv1a:test',
	modules: [
		{
			id: 'rules/文件管理',
			path: MODULE_FILE,
			title: '文件管理',
			summary: '新建、移动、删除文件',
			headings: ['路径与新建', '移动与删除'],
			match: {
				keywords: ['新建', '移动', '删除', '归档', '日记'],
				paths: ['日记/'],
				declaredPaths: ['日记/'],
				tools: ['move', 'delete'],
				negative: ['纯问答'],
			},
			priority: 10,
			always: false,
			chars: 120,
			tokens: 60,
			hash: 'fnv1a:file',
			updated: '2026-11-01',
		},
		{
			id: 'core',
			path: 'home/agent-memory/core.md',
			title: 'Agent 常驻规则',
			summary: '常驻',
			headings: [],
			match: { keywords: [], paths: [], declaredPaths: [], tools: [], negative: [] },
			priority: 100,
			always: true,
			chars: 40,
			tokens: 20,
			hash: 'fnv1a:core',
			updated: '2026-11-01',
		},
		{
			id: 'rules/写作',
			path: 'home/agent-memory/rules/写作.md',
			title: '写作',
			summary: '文风',
			headings: [],
			match: { keywords: ['润色'], paths: [], declaredPaths: [], tools: [], negative: ['日记'] },
			priority: 3,
			always: false,
			chars: 80,
			tokens: 40,
			hash: 'fnv1a:write',
			updated: '2026-11-01',
		},
	],
};

const moduleText = '# 文件管理\n\n## 路径与新建\n\n新建笔记要带 YAML。\n\n## 移动与删除\n\n移动后修复 wikilink。\n';

async function seed(app, memoryPack = { mode: 'shadow', budgetTokens: 600 }) {
	await app.vault.adapter.write(INDEX_FILE, JSON.stringify(index));
	await app.vault.adapter.write(MODULE_FILE, moduleText);
	await app.vault.adapter.write('home/agent-memory/rules/写作.md', '# 写作\n\n润色时保持克制。\n');
	await app.vault.adapter.write('home/agent-memory/core.md', '---\ndate: 2026-11-01\n---\n\n# 常驻\n\n常驻规则正文。\n');
	await app.vault.adapter.write(CONFIG_FILE, JSON.stringify({ memoryPack }));
	return app;
}

function readLog(app) {
	return String(app.vault.adapter.files.get(LOG_FILE) ?? '')
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

section('记忆包：配置解析');

const defaults = resolveMemoryPack();
check('默认影子模式与 1200 预算', defaults.mode === 'shadow' && defaults.budgetTokens === 1200, JSON.stringify(defaults));
const clamped = resolveMemoryPack({ mode: 'INJECT', budgetTokens: 10 });
check('模式归一化、预算夹到 200', clamped.mode === 'inject' && clamped.budgetTokens === 200, JSON.stringify(clamped));
check('未知模式退回影子', resolveMemoryPack({ mode: 'loud' }).mode === 'shadow', '');

const configApp = await seed(makeApp(), { mode: 'inject', budgetTokens: 900 });
const loaded = await loadAgentConfig(configApp);
check(
	'agent-config 读取 memoryPack',
	loaded.memoryPack.mode === 'inject' && loaded.memoryPack.budgetTokens === 900,
	JSON.stringify(loaded.memoryPack),
);

section('记忆包：纯管道路由与渲染');

const plan = await planMemoryPack({
	store: 'agent',
	mode: 'shadow',
	query: '把日记笔记归档',
	index,
	readText: async (path) => (path === MODULE_FILE ? moduleText : ''),
	budgetTokens: 600,
});
check('命中文件管理并渲染', plan.decision === 'inject' && plan.selected.includes('rules/文件管理'), JSON.stringify(plan.selected));
check('负向条件否决写作模块', plan.route.skipped.some((item) => item.id === 'rules/写作' && item.reason.startsWith('negative')), JSON.stringify(plan.route.skipped));
check('渲染带 store 与状态行', plan.pack.text.startsWith('<memory_pack store="agent"') && plan.state.includes('rules/文件管理@fnv1a:file'), plan.state);

const stateText = `旧消息\n<!-- memory-state: agent | rules/文件管理@fnv1a:file -->`;
const already = collectMemoryState([{ role: 'user', content: stateText }], 'agent');
check('状态行可汇总为增量表', already.get('rules/文件管理') === 'fnv1a:file', JSON.stringify([...already]));
const skipPlan = await planMemoryPack({
	store: 'agent',
	mode: 'shadow',
	query: '把日记笔记归档',
	index,
	readText: async () => moduleText,
	budgetTokens: 600,
	alreadyInjected: already,
});
check('同哈希不重复注入', skipPlan.decision === 'already' && skipPlan.pack.text === '', JSON.stringify({ d: skipPlan.decision, t: skipPlan.pack.tokens }));
check('最后一条用户消息提取', lastUserText([{ role: 'user', content: '旧' }, { role: 'tool', content: '工具' }, { role: 'user', content: '新问题' }]) === '新问题', '');

section('记忆包：影子模式只写日志');

const shadowApp = await seed(makeApp(), { mode: 'shadow', budgetTokens: 600 });
const shadowRun = { toolsUsed: new Set(['move']), lifecycle: { reflecting: false }, subagent: false };
const shadowMessages = [{ role: 'system', content: '系统' }, { role: 'user', content: '把日记笔记归档' }];
const shadow = await applyMemoryPack({ app: shadowApp, run: shadowRun, messages: shadowMessages, step: 0 });
check('影子模式不注入', shadow.injected === false && shadowMessages[1].content === '把日记笔记归档', '');
const shadowLog = readLog(shadowApp);
check(
	'影子日志记录决策与候选',
	shadowLog.length === 1 && shadowLog[0].mode === 'shadow' && shadowLog[0].selected.includes('rules/文件管理') && shadowLog[0].tokens > 0,
	JSON.stringify(shadowLog[0] ?? {}),
);

section('记忆包：注入模式追加尾部并增量');

const injectApp = await seed(makeApp(), { mode: 'inject', budgetTokens: 600 });
const injectRun = { toolsUsed: new Set(), lifecycle: { reflecting: false }, subagent: false };
const messages = [{ role: 'system', content: '系统' }, { role: 'user', content: '把日记笔记归档' }];
const first = await applyMemoryPack({ app: injectApp, run: injectRun, messages, step: 0 });
const firstText = first.messages?.[1]?.content ?? '';
check('注入追加 <memory_pack> 与状态行', first.injected === true && firstText.includes('<memory_pack store="agent"') && firstText.includes('<!-- memory-state: agent |'), firstText.slice(-120));
check('原用户文本保留在前', firstText.startsWith('把日记笔记归档'), firstText.slice(0, 40));
const second = await applyMemoryPack({ app: injectApp, run: injectRun, messages: first.messages, step: 0 });
check('同一对话不重复追加', second.injected === false && second.plan.decision === 'already', JSON.stringify({ d: second.plan?.decision }));

const toolTurn = await applyMemoryPack({
	app: injectApp,
	run: injectRun,
	messages: [...first.messages, { role: 'assistant', content: '' }, { role: 'tool', content: '结果' }],
	step: 1,
});
check('工具循环中间步骤不重复注入', toolTurn.injected === false && toolTurn.reason === 'not-user-turn', toolTurn.reason ?? '');
check('注入模式日志累计两轮', readLog(injectApp).filter((item) => item.mode === 'inject').length >= 2, String(readLog(injectApp).length));

const offApp = await seed(makeApp(), { mode: 'off', budgetTokens: 600 });
const off = await applyMemoryPack({ app: offApp, run: injectRun, messages: [{ role: 'user', content: '把日记归档' }], step: 0 });
check('off 模式不读索引也不写日志', off.mode === 'off' && !offApp.vault.adapter.files.has(LOG_FILE), off.reason ?? '');

section('记忆包：常驻模块只在 inject 阶段进系统提示');

const shadowPromptApp = await seed(makeApp(), { mode: 'shadow', budgetTokens: 600 });
const injectPromptApp = await seed(makeApp(), { mode: 'inject', budgetTokens: 600 });
const shadowSystem = await buildSystemPrompt({ app: shadowPromptApp });
const injectSystem = await buildSystemPrompt({ app: injectPromptApp });
check('shadow 不加载常驻记忆', !shadowSystem.includes('<agent_memory>'), shadowSystem.includes('常驻规则正文') ? 'unexpected' : '');
check(
	'inject 加载 always 模块并剥离 frontmatter',
	injectSystem.includes('<agent_memory>') &&
		injectSystem.includes('常驻规则正文') &&
		!injectSystem.includes('date: 2026-11-01'),
	'',
);

section('记忆包：onRequest 接线');

const hookApp = await seed(makeApp(), { mode: 'inject', budgetTokens: 600 });
const hooks = new Map();
const hookRuntime = {
	registerHook(name, callback) {
		hooks.set(name, callback);
		return () => hooks.delete(name);
	},
	utils: {
		estimateTokens: () => 10,
		toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
	},
};
installAgentHooks(hookRuntime);
const hookRun = {
	app: hookApp,
	toolsUsed: new Set(),
	lifecycle: { reflecting: false },
	subagent: false,
	stepResults: new Map(),
	liveMessages: null,
	emit() {},
};
const release = setActiveRun(hookRun);
const request = {
	messages: [{ role: 'system', content: '系统' }, { role: 'user', content: '把日记笔记归档' }],
	tools: [],
};
const result = await hooks.get('onRequest')(request, { step: 0 });
release();
check(
	'onRequest 返回带记忆包的消息',
	Array.isArray(result?.messages) && result.messages[1].content.includes('<memory_pack store="agent"'),
	String(result?.messages?.[1]?.content ?? '').slice(-80),
);
check('原请求不被改写', request.messages[1].content === '把日记笔记归档', request.messages[1].content);
