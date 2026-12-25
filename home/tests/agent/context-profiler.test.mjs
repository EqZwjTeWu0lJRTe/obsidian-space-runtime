// 上下文剖析：四段 token 拆分、任务内步号、单步增量、告警与 JSONL 读回。

import {
	loadContextProfile,
	listProfileTasks,
	profileRequest,
	resetContextProfiler,
	subscribeContextProfiles,
} from '../../lib/agent/context-profiler.js';
import { contextProfilePath, readJsonLines } from '../../lib/memory/paths.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

const runtime = {
	utils: {
		estimateTokens(value) {
			if (Array.isArray(value)) {
				return value.reduce((sum, message) => sum + String(message?.content ?? '').length + 8, 0);
			}
			return String(value ?? '').length;
		},
	},
};

const tool = {
	type: 'function',
	function: {
		name: 'readFile',
		description: '读文件',
		parameters: { type: 'object', properties: { path: { type: 'string' } } },
	},
};

const baseMessages = [
	{ role: 'system', content: '规则'.repeat(10) },
	{ role: 'user', content: '开始' },
	{
		role: 'assistant',
		content: '好的',
		tool_calls: [
			{
				id: 'c1',
				type: 'function',
				function: { name: 'readFile', arguments: JSON.stringify({ path: 'a.md' }) },
			},
		],
	},
	{ role: 'tool', tool_call_id: 'c1', content: '字'.repeat(600) },
];

section('上下文剖析 · 四段拆分与落盘');
{
	resetContextProfiler();
	const app = makeApp();
	let notifications = 0;
	const off = subscribeContextProfiles(() => {
		notifications += 1;
	});
	const run = {
		app,
		taskId: 'task-1',
		sessionId: 'sess-1',
		goal: '测试上下文剖析',
		tokenBudget: 64000,
	};

	const first = await profileRequest({
		runtime,
		run,
		messages: baseMessages,
		tools: [tool],
		step: 3,
		now: Date.parse('2026-11-01T10:00:00Z'),
	});
	const toolsText = JSON.stringify([tool]);
	check('首步 system token', first.breakdown.system === 28, String(first.breakdown.system));
	check('首步历史对话 token', first.breakdown.history_convo === 20, String(first.breakdown.history_convo));
	check('首步工具结果 token', first.breakdown.tool_results === 608, String(first.breakdown.tool_results));
	check('首步工具 schema token', first.breakdown.tools === toolsText.length, String(first.breakdown.tools));
	check(
		'总 token 等于四段之和',
		first.total_tokens ===
			first.breakdown.system + first.breakdown.tools + first.breakdown.history_convo + first.breakdown.tool_results,
		String(first.total_tokens),
	);
	check('首步增量等于组成', first.delta.system === 28 && first.delta.tool_results === 608, JSON.stringify(first.delta));
	check('首步步号从 1 开始', first.step === 1 && first.kernel_step === 3, `${first.step}/${first.kernel_step}`);
	check('首步无告警', first.warnings.length === 0, first.warnings.join(','));
	check('工具明细带名称与路径', first.detail.tool_results[0]?.name === 'readFile' && first.detail.tool_results[0]?.path === 'a.md', JSON.stringify(first.detail.tool_results[0]));
	check('记录写入 JSONL', (await readJsonLines(app, contextProfilePath(app))).length === 1, '');
	check('订阅收到首步', notifications === 1, String(notifications));

	const secondMessages = [
		...baseMessages,
		{
			role: 'assistant',
			content: '',
			tool_calls: [
				{
					id: 'c2',
					type: 'function',
					function: { name: 'searchFiles', arguments: JSON.stringify({ path: 'b.md' }) },
				},
			],
		},
		{ role: 'tool', tool_call_id: 'c2', content: '字'.repeat(5600) },
	];
	const second = await profileRequest({
		runtime,
		run,
		messages: secondMessages,
		tools: [tool],
		step: 1,
		now: Date.parse('2026-11-01T10:00:05Z'),
	});
	check('第二步步号连续', second.step === 2, String(second.step));
	check('工具结果单步暴涨告警', second.warnings.includes('tool-results-spike'), second.warnings.join(','));
	check('增量只记本步新增', second.delta.tool_results === 5608, String(second.delta.tool_results));
	check(
		'总增量等于各段增量',
		second.delta.total ===
			second.delta.system + second.delta.tools + second.delta.history_convo + second.delta.tool_results,
		String(second.delta.total),
	);

	const changedSystem = secondMessages.map((message) =>
		message.role === 'system' ? { ...message, content: '新规则'.repeat(10) } : message,
	);
	const third = await profileRequest({
		runtime,
		run,
		messages: changedSystem,
		tools: [tool],
		step: 2,
		now: Date.parse('2026-11-01T10:00:10Z'),
	});
	check('system 变化触发前缀破坏', third.warnings.includes('prefix-system-change'), third.warnings.join(','));
	check('前缀指纹记录 system 与 tools', Boolean(third.prefix.system) && Boolean(third.prefix.tools), JSON.stringify(third.prefix));

	const rows = await loadContextProfile(app, 'task-1');
	check('按任务读回三条', rows.length === 3 && rows.map((row) => row.step).join(',') === '1,2,3', rows.map((row) => row.step).join(','));
	const tasks = await listProfileTasks(app);
	check('任务清单聚合', tasks.length === 1 && tasks[0].taskId === 'task-1' && tasks[0].calls === 3, JSON.stringify(tasks[0]));
	check('任务清单保留目标', tasks[0].goal === '测试上下文剖析', tasks[0].goal);
	off();
	check('取消订阅后不再通知', notifications === 3, String(notifications));
}

