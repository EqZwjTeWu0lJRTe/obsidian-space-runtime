// Agent 引擎：Provider / 工具循环 / 生命周期切面 / 上下文压缩 / 工具函数。
import {
	createAgentRuntime,
	getAgentRuntime,
	prepareAgentRuntime,
	estimateTokens,
	trimText,
	type AgentProvider,
	type AgentProviderRequest,
	type AgentToolDefinition,
} from "../src/kernel/agent";

let failed = 0;
let passed = 0;
function ok(name: string, cond: boolean, detail?: unknown): void {
	if (cond) passed++;
	else {
		failed++;
		console.error(`✗ ${name}${detail === undefined ? "" : ` → ${JSON.stringify(detail)}`}`);
	}
}
function eq(name: string, actual: unknown, expected: unknown): void {
	ok(`${name}（期望 ${JSON.stringify(expected)}）`, JSON.stringify(actual) === JSON.stringify(expected), actual);
}

const written: Record<string, string> = {};
function makeApp() {
	return {
		vault: {
			adapter: {
				exists: async (path: string) => Object.prototype.hasOwnProperty.call(written, path),
				mkdir: async () => undefined,
				write: async (path: string, content: string) => {
					written[path] = content;
				},
				list: async () => ({ files: [], folders: [] }),
			},
		},
	} as never;
}

function snapshot(req: AgentProviderRequest): AgentProviderRequest {
	return JSON.parse(JSON.stringify(req)) as AgentProviderRequest;
}

function makeRuntime() {
	return createAgentRuntime({
		app: makeApp(),
		settings: () => ({ agentApiKey: "k", agentModel: "test-model", agentBaseUrl: "https://example.test/v1" }),
		homeDir: () => "home",
	});
}

function echoTool(seen: { ran: number }): AgentToolDefinition {
	return {
		name: "echo",
		description: "回显 text",
		parameters: { type: "object", properties: { text: { type: "string" } } },
		run: (_app, args) => {
			seen.ran += 1;
			return `echo:${String(args.text)}`;
		},
	};
}

function callEcho(id = "c1"): { id: string; type: "function"; function: { name: string; arguments: string } } {
	return { id, type: "function", function: { name: "echo", arguments: '{"text":"hi"}' } };
}

/* ---------------- 1. 完整循环与切面顺序 ---------------- */
{
	const runtime = makeRuntime();
	const log: string[] = [];
	const requests: AgentProviderRequest[] = [];
	const seen = { ran: 0 };
	let turn = 0;
	const provider: AgentProvider = {
		name: "fake",
		async chat(req) {
			requests.push(snapshot(req));
			turn += 1;
			if (turn === 1) return { content: "", toolCalls: [callEcho()] };
			return { content: "最终答案" };
		},
	};
	runtime.registerProvider(provider);
	runtime.registerTool(echoTool(seen));
	runtime.registerHook("onRequest", (req) => {
		log.push(`onRequest:${req.messages.length}`);
	});
	runtime.registerHook("onChunk", (chunk) => {
		if (chunk.text) log.push(`chunk:${chunk.text}`);
	});
	runtime.registerHook("onToolCall", (call) => {
		log.push(`toolCall:${call.name}`);
	});
	runtime.registerHook("onToolResult", (_call, result) => {
		log.push(`toolResult:${String(result)}`);
		return "REDACTED";
	});

	const result = await runtime.run({ system: "sys", text: "hi", maxSteps: 4 });
	eq("最终内容", result.content, "最终答案");
	eq("正常结束", result.stopped, "done");
	eq("工具执行一次", seen.ran, 1);
	eq("工具结果被 onToolResult 改写", result.messages.find((m) => m.role === "tool")?.content, "REDACTED");
	eq("第二次请求拿到清洗后的工具结果", requests[1]?.messages.find((m) => m.role === "tool")?.content, "REDACTED");
	eq("请求携带工具 schema", requests[0]?.tools[0]?.function.name, "echo");
	eq("切面顺序", log, [
		"onRequest:2",
		"toolCall:echo",
		"toolResult:echo:hi",
		"onRequest:4",
		"chunk:最终答案",
	]);
}

/* ---------------- 2. onToolCall 拦截 ---------------- */
{
	const runtime = makeRuntime();
	const seen = { ran: 0 };
	const requests: AgentProviderRequest[] = [];
	let turn = 0;
	runtime.registerProvider({
		name: "fake",
		async chat(req) {
			requests.push(snapshot(req));
			turn += 1;
			return turn === 1 ? { content: "", toolCalls: [callEcho()] } : { content: "被拒绝后继续" };
		},
	});
	runtime.registerTool(echoTool(seen));
	runtime.registerHook("onToolCall", () => {
		throw new Error("需申请授权");
	});
	const result = await runtime.run({ text: "hi" });
	eq("拦截后工具未执行", seen.ran, 0);
	eq("拦截信息回给模型", JSON.parse(String(requests[1]?.messages.find((m) => m.role === "tool")?.content)).error, "需申请授权");
	eq("轨迹标记 blocked", result.toolCalls[0]?.blocked, true);
	ok("模型仍能继续回答", result.content === "被拒绝后继续");
}

