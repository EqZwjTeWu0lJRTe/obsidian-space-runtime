import {
	TOOL_NAMES,
	TOOL_HINTS,
	TOOL_LABELS,
	INTERNAL_TOOLS,
	TOOL_GROUPS,
} from '../../lib/agent/tool-registry.js';
import { isRetryableError, createRunGuard, sleepWithSignal } from '../../lib/agent/retry.js';
import { bindRunSignal, getActiveRun } from '../../lib/agent/events.js';
import { createVaultAgent } from '../../lib/agent/index.js';
import { reconcileOrphanTasks } from '../../lib/memory/tasks.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

section('工具注册表');
check('名称唯一且都登记了介绍和标签', new Set(TOOL_NAMES).size === TOOL_NAMES.length && TOOL_NAMES.every((name) => typeof TOOL_HINTS[name] === 'string' && TOOL_HINTS[name] && typeof TOOL_LABELS[name] === 'string' && TOOL_LABELS[name]), `${TOOL_NAMES.length}`);
check('内部工具在注册表内', INTERNAL_TOOLS.has('task_start') && INTERNAL_TOOLS.has('task_end') && [...INTERNAL_TOOLS].every((name) => TOOL_NAMES.includes(name)), [...INTERNAL_TOOLS].join(','));
check('vault 组只引用已注册工具', TOOL_GROUPS.vault.tools.every((name) => TOOL_NAMES.includes(name)) && ['readFile', 'writeFile', 'editFile', 'listFiles', 'searchFiles'].every((name) => TOOL_GROUPS.vault.tools.includes(name)), TOOL_GROUPS.vault.tools.join(','));
check('task 组对应生命周期工具', TOOL_GROUPS.task.tools.length === 5 && TOOL_GROUPS.task.tools.every((name) => INTERNAL_TOOLS.has(name)), TOOL_GROUPS.task.tools.join(','));

section('重试判定');
check('429 可重试', isRetryableError({ status: 429 }), '');
check('503 文本可重试', isRetryableError(new Error('503 Service Unavailable')), '');
check('fetch failed 可重试', isRetryableError(new Error('fetch failed')), '');
check('401 不重试', !isRetryableError({ status: 401, message: 'unauthorized' }), '');
check('密钥错误不重试', !isRetryableError(new Error('invalid api key')), '');

section('超时 guard');
const idleGuard = createRunGuard({ idleTimeoutMs: 60, totalTimeoutMs: 600, lastActivity: () => Date.now() - 1000 });
await new Promise((resolve) => setTimeout(resolve, 220));
check('无进展判 idle', idleGuard.signal.aborted && idleGuard.reason() === 'idle', String(idleGuard.reason()));
idleGuard.dispose();

const activeGuard = createRunGuard({ idleTimeoutMs: 120, totalTimeoutMs: 600 });
await new Promise((resolve) => setTimeout(resolve, 240));
check('持续有进展不超时', !activeGuard.signal.aborted, String(activeGuard.reason()));
activeGuard.dispose();

let sleptError = '';
try {
	await sleepWithSignal(5000, AbortSignal.abort());
} catch (err) {
	sleptError = String(err.message);
}
check('退避等待可中止', sleptError === '已中止', sleptError);

section('并发 run 隔离');
const runA = { id: 'A' };
const runB = { id: 'B' };
const signalA = new AbortController().signal;
const signalB = new AbortController().signal;
const unbindA = bindRunSignal(runA, signalA);
bindRunSignal(runB, signalB);
check('signal A 找回 run A', getActiveRun({ signal: signalA }) === runA, '');
check('signal B 找回 run B', getActiveRun({ signal: signalB }) === runB, '');
unbindA();
check('解绑后不再命中', getActiveRun({ signal: signalA }) !== runA, '');

