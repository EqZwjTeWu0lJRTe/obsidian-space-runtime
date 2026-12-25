// 断点续传与长任务分治：消息整理 / 计划文件 / 存档读写 / 钩子接线 / 恢复。
// 全部使用内存假 Vault，不写真实笔记，也不触发真实模型。

import {
	buildPlanMarkdown,
	checkpointPath,
	ensurePlanFile,
	hydrateLongPlan,
	isCheckpointCandidate,
	listCheckpoints,
	longPlanLedger,
	normalizeCheckpointMessages,
	notePlanOutcome,
	parsePlanText,
	removeCheckpoint,
	resumeBlock,
	saveCheckpoint,
	taskFromCheckpoint,
} from '../../lib/agent/checkpoint.js';
import { createTaskLifecycle } from '../../lib/agent/lifecycle.js';
import { installAgentHooks } from '../../lib/agent/hooks.js';
import { setActiveRun } from '../../lib/agent/events.js';
import { createVaultAgent } from '../../lib/agent/index.js';
import { makeApp } from './_fake.mjs';
import { check, section } from './_harness.mjs';

const ITEMS = ['第一步', '第二步', '第三步', '第四步', '第五步', '第六步'];

function call(id) {
	return { id, type: 'function', function: { name: 'readFile', arguments: '{}' } };
}

section('断点存档：消息结构');

const history = [
	{ role: 'system', content: '系统提示' },
	{ role: 'user', content: '目标' },
	{ role: 'assistant', content: '', tool_calls: [call('a1')] },
	{ role: 'tool', tool_call_id: 'a1', content: '结果 A' },
	{ role: 'assistant', content: '', tool_calls: [call('a2'), call('b2')] },
	{ role: 'tool', tool_call_id: 'a2', content: '结果 A2' },
];
const truncated = normalizeCheckpointMessages(history);
check('过滤 system', !truncated.some((message) => message.role === 'system'), truncated.map((m) => m.role).join(','));
check(
	'截断不完整的 tool_calls 组',
	truncated.length === 3 && truncated.at(-1).role === 'tool' && truncated.at(-1).tool_call_id === 'a1',
	truncated.map((m) => `${m.role}:${m.tool_call_id ?? ''}`).join(','),
);

const complete = normalizeCheckpointMessages([
	...history,
	{ role: 'tool', tool_call_id: 'b2', content: '结果 B2' },
]);
check('完整组全部保留', complete.length === 6 && complete.at(-2).tool_call_id === 'a2' && complete.at(-1).tool_call_id === 'b2', String(complete.length));
check('孤立 tool 消息被丢弃', normalizeCheckpointMessages([{ role: 'user', content: 'u' }, { role: 'tool', tool_call_id: 'x', content: 'x' }]).length === 1, '');
check('超长工具结果被截断', normalizeCheckpointMessages([{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }, { role: 'tool', tool_call_id: 't', content: 'x'.repeat(3000) }]).at(-1).content.length < 1500, '');

section('长任务：计划文件');

const planText = buildPlanMarkdown({ taskId: 'task-plan', goal: '整理资料' }, ITEMS);
check('计划文件写 6 个未完成项', (planText.match(/- \[ \]/g) ?? []).length === 6, String(planText.match(/- \[ \]/g)?.length));

const planApp = makeApp();
const planPath = await ensurePlanFile(planApp, { taskId: 'task-plan', goal: '整理资料' }, ITEMS);
check('计划文件落盘', planApp.vault.adapter.files.has(planPath), planPath);
check('计划文件按 task_id 命名', planPath.endsWith('task-plan_plan.md'), planPath);

const checked = planText
	.replace('- [ ] 1. 第一步', '- [x] 1. 第一步')
	.replace('- [ ] 2. 第二步', '- [x] 2. 第二步');
const progress = parsePlanText(checked, ITEMS);
check('解析勾选进度', progress.completed.length === 2 && progress.current === '第三步', `${progress.completed.join(',')} / ${progress.current}`);