/* ---------------- 3. onRequest 替换消息与工具 ---------------- */
{
	const runtime = makeRuntime();
	const requests: AgentProviderRequest[] = [];
	runtime.registerProvider({
		name: "fake",
		async chat(req) {
			requests.push(snapshot(req));
			return { content: "ok" };
		},
	});
	runtime.registerHook("onRequest", (req) => {
		return {
			messages: [{ role: "system", content: "pruned" }],
			tools: [{ type: "function", function: { name: "injected", parameters: { type: "object", properties: {} } } }],
		};
	});
	await runtime.run({ system: "original", text: "hi" });
	eq("消息被替换", requests[0]?.messages.map((m) => m.content), ["pruned"]);
	eq("工具被替换", requests[0]?.tools[0]?.function.name, "injected");
}

/* ---------------- 4. onCompactNeeded 接管 ---------------- */
{
	const runtime = makeRuntime();
	const requests: AgentProviderRequest[] = [];
	let hookCtx: { estimate?: number; budget?: number } = {};
	runtime.registerProvider({
		name: "fake",
		async chat(req) {
			requests.push(snapshot(req));
			return { content: "ok" };
		},
	});
	runtime.registerHook("onCompactNeeded", (messages, ctx) => {
		hookCtx = { estimate: ctx.estimate, budget: ctx.budget };
		ok("回调收到原始消息", messages.length > 0);
		return [{ role: "system", content: "summary" }];
	});
	await runtime.run({ system: "a".repeat(400), text: "b".repeat(400), tokenBudget: 10 });
	eq("预算触发压缩", (hookCtx.estimate ?? 0) > 10, true);
	eq("预算值传入", hookCtx.budget, 10);
	eq("压缩后的消息进入请求", requests[0]?.messages.map((m) => m.content), ["summary"]);
}

/* ---------------- 5. 技能组进入切面上下文 ---------------- */
{
	const runtime = makeRuntime();
	let groups: string[] = [];
	runtime.registerProvider({ name: "fake", async chat() { return { content: "ok" }; } });
	runtime.registerSkillGroup({ name: "g1", description: "组一", tools: ["echo"] });
	runtime.registerSkillGroup({ name: "g1", tools: ["other"] });
	runtime.registerHook("onRequest", (_req, ctx) => {
		groups = ctx.groups.map((g) => `${g.name}:${g.tools.join(",")}`);
	});
	await runtime.run({ text: "hi" });
	eq("技能组合并去重", runtime.getSkillGroups()[0]?.tools, ["echo", "other"]);
	eq("切面拿到技能组", groups, ["g1:echo,other"]);
}

/* ---------------- 6. 流式 Provider + onChunk ---------------- */
{
	const runtime = makeRuntime();
	const chunks: string[] = [];
	runtime.registerProvider({
		name: "stream",
		chat() {
			return (async function* () {
				yield { type: "text" as const, text: "你" };
				yield { type: "text" as const, text: "好" };
				yield { type: "done" as const, response: { content: "你好" } };
			})();
		},
	});
	runtime.registerHook("onChunk", (chunk) => {
		if (chunk.text) chunks.push(chunk.text);
	});
	const result = await runtime.run({ text: "hi", stream: true });
	eq("流式片段", chunks, ["你", "好"]);
	eq("流式最终内容", result.content, "你好");
}

/* ---------------- 6b. 推理片段与默认 Provider 的 SSE 流式 ---------------- */
{
	const runtime = makeRuntime();
	const chunks: string[] = [];
	const thoughts: string[] = [];
	runtime.registerProvider({
		name: "stream",
		chat() {
			return (async function* () {
				yield { type: "reasoning" as const, text: "先想" };
				yield { type: "text" as const, text: "答" };
				yield { type: "done" as const, response: { content: "答" } };
			})();
		},
	});
	runtime.registerHook("onChunk", (chunk) => {
		if (!chunk.text) return;
		(chunk.reasoning ? thoughts : chunks).push(chunk.text);
	});
	const result = await runtime.run({ text: "hi", stream: true });
	eq("思考片段单独回调", thoughts, ["先想"]);
	eq("正文片段不受思考影响", chunks, ["答"]);
	eq("思考不并入正文", result.content, "答");
}