section('Agent 重试与 main-done');
const app = makeApp();
let attempts = 0;
const runtime = {
	run: async (input) => {
		attempts += 1;
		if (attempts <= 2) throw Object.assign(new Error('429 Too Many Requests'), { status: 429 });
		const messages = [...(input.messages ?? [])];
		if (input.text) messages.push({ role: 'user', content: input.text });
		messages.push({ role: 'assistant', content: '恢复后的回答' });
		return {
			content: '恢复后的回答',
			messages,
			toolCalls: [],
			usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
			stopped: 'done',
		};
	},
	tools: async () => ['readFile'],
	quick: async () => '',
	utils: {
		estimateTokens: (value) => (typeof value === 'string' ? Math.ceil(value.length / 4) : 10),
		toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
	},
};
const events = [];
const agent = createVaultAgent({ app, agent: runtime }, { maxSteps: 1, maxRetries: 2, retryDelays: [1, 1], autoCompactRatio: 0 });
agent.subscribe((event) => events.push(event));
const out = await agent.prompt('测试重试');
check('两次失败后恢复', attempts >= 3, `attempts=${attempts}`);
check('拿到恢复后的回答', out.content === '恢复后的回答', String(out.content));
check('重试事件恰为 2 条', events.filter((event) => event.type === 'retrying').length === 2, String(events.filter((event) => event.type === 'retrying').length));
check('发出 main-done', events.some((event) => event.type === 'main-done'), '');

section('单轮步数用完自动续跑');
const contApp = makeApp();
let rounds = 0;
const contRuntime = {
	run: async (input) => {
		rounds += 1;
		const messages = [...(input.messages ?? [])];
		if (input.text) messages.push({ role: 'user', content: input.text });
		if (rounds === 1) {
			return { content: '', messages, toolCalls: [], usage: null, stopped: 'max-steps' };
		}
		messages.push({ role: 'assistant', content: '续跑完成' });
		return { content: '续跑完成', messages, toolCalls: [], usage: null, stopped: 'done' };
	},
	tools: async () => ['readFile'],
	quick: async () => '',
	utils: {
		estimateTokens: (value) => (typeof value === 'string' ? Math.ceil(value.length / 4) : 10),
		toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
	},
};
const contAgent = createVaultAgent(
	{ app: contApp, agent: contRuntime },
	{ maxSteps: 1, maxContinuations: 2, maxRetries: 0, autoCompactRatio: 0 },
);
const contEvents = [];
contAgent.subscribe((event) => contEvents.push(event));
const contOut = await contAgent.prompt('长任务');
check('步数用完后自动续跑', rounds === 2 && contOut.content === '续跑完成', `rounds=${rounds} content=${contOut.content}`);
check(
	'续跑时广播 auto-continue',
	contEvents.filter((event) => event.type === 'auto-continue').length === 1,
	String(contEvents.filter((event) => event.type === 'auto-continue').length),
);

section('空回复补收尾');
const emptyApp = makeApp();
const emptyRuntime = {
	run: async (input) => {
		const messages = [...(input.messages ?? [])];
		if (input.text) messages.push({ role: 'user', content: input.text });
		messages.push({
			role: 'assistant',
			content: '',
			tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'readFile', arguments: '{}' } }],
		});
		messages.push({ role: 'tool', tool_call_id: 'call-1', content: '工具结果' });
		return { content: '', messages, toolCalls: [], usage: null, stopped: 'done' };
	},
	tools: async () => ['readFile'],
	quick: async () => '',
	utils: {
		estimateTokens: (value) => (typeof value === 'string' ? Math.ceil(value.length / 4) : 10),
		toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
	},
};
const emptyAgent = createVaultAgent(
	{ app: emptyApp, agent: emptyRuntime },
	{ maxSteps: 2, maxRetries: 0, autoCompactRatio: 0 },
);
const emptyOut = await emptyAgent.prompt('只跑工具');
const emptyLast = emptyOut.messages?.at(-1);
check(
	'没有文字回复时补一条收尾',
	typeof emptyOut.content === 'string' && emptyOut.content.includes('没有文字回复'),
	String(emptyOut.content).slice(0, 80),
);
check('收尾是 assistant 消息', emptyLast?.role === 'assistant' && String(emptyLast?.content).includes('工具调用'), emptyLast?.role ?? '');