await planApp.vault.adapter.write(planPath, checked);
const hydrated = await hydrateLongPlan(planApp, {
	taskId: 'task-plan',
	goal: '整理资料',
	planItems: ITEMS,
	planFile: planPath,
});
check('hydrate 读取当前步骤', hydrated?.completedCount === 2 && hydrated?.currentStep === '第三步', `${hydrated?.completedCount} / ${hydrated?.currentStep}`);

const planRun = {
	app: planApp,
	goal: '整理资料',
	longPlan: {
		path: planPath,
		goal: '整理资料',
		items: [...ITEMS],
		completed: [],
		completedCount: 0,
		currentStep: '第一步',
		total: ITEMS.length,
		collapsePending: false,
	},
	events: [],
	emit(event) {
		this.events.push(event);
	},
};
const changed = await notePlanOutcome(planRun, { name: 'editFile', args: { path: planPath } });
check('勾选后标记收窄', changed === true && planRun.longPlan.collapsePending === true, '');
check('收窄时发 plan-step 事件', planRun.events.some((event) => event.type === 'plan-step'), '');
const ledger = longPlanLedger(planRun.longPlan);
check(
	'收窄上下文含目标与当前步骤',
	ledger.length === 2 && ledger[0].role === 'user' && ledger[0].content.includes('当前步骤：第三步') && ledger[0].content.includes('已完成'),
	'',
);
check('收窄上下文为合法的 user/assistant 对', ledger[1].role === 'assistant', ledger.map((m) => m.role).join(','));

section('断点存档：读写');

const saveRun = {
	app: planApp,
	taskId: 'task-cp',
	sessionId: 's-cp',
	startedAt: Date.now() - 60000,
	goal: '写报告',
	planItems: ITEMS,
	longPlan: { ...planRun.longPlan, completed: ['第一步'], completedCount: 1, currentStep: '第二步' },
	lifecycle: {
		started: true,
		ended: false,
		trace: [{ tool: 'readFile', target: 'a.md', reason: '读取', ok: true }],
	},
	liveMessages: [
		{ role: 'system', content: '系统提示' },
		{ role: 'user', content: '写报告' },
		{ role: 'assistant', content: '', tool_calls: [call('c1')] },
	],
	stepResults: new Map(),
	emit() {},
};
const saved = await saveCheckpoint(saveRun, { id: 'c1', text: '文件内容' });
check('存档写入成功', saved === true && planApp.vault.adapter.files.has(checkpointPath(planApp, 'task-cp')), '');
const payload = JSON.parse(planApp.vault.adapter.files.get(checkpointPath(planApp, 'task-cp')));
check(
	'存档含任务、计划、消息与已完成步骤',
	payload.task_id === 'task-cp' &&
		Boolean(payload.start_time) &&
		payload.current_plan.length === 6 &&
		payload.completed_steps.length === 1 &&
		payload.messages.length === 3,
	`${payload.messages.length} messages`,
);
check(
	'存档补齐本次工具结果',
	payload.messages.at(-1).role === 'tool' && payload.messages.at(-1).tool_call_id === 'c1',
	payload.messages.at(-1).role,
);

const listed = await listCheckpoints(planApp);
check('列表读回存档', listed.length === 1 && listed[0].task_id === 'task-cp', String(listed.length));
check(
	'刚写入的存档不算恢复候选',
	!isCheckpointCandidate(listed[0], { now: Date.parse(listed[0].updated_at) + 10000 }),
	'',
);
check(
	'放旧的存档可恢复',
	isCheckpointCandidate({ ...listed[0], updated_at: new Date(Date.now() - 60000).toISOString() }),
	'',
);
check(
	'超过 7 天的存档不提示',
	!isCheckpointCandidate({ ...listed[0], updated_at: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString() }),
	'',
);

await removeCheckpoint(planApp, 'task-cp');
check('删除后存档消失', !planApp.vault.adapter.files.has(checkpointPath(planApp, 'task-cp')), '');

section('生命周期：长计划自动拆解');

