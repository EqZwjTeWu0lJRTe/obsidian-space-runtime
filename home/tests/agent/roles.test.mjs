// 角色运行器与副角色只读工具：子 Agent 绑定 / 快速回退 / 独立端点 / 目录隔离 / 证据核对。
// 模型调用全部由假 runtime 或假 fetch 接管，不联网、不碰真实 Vault。

import { runRole } from '../../lib/agent/roles.js';
import { runCritic } from '../../lib/agent/evolve/review.js';
import { bindRunSignal, getActiveRun } from '../../lib/agent/events.js';
import {
	CRITIC_TOOL_NAMES,
	READ_TASK_RECORD,
	ROLE_TOOL_DEFS,
	SEARCH_COGNITION_NODES,
	isRoleTool,
	registerRoleTools,
} from '../../lib/agent/role-tools.js';
import {
	captureToolCatalog,
	hiddenTools,
	queueDirectToolLoad,
	requestToolLoad,
} from '../../lib/agent/progressive-tools.js';
import { appendFact } from '../../lib/memory/facts.js';
import { writeNode } from '../../lib/agent/evolve.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

section('角色运行器：子 Agent 模式');

let captured = null;
let sawSubagent = false;
const agentApi = {
	agent: {
		async run(input) {
			captured = input;
			sawSubagent = getActiveRun({ signal: input.signal })?.subagent === true;
			return {
				content: '```json\n{"pass":true,"issues":[],"suggestions":[],"classify":[]}\n```',
				toolCalls: [{ name: READ_TASK_RECORD }],
				stopped: 'done',
			};
		},
		async quick() {
			throw new Error('不应走 quick');
		},
	},
};
const agentOut = await runRole(agentApi, {
	mode: 'agent',
	system: '审查系统提示',
	text: '待审草案',
	tools: CRITIC_TOOL_NAMES,
	maxSteps: 3,
	model: 'm-1',
});
check('agent 模式返回解析后的 JSON', agentOut.parsed?.pass === true && agentOut.mode === 'agent', JSON.stringify(agentOut.parsed));
check('agent 模式元信息', agentOut.transport === 'agent' && agentOut.steps === 2 && agentOut.tools.length === 2, JSON.stringify(agentOut));
check('运行期绑定 subagent 标记', sawSubagent === true);
check(
	'把系统提示 / 文本 / 工具 / 步数交给内核',
	captured?.system === '审查系统提示' &&
		captured?.text === '待审草案' &&
		captured?.maxSteps === 3 &&
		captured?.tools?.join(',') === CRITIC_TOOL_NAMES.join(','),
	JSON.stringify({ maxSteps: captured?.maxSteps, tools: captured?.tools }),
);
check(
	'不把认知模型塞给子 Agent（沿用主 Agent 模型）',
	captured && !('model' in captured) && agentOut.model === 'agent',
	JSON.stringify({ inputModel: captured?.model, outputModel: agentOut.model }),
);

section('角色运行器：失败与回退');

const failApi = {
	agent: {
		async run() {
			throw new Error('子运行失败');
		},
		async quick() {
			return { pass: false, issues: ['草案缺少证据'], suggestions: [], classify: [] };
		},
	},
};
// quick 回退走 llm.js 的 withTimeout，它用 window.setTimeout；Node 里临时补一个。
const prevWindow = globalThis.window;
globalThis.window = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
let fallbackOut;
try {
	fallbackOut = await runRole(failApi, { mode: 'agent', system: 'S', text: 'T', tools: [], timeoutMs: 5000 });
} finally {
	globalThis.window = prevWindow;
}
check(
	'子 Agent 失败后回退单次推理',
	fallbackOut.mode === 'quick' && fallbackOut.fallback === 'agent-error' && fallbackOut.error === '子运行失败',
	JSON.stringify({ mode: fallbackOut.mode, fallback: fallbackOut.fallback }),
);
check('回退结果照常可解析', fallbackOut.parsed?.pass === false && fallbackOut.parsed?.issues?.[0] === '草案缺少证据');