section('孤儿任务对账');
const orphanApp = makeApp();
const orphanAdapter = orphanApp.vault.adapter;
const month = new Date();
const monthKey = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
const factsPath = `home/system/memory/facts/facts-${monthKey}-agent.jsonl`;
const old = new Date(Date.now() - 3600 * 1000).toISOString();
const nowIso = new Date().toISOString();
orphanAdapter.files.set(
	factsPath,
	[
		JSON.stringify({ type: 'task_start', taskId: 'orphan-1', sessionId: 's1', source: 'agent', goal: '孤儿', plan: 'p', at: old, date: monthKey }),
		JSON.stringify({ type: 'task_start', taskId: 'paired-1', sessionId: 's2', source: 'agent', goal: '成对', plan: 'p', at: old, date: monthKey }),
		JSON.stringify({ type: 'task_end', taskId: 'paired-1', sessionId: 's2', status: 'success', summary: '完成', at: old, date: monthKey }),
		JSON.stringify({ type: 'task_start', taskId: 'fresh-1', sessionId: 's3', source: 'agent', goal: '刚启动', plan: 'p', at: nowIso, date: monthKey }),
	].join('\n') + '\n',
);
globalThis[Symbol.for('space-runtime.memory.task-reconcile-at')] = 0;
const reconciled = await reconcileOrphanTasks({ app: orphanApp }, { minAgeMs: 60000, intervalMs: 1 });
const rows = orphanAdapter.files
	.get(factsPath)
	.trim()
	.split('\n')
	.map((line) => JSON.parse(line));
const appended = rows.filter((row) => row.type === 'task_end' && row.reconciled);
check('只补一条孤儿收尾', reconciled === 1, `count=${reconciled}`);
check('补的是孤儿任务', appended.length === 1 && appended[0].taskId === 'orphan-1', appended.map((row) => row.taskId).join(','));
check('成对任务不被重复收尾', rows.filter((row) => row.taskId === 'paired-1' && row.type === 'task_end').length === 1, '');
check('新手任务不被误伤', !rows.some((row) => row.taskId === 'fresh-1' && row.type === 'task_end'), '');
globalThis[Symbol.for('space-runtime.memory.task-reconcile-at')] = 0;
const secondPass = await reconcileOrphanTasks({ app: orphanApp }, { minAgeMs: 60000, intervalMs: 1 });
check('二次对账幂等', secondPass === 0, `count=${secondPass}`);

section('用户输入上限：超长粘贴落盘');
{
	const inputApp = makeApp();
	let savedPath = '';
	const inputRuntime = {
		run: async (input) => {
			const messages = [...(input.messages ?? [])];
			if (input.text) messages.push({ role: 'user', content: input.text });
			messages.push({ role: 'assistant', content: '收到' });
			return { content: '收到', messages, toolCalls: [], usage: null, stopped: 'done' };
		},
		tools: async () => ['readFile'],
		quick: async () => '',
		utils: {
			estimateTokens: (value) => (typeof value === 'string' ? Math.ceil(value.length / 4) : 10),
			toFilePointer: async (text, options = {}) => {
				savedPath = `home/system/data/agent-cache/${options.name ?? 'input'}.md`;
				inputApp.vault.adapter.files.set(savedPath, text);
				return { path: savedPath, chars: text.length, preview: '' };
			},
		},
	};
	const makeInputAgent = () => createVaultAgent(
		{ app: inputApp, agent: inputRuntime },
		{ maxSteps: 1, maxRetries: 0, autoCompactRatio: 0, maxContinuations: 0 },
	);

	const longText = `开头${'x'.repeat(7000)}结尾`;
	const longAgent = makeInputAgent();
	await longAgent.prompt(longText);
	const longUser = longAgent.messages.filter((message) => message.role === 'user').at(-1);
	check('超长输入被截断', Boolean(longUser) && longUser.content.length < 4000, String(longUser?.content.length));
	check('保留开头与结尾', longUser.content.includes('开头') && longUser.content.includes('结尾'), longUser.content.slice(0, 60));
	check('给出原文路径与续读提示', longUser.content.includes('agent-cache') && longUser.content.includes('readFile'), '');
	check('完整原文已落盘', inputApp.vault.adapter.files.get(savedPath) === longText, savedPath);

	const shortAgent = makeInputAgent();
	await shortAgent.prompt('短输入');
	const shortUser = shortAgent.messages.filter((message) => message.role === 'user').at(-1);
	check('短输入原样进入会话', shortUser?.content === '短输入', String(shortUser?.content));
}
