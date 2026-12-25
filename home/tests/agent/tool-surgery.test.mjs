// 工具手术：改 home/lib 前快照、任务结束待校验、异常回滚、启动补做。
// 全部使用内存假 Vault，不写真实笔记，也不触发真实模型。

import {
	SURGERY_ROOT,
	beginGeneratedToolSurgery,
	beginToolSurgery,
	buildRecoveryPrompt,
	closeSurgery,
	isToolCodePath,
	listOpenSurgery,
	markSurgeryPending,
	readSurgery,
	rollbackSurgery,
	surgerySummary,
	targetsForCall,
} from '../../lib/agent/tool-surgery.js';
import { installAgentHooks } from '../../lib/agent/hooks.js';
import { setActiveRun } from '../../lib/agent/events.js';
import { checkpointPath } from '../../lib/agent/checkpoint.js';
import { createVaultAgent } from '../../lib/agent/index.js';
import { makeApp } from './_fake.mjs';
import { check, section } from './_harness.mjs';

const LIB_FILE = 'home/lib/agent/probe.js';
const REGISTRY = 'home/system/data/agent-tools.json';

section('工具手术：目标识别');

check('home/lib 下的 js 视为工具代码', isToolCodePath(LIB_FILE) && isToolCodePath('home/lib/x/y.js'), '');
check('普通笔记不是工具代码', !isToolCodePath('notes/a.md') && !isToolCodePath('home/system/paths.js'), '');
const writeTargets = targetsForCall('writeFile', { path: LIB_FILE });
check('writeFile 命中工具代码', writeTargets.length === 1 && writeTargets[0].path === LIB_FILE, JSON.stringify(writeTargets));
check('普通笔记不触发手术', targetsForCall('writeFile', { path: 'notes/a.md' }).length === 0, '');
check(
	'生成工具清单也纳入手术',
	targetsForCall('editFile', { path: REGISTRY }).length === 1,
	'',
);

const moveApp = makeApp();
await moveApp.vault.adapter.write('home/lib/agent/sub/keep.js', '// 占位\n');
const moveTargets = targetsForCall(
	'move',
	{ path: LIB_FILE, to: 'home/lib/agent/sub' },
	{ app: moveApp },
);
check(
	'move 同时记录源与目标',
	moveTargets.length === 2 && moveTargets[0].path === LIB_FILE && moveTargets[1].path === 'home/lib/agent/sub/probe.js',
	JSON.stringify(moveTargets),
);
const shellMove = targetsForCall('run_vault_shell', { command: `move ${LIB_FILE} home/lib/agent/next.js` });
check(
	'run_vault_shell move 同样登记',
	shellMove.length === 2 && shellMove[1].path === 'home/lib/agent/next.js',
	JSON.stringify(shellMove),
);

section('工具手术：快照只记一次修改前版本');

const app = makeApp();
await app.vault.adapter.write(LIB_FILE, '// 旧版本\n');
const run = { taskId: 'task-surgery', sessionId: 's-surgery', app };
const first = await beginToolSurgery(app, run, { tool: 'writeFile', args: { path: LIB_FILE } });
check('首次写入生成日志', first?.journal?.entries.length === 1, JSON.stringify(first?.journal?.entries));
check('备份保存旧内容', first?.snapshot?.path && (await app.vault.adapter.read(first.snapshot.path)) === '// 旧版本\n', String(first?.snapshot?.path));
await app.vault.adapter.write(LIB_FILE, '// 第一次修改\n');
const second = await beginToolSurgery(app, run, { tool: 'editFile', args: { path: LIB_FILE } });
check('同任务同路径不重复快照', second?.journal?.entries.length === 1, String(second?.journal?.entries.length));
check(
	'第二次不覆盖首次备份',
	(await app.vault.adapter.read(second.snapshot.path)) === '// 旧版本\n',
	'',
);

const created = await beginToolSurgery(app, run, {
	tool: 'writeFile',
	args: { path: 'home/lib/agent/fresh.js' },
});
check('新建文件记录 existed=false', created?.journal?.entries.some((entry) => entry.path === 'home/lib/agent/fresh.js' && entry.existed === false), '');
await app.vault.adapter.write('home/lib/agent/fresh.js', '// 新建\n');

const pending = await markSurgeryPending(app, run);
check('成功后转待校验', pending?.status === 'pending-verify', String(pending?.status));
const openRows = await listOpenSurgery(app);
check('待校验日志出现在启动补做列表', openRows.some((row) => row.taskId === 'task-surgery'), String(openRows.length));

section('工具手术：回滚恢复旧文件并删除新建文件');

