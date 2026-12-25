// plan_select：从多个已就绪步骤里选定当前执行步骤。
// 只在计划图出现分叉、写操作被拦截时使用；线性计划会自动选中唯一步骤。

import { getActiveRun } from '../agent/events.js';

export const name = 'plan_select';
export const description =
	'计划图选择步骤：当多个步骤同时就绪时，指定当前要执行的那一步（step_id）。写操作被拦截时会提示使用。';
export const group = 'task';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么现在执行这一步。必填。' },
		step_id: { type: 'string', description: '要选中的步骤 id，如 s2；用 task_start 返回的 planNodes 查看。' },
	},
	required: ['reason', 'step_id'],
	additionalProperties: false,
};

export async function run(app, args, ctx) {
	void app;
	const run = getActiveRun(ctx);
	const lifecycle = run?.lifecycle;
	if (!lifecycle) throw new Error('当前没有可登记的任务运行；plan_select 只能由任务型 Agent 调用。');
	return lifecycle.planSelect(args ?? {});
}
