// create_agent_tool：安全自举。把一段纯 JS 包装成标准工具，写入 home/lib/agent-tools/，
// 并立即注册到当前 runtime；随后强制存档、注入「已安装」系统提示，让本轮继续执行。
// 连续 3 次执行失败会被 generated-tools.js 自动回滚。

import { getActiveRun, getAgentRuntime } from '../agent/events.js';
import { saveCheckpoint } from '../agent/checkpoint.js';
import {
	compileToolCode,
	generatedToolPath,
	installGeneratedTool,
	listGeneratedTools,
	normalizeToolSchema,
	removeGeneratedTool,
	validateToolName,
} from '../agent/generated-tools.js';
import { markArchitectureRepaired } from '../agent/evolve/architecture.js';
import { beginGeneratedToolSurgery } from '../agent/tool-surgery.js';

export const name = 'create_agent_tool';
export const description =
	'安全自举：创建、修正或删除一个 Vault Agent 工具（纯 JS，写入 home/lib/agent-tools/）。函数体运行在 async 上下文，顶层可直接 await；api.readText / writeText / list / exists 返回 Promise。写入前先做语法自测；成功后立即注册、强制存档并继续本轮任务。修正生成工具用 overwrite=true 或相同的 repair_id；删除生成工具用 remove=true。工具代码只能用注入的 api（app / vault / adapter / readText / writeText / requestUrl 等），不得 require / import / eval / 访问 document / window / app.plugins。连续 3 次失败会自动回滚。';
export const group = 'agent';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么需要创建或修正这个工具。必填。' },
		tool_name: {
			type: 'string',
			description: '工具名：3–48 位小写字母、数字、下划线，字母开头，如 word_count',
		},
		description: { type: 'string', description: '给模型看的一句话工具说明，包含输入与返回结构' },
		parameters_schema: {
			type: 'object',
			description: 'OpenAI JSON Schema（type 为 object）；reason 会自动补进 required',
		},
		js_code: {
			type: 'string',
			description:
				'工具函数体：运行在 async 上下文，顶层可直接 await；api.readText / writeText / list / exists 返回 Promise，必须 await。可用 api 与 args，直接 return 结果（对象或字符串）。不能写 import / require / eval，不要访问 window / document / app.plugins。',
		},
		overwrite: {
			type: 'boolean',
			description: '覆盖已有的生成工具时设为 true；内置工具与手写工具一律拒绝覆盖。',
		},
		repair_id: {
			type: 'string',
			description: '架构修复待办里的 repair_id；与已有生成工具的 repairId 相同时可直接修正它。修好后系统会关闭对应待办。',
		},
		remove: {
			type: 'boolean',
			description: '删除一个已有的生成工具（配合 tool_name）；内置 / 手写工具拒绝删除。删除时无需 description / parameters_schema / js_code。',
		},
		confidence: { type: 'number', description: '对这次创建 / 修正 / 删除的置信度（0–1）。' },
	},
	required: ['reason', 'tool_name'],
	additionalProperties: false,
};

async function run(app, args, ctx) {
	const runState = getActiveRun(ctx);
	const repairId = String(args?.repair_id ?? '').trim();
	const requested = String(args?.tool_name ?? '').trim();
	// 先确认同名工具是不是我们自己生成的：只有生成工具允许通过 overwrite / repair_id 修正或删除。
	const knownList = await listGeneratedTools(app);
	const known = knownList.find((item) => item.name === requested);
	const repairMatch = Boolean(repairId && known?.repairId === repairId);
	const allowExisting = args?.overwrite === true || repairMatch;

	if (args?.remove === true) {
		// 删除前把工具文件与清单写进手术日志；删除后若导入失败可整笔恢复。
		if (known) {
			await beginGeneratedToolSurgery(app, runState, { toolName: requested, action: 'remove' }).catch((err) => {
				console.warn('[agent-tools] 删除前快照失败', err);
			});
		}
		const removed = await removeGeneratedTool(app, { name: requested, run: runState });
		return {
			ok: true,
			tool: removed.name,
			removed: true,
			file: removed.file,
			hint: `生成工具 ${removed.name} 已删除；当前会话内也不能再调用。需要时可用同一个名字重新创建。`,
		};
	}

	// 先按运行时实际注册名判断：内置 / 手写工具（如 readFile）不一定符合生成工具命名，
	// 直接给出「不能覆盖」比报格式错误更准确。
	const runtime = getAgentRuntime();
	if (!known && runtime?.getToolNames) {
		const live = new Set(runtime.getToolNames());
		if (live.has(requested)) throw new Error(`工具名已存在：${requested}；内置或手写工具不能覆盖`);
	}
	const toolName = validateToolName(requested, { allowExisting });
	const description = String(args?.description ?? '').trim();
	if (!description) throw new Error('create_agent_tool 需要 description');
	const schema = normalizeToolSchema(args?.parameters_schema);
	const code = compileToolCode(args?.js_code);

	// 安装 / 覆盖前先写手术日志：工具文件与清单都能按日志整笔回滚。
	await beginGeneratedToolSurgery(app, runState, {
		toolName,
		action: allowExisting ? 'overwrite' : 'create',
	}).catch((err) => {
		console.warn('[agent-tools] 安装前快照失败', err);
	});

	const installed = await installGeneratedTool(app, {
		name: toolName,
		description,
		parameters: schema,
		code,
		overwrite: allowExisting,
		repairId,
		run: runState,
	});

	// 暂停与快照：工具刚装上、任务状态最干净，先写一份断点供崩溃恢复。
	if (runState) {
		try {
			await saveCheckpoint(runState, { id: ctx?.call?.id, text: JSON.stringify({ tool: toolName }) });
		} catch (err) {
			console.warn('[agent-tools] 安装后存档失败', err);
		}
		// 下一轮请求把系统提示追加到 system 消息尾部，模型知道可以继续。
		if (!Array.isArray(runState.pendingNotes)) runState.pendingNotes = [];
		runState.pendingNotes.push(
			`[系统] 你的新工具 ${toolName} 已安装完成，请继续。下一步直接调用 ${toolName}（Schema 已追加到工具列表末尾）；不要重复创建。`,
		);
	}

	if (repairId) {
		await markArchitectureRepaired(app, {
			repairId,
			toolName,
			note: description,
		}).catch((err) => {
			console.warn('[agent-tools] 关闭架构修复待办失败', err);
		});
	}

	return {
		ok: true,
		tool: toolName,
		file: installed.file,
		backup: installed.backup || null,
		registered: installed.registered,
		syntax: 'passed',
		repairId: repairId || null,
		hint: `工具已写入 ${generatedToolPath(app, toolName)} 并注册；语法自测通过。下一轮可直接调用；连续 3 次失败会自动回滚。`,
	};
}

export default { name, description, group, parameters, run };
