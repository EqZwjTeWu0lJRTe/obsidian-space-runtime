// 安全自举与架构演化：工具校验 / 安装 / 回滚、问题分类与连续计数、修复记录回传认知审查。
// 全部使用内存假 Vault，不写真实笔记，也不触发真实模型。

import {
	compileToolCode,
	generatedToolPath,
	installGeneratedTool,
	isGeneratedToolName,
	listGeneratedTools,
	noteGeneratedToolOutcome,
	normalizeToolSchema,
	removeGeneratedTool,
	validateToolName,
} from '../../lib/agent/generated-tools.js';
import createAgentTool from '../../lib/agent-tools/create-agent-tool.js';
import {
	getAgentRuntime,
	setActiveRun,
	setAgentRuntime,
} from '../../lib/agent/events.js';
// 本文件把一个假 runtime 装上全局位置：结束时必须还原，否则后面的测试文件
// （比如 progressive 的隐藏工具清单会按 getToolNames() 过滤）会读到这里的假工具表。
const previousRuntime = getAgentRuntime();
import { installAgentHooks } from '../../lib/agent/hooks.js';
import {
	buildArchitectureContext,
	buildArchitecturePrompt,
	extractArchitectureIssues,
	markArchitectureRepaired,
	observeArchitecture,
	readArchitectureState,
} from '../../lib/agent/evolve/architecture.js';
import { getEvolutionSnapshot, handleTaskEnd } from '../../lib/agent/evolve/engine.js';
import { runActor } from '../../lib/agent/evolve/review.js';
import { saveConfig } from '../../lib/memory/config.js';
import { makeApp } from './_fake.mjs';
import { check, section } from './_harness.mjs';

const registered = new Map();
setAgentRuntime({
	run() {},
	registerTool(def) {
		registered.set(def.name, def);
		return () => registered.delete(def.name);
	},
	getToolNames() {
		return [...registered.keys()];
	},
});

const errOf = async (fn) => {
	try {
		await fn();
		return '';
	} catch (err) {
		return String(err?.message ?? err);
	}
};

const schema = () => normalizeToolSchema({ type: 'object', properties: { query: { type: 'string' } } });

section('自举工具：名称与 schema');
check('接受合法名称', validateToolName('word_count') === 'word_count');
check('拒绝大写与短名', /小写字母/.test(await errOf(async () => validateToolName('Bad'))));
check('拒绝内部工具名', /内部工具名/.test(await errOf(async () => validateToolName('task_end'))));
registered.set('taken_tool', { name: 'taken_tool', run: () => null });
check('拒绝与运行时现有工具重名', /已存在/.test(await errOf(async () => validateToolName('taken_tool'))));
const normalized = schema();
check('自动补 reason 并设为必填', Boolean(normalized.properties.reason) && normalized.required.includes('reason'));
check('拒绝非 object schema', /type 必须是 object/.test(await errOf(async () => normalizeToolSchema({ type: 'array' }))));

section('自举工具：代码自测');
check('合法代码通过编译', compileToolCode('return { ok: true }') === 'return { ok: true }');
check('拦截 require', /禁止/.test(await errOf(async () => compileToolCode('const fs = require("fs")'))));
check('拦截 eval', /禁止/.test(await errOf(async () => compileToolCode('eval("1")'))));
check('拦截 app.plugins', /禁止/.test(await errOf(async () => compileToolCode('api.app.plugins.x'))));
check('拦截 window', /禁止/.test(await errOf(async () => compileToolCode('window.location'))));
check('语法错误写盘前拦截', /语法检查未通过/.test(await errOf(async () => compileToolCode('return {'))));
const syntaxDetail = await errOf(() => compileToolCode('const a = 1;\nconst = ;\nreturn a;'));
check('语法错误带行号与上下文摘录', /第 \d+ 行/.test(syntaxDetail) && /> \d+\|/.test(syntaxDetail), syntaxDetail);

section('自举工具：安装、备份与回滚');
const app = makeApp();
const installed = await installGeneratedTool(app, {
	name: 'sample_tool',
	description: '示例工具',
	parameters: schema(),
	code: 'return { ok: true }',
});
check('写入文件并注册运行时', installed.file === generatedToolPath(app, 'sample_tool') && installed.registered === true);
check('文件是标准可发现模块', (await app.vault.adapter.read(installed.file)).includes('export default'));
check(
	'清单记录 active',
	(await listGeneratedTools(app)).some((item) => item.name === 'sample_tool' && item.status === 'active'),
);
check('识别生成工具', (await isGeneratedToolName(app, 'sample_tool')) === true);
check('内置工具不算生成工具', (await isGeneratedToolName(app, 'readFile')) === false);
check(
	'覆盖前必须显式 overwrite',
	/overwrite/.test(
		await errOf(() =>
			installGeneratedTool(app, {
				name: 'sample_tool',
				description: '示例工具',
				parameters: schema(),
				code: 'return { ok: false }',
			}),
		),
	),
);
const overwritten = await installGeneratedTool(app, {
	name: 'sample_tool',
	description: '示例工具 v2',
	parameters: schema(),
	code: 'return { ok: 2 }',
	overwrite: true,
});
check('覆盖时留下备份', Boolean(overwritten.backup) && (await app.vault.adapter.exists(overwritten.backup)));

