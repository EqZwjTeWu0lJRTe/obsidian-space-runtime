// 线程 ID 与后台作业：任务事实成对带 threadId；作业登记可落盘、重载标记中断、可取消。

import { beginTask, endTask, writeTaskStart } from '../../lib/memory/tasks.js';
import { createTaskLifecycle } from '../../lib/agent/lifecycle.js';
import {
	cancelJob,
	createJob,
	getJob,
	listJobs,
	loadJobs,
	resetJobs,
	subscribeJobs,
	updateJob,
} from '../../lib/agent/jobs.js';
import { bindRunSignal, setAgentRuntime } from '../../lib/agent/events.js';
import { factsPath, jobsPath, readJsonLines } from '../../lib/memory/paths.js';
import * as spawn from '../../lib/agent-tools/spawn-subagent.js';
import * as jobStatus from '../../lib/agent-tools/job-status.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

const api = (app) => ({ app });

section('线程 ID');
{
	const app = makeApp();
	const task = await beginTask(api(app), { text: '检查线程', sessionId: 'sess-1', deferWrite: true });
	check('默认线程等于会话', task.threadId === 'sess-1', String(task.threadId));

	const explicit = await beginTask(api(app), {
		text: '延续线程',
		sessionId: 'sess-2',
		threadId: ' thread-A ',
		deferWrite: true,
	});
	check('显式线程生效', explicit.threadId === 'thread-A', String(explicit.threadId));

	const life = createTaskLifecycle(api(app), explicit, { emit() {} }, { app });
	const started = await life.start({ goal: '延续线程', plan: ['确认上下文', '给出结论'], thread: 'thread-B' });
	check('task_start 接受 thread', started.threadId === 'thread-B', String(started.threadId));
	check('开局提示回显线程', /thread-B/.test(started.hint), started.hint);
	await life.finish({
		summary: '完成检查',
		reflection: '一是不全面之处：未覆盖边界。二是规则：未违背。',
		magnitude: 'minor',
		errors: [],
		evolution_feedback: [],
	});

	const rows = await readJsonLines(app, factsPath(app, 'agent'));
	const startRow = rows.find((row) => row.type === 'task_start' && row.taskId === explicit.taskId);
	const endRow = rows.find((row) => row.type === 'task_end' && row.taskId === explicit.taskId);
	check('task_start 落盘 threadId', startRow?.threadId === 'thread-B', String(startRow?.threadId));
	check('task_end 落盘 threadId', endRow?.threadId === 'thread-B', String(endRow?.threadId));
	check(
		'envelope 内层带 threadId',
		startRow?.envelope?.inner?.threadId === 'thread-B' && endRow?.envelope?.inner?.threadId === 'thread-B',
		'',
	);

	// 未收尾时补写的 task_start 也应带默认线程。
	const autoApp = makeApp();
	const autoTask = await beginTask(api(autoApp), { text: '自动补记', sessionId: 'sess-auto', deferWrite: true });
	await endTask(api(autoApp), autoTask, {
		summary: '自动收尾',
		reflection: '自动收尾：未执行实质操作。',
		magnitude: 'micro',
		errors: [],
		evolutionFeedback: [],
	});
	const autoRows = await readJsonLines(autoApp, factsPath(autoApp, 'agent'));
	check(
		'补写的开局也带默认线程',
		autoRows.every((row) => row.taskId !== autoTask.taskId || row.threadId === 'sess-auto'),
		autoRows.map((row) => row.threadId).join(','),
	);

	// writeTaskStart 单独调用时的显式线程。
	const directApp = makeApp();
	const directTask = await beginTask(api(directApp), { text: '直接登记', sessionId: 'sess-d', deferWrite: true });
	await writeTaskStart(api(directApp), directTask, { threadId: 'thread-direct' });
	const directRows = await readJsonLines(directApp, factsPath(directApp, 'agent'));
	check('writeTaskStart 接受 threadId', directRows.some((row) => row.threadId === 'thread-direct'), '');
}

section('后台作业登记');
{
	resetJobs();
	const app = makeApp();
	let notifications = 0;
	const off = subscribeJobs(() => {
		notifications += 1;
	});

	const job = await createJob(app, {
		label: '调查 A',
		goal: '调查 A 的边界',
		threadId: 'thread-1',
		sessionId: 'sess-1',
		timeoutMs: 60000,
	});
	check('新作业为 running', job.status === 'running' && job.label === '调查 A', job.status);
	check('列表可读到作业', listJobs().some((item) => item.id === job.id), '');

	const raw = app.vault.adapter.files.get(jobsPath(app));
	check('作业已落盘', Boolean(raw) && JSON.parse(raw).jobs.some((item) => item.id === job.id), '');
	check('作业文件不含控制器', !raw.includes('controller'), '');

	const finished = await updateJob(app, job.id, { status: 'done', result: '结论：可以继续' });
	check('完成后有结束时间', finished.status === 'done' && finished.endedAt > 0 && finished.durationMs >= 0, '');
	check('订阅收到更新', notifications >= 2, String(notifications));
	off();

	let aborted = false;
	const controller = {
		abort() {
			aborted = true;
		},
	};
	const cancelTarget = await createJob(app, { label: '取消我', controller });
	const cancelled = await cancelJob(app, cancelTarget.id);
	check('取消运行中的作业', cancelled && aborted && getJob(cancelTarget.id).status === 'cancelled', '');
	check('取消已结束的作业返回 false', (await cancelJob(app, job.id)) === false, '');
}