const prevWindow2 = globalThis.window;
const prevFetch = globalThis.fetch;
let agentCalls = 0;
globalThis.window = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
globalThis.fetch = async () => ({
	ok: true,
	json: async () => ({ choices: [{ message: { content: '{"pass":true,"issues":[]}' } }] }),
});
try {
	const sepApi = {
		agent: {
			async run() {
				agentCalls += 1;
				return { content: '' };
			},
			async quick() {
				throw new Error('不应走主 Agent');
			},
		},
	};
	const sepOut = await runRole(sepApi, {
		mode: 'agent',
		system: 'S',
		text: 'T',
		tools: CRITIC_TOOL_NAMES,
		config: { cognition: { baseUrl: 'https://example.invalid/v1', apiKey: 'k' } },
		baseUrl: 'https://example.invalid/v1',
		apiKey: 'k',
		model: 'm',
	});
	check('配置独立端点时不启动子 Agent', agentCalls === 0);
	check(
		'独立端点走直连 quick',
		sepOut.mode === 'quick' && sepOut.transport === 'direct' && sepOut.fallback === 'separate-endpoint',
		JSON.stringify({ mode: sepOut.mode, transport: sepOut.transport, fallback: sepOut.fallback }),
	);
	check('直连结果可解析', sepOut.parsed?.pass === true);
} finally {
	globalThis.window = prevWindow2;
	globalThis.fetch = prevFetch;
}

section('审查者接入子 Agent');

const criticApi = {
	agent: {
		async run(input) {
			criticInput = input;
			return {
				content: '{"pass":true,"issues":[],"suggestions":[],"classify":[]}',
				toolCalls: [{ name: SEARCH_COGNITION_NODES }],
				stopped: 'done',
			};
		},
	},
};
let criticInput = null;
const criticContext = {
	magnitude: 'medium',
	tags: [{ tag: 'logic.inference', label: '结论过度推断' }],
	taskText: '任务依据文本',
	graphText: '现有图谱文本',
	taxonomy: { tags: [] },
	unknowns: [],
};
const criticOut = await runCritic(
	criticApi,
	{ cognition: {} },
	criticContext,
	{ summary: '草案', action: 'add_basic', nodes: [] },
	{ agent: true },
);
check('审查者走子 Agent 并返回判定', criticOut.pass === true && criticOut.reviewer?.mode === 'agent', JSON.stringify(criticOut.reviewer));
check(
	'审查者只带两个只读工具',
	criticInput?.tools?.join(',') === CRITIC_TOOL_NAMES.join(',') && criticInput?.maxSteps === 3,
	JSON.stringify({ tools: criticInput?.tools, maxSteps: criticInput?.maxSteps }),
);
let stubCalled = false;
const stubOut = await runCritic(
	{},
	{ cognition: {} },
	criticContext,
	{ summary: '草案', action: 'add_basic', nodes: [] },
	{
		agent: true,
		chatImpl: async () => {
			stubCalled = true;
			return { parsed: { pass: false, issues: ['证据不足'], suggestions: [], classify: [] }, transport: 'stub' };
		},
	},
);
check('测试桩存在时保持单次推理', stubCalled && stubOut.reviewer?.mode === 'quick' && stubOut.pass === false);

section('副角色工具：目录隔离');

const fakeRegistered = new Map();
const fakeRuntime = {
	registerTool(def) {
		fakeRegistered.set(def.name, def);
	},
};
captureToolCatalog(fakeRuntime);
registerRoleTools(fakeRuntime);
check('注册两个只读工具', CRITIC_TOOL_NAMES.every((name) => fakeRegistered.has(name)), [...fakeRegistered.keys()].join(','));
check('isRoleTool 只认副角色工具', isRoleTool(READ_TASK_RECORD) && isRoleTool(SEARCH_COGNITION_NODES) && !isRoleTool('readFile'));