section('自举工具：异步上下文 / repair_id 修正 / 删除');
check('顶层 await 通过语法自检', compileToolCode('const text = await api.readText("a.md"); return text').includes('await'));
check('allowExisting 允许已有生成工具名', validateToolName('taken_tool', { allowExisting: true }) === 'taken_tool');

const asyncApp = makeApp();
asyncApp.vault.adapter.files.set('inbox/a.md', 'hello');
await installGeneratedTool(asyncApp, {
	name: 'async_reader',
	description: '异步读取',
	parameters: schema(),
	code: 'const text = await api.readText(args.path); return { text: String(text) };',
});
const asyncDef = registered.get('async_reader');
const asyncOk = await asyncDef.run(asyncApp, { reason: 't', path: 'inbox/a.md' });
check('生成工具可 await api.readText', asyncOk?.text === 'hello', JSON.stringify(asyncOk));
const asyncMissing = await asyncDef.run(asyncApp, { reason: 't', path: 'inbox/missing.md' });
check(
	'读不存在文件返回简洁错误',
	/文件不存在：inbox\/missing\.md/.test(String(asyncMissing?.error ?? '')) && !String(asyncMissing?.error ?? '').includes('/home/'),
	JSON.stringify(asyncMissing),
);

await installGeneratedTool(asyncApp, {
	name: 'sync_reader',
	description: '忘记 await',
	parameters: schema(),
	code: 'return { text: String(api.readText(args.path)) };',
});
const syncOut = await registered.get('sync_reader').run(asyncApp, { reason: 't', path: 'inbox/a.md' });
check('忘记 await 时提示异步写法', /await api\.readText/.test(String(syncOut?.error ?? '')), JSON.stringify(syncOut));

await installGeneratedTool(asyncApp, {
	name: 'fixable_tool',
	description: '第一版',
	parameters: schema(),
	code: 'return 1',
	repairId: 'tool.defect|readFile',
});
const repairedTool = await createAgentTool.run(
	asyncApp,
	{
		reason: '修正同名生成工具',
		tool_name: 'fixable_tool',
		description: '第二版',
		parameters_schema: schema(),
		js_code: 'return 2',
		repair_id: 'tool.defect|readFile',
	},
	{},
);
const fixedOut = await registered.get('fixable_tool').run(asyncApp, { reason: 't' });
check('repair_id 可覆盖同名生成工具', repairedTool.ok === true && fixedOut === 2, JSON.stringify({ repaired: repairedTool, fixedOut }));

registered.set('readFile', { name: 'readFile', run: () => null });
const builtinOverwrite = await errOf(() =>
	createAgentTool.run(
		asyncApp,
		{ reason: 'x', tool_name: 'readFile', description: 'x', parameters_schema: schema(), js_code: 'return 1', overwrite: true },
		{},
	),
);
check('内置工具仍拒绝覆盖', /内置或手写工具不能覆盖/.test(builtinOverwrite), builtinOverwrite);

const removed = await createAgentTool.run(asyncApp, { reason: '清理', tool_name: 'fixable_tool', remove: true }, {});
check(
	'remove=true 删除生成工具',
	removed.removed === true &&
		!(await asyncApp.vault.adapter.exists(generatedToolPath(asyncApp, 'fixable_tool'))) &&
		!(await listGeneratedTools(asyncApp)).some((item) => item.name === 'fixable_tool'),
	JSON.stringify(removed),
);
check('拒绝删除非生成工具', /不是生成工具/.test(await errOf(() => removeGeneratedTool(asyncApp, { name: 'readFile' }))));