section('作业重载与中断');
{
	resetJobs();
	const app = makeApp();
	const doneJob = await createJob(app, { label: '已完成' });
	await updateJob(app, doneJob.id, { status: 'done', result: '旧结论' });
	const runningJob = await createJob(app, { label: '未收尾' });

	resetJobs();
	await loadJobs(app);
	check('已完成作业保留', getJob(doneJob.id)?.status === 'done', String(getJob(doneJob.id)?.status));
	check('未收尾作业标为中断', getJob(runningJob.id)?.status === 'interrupted', String(getJob(runningJob.id)?.status));
	check('中断作业有说明', /中断/.test(getJob(runningJob.id)?.error ?? ''), getJob(runningJob.id)?.error);
}

section('子 Agent 同步与异步');
{
	resetJobs();
	const app = makeApp();
	const parentSignal = new AbortController().signal;
	const fakeRun = {
		sessionId: 'sess-9',
		taskId: 'task-9',
		lifecycle: { task: { threadId: 'thread-9', taskId: 'task-9', sessionId: 'sess-9' } },
	};
	const unbind = bindRunSignal(fakeRun, parentSignal);

	let lastInput = null;
	setAgentRuntime({
		run: async (input) => {
			lastInput = input;
			return { content: '同步结论：证据在 a.md' };
		},
	});
	const sync = await spawn.run(
		app,
		{ reason: '同步调查', goal: '读 a.md', files: ['a.md'] },
		{ signal: parentSignal },
	);
	check('同步模式返回文本', sync === '同步结论：证据在 a.md', String(sync));
	check('同步模式带只读白名单', Array.isArray(lastInput?.tools) && lastInput.tools.includes('readFile'), '');

	setAgentRuntime({
		run: async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return { content: '异步结论：已经查完' };
		},
	});
	const asyncOut = await spawn.run(
		app,
		{ reason: '异步调查', goal: '调查 B', files: [], async: true },
		{ signal: parentSignal },
	);
	check('async 立即返回 jobId', asyncOut.ok === true && asyncOut.status === 'running' && Boolean(asyncOut.jobId), String(asyncOut.jobId));
	check('作业继承任务线程', getJob(asyncOut.jobId)?.threadId === 'thread-9', String(getJob(asyncOut.jobId)?.threadId));
	await new Promise((resolve) => setTimeout(resolve, 80));
	const done = getJob(asyncOut.jobId);
	check('异步作业完成', done?.status === 'done' && /异步结论/.test(done.result), `${done?.status} ${done?.result}`);

	const listed = await jobStatus.run(app, { reason: '列出作业' });
	check('job_status 可列出', Array.isArray(listed.jobs) && listed.jobs.some((item) => item.id === asyncOut.jobId), '');
	const single = await jobStatus.run(app, { reason: '查看作业', job_id: asyncOut.jobId });
	check('job_status 可查看单个', single.id === asyncOut.jobId && single.status === 'done', String(single.status));
	unbind();
}

section('后台作业取消');
{
	resetJobs();
	const app = makeApp();
	setAgentRuntime({
		run: (input) =>
			new Promise((resolve, reject) => {
				input.signal.addEventListener(
					'abort',
					() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
					{ once: true },
				);
			}),
	});
	const out = await spawn.run(app, { reason: '长调查', goal: '等待取消', files: [], async: true }, {});
	await new Promise((resolve) => setTimeout(resolve, 5));
	const result = await jobStatus.run(app, { reason: '取消作业', job_id: out.jobId, cancel: true });
	await new Promise((resolve) => setTimeout(resolve, 15));
	const job = getJob(out.jobId);
	check('job_status cancel 生效', result.ok === true && job?.status === 'cancelled', `${result.ok} ${job?.status}`);
}

section('job_status 参数校验');
{
	resetJobs();
	const app = makeApp();
	let message = '';
	try {
		await jobStatus.run(app, { reason: '取消', cancel: true });
	} catch (err) {
		message = String(err?.message ?? err);
	}
	check('cancel 缺少 job_id 报错', /job_id/.test(message), message);
	message = '';
	try {
		await jobStatus.run(app, { reason: '查看', job_id: 'job-missing' });
	} catch (err) {
		message = String(err?.message ?? err);
	}
	check('未知作业报错', /作业不存在/.test(message), message);
}
