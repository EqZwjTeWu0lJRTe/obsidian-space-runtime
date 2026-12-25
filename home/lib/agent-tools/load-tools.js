// load_tools：渐进式工具加载的入口。
// 不带 tool_name 时列出隐藏工具清单；带 tool_name 时登记 pending，
// 由 onRequest 在下一轮请求末尾追加该工具的 JSON Schema（首轮前缀保持不变）。

import { getActiveRun } from '../agent/events.js';
import { requestToolLoad } from '../agent/progressive-tools.js';

export const name = 'load_tools';
export const description =
	'按需载入隐藏工具：不带 tool_name 返回可载入清单；带 tool_name 时把该工具的 JSON Schema 追加到下一轮请求。常驻工具之外的能力都要先载入再调用。';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么需要这个能力。必填。' },
		tool_name: {
			type: 'string',
			description: '要载入的工具名，如 listFiles / editFile / searchFiles；省略时只返回可载入清单。',
		},
	},
	required: ['reason'],
	additionalProperties: false,
};

export async function run(app, args, ctx) {
	void app;
	const run = getActiveRun(ctx);
	return requestToolLoad(run, args?.tool_name);
}