section('上下文剖析 · 跳过与任务隔离');
{
	resetContextProfiler();
	const app = makeApp();
	const run = { app, taskId: 'task-a', sessionId: 'sess-a', goal: '隔离' };
	// task-a 的时间也要写死：之前用真实时钟，跑在 11:00Z 之后时排序会把 task-a 排到前面。
	await profileRequest({
		runtime,
		run,
		messages: baseMessages,
		tools: [tool],
		now: Date.parse('2026-11-01T10:00:00Z'),
	});

	const subagent = await profileRequest({
		runtime,
		run: { ...run, subagent: true },
		messages: baseMessages,
		tools: [tool],
	});
	const reflecting = await profileRequest({
		runtime,
		run: { ...run, lifecycle: { reflecting: true } },
		messages: baseMessages,
		tools: [tool],
	});
	check('子 Agent 跳过剖析', subagent === null, String(subagent));
	check('反思回合跳过剖析', reflecting === null, String(reflecting));
	check('跳过时不写记录', (await loadContextProfile(app, 'task-a')).length === 1, '');

	const other = await profileRequest({
		runtime,
		run: { app, taskId: 'task-b', sessionId: 'sess-b', goal: '另一个任务' },
		messages: baseMessages,
		tools: [tool],
		now: Date.parse('2026-11-01T11:00:00Z'),
	});
	check('新任务步号重新开始', other.step === 1, String(other.step));
	check('新任务首步无告警', other.warnings.length === 0, other.warnings.join(','));
	const tasks = await listProfileTasks(app);
	check('两个任务分开聚合', tasks.length === 2 && tasks[0].taskId === 'task-b', tasks.map((task) => task.taskId).join(','));

	// 首步没有上一步可比，历史里已有的工具结果不算「单步暴涨」。
	const heavy = await profileRequest({
		runtime,
		run: { app, taskId: 'task-heavy', sessionId: 'sess-heavy', goal: '首步已有大量工具结果' },
		messages: [
			...baseMessages,
			{
				role: 'assistant',
				content: '',
				tool_calls: [
					{
						id: 'c9',
						type: 'function',
						function: { name: 'searchFiles', arguments: JSON.stringify({ path: 'c.md' }) },
					},
				],
			},
			{ role: 'tool', tool_call_id: 'c9', content: '字'.repeat(9000) },
		],
		tools: [tool],
		now: Date.parse('2026-11-01T12:00:00Z'),
	});
	check(
		'首步大量工具结果不报暴涨',
		!heavy.warnings.includes('tool-results-spike') && heavy.delta.tool_results >= 9000,
		`${heavy.warnings.join(',')} / ${heavy.delta.tool_results}`,
	);
}

section('上下文剖析 · 固定开销归因');
{
	resetContextProfiler();
	const app = makeApp();
	const system = [
		'你是助手。',
		'',
		'<rules>',
		'- 规则一',
		'</rules>',
		'',
		'<project_context>',
		'<project_instructions path="AGENTS.md">',
		'项目说明',
		'</project_instructions>',
		'',
		'<project_instructions path=".claude/CLAUDE.md">',
		'规则文件',
		'</project_instructions>',
		'</project_context>',
		'',
		'<cognition_slice>',
		'认知切片正文',
		'</cognition_slice>',
		'',
		'<skills>',
		'技能索引正文',
		'</skills>',
	].join('\n');
	const bigTool = {
		type: 'function',
		function: { name: 'writeFile', description: '写'.repeat(80), parameters: { type: 'object' } },
	};
	const record = await profileRequest({
		runtime,
		run: { app, taskId: 'task-attrib', sessionId: 'sess-attrib', goal: '归因' },
		messages: [{ role: 'system', content: system }, { role: 'user', content: '开始' }],
		tools: [tool, bigTool],
		now: Date.parse('2026-11-01T13:00:00Z'),
	});
	const parts = record.detail.system_parts;
	const labels = parts.map((item) => item.label);
	check('归因拆出规则', labels.includes('规则'), labels.join(','));
	check(
		'项目上下文按文件拆开',
		labels.includes('项目上下文 · AGENTS.md') && labels.includes('项目上下文 · .claude/CLAUDE.md'),
		labels.join(','),
	);
	check('归因拆出认知切片与技能索引', labels.includes('认知切片') && labels.includes('技能索引'), labels.join(','));
	check('归因带前导语', labels.includes('preamble'), labels.join(','));
	check(
		'归因按 token 倒序',
		parts.every((item, index) => index === 0 || parts[index - 1].tokens >= item.tokens),
		parts.map((item) => item.tokens).join(','),
	);
	check('纯包装标签不单独成行', !labels.includes('project_context') && !labels.includes('skills'), labels.join(','));
	const schemaParts = record.detail.tool_schema_parts;
	check('工具 schema 逐个归因', schemaParts.length === 2, JSON.stringify(schemaParts));
	check(
		'最大的工具 schema 排第一',
		schemaParts[0].name === 'writeFile' && schemaParts[0].tokens > schemaParts[1].tokens,
		JSON.stringify(schemaParts),
	);
	check(
		'归因总量不超过 system 总量',
		parts.reduce((sum, item) => sum + item.tokens, 0) <= record.breakdown.system,
		`${parts.reduce((sum, item) => sum + item.tokens, 0)} / ${record.breakdown.system}`,
	);
}