function sseEvents(events: unknown[]): string {
	return events
		.map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`)
		.join("");
}

function sseResponse(events: unknown[], status = 200): Response {
	return new Response(sseEvents(events), {
		status,
		headers: { "content-type": "text/event-stream; charset=utf-8" },
	});
}

{
	const runtime = makeRuntime();
	const seen = { ran: 0 };
	runtime.registerTool(echoTool(seen));
	const requests: Array<Record<string, unknown>> = [];
	const chunks: string[] = [];
	const thoughts: string[] = [];
	const realFetch = globalThis.fetch;
	let call = 0;
	globalThis.fetch = (async (_url: unknown, init: { body?: string }) => {
		requests.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
		call += 1;
		if (call === 1) {
			return sseResponse([
				{ choices: [{ delta: { reasoning_content: "先检查" } }] },
				{
					choices: [
						{
							delta: {
								tool_calls: [
									{ index: 0, id: "c1", type: "function", function: { name: "echo", arguments: '{"text":' } },
								],
							},
						},
					],
				},
				{ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"hi"}' } }] } }] },
				{ choices: [{ delta: {}, finish_reason: "tool_calls" }] },
				"[DONE]",
			]);
		}
		return sseResponse([
			{ choices: [{ delta: { content: "好" } }] },
			{ choices: [{ delta: { content: "了" } }] },
			{ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } },
			"[DONE]",
		]);
	}) as typeof fetch;
	try {
		runtime.registerHook("onChunk", (chunk) => {
			if (!chunk.text) return;
			(chunk.reasoning ? thoughts : chunks).push(chunk.text);
		});
		const result = await runtime.run({ text: "hi", stream: true, maxSteps: 3 });
		eq("默认 Provider 流式正文", chunks, ["好", "了"]);
		eq("默认 Provider 流式思考", thoughts, ["先检查"]);
		eq("默认 Provider 最终内容", result.content, "好了");
		eq("流式工具调用被拼接并执行", seen.ran, 1);
		eq("流式请求带 stream", requests[0]?.stream, true);
		eq("流式请求带 usage 选项", requests[0]?.stream_options, { include_usage: true });
		eq("流式工具结果回传模型", result.messages.find((m) => m.role === "tool")?.content, "echo:hi");
		eq("流式 usage 被保留", result.usage, { prompt_tokens: 3, completion_tokens: 2 });
	} finally {
		globalThis.fetch = realFetch;
	}
}

{
	const runtime = makeRuntime();
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async () =>
		new Response(JSON.stringify({ choices: [{ message: { content: "服务端没走流" } }] }), {
			status: 200,
			headers: { "content-type": "application/json" },
		})) as typeof fetch;
	try {
		const result = await runtime.run({ text: "hi", stream: true });
		eq("非 SSE 响应按整段处理", result.content, "服务端没走流");
	} finally {
		globalThis.fetch = realFetch;
	}
}

{
	const runtime = makeRuntime();
	const requests: Array<Record<string, unknown>> = [];
	const realFetch = globalThis.fetch;
	let call = 0;
	globalThis.fetch = (async (_url: unknown, init: { body?: string }) => {
		requests.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
		call += 1;
		if (call === 1) {
			return new Response(JSON.stringify({ error: { message: "unknown field stream_options" } }), {
				status: 400,
				headers: { "content-type": "application/json" },
			});
		}
		return sseResponse([{ choices: [{ delta: { content: "兼容" } }] }, "[DONE]"]);
	}) as typeof fetch;
	try {
		const result = await runtime.run({ text: "hi", stream: true });
		eq("stream_options 400 后重试成功", result.content, "兼容");
		eq("首次请求带 stream_options", Boolean(requests[0]?.stream_options), true);
		eq("重试请求去掉 stream_options", "stream_options" in (requests[1] ?? {}), false);
	} finally {
		globalThis.fetch = realFetch;
	}
}

{
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async () => {
		throw new TypeError("Failed to fetch");
	}) as typeof fetch;
	const seen: string[] = [];
	const runtime = createAgentRuntime({
		app: makeApp(),
		settings: () => ({ agentApiKey: "k", agentModel: "test-model", agentBaseUrl: "https://example.test/v1" }),
		homeDir: () => "home",
		request: async () => {
			seen.push("plain");
			return {
				status: 200,
				text: JSON.stringify({ choices: [{ message: { content: "回落到非流式" } }] }),
			};
		},
	});
	try {
		const result = await runtime.run({ text: "hi", stream: true });
		eq("流式不可用时回落非流式", result.content, "回落到非流式");
		eq("回落只发一次普通请求", seen, ["plain"]);
	} finally {
		globalThis.fetch = realFetch;
	}
}

/* ---------------- 7. maxSteps 与未知工具 ---------------- */
{
	const runtime = makeRuntime();
	const seen = { ran: 0 };
	let turn = 0;
	const requests: AgentProviderRequest[] = [];
	runtime.registerProvider({
		name: "fake",
		async chat(req) {
			requests.push(snapshot(req));
			turn += 1;
			if (turn === 1) return { content: "", toolCalls: [{ id: "x", type: "function", function: { name: "nope", arguments: "{}" } }] };
			return { content: "", toolCalls: [callEcho("c2")] };
		},
	});
	runtime.registerTool(echoTool(seen));
	const unknown = await runtime.run({ text: "hi", maxSteps: 1 });
	eq("未知工具回给模型", JSON.parse(String(unknown.messages.find((m) => m.role === "tool")?.content)).error, "未知工具：nope");
	eq("到达上限", unknown.stopped, "max-steps");

	const runtime2 = makeRuntime();
	runtime2.registerProvider({
		name: "fake",
		async chat() {
			return { content: "", toolCalls: [callEcho()] };
		},
	});
	runtime2.registerTool(echoTool(seen));
	const capped = await runtime2.run({ text: "hi", maxSteps: 2 });
	eq("最多两步", capped.toolCalls.length, 2);
	eq("两步后停下", capped.stopped, "max-steps");
}

/* ---------------- 8. Provider 注册与恢复 ---------------- */
{
	const runtime = makeRuntime();
	eq("默认 Provider", runtime.getProviderName(), "openai-compatible");
	const provider: AgentProvider = { name: "mine", async chat() { return { content: "x" }; } };
	const dispose = runtime.registerProvider(provider);
	eq("替换 Provider", runtime.getProviderName(), "mine");
	dispose();
	eq("注销后恢复", runtime.getProviderName(), "openai-compatible");
}

/* ---------------- 9. 工具函数 ---------------- */
{
	eq("空文本 token", estimateTokens(""), 0);
	ok("中文比等长英文更贵", estimateTokens("中文") > estimateTokens("ab"));
	ok("消息统计包含开销", estimateTokens([{ role: "user", content: "hi" }]) >= 4);

	const text = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
	const trimmed = trimText(text, 4);
	eq("裁剪后行数", trimmed.split("\n").length, 4);
	ok("保留开头", trimmed.startsWith("line 1"));
	ok("保留结尾", trimmed.endsWith("line 20"));
	ok("带省略标记", trimmed.includes("已省略"));
	eq("不超限时原样返回", trimText("a\nb", 4), "a\nb");

	const runtime = makeRuntime();
	const pointer = await runtime.utils.toFilePointer("# 标题\n正文", { name: "demo" });
	eq("落盘路径", pointer.path, "home/system/data/agent-cache/demo.md");
	eq("落盘内容", written[pointer.path], "# 标题\n正文");
	eq("预览", pointer.preview, "# 标题\n正文");
	eq("字符数", pointer.chars, 7);
}

/* ---------------- 10. 插件级自举 ---------------- */
{
	const files = ["home/lib/agent-tools/g.js"];
	const modules: Record<string, unknown> = {
		"lib/agent.js": {
			registerAgent: (runtime: ReturnType<typeof createAgentRuntime>) =>
				runtime.registerTool({ name: "homeTool", run: () => "home" }),
		},
		"lib/agent-tools/g.js": {
			default: { name: "grouped", group: "g1", description: "分组工具", run: () => "group" },
		},
	};
	const plugin = {
		app: {
			vault: {
				adapter: {
					exists: async () => true,
					list: async (dir: string) => ({ files: dir.startsWith("home/") ? files : [], folders: [] }),
				},
			},
		},
		settings: { agentApiKey: "k", agentModel: "m", agentBaseUrl: "" },
		loader: {
			importModule: async (spec: string) => {
				if (!(spec in modules)) throw new Error(`missing ${spec}`);
				return modules[spec];
			},
			homeDir: () => "home",
		},
	};
	const runtime = getAgentRuntime(plugin as never);
	await prepareAgentRuntime(plugin as never);
	ok("自举注册 home 工具", runtime.getToolNames().includes("homeTool"));
	ok("自举注册自动发现工具", runtime.getToolNames().includes("grouped"));
	eq("自动技能组", runtime.getSkillGroups().map((g) => g.name), ["g1"]);
	await prepareAgentRuntime(plugin as never);
	eq("重复自举不产生重复组", runtime.getSkillGroups().length, 1);
}

/* ---------------- 11. 注册校验 ---------------- */
{
	const runtime = makeRuntime();
	let threw = false;
	try {
		runtime.registerTool({ name: "bad name", run: () => 1 });
	} catch {
		threw = true;
	}
	ok("非法工具名被拒绝", threw);

	threw = false;
	try {
		// @ts-expect-error 故意传未知切面
		runtime.registerHook("nope", () => undefined);
	} catch {
		threw = true;
	}
	ok("未知切面被拒绝", threw);
}

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