await app.vault.adapter.write(LIB_FILE, '// 坏掉的版本\n');
const summary = await rollbackSurgery(app, 'task-surgery');
check('回滚摘要列出文件', summary?.status === 'rolled-back' && summary.files.includes(LIB_FILE), JSON.stringify(summary));
check('旧文件恢复', (await app.vault.adapter.read(LIB_FILE)) === '// 旧版本\n', '');
check('新建文件被删除', !(await app.vault.adapter.exists('home/lib/agent/fresh.js')), '');
check('回滚后不再出现在启动列表', !(await listOpenSurgery(app)).some((row) => row.taskId === 'task-surgery'), '');
check('回滚日志保持 rolled-back', (await readSurgery(app, 'task-surgery'))?.status === 'rolled-back', '');
check('已回滚日志不会被 close 改状态', (await closeSurgery(app, 'task-surgery')) === false, '');

const emptyRollback = await rollbackSurgery(app, 'task-none');
check('没有日志时回滚返回 null', emptyRollback === null, String(emptyRollback));

section('工具手术：生成工具文件与清单一起回滚');

const genApp = makeApp();
await genApp.vault.adapter.write('home/lib/agent-tools/probe_tool.js', '// 工具 v1\n');
await genApp.vault.adapter.write(REGISTRY, '{"version":1,"tools":{"probe_tool":{"status":"active"}}}\n');
const genRun = { taskId: 'task-gen', sessionId: 's-gen', app: genApp };
const gen = await beginGeneratedToolSurgery(genApp, genRun, { toolName: 'probe_tool', action: 'overwrite' });
check('生成工具快照含文件与清单', gen?.journal?.entries.length === 2, String(gen?.journal?.entries.length));
check('工具名进入日志', (gen?.journal?.tools ?? []).includes('probe_tool'), JSON.stringify(gen?.journal?.tools));
await genApp.vault.adapter.write('home/lib/agent-tools/probe_tool.js', '// 工具 v2\n');
await genApp.vault.adapter.write(REGISTRY, '{"version":1,"tools":{"probe_tool":{"status":"active"},"extra":{}}}\n');
const genSummary = await rollbackSurgery(genApp, 'task-gen');
check('生成工具回滚成功', genSummary?.status === 'rolled-back', JSON.stringify(genSummary));
check('工具文件恢复 v1', (await genApp.vault.adapter.read('home/lib/agent-tools/probe_tool.js')) === '// 工具 v1\n', '');
check(
	'清单恢复旧内容',
	(await genApp.vault.adapter.read(REGISTRY)) === '{"version":1,"tools":{"probe_tool":{"status":"active"}}}\n',
	'',
);

section('工具手术：恢复提示');

const recovery = buildRecoveryPrompt(
	{ files: [LIB_FILE, 'home/lib/agent/fresh.js'], tools: ['probe_tool'] },
	'Cannot use import statement outside a module',
);
check('恢复提示含已回滚文件', recovery.includes(LIB_FILE) && recovery.includes('已注销生成工具'), recovery.slice(0, 160));
check('恢复提示含原始错误与下一步', recovery.includes('Cannot use import statement') && recovery.includes('不要原样重复'), '');

section('工具手术：钩子接线');

const hookMap = {};
const hookRuntime = {
	registerHook(name, callback) {
		hookMap[name] = callback;
		return () => {
			delete hookMap[name];
		};
	},
	utils: { estimateTokens: () => 10, toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }) },
};
installAgentHooks(hookRuntime);

const hookApp = makeApp();
await hookApp.vault.adapter.write(LIB_FILE, '// 钩子旧版\n');
const hookRun = {
	app: hookApp,
	taskId: 'task-hook-surgery',
	sessionId: 's-hook-surgery',
	lifecycle: { started: false, ended: false },
	events: [],
	emit(event) {
		this.events.push(event);
	},
};
const release = setActiveRun(hookRun);
const ctx = { step: 0 };
const args = { path: LIB_FILE, content: '// 钩子新版\n' };
await hookMap.onToolCall({ id: 's1', name: 'writeFile', args }, ctx);
await hookApp.vault.adapter.write(LIB_FILE, '// 钩子新版\n');
const result = { ok: true, path: LIB_FILE };
await hookMap.onToolResult({ id: 's1', name: 'writeFile', args }, result, ctx);
release();
check('钩子写入生成手术日志', (await readSurgery(hookApp, 'task-hook-surgery'))?.entries.length === 1, '');
check(
	'结果回执指向手术备份',
	typeof result.backup === 'string' && result.backup.startsWith(`${SURGERY_ROOT}/`),
	String(result.backup),
);
check('工具代码不再走普通快照', !(await hookApp.vault.adapter.exists('home/system/data/agent-backups')), '');