const hiddenNames = hiddenTools([]).map((def) => def.name);
check(
	'角色工具不进入主 Agent 可载入目录',
	!hiddenNames.includes(READ_TASK_RECORD) && !hiddenNames.includes(SEARCH_COGNITION_NODES),
	hiddenNames.join(','),
);
const loadReply = requestToolLoad({ progressive: { resident: [], loaded: new Map(), pending: [] } }, READ_TASK_RECORD);
check('load_tools 明确拒绝角色工具', loadReply.includes('副角色专用'), loadReply);
check(
	'直调角色工具不补登记',
	queueDirectToolLoad({ progressive: { resident: [], loaded: new Map(), pending: [] } }, SEARCH_COGNITION_NODES) === false,
);

section('副角色工具：任务卷宗与节点检索');

const app = makeApp();
await appendFact(app, 'agent', { type: 'task_start', taskId: 'task-1', goal: '核对编辑锚点', plan: '先读后写' });
await appendFact(app, 'agent', {
	type: 'task_end',
	taskId: 'task-1',
	status: 'failed',
	magnitude: 'medium',
	summary: '锚点不匹配导致编辑失败',
	reflection: '编辑前应先重读目标段落',
	errors: [{ tag: 'edit.anchor_mismatch', detail: '锚点匹配失败' }],
	errorTags: ['edit.anchor_mismatch'],
	toolsUsed: ['editFile'],
});
const readTool = ROLE_TOOL_DEFS.find((def) => def.name === READ_TASK_RECORD);
const searchTool = ROLE_TOOL_DEFS.find((def) => def.name === SEARCH_COGNITION_NODES);

const mainSignal = new AbortController().signal;
const unbindMain = bindRunSignal({ taskId: 'task-1', signal: mainSignal }, mainSignal);
const blocked = await readTool.run(app, { reason: '主 Agent 尝试调用' }, { signal: mainSignal });
unbindMain();
check('主 Agent 调用被拒绝', String(blocked?.error ?? '').includes('主 Agent 不可调用'), String(blocked?.error ?? ''));

const controller = new AbortController();
const child = { subagent: true, signal: controller.signal, tokenBudget: 16000, emit() {} };
const unbindChild = bindRunSignal(child, controller.signal);
const record = await readTool.run(app, { reason: '核对 evidence', task_ids: ['task-1', 'task-missing'] }, { signal: controller.signal });
check('按 taskId 合并开工与收尾', record.count === 2 && record.tasks[0]?.exists === true && record.tasks[1]?.exists === false);
check(
	'返回摘要 / 自评错误 / 反思',
	record.tasks[0]?.summary?.includes('锚点') &&
		record.tasks[0]?.errors?.[0]?.tag === 'edit.anchor_mismatch' &&
		record.tasks[0]?.reflection?.includes('重读'),
	JSON.stringify(record.tasks[0]),
);
const recent = await readTool.run(app, { reason: '最近任务' }, { signal: controller.signal });
check('省略 task_ids 返回最近任务', recent.count === 1 && recent.tasks[0]?.taskId === 'task-1');

await writeNode(app, {
	id: 'basic-read-before-edit',
	level: 'basic',
	title: '编辑前重读目标段落',
	body: '编辑前先读目标段落，确认锚点与上下文。',
	parent: 'category-editing',
	tags: ['编辑'],
	evidence: [{ task: 'task-1', note: '锚点匹配失败' }],
});
const found = await searchTool.run(app, { reason: '查重', query: '编辑锚点' }, { signal: controller.signal });
check(
	'关键词命中认知节点并带 evidence',
	found.count >= 1 && found.nodes[0]?.id === 'basic-read-before-edit' && found.nodes[0]?.evidenceTasks?.includes('task-1'),
	JSON.stringify(found.nodes[0]),
);
unbindChild();
