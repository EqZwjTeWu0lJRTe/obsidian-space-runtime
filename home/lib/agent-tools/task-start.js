// task_start：开工登记。强制主 Agent 在动笔/改文件前填写目标与计划。
// 可先 readFile / listFiles 探查，或用 askApproval 询问用户；正式写入前必须调用本工具。

import { getActiveRun } from '../agent/events.js';

export const name = 'task_start';
export const description =
	'开工登记：填写 goal（一句话目标）与 plan / steps（2–4 步执行计划）。steps 可声明依赖，形成有向无环图；写文件前必须先调用。';
export const group = 'task';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么现在开工。必填。' },
		goal: { type: 'string', description: '一句话目标（具体、可验收）' },
		plan: {
			description: '线性执行计划（旧格式），按顺序的 2–4 步；与 steps 二选一。',
			anyOf: [
				{ type: 'array', items: { type: 'string' } },
				{ type: 'string' },
			],
		},
		steps: {
			type: 'array',
			description:
				'DAG 计划步骤，2–4 步。id 可省略（自动 s1/s2…）；dependsOn 写前置步骤 id，省略表示可立即执行。顺序步骤请显式写依赖。',
			items: {
				type: 'object',
				properties: {
					id: { type: 'string', description: '步骤 id，如 s1；省略自动编号' },
					text: { type: 'string', description: '这一步要做什么（可验收）' },
					dependsOn: {
						type: 'array',
						description: '前置步骤 id 列表；为空表示无前置',
						items: { type: 'string' },
					},
				},
				required: ['text'],
				additionalProperties: false,
			},
		},
		plan_mode: {
			type: 'string',
			enum: ['auto', 'linear', 'dag'],
			description: '计划模式：auto 默认（字符串计划=线性，steps=图）；linear 强制串行；dag 保留显式依赖。',
		},
		difficulty: { type: 'string', description: '难度：简单 / 中等 / 困难（可选）' },
		thread: {
			type: 'string',
			description:
				'线程 ID（可选）：跨会话延续同一件事时，填上一轮的会话 ID 或任务 ID，便于把相关任务串起来；留空默认当前会话。',
		},
	},
	required: ['reason', 'goal'],
	anyOf: [{ required: ['plan'] }, { required: ['steps'] }],
	additionalProperties: false,
};

export async function run(app, args, ctx) {
	void app;
	const run = getActiveRun(ctx);
	const lifecycle = run?.lifecycle;
	if (!lifecycle) throw new Error('当前没有可登记的任务运行；task_start 只能由任务型 Agent 调用。');
	return lifecycle.start(args ?? {});
}