const lifeTask = {
	taskId: 'task-life',
	goal: '长任务',
	difficulty: '未知',
	enabled: true,
	source: 'agent',
	sessionId: 's-life',
	startedAt: Date.now(),
	started: false,
	ended: false,
	environment: {},
	snapshots: [],
	trigger: null,
	planItems: [],
	plan: '',
};
const lifeRun = { emit() {}, longPlan: null };
const lifecycle = createTaskLifecycle({ app: planApp }, lifeTask, lifeRun, {});
const started = await lifecycle.start({ goal: '长任务', plan: ITEMS.join('；') });
check('超过 5 步创建计划文件', Boolean(lifeTask.planFile) && planApp.vault.adapter.files.has(lifeTask.planFile), String(lifeTask.planFile));
check('返回计划文件与当前步骤提示', started.planFile === lifeTask.planFile && started.hint.includes('计划文件') && started.hint.includes('第一步'), started.hint.slice(0, 60));
check('长任务状态写入 run', lifeRun.longPlan?.currentStep === '第一步' && lifeRun.longPlan?.total === 6, '');

section('钩子接线：成功后写存档');

const hookMap = {};
const hookRuntime = {
	registerHook(name, callback) {
		hookMap[name] = callback;
		return () => {
			delete hookMap[name];
		};
	},
	utils: {
		estimateTokens: () => 10,
		toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
	},
};
installAgentHooks(hookRuntime);
check('切面已安装', typeof hookMap.onRequest === 'function' && typeof hookMap.onToolResult === 'function', '');

const hookApp = makeApp();
const hookPlan = await ensurePlanFile(hookApp, { taskId: 'task-hook', goal: '钩子' }, ITEMS);
const hookRun = {
	app: hookApp,
	taskId: 'task-hook',
	sessionId: 's-hook',
	startedAt: Date.now(),
	goal: '钩子',
	planItems: ITEMS,
	longPlan: {
		path: hookPlan,
		goal: '钩子',
		items: [...ITEMS],
		completed: [],
		completedCount: 0,
		currentStep: '第一步',
		total: ITEMS.length,
		collapsePending: false,
	},
	lifecycle: { started: true, ended: false, trace: [] },
	liveMessages: null,
	stepResults: new Map(),
	events: [],
	emit(event) {
		this.events.push(event);
	},
};
const release = setActiveRun(hookRun);
const ctx = { step: 0 };
await hookMap.onRequest(
	{
		messages: [
			{ role: 'system', content: '系统提示' },
			{ role: 'user', content: '钩子' },
			{ role: 'assistant', content: '', tool_calls: [call('h1')] },
		],
		tools: [],
	},
	ctx,
);
await hookApp.vault.adapter.write(hookPlan, checked);
await hookMap.onToolResult({ id: 'h1', name: 'editFile', args: { path: hookPlan } }, '已更新', ctx);
release();
check('工具成功后写入存档', hookApp.vault.adapter.files.has(checkpointPath(hookApp, 'task-hook')), '');
check('钩子识别计划勾选', hookRun.longPlan.collapsePending === true, '');

section('钩子接线：不可逆写操作附带备份回执');

const receiptApp = makeApp();
await receiptApp.vault.adapter.write('notes/target.md', '旧内容');
const receiptRun = {
	app: receiptApp,
	lifecycle: { started: false, ended: false },
	events: [],
	emit(event) {
		this.events.push(event);
	},
};
const releaseReceipt = setActiveRun(receiptRun);
const receiptArgs = { path: 'notes/target.md', content: '新内容', reversible: false };
const receiptResult = { ok: true, path: 'notes/target.md' };
await hookMap.onToolCall({ id: 'w1', name: 'writeFile', args: receiptArgs }, ctx);
await hookMap.onToolResult({ id: 'w1', name: 'writeFile', args: receiptArgs }, receiptResult, ctx);
releaseReceipt();
check(
	'写入结果附带备份路径',
	typeof receiptResult.backup === 'string' && receiptResult.backup.startsWith('home/system/data/agent-backups/'),
	String(receiptResult.backup),
);
check('备份可回读原内容', (await receiptApp.vault.adapter.read(receiptResult.backup)) === '旧内容', '');
check('回执只附一次', !receiptRun.callSnapshots.has('w1'), String(receiptRun.callSnapshots.size));