section('工具手术：自动恢复说明随断点注入');

const resumeApp = makeApp();
const calls = [];
const resumeRuntime = {
	run: async (input) => {
		calls.push(input);
		const messages = [...(input.messages ?? []), { role: 'assistant', content: '继续完成' }];
		return { content: '继续完成', messages, toolCalls: [], stopped: 'done', usage: {} };
	},
	tools: async () => ['readFile'],
	quick: async () => '',
	utils: { estimateTokens: () => 10, toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }) },
};
const agent = createVaultAgent({ app: resumeApp, agent: resumeRuntime }, { maxSteps: 1, autoCompactRatio: 0 });
const checkpoint = {
	task_id: 'task-recover',
	start_time: new Date(Date.now() - 60000).toISOString(),
	updated_at: new Date().toISOString(),
	session_id: '',
	goal: '恢复工具改动',
	current_plan: [],
	completed_steps: [],
	current_step: '',
	plan_file: '',
	messages: [{ role: 'user', content: '原始目标' }],
	trace: [],
};
const resumed = await agent.resume(checkpoint, { note: recovery });
check('恢复仍然执行', resumed?.content === '继续完成', String(resumed?.content));
check(
	'恢复说明注入首条消息',
	String(calls[0]?.text ?? '').includes('<auto_recovery>') && String(calls[0]?.text ?? '').includes('Cannot use import statement'),
	String(calls[0]?.text ?? '').slice(0, 120),
);

section('工具手术：执行出错时立即回滚并保留断点');

// 用断点固定 task_id，再让模型调用直接抛错，验证 runTurn 的出错分支。
const errApp = makeApp();
const errTaskId = 'task-error-surgery';
const errFile = 'home/lib/agent/err-probe.js';
await errApp.vault.adapter.write(errFile, '// 稳定版本\n');
await beginToolSurgery(
	errApp,
	{ taskId: errTaskId, sessionId: 's-err', app: errApp },
	{ tool: 'writeFile', args: { path: errFile } },
);
await errApp.vault.adapter.write(errFile, '// 坏版本\n');
const errCheckpoint = {
	task_id: errTaskId,
	start_time: new Date(Date.now() - 60000).toISOString(),
	updated_at: new Date().toISOString(),
	session_id: '',
	goal: '改工具后出错',
	current_plan: [],
	completed_steps: [],
	current_step: '',
	plan_file: '',
	messages: [{ role: 'user', content: '改工具' }],
	trace: [],
};
await errApp.vault.adapter.write(checkpointPath(errApp, errTaskId), JSON.stringify(errCheckpoint));
const errRuntime = {
	run: async () => {
		throw new Error('工具加载失败');
	},
	tools: async () => ['readFile'],
	quick: async () => '',
	utils: { estimateTokens: () => 10, toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }) },
};
const errAgent = createVaultAgent(
	{ app: errApp, agent: errRuntime },
	{ maxSteps: 1, maxRetries: 0, autoCompactRatio: 0 },
);
const errEvents = [];
errAgent.subscribe((event) => errEvents.push(event));
let errThrown = null;
try {
	await errAgent.resume(errCheckpoint);
} catch (err) {
	errThrown = err;
}
const errorEvent = errEvents.find((event) => event.type === 'error');
const restoredAfterError = await errApp.vault.adapter.read(errFile);
check('出错向上抛出', String(errThrown?.message ?? '').includes('工具加载失败'), String(errThrown?.message));
check('出错后文件已回滚', restoredAfterError === '// 稳定版本\n', JSON.stringify(restoredAfterError));
check(
	'出错后日志转 rolled-back',
	(await readSurgery(errApp, errTaskId))?.status === 'rolled-back',
	'',
);
check(
	'error 事件带手术摘要',
	Array.isArray(errorEvent?.surgery?.files) && errorEvent.surgery.files.includes(errFile),
	JSON.stringify(errorEvent?.surgery),
);
check(
	'失败说明提到回滚',
	String(errAgent.messages.at(-1)?.content ?? '').includes('已按手术日志回滚'),
	String(errAgent.messages.at(-1)?.content ?? '').slice(0, 120),
);
check('出错时保留断点', await errApp.vault.adapter.exists(checkpointPath(errApp, errTaskId)), '');

section('工具手术：摘要');

const summaryView = surgerySummary({
	taskId: 't',
	sessionId: 's',
	status: 'open',
	entries: [{ path: LIB_FILE }],
	tools: ['probe_tool'],
});
check(
	'摘要暴露文件与工具',
	summaryView.files[0] === LIB_FILE && summaryView.tools[0] === 'probe_tool' && summaryView.status === 'open',
	JSON.stringify(summaryView),
);