// 工具文件写在 home/lib/ 下，插件监听默认会 invalidateAll + requestRender，
// 重挂 widget 会把正在跑的 Agent 一并中止；安装与回滚都必须登记为「插件自己写的」。
const watchApp = makeApp();
const watchPlugin = watchApp.plugins.plugins['space-runtime'];
watchPlugin.recentWrites = new Map();
let invalidated = 0;
watchPlugin.loader.invalidateAll = () => {
	invalidated += 1;
};
const watched = await installGeneratedTool(watchApp, {
	name: 'watch_tool',
	description: '监听测试',
	parameters: schema(),
	code: 'return 1',
});
check(
	'安装工具登记 recentWrites，避免重挂中止运行',
	watchPlugin.recentWrites.has(watched.file) && invalidated > 0,
);
for (let i = 0; i < 3; i += 1) {
	await noteGeneratedToolOutcome(watchApp, 'watch_tool', { failed: true, error: 'boom' });
}
check(
	'自动回滚的删除同样登记，避免重挂中止运行',
	watchPlugin.recentWrites.has(watched.file) &&
		(await watchApp.vault.adapter.exists(watched.file)) === false,
);

await app.vault.adapter.write(generatedToolPath(app, 'manual_tool'), '// 手写工具\n');
check(
	'拒绝覆盖非生成工具',
	/拒绝覆盖/.test(
		await errOf(() =>
			installGeneratedTool(app, {
				name: 'manual_tool',
				description: '手写',
				parameters: schema(),
				code: 'return 1',
			}),
		),
	),
);

section('自举工具：健康计数与隔离');
for (let i = 0; i < 3; i += 1) {
	await noteGeneratedToolOutcome(app, 'sample_tool', { failed: true, error: 'boom' });
}
const rolled = (await listGeneratedTools(app)).find((item) => item.name === 'sample_tool');
check('连续 3 次失败标记回滚', rolled?.status === 'rolled-back');
check('恢复安装前的备份', rolled?.restoredFrom === overwritten.backup);
check('回滚后运行时注销', registered.has('sample_tool') === false);

await installGeneratedTool(app, {
	name: 'stable_tool',
	description: '稳定工具',
	parameters: schema(),
	code: 'return 1',
});
await noteGeneratedToolOutcome(app, 'stable_tool', { failed: true, error: 'first' });
await noteGeneratedToolOutcome(app, 'stable_tool', { failed: false });
const recovered = await noteGeneratedToolOutcome(app, 'stable_tool', { failed: true, error: 'again' });
check('成功一次会清零连续失败', recovered?.crashes === 1, String(recovered?.crashes));

await installGeneratedTool(app, {
	name: 'fresh_tool',
	description: '无备份工具',
	parameters: schema(),
	code: 'return 2',
});
for (let i = 0; i < 3; i += 1) {
	await noteGeneratedToolOutcome(app, 'fresh_tool', { failed: true, error: 'crash' });
}
check('没有备份时直接删除文件', (await app.vault.adapter.exists(generatedToolPath(app, 'fresh_tool'))) === false);

section('架构演化：问题分类');
const issues = extractArchitectureIssues(
	{
		taskId: 'task-a1',
		evolutionFeedback: [
			{ type: 'suggested_tool', name: 'pdf_reader', purpose: '读取 PDF' },
			{ type: 'tool_issue', tool: 'editFile', detail: '锚点不稳' },
			{ type: 'environment', tool: 'run_vault_shell', detail: '移动端不可用' },
		],
	},
	[
		{ raw: '工具超时', tag: 'tool.timeout' },
		{ raw: '其他', tag: 'logic.incomplete' },
	],
);
const issueKeys = issues.map((item) => item.key);
check('缺少工具', issueKeys.includes('tool.missing|pdf_reader'), issueKeys.join('、'));
check('工具缺陷', issueKeys.includes('tool.defect|editFile'));
check('环境反馈', issueKeys.some((key) => key.startsWith('env.issue|')));
check('运行层标签进入对应分类', issueKeys.includes('env.timeout|tool.timeout'));
check('认知层标签不进入架构演化', !issueKeys.some((key) => key.includes('logic.incomplete')));

section('架构演化：连续计数与修复待办');
const app2 = makeApp();
const timeout = [{ raw: '工具超时', tag: 'tool.timeout' }];
const recordOf = (taskId, extra = {}) => ({
	taskId,
	magnitude: 'minor',
	errors: [],
	evolutionFeedback: [],
	trace: [],
	...extra,
});
await observeArchitecture(app2, { record: recordOf('t1'), excluded: timeout });
await observeArchitecture(app2, { record: recordOf('t2'), excluded: timeout });
let state = await readArchitectureState(app2);
let current = state.issues['env.timeout|tool.timeout'];
check('两次仍是观察状态', current?.streak === 2 && current?.status === 'observing', String(current?.streak));
const triggered = await observeArchitecture(app2, { record: recordOf('t3'), excluded: timeout });
check('第三次触发修复', triggered.triggered?.length === 1 && triggered.triggered[0].key === 'env.timeout|tool.timeout');
state = await readArchitectureState(app2);
check('状态改为 triggered', state.issues['env.timeout|tool.timeout']?.status === 'triggered');
const prompt = await buildArchitecturePrompt(app2);
check('待办提示含 repair_id', prompt.includes('repair_id="env.timeout|tool.timeout"'));
check('待办提示引导 create_agent_tool', prompt.includes('create_agent_tool'));

