// plan_done：标记计划图中的一个步骤完成。只有前置都完成 / 跳过的步骤才能标记。

import { getActiveRun } from '../agent/events.js';

export const name = 'plan_done';
export const description =
	'计划图完成步骤：把指定步骤标为 done（step_id）。前置步骤未完成时会被拒绝；全部步骤完成后才能 task_end。';
export const group = 'task';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：这一步具体完成了什么。必填。' },
		step_id: { type: 'string', description: '要完成的步骤 id，如 s2。' },
	},
	required: ['reason', 'step_id'],
	additionalProperties: false,
};

export async function run(app, args, ctx) {
	void app;
	const run = getActiveRun(ctx);
	const lifecycle = run?.lifecycle;
	if (!lifecycle) throw new Error('当前没有可登记的任务运行；plan_done 只能由任务型 Agent 调用。');
	return lifecycle.planDone(args ?? {});
}
