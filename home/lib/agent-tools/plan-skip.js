// plan_skip：跳过计划图中的一个步骤。后继会继续被阻塞，直到其余前置满足。

import { getActiveRun } from '../agent/events.js';

export const name = 'plan_skip';
export const description =
	'计划图跳过步骤：说明原因后把指定步骤标为 skipped（step_id）。跳过不是完成，后继步骤仍要等其余前置。';
export const group = 'task';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么跳过这一步。必填。' },
		step_id: { type: 'string', description: '要跳过的步骤 id，如 s2。' },
		note: { type: 'string', description: '跳过原因（可选，会写进计划状态）' },
	},
	required: ['reason', 'step_id'],
	additionalProperties: false,
};

export async function run(app, args, ctx) {
	void app;
	const run = getActiveRun(ctx);
	const lifecycle = run?.lifecycle;
	if (!lifecycle) throw new Error('当前没有可登记的任务运行；plan_skip 只能由任务型 Agent 调用。');
	return lifecycle.planSkip(args ?? {});
}