const editTag = [{ raw: '编辑锚点不匹配', tag: 'edit.anchor_mismatch' }];
await observeArchitecture(app2, { record: recordOf('t4'), excluded: editTag });
await observeArchitecture(app2, { record: recordOf('t5'), excluded: [] });
await observeArchitecture(app2, { record: recordOf('t6'), excluded: editTag });
state = await readArchitectureState(app2);
check('中断一次即重新计数', state.issues['env.edit|edit.anchor_mismatch']?.streak === 1, String(state.issues['env.edit|edit.anchor_mismatch']?.streak));

const repaired = await markArchitectureRepaired(app2, {
	repairId: 'env.timeout|tool.timeout',
	toolName: 'slow_tool',
	note: '改为分步执行',
});
check('修复后退出待办', repaired === true && (await buildArchitecturePrompt(app2)) === '');
const background = await buildArchitectureContext(app2, 6);
check('修复记录可作为认知背景', background.includes('slow_tool') && background.includes('已安装工具'), background);

section('架构演化：收尾接线');
const app3 = makeApp();
await saveConfig(app3, { cognition: { enabled: false, dryRun: true } });
for (const taskId of ['c1', 'c2', 'c3']) {
	await handleTaskEnd(
		{ app: app3 },
		{ taskId, magnitude: 'minor', errors: ['工具超时'], evolutionFeedback: [], trace: [] },
	);
}
const offState = await readArchitectureState(app3);
check('认知关闭时架构仍累计并触发', offState.issues['env.timeout|tool.timeout']?.status === 'triggered');
const snapshot = await getEvolutionSnapshot({ app: app3 });
check('快照带架构状态与修复记录', Boolean(snapshot.architecture?.issues) && Array.isArray(snapshot.repairs));

section('架构修复记录进入认知审查背景');
const seen = [];
await runActor(
	{ app: app2 },
	{ cognition: {} },
	{
		magnitude: 'medium',
		tags: [],
		taskText: '任务摘要',
		graphText: '图谱',
		version: '1.0.0',
		architectureText: '- 最近 [超时] tool.timeout → slow_tool：已安装工具',
	},
	{
		chatImpl: async (api, config, options) => {
			seen.push(String(options.text ?? ''));
			return { parsed: { nodes: [], summary: '', action: 'add_basic' }, transport: 'stub' };
		},
	},
);
check('审查提示带修复记录', seen[0]?.includes('工具 / 环境修复记录') && seen[0].includes('slow_tool'));

section('钩子：生成工具连续失败自动隔离');
const app4 = makeApp();
await installGeneratedTool(app4, {
	name: 'fragile_tool',
	description: '容易失败',
	parameters: schema(),
	code: 'throw new Error("boom")',
});
const hooks = new Map();
const fakeRuntime = {
	registerTool() {
		return () => undefined;
	},
	registerHook(name, callback) {
		hooks.set(name, callback);
		return () => hooks.delete(name);
	},
	utils: {
		estimateTokens: () => 0,
		toFilePointer: async () => ({ path: 'home/system/data/agent-cache/x.md', chars: 1, preview: '' }),
	},
};
installAgentHooks(fakeRuntime);
const run = {
	app: app4,
	stepResults: new Map(),
	toolSteps: new Map(),
	toolNames: new Map(),
	toolSigs: new Map(),
	toolResults: [],
	elided: new Set(),
	pendingNotes: [],
	emit() {},
};
const release = setActiveRun(run);
const onToolResult = hooks.get('onToolResult');
for (let i = 0; i < 3; i += 1) {
	await onToolResult({ name: 'fragile_tool', id: `f${i}`, args: {} }, { error: 'boom' }, { step: 0 });
}
release();
check('钩子累计三次后隔离', (await app4.vault.adapter.exists(generatedToolPath(app4, 'fragile_tool'))) === false);
check(
	'回滚后提示模型换工具',
	run.pendingNotes.some((note) => note.includes('fragile_tool') && note.includes('自动回滚')),
	run.pendingNotes.join(' | '),
);

// 收尾：把全局 runtime 还原成进入本文件前的样子，避免污染同进程后续测试文件。
setAgentRuntime(previousRuntime ?? null);
