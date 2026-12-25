// codemode：在 iframe 沙盒里运行模型写的 JS，只读调用现有工具并过滤结果。
// 沙盒没有 Obsidian API、网络、Node；工具调用走白名单 + sandbox.inspectToolCall + 任务检查。
// 写工具、MCP 工具与 codemode 自身都不开放，避免脚本绕过审批、备份与任务卷宗。

import { getActiveRun, getAgentRuntime } from '../agent/events.js';
import { inspectToolCall } from '../agent/sandbox.js';
import { readTextWithStat } from '../agent/vault-io.js';
import {
	CODEMODE_READ_ONLY_TOOLS,
	formatScriptResult,
	normalizeLimits,
	parseScriptOptions,
	runScriptInIframe,
	trimRawRead,
	validateScriptSource,
} from '../agent/codemode.js';

export const name = 'codemode';
export const group = 'agent';
export const description = [
	'在隔离沙盒里运行一段 JS，把大量只读工具调用合并成一次分析。',
	'脚本里可用 Promise.all 并行调用 tools.readFile / tools.listFiles / tools.searchFiles / tools.readCurrentNote / tools.findBestMatch / tools.use_skill（tools.available 返回完整白名单；其他工具名是 undefined）；用 text(value) 或 return 返回结果（text 同时返回字符串，可继续 .split / .slice），用 console.log 记录过程。',
	'tools.readFile 在脚本里返回原始正文（不带行号与文件头，可直接解析）；默认最多 20000 字符，可用 { path, maxChars } 调整。',
	'只有输出会回到对话，因此先在脚本里过滤、统计、截取，不要直接把大段原文扔回来。',
	'沙盒无 Obsidian API、无网络、无 Node，不能写文件、不能调用 MCP 或其他 Agent。',
	'首行可写 // @options: {"timeout_ms":30000,"max_output_chars":10000,"max_calls":60}；默认 30 秒 / 10000 字符 / 60 次调用。',
].join('\n');

export const parameters = {
	type: 'object',
	properties: {
		reason: {
			type: 'string',
			description: '调用意图：为什么需要脚本，想从哪些文件里得到什么结论。必填。',
		},
		source: {
			type: 'string',
			description:
				'要执行的 JS 源码。顶层可用 await 与 return；调用 tools.<工具名>(args) 返回工具结果。text(value) 把结果写入输出并返回字符串，可直接继续处理；console.log 只记过程。第一行可写 // @options: {...}。',
		},
	},
	required: ['reason', 'source'],
	additionalProperties: false,
};

/** 脚本要的是可解析的正文；沙盒里的 readFile 因此不经过展示渲染层。 */
async function readRaw(app, args) {
	const path = String(args?.path ?? '').trim();
	if (!path) throw new Error('沙盒里的 readFile 需要 path');
	const { text } = await readTextWithStat(app, path);
	return trimRawRead(text, args?.maxChars);
}

export async function run(app, args, ctx) {
	try {
		const parsed = parseScriptOptions(args?.source);
		const limits = normalizeLimits(parsed.options);
		validateScriptSource(parsed.source, limits);

		const runtime = getAgentRuntime();
		if (!runtime || typeof runtime.runTool !== 'function') {
			return '脚本失败：Agent 运行时未就绪，请稍后重试。';
		}
		const current = getActiveRun(ctx);

		const callTool = async (toolName, toolArgs) => {
			const tool = String(toolName ?? '').trim();
			if (!CODEMODE_READ_ONLY_TOOLS.includes(tool)) {
				throw new Error(
					`codemode 的只读沙盒不开放「${tool || '(空工具名)'}」（写工具、MCP 与 codemode 自身都不可用）。可用：${CODEMODE_READ_ONLY_TOOLS.join(' / ')}`,
				);
			}
			const verdict = inspectToolCall(tool, toolArgs, { readOnly: true });
			if (!verdict.ok) throw new Error(verdict.message);
			const blocked = current?.lifecycle?.checkTool?.({ name: tool, args: toolArgs });
			if (blocked) throw new Error(blocked);
			if (ctx?.signal?.aborted) throw new Error('已取消');
			if (tool === 'readFile') return await readRaw(app, toolArgs);
			return await runtime.runTool(tool, toolArgs ?? {}, { signal: ctx?.signal });
		};

		const result = await runScriptInIframe({
			source: parsed.source,
			options: limits,
			callTool,
			signal: ctx?.signal,
		});
		return formatScriptResult(result, limits);
	} catch (err) {
		return `脚本失败：${err?.message ?? String(err)}`;
	}
}
