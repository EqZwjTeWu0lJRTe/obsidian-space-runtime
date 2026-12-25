// task_end：收尾反思。主循环准备输出最终文本时由系统拦截，只允许调用本工具。
// 反思必须诚实：写清报错、哪里不全面、是否违背基础规则。
// Schema 每个请求都要随 tools 发出，描述保持紧凑；字段与标签语义不删。

import { getActiveRun } from '../agent/events.js';

export const name = 'task_end';
export const description =
	'收尾反思，任务结束前必须调用。填写 magnitude / summary / errors / reflection / evolution_feedback，返回任务状态。';
export const group = 'task';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么现在结束。必填。' },
		magnitude: {
			type: 'string',
			enum: ['micro', 'minor', 'medium', 'major'],
			description: 'micro=纯问答；minor=小步无报错；medium=多步骤/返工；major=重大失败或大范围改动。',
		},
		summary: { type: 'string', description: '一句话：做了什么、结果如何' },
		errors: {
			type: 'array',
			description:
				'报错或异常，没有填 []。每项 {tag, detail}；tag 取标签 id，不合适填 unknown：tool.reason_missing tool.not_loaded tool.schema_mismatch tool.timeout tool.permission path.not_found edit.anchor_mismatch mcp.connect task.no_end context.overflow logic.incomplete rule.violation env.platform',
			items: {
				type: 'object',
				properties: {
					tag: { type: 'string', description: '错误标签 id，不合适填 unknown' },
					detail: { type: 'string', description: '具体症状（工具/输入/返回）' },
				},
				required: ['tag', 'detail'],
				additionalProperties: false,
			},
		},
		reflection: { type: 'string', description: '哪里不全面、可否更好、是否违背基础规则' },
		evolution_feedback: {
			type: 'array',
			description: '工具与环境改进建议；没有填 []。',
			items: {
				type: 'object',
				properties: {
					type: {
						type: 'string',
						enum: ['tool_issue', 'suggested_tool', 'environment'],
						description: 'tool_issue=工具不好用；suggested_tool=缺新工具；environment=环境局限',
					},
					tool: { type: 'string', description: '相关现有工具名' },
					name: { type: 'string', description: '新工具名（suggested_tool 时填）' },
					parameters: { type: 'string', description: '建议参数，如 "path: string, limit?: number"' },
					purpose: { type: 'string', description: '新工具用途' },
					detail: { type: 'string', description: '不足或改进建议' },
				},
				required: ['type', 'detail'],
				additionalProperties: false,
			},
		},
	},
	required: ['reason', 'magnitude', 'summary', 'errors', 'reflection', 'evolution_feedback'],
	additionalProperties: false,
};

export async function run(app, args, ctx) {
	void app;
	const run = getActiveRun(ctx);
	const lifecycle = run?.lifecycle;
	if (!lifecycle) throw new Error('当前没有可收尾的任务运行；task_end 只能由任务型 Agent 调用。');
	return lifecycle.finish(args ?? {});
}
