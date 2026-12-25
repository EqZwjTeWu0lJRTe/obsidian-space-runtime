// 轻问答收尾与真实用量压缩：不拉起模型，只验证收尾分支与阈值来源。

import { createVaultAgent } from '../../lib/agent/index.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

function usageRuntime(content, options = {}) {
	const state = { calls: 0, quickCalls: 0 };
	const runtime = {
		run: async (input) => {
			state.calls += 1;
			const messages = [...(input.messages ?? [])];
			if (input.text) messages.push({ role: 'user', content: input.text });
			messages.push({ role: 'assistant', content });
			return {
				content,
				messages,
				toolCalls: [],
				usage: options.usage ?? { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
				stopped: 'done',
			};
		},
		tools: async () => ['readFile', 'task_start', 'task_end', 'load_tools'],
		quick: async () => {
			state.quickCalls += 1;
			return '压缩摘要';
		},
		utils: {
			estimateTokens: (value) => {
				if (typeof value === 'string') return Math.ceil(value.length / 4);
				const list = Array.isArray(value) ? value : [];
				return list.reduce((sum, message) => sum + Math.ceil(String(message?.content ?? '').length / 4), 0);
			},
			toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
		},
	};
	return { runtime, state };
}

function factsOf(app) {
	const now = new Date();
	const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
	return (app.vault.adapter.files.get(`home/system/memory/facts/facts-${monthKey}-agent.jsonl`) ?? '')
		.trim()
		.split('\n')
		.filter(Boolean);
}

section('轻问答：跳过反思回合');

{
	const app = makeApp();
	const { runtime, state } = usageRuntime('好的，今天有两项安排。');
	const agent = createVaultAgent({ app, agent: runtime }, { maxSteps: 1, autoCompactRatio: 0 });
	const events = [];
	agent.subscribe((event) => events.push(event));
	await agent.prompt('今天有什么安排');
	const end = events.find((event) => event.type === 'task-end');
	check('只调用一次模型', state.calls === 1, `calls=${state.calls}`);
	check('没有进入反思阶段', !events.some((event) => event.type === 'reflection-start'), events.map((event) => event.type).join(','));
	check('自动收尾带 light 标记', end?.auto === true && end?.light === true, JSON.stringify(end));
	check('轻问答照常写任务记录', factsOf(app).some((line) => line.includes('"task_start"')) && factsOf(app).some((line) => line.includes('"task_end"')), `rows=${factsOf(app).length}`);
}

section('任务记录累计 token 用量');

{
	const app = makeApp();
	const { runtime } = usageRuntime('好的。');
	const agent = createVaultAgent({ app, agent: runtime }, { maxSteps: 1, autoCompactRatio: 0 });
	const events = [];
	agent.subscribe((event) => events.push(event));
	await agent.prompt('你好');
	const end = events.find((event) => event.type === 'task-end');
	check('task-end 事件带用量', end?.record?.usage?.total === 105, JSON.stringify(end?.record?.usage));
	const rows = factsOf(app)
		.map((line) => {
			try {
				return JSON.parse(line);
			} catch {
				return null;
			}
		})
		.filter(Boolean);
	const record = rows.filter((row) => row.type === 'task_end').pop();
	check(
		'task_end 记录落盘用量',
		record?.usage?.prompt === 100 && record?.usage?.completion === 5 && record?.usage?.total === 105,
		JSON.stringify(record?.usage),
	);
}

section('长回复仍走反思');

{
	const app = makeApp();
	const { runtime, state } = usageRuntime('答'.repeat(700));
	const agent = createVaultAgent({ app, agent: runtime }, { maxSteps: 1, autoCompactRatio: 0 });
	const events = [];
	agent.subscribe((event) => events.push(event));
	await agent.prompt('写一段长说明');
	check('反思回合被调用', state.calls === 2, `calls=${state.calls}`);
	check('发出反思开始事件', events.some((event) => event.type === 'reflection-start'), events.map((event) => event.type).join(','));
	check('没有误标为轻问答', !events.some((event) => event.type === 'task-end' && event.light === true), '');
}

section('空闲压缩：优先使用真实用量');

{
	const app = makeApp();
	// 字符估算远低于真实 prompt（约 5k vs 40k），只靠估算不会触发 60% 阈值。
	const { runtime, state } = usageRuntime('答'.repeat(20000), {
		usage: { prompt_tokens: 40000, completion_tokens: 100, total_tokens: 40100 },
	});
	const agent = createVaultAgent(
		{ app, agent: runtime },
		{
			maxSteps: 1,
			tokenBudget: 28000,
			autoCompactRatio: 0.6,
			autoCompactKeepTokens: 1000,
			keepRecentTokens: 1000,
			autoCompactIntervalMs: 0,
		},
	);
	const events = [];
	agent.subscribe((event) => events.push(event));
	await agent.prompt('第一轮');
	await new Promise((resolve) => setTimeout(resolve, 20));
	await agent.prompt('第二轮');
	await new Promise((resolve) => setTimeout(resolve, 30));
	const compaction = events.find((event) => event.type === 'compaction' && event.reason === 'idle');
	check('真实用量越过阈值后压缩', Boolean(compaction), events.map((event) => event.type).join(','));
	check('压缩调用了摘要模型', state.quickCalls >= 1, `quick=${state.quickCalls}`);
}

section('空闲压缩：system 与工具 schema 不计入对话阈值');

{
	const app = makeApp();
	// 真实 prompt 20k 里大部分是 system + 工具 schema；对话本身远未到 60%，不应压缩。
	const { runtime } = usageRuntime('答'.repeat(6000), {
		usage: { prompt_tokens: 18000, completion_tokens: 100, total_tokens: 18100 },
	});
	const agent = createVaultAgent(
		{ app, agent: runtime },
		{
			maxSteps: 1,
			tokenBudget: 28000,
			autoCompactRatio: 0.6,
			autoCompactKeepTokens: 1000,
			keepRecentTokens: 1000,
			autoCompactIntervalMs: 0,
		},
	);
	const events = [];
	agent.subscribe((event) => events.push(event));
	await agent.prompt('第一轮');
	await new Promise((resolve) => setTimeout(resolve, 20));
	await agent.prompt('第二轮');
	await new Promise((resolve) => setTimeout(resolve, 30));
	const metrics = agent.metrics;
	const compaction = events.find((event) => event.type === 'compaction' && event.reason === 'idle');
	check(
		'固定开销不挤占对话预算',
		!compaction && metrics.lastUsage?.prompt === 18000 && metrics.systemTokens + metrics.toolTokens > 0,
		JSON.stringify({ compaction: Boolean(compaction), metrics }),
	);
}

section('关闭轻问答后回到反思');

{
	const app = makeApp();
	const { runtime, state } = usageRuntime('好的。');
	const agent = createVaultAgent({ app, agent: runtime }, { maxSteps: 1, autoCompactRatio: 0, lightTurns: false });
	await agent.prompt('你好');
	check('lightTurns=false 仍走反思', state.calls === 2, `calls=${state.calls}`);
}