section('钩子接线：字符串结果回传备份回执');

const moveApp = makeApp();
await moveApp.vault.adapter.write('notes/move-src.md', '待移动内容');
const moveRun = {
	app: moveApp,
	callSnapshots: new Map(),
	toolResults: [],
	lifecycle: { started: false, ended: false },
	emit() {},
};
const releaseMove = setActiveRun(moveRun);
const moveArgs = { reason: '自测', command: 'move notes/move-src.md notes/move-dst.md' };
await hookMap.onToolCall({ id: 'm1', name: 'run_vault_shell', args: moveArgs }, ctx);
const moveText = await hookMap.onToolResult(
	{ id: 'm1', name: 'run_vault_shell', args: moveArgs },
	'已移动：notes/move-src.md → notes/move-dst.md',
	ctx,
);
await moveApp.vault.adapter.write('notes/fail-src.md', '失败用例');
const failArgs = { reason: '自测', command: 'move notes/fail-src.md notes/fail-dst.md' };
await hookMap.onToolCall({ id: 'm2', name: 'run_vault_shell', args: failArgs }, ctx);
const failText = await hookMap.onToolResult(
	{ id: 'm2', name: 'run_vault_shell', args: failArgs },
	'run_vault_shell 失败：源文件不存在',
	ctx,
);
releaseMove();
check(
	'字符串结果回传快照回执',
	typeof moveText === 'string' &&
		moveText.startsWith('已移动：notes/move-src.md → notes/move-dst.md') &&
		moveText.includes('\n[快照] home/system/data/agent-backups/'),
	String(moveText),
);
check('失败字符串不附回执', failText === undefined, String(failText));
check('字符串回执同样清理映射', !moveRun.callSnapshots.has('m1') && !moveRun.callSnapshots.has('m2'), '');

section('断点恢复：重载消息并注入提示');

const resumeApp = makeApp();
const resumePath = checkpointPath(resumeApp, 'task-resume');
const checkpoint = {
	task_id: 'task-resume',
	start_time: new Date(Date.now() - 3600000).toISOString(),
	updated_at: new Date().toISOString(),
	session_id: '',
	goal: '恢复目标',
	current_plan: ['第一', '第二'],
	completed_steps: ['第一'],
	current_step: '第二',
	plan_file: '',
	messages: [
		{ role: 'user', content: '原始目标' },
		{ role: 'assistant', content: '先做第一步' },
	],
	trace: [{ tool: 'readFile', target: 'a.md', reason: '读取', ok: true }],
};
await resumeApp.vault.adapter.write(resumePath, JSON.stringify(checkpoint));

const prompt = resumeBlock(checkpoint, { startedText: checkpoint.start_time });
check('恢复块包含固定提示', prompt.includes('系统检测到断点，请接着刚才的状态继续执行。'), '');
check('恢复块带上已完成与当前步骤', prompt.includes('已完成') && prompt.includes('当前步骤：第二'), '');
const resumeTask = taskFromCheckpoint(checkpoint, 's-res');
check('恢复任务沿用原 id 且视为已开工', resumeTask.taskId === 'task-resume' && resumeTask.started === true, '');

const calls = [];
const resumeRuntime = {
	run: async (input) => {
		calls.push(input);
		const messages = [...(input.messages ?? []), { role: 'assistant', content: '继续完成' }];
		return { content: '继续完成', messages, toolCalls: [], stopped: 'done', usage: {} };
	},
	tools: async () => ['readFile'],
	quick: async () => '',
	utils: {
		estimateTokens: () => 10,
		toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
	},
};
const resumeAgent = createVaultAgent({ app: resumeApp, agent: resumeRuntime }, { maxSteps: 1, autoCompactRatio: 0 });
const resumed = await resumeAgent.resume(checkpoint);
check('恢复后继续执行', resumed?.content === '继续完成', String(resumed?.content));
check('恢复沿用原 task_id', resumed?.taskId === 'task-resume', String(resumed?.taskId));
check(
	'恢复注入系统提示',
	String(calls[0]?.system ?? '').includes('系统检测到断点，请接着刚才的状态继续执行。'),
	'',
);
check('恢复使用断点指令作为本轮输入', calls[0]?.text === '系统检测到断点，请接着刚才的状态继续执行。', String(calls[0]?.text));
check(
	'恢复重载存档消息',
	calls[0]?.messages?.length === 2 && calls[0].messages[0].content === '原始目标',
	String(calls[0]?.messages?.length),
);
check('恢复完成后删除存档', !resumeApp.vault.adapter.files.has(resumePath), '');

