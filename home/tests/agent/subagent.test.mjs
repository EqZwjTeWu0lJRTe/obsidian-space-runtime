// spawn_subagent 回归：同步子循环参数、结论截断、参数拦截、异步作业登记与完成。
// 用假 runtime 代替真实模型，不产生任何网络 / token 成本。

import { getAgentRuntime, setAgentRuntime } from '../../lib/agent/events.js';
import { getJob, resetJobs } from '../../lib/agent/jobs.js';
import * as spawnSubagent from '../../lib/agent-tools/spawn-subagent.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

const RUNTIME = Symbol.for('space-runtime.agent.runtime');
const previous = getAgentRuntime();
let seen = null;

section('spawn_subagent：同步子循环与结论截断');

{
	const app = makeApp();
	setAgentRuntime({
		run: async (options) => {
			seen = options;
			return { content: '结论：两处调用' };
		},
	});

	const out = await spawnSubagent.run(app, {
		reason: 't',
		goal: '查看关键调用',
		files: ['home/lib/a.js', 'home/lib/a.js'],
	});
	check('同步模式直接回传结论文本', out === '结论：两处调用', String(out));
	check(
		'子循环只带只读工具与 6 步',
		seen?.tools?.join(',') === 'readFile,listFiles,searchFiles,run_vault_shell' && seen.maxSteps === 6,
		JSON.stringify({ tools: seen?.tools, maxSteps: seen?.maxSteps }),
	);
	check(
		'system 提示只读且禁用 move',
		seen?.system?.includes('只读') && seen.system.includes('不得使用 move'),
		String(seen?.system).slice(0, 80),
	);
	check(
		'prompt 含去重后的目标文件',
		seen?.text?.includes('home/lib/a.js') && (seen.text.match(/home\/lib\/a\.js/g) ?? []).length === 1,
		String(seen?.text),
	);
	check('tokenBudget 与 temperature 固定', seen?.tokenBudget === 12000 && seen?.temperature === 0.2, JSON.stringify({ tokenBudget: seen?.tokenBudget, temperature: seen?.temperature }));

	setAgentRuntime({ run: async () => ({ content: '字'.repeat(600) }) });
	const long = await spawnSubagent.run(app, { reason: 't', goal: '长结论', files: [] });
	check('结论按码点截到 500 字', Array.from(long).length === 500 && long.endsWith('…'), String(Array.from(long).length));

	setAgentRuntime({ run: async () => ({ content: '   ' }) });
	const empty = await spawnSubagent.run(app, { reason: 't', goal: '空结论', files: [] });
	check('子 Agent 空结论返回 error', typeof empty?.error === 'string' && empty.error.includes('没有返回结论'), JSON.stringify(empty));

	const noGoal = await spawnSubagent.run(app, { reason: 't', goal: '  ', files: [] });
	check('缺 goal 返回 error', typeof noGoal?.error === 'string' && noGoal.error.includes('缺少 goal'), JSON.stringify(noGoal));

	const tooMany = await spawnSubagent.run(app, {
		reason: 't',
		goal: '文件过多',
		files: Array.from({ length: 21 }, (_, i) => `f${i}.md`),
	});
	check('目标文件超过 20 个被拒绝', typeof tooMany?.error === 'string' && tooMany.error.includes('上限 20'), JSON.stringify(tooMany));

	const guarded = await spawnSubagent.run(app, { reason: 't', goal: '受保护路径', files: ['规则/a.md'] });
	check('受保护目录被沙盒拦截', typeof guarded?.error === 'string' && guarded.error.includes('受保护'), JSON.stringify(guarded));

	const aborted = new AbortController();
	aborted.abort();
	const abortedOut = await spawnSubagent.run(app, { reason: 't', goal: '已取消', files: [] }, { signal: aborted.signal });
	check('主任务已取消时不再派遣', typeof abortedOut?.error === 'string' && abortedOut.error.includes('已随主任务取消'), JSON.stringify(abortedOut));
}

section('spawn_subagent：异步作业登记与完成');

{
	resetJobs();
	const app = makeApp();
	setAgentRuntime({ run: async () => ({ content: '后台结论' }) });

	const out = await spawnSubagent.run(app, {
		reason: 't',
		goal: '后台调查',
		files: ['home/lib/a.js'],
		async: true,
		timeoutMs: 1000,
	});
	check(
		'异步立即返回 jobId，超时收敛到下限',
		out?.ok === true && out.status === 'running' && Boolean(out.jobId) && out.timeoutMs === 30000,
		JSON.stringify(out),
	);

	let job = null;
	for (let i = 0; i < 100; i += 1) {
		job = getJob(out.jobId);
		if (job && job.status !== 'running') break;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	check('后台作业完成并保存结论', job?.status === 'done' && job.result === '后台结论', JSON.stringify(job));
	check(
		'作业表已落盘',
		app.vault.adapter.files.has('home/system/data/agent-jobs.json'),
		[...app.vault.adapter.files.keys()].join(','),
	);
	resetJobs();
}

section('spawn_subagent：运行时未就绪时明确报错');

{
	delete globalThis[RUNTIME];
	const app = makeApp();
	const out = await spawnSubagent.run(app, { reason: 't', goal: '无运行时', files: [] });
	check('没有 runtime 时返回 error', typeof out?.error === 'string' && out.error.includes('运行时尚未就绪'), JSON.stringify(out));
	if (previous) setAgentRuntime(previous);
}

section('events：setAgentRuntime 的注销语义');

{
	// 以前 setAgentRuntime 只接受带 run 的对象，传 null 是 no-op：假 runtime
	// 会一直留在 globalThis 上，同进程后面的测试文件（如 progressive 的隐藏工具
	// 清单按 getToolNames 过滤）读到别人的工具表，表现为「单跑全绿、全量必挂」。
	const before = getAgentRuntime();
	setAgentRuntime({ run() {}, getToolNames: () => ['probe_tool'] });
	check('登记后能取回', getAgentRuntime()?.getToolNames?.().includes('probe_tool') === true);
	setAgentRuntime(null);
	check('显式 null 注销全局 runtime', getAgentRuntime() === null, String(getAgentRuntime()));
	if (before) setAgentRuntime(before);
}