section('中止语义：重载保留断点 / 用户停止清理');

// 挂起的模型调用：等外部 abort 才 reject，用来稳定地测中止分支。
function makeHangRuntime() {
	let markStarted;
	const started = new Promise((resolve) => {
		markStarted = resolve;
	});
	const runtime = {
		run: (input) =>
			new Promise((_, reject) => {
				const signal = input?.signal;
				markStarted();
				if (signal?.aborted) {
					reject(new Error('aborted'));
					return;
				}
				signal?.addEventListener?.('abort', () => reject(new Error('aborted')), { once: true });
			}),
		tools: async () => ['readFile'],
		quick: async () => '',
		utils: {
			estimateTokens: () => 10,
			toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
		},
	};
	return { runtime, started };
}

function abortCheckpoint(taskId) {
	return {
		task_id: taskId,
		start_time: new Date(Date.now() - 60000).toISOString(),
		updated_at: new Date().toISOString(),
		session_id: '',
		goal: '中止测试',
		current_plan: ['第一', '第二'],
		completed_steps: ['第一'],
		current_step: '第二',
		plan_file: '',
		messages: [{ role: 'user', content: '原始目标' }],
		trace: [],
	};
}

const reloadApp = makeApp();
const reloadCheckpointData = abortCheckpoint('task-reload');
const reloadPath = checkpointPath(reloadApp, 'task-reload');
await reloadApp.vault.adapter.write(reloadPath, JSON.stringify(reloadCheckpointData));
const reloadHang = makeHangRuntime();
const reloadAgent = createVaultAgent({ app: reloadApp, agent: reloadHang.runtime }, { maxSteps: 1, maxRetries: 0, autoCompactRatio: 0 });
const reloadPending = reloadAgent.resume(reloadCheckpointData);
await reloadHang.started;
reloadAgent.abort({ keepCheckpoint: true });
const reloadedOut = await reloadPending;
check('界面重载中止返回 aborted', reloadedOut?.stopped === 'aborted', String(reloadedOut?.stopped));
check('界面重载保留断点存档', reloadApp.vault.adapter.files.has(reloadPath), reloadPath);
const reloadNote = reloadAgent.messages
	.filter((message) => message.role === 'assistant')
	.map((message) => String(message.content))
	.join('\n');
check('重载中止写明界面重载', reloadNote.includes('界面重新加载') && !reloadNote.includes('用户停止'), reloadNote.slice(-100));

const stopApp = makeApp();
const stopCheckpointData = abortCheckpoint('task-stop');
const stopPath = checkpointPath(stopApp, 'task-stop');
await stopApp.vault.adapter.write(stopPath, JSON.stringify(stopCheckpointData));
const stopHang = makeHangRuntime();
const stopAgent = createVaultAgent({ app: stopApp, agent: stopHang.runtime }, { maxSteps: 1, maxRetries: 0, autoCompactRatio: 0 });
const stopPending = stopAgent.resume(stopCheckpointData);
await stopHang.started;
stopAgent.abort();
const stoppedOut = await stopPending;
check('用户停止返回 aborted', stoppedOut?.stopped === 'aborted', String(stoppedOut?.stopped));
check('用户停止清理断点存档', !stopApp.vault.adapter.files.has(stopPath), stopPath);
const stopNote = stopAgent.messages
	.filter((message) => message.role === 'assistant')
	.map((message) => String(message.content))
	.join('\n');
check('用户停止写明用户中止', stopNote.includes('用户停止了这次任务') && !stopNote.includes('界面重新加载'), stopNote.slice(-100));
