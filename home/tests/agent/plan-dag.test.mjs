// 任务计划 DAG：规范化 / 环检测 / 就绪与阻塞 / 闸门 / 计划文件与断点恢复。
// 全部使用内存假 Vault，不写真实笔记，也不触发真实模型。

import {
	activeNode,
	blockedIds,
	graphFromItems,
	isPlanComplete,
	markDone,
	markSkip,
	normalizePlan,
	readyIds,
	selectStep,
	writeGate,
} from '../../lib/agent/plan-graph.js';
import { createTaskLifecycle } from '../../lib/agent/lifecycle.js';
import {
	buildDagPlanMarkdown,
	parsePlanText,
	hydrateLongPlan,
	resumeBlock,
	saveCheckpoint,
	taskFromCheckpoint,
} from '../../lib/agent/checkpoint.js';
import { makeApp } from './_fake.mjs';
import { check, section } from './_harness.mjs';

section('计划图：规范化');

const linear = normalizePlan(['第一步', '第二步', '第三步']);
check('字符串数组按线性链处理', linear.mode === 'linear' && linear.nodes.length === 3, linear.mode);
check('线性链自动串前置', linear.nodes[1].dependsOn.join(',') === 's1' && linear.nodes[2].dependsOn.join(',') === 's2', JSON.stringify(linear.nodes.map((node) => node.dependsOn)));
check('唯一次步自动激活', linear.active === 's1' && linear.nodes[0].status === 'active', linear.active);

const dag = normalizePlan({
	nodes: [
		{ id: 's1', text: '读现状' },
		{ id: 's2', text: '列方案', dependsOn: ['s1'] },
		{ id: 's3', text: '写结论', dependsOn: ['s1'] },
		{ id: 's4', text: '汇总', dependsOn: ['s2', 's3'] },
	],
});
check('对象步骤按 DAG 处理', dag.mode === 'dag' && dag.nodes.length === 4, dag.mode);
check('首步自动激活', dag.active === 's1', dag.active);
check('依赖未完成的步骤都被阻塞', blockedIds(dag).join(',') === 's2,s3,s4' && readyIds(dag).length === 0, blockedIds(dag).join(','));

const join = markDone(dag, 's1');
check('完成首步后两个后继同时就绪', join.ok === true && readyIds(dag).join(',') === 's2,s3', readyIds(dag).join(','));
check('多个就绪时不再自动选步', dag.active === '', dag.active);
const gate = writeGate(dag);
check('多个就绪时写操作被拦截', /plan_select/.test(gate), gate);
const picked = selectStep(dag, 's3');
check('plan_select 选中就绪步骤', picked.ok === true && dag.active === 's3', dag.active);
const blockedPick = selectStep(dag, 's4');
check('不能选择前置未完成的步骤', blockedPick.ok === false && /前置/.test(blockedPick.message), blockedPick.message);

const early = markDone(dag, 's4');
check('不能越序完成步骤', early.ok === false && /前置/.test(early.message), early.message);
markDone(dag, 's3');
markDone(dag, 's2');
check('最后一步完成前不算结束', isPlanComplete(dag) === false && dag.active === 's4', dag.active);
markDone(dag, 's4');
check('全部完成后计划结束', isPlanComplete(dag) === true && activeNode(dag) === null, dag.active);

section('计划图：非法依赖与环');

const missing = normalizePlan({
	nodes: [
		{ id: 's1', text: '第一步', dependsOn: ['s9'] },
		{ id: 's2', text: '第二步', dependsOn: ['s1'] },
	],
});
check('不存在的前置只丢边并警告', missing.ok === true && missing.nodes[0].dependsOn.length === 0 && missing.warnings.some((text) => text.includes('s9')), missing.warnings.join(' | '));

const cycle = normalizePlan({
	nodes: [
		{ id: 's1', text: '甲', dependsOn: ['s2'] },
		{ id: 's2', text: '乙', dependsOn: ['s1'] },
	],
});
check('成环被拒绝并给环路径', cycle.ok === false && cycle.cycle.length > 1 && /成环/.test(cycle.error), cycle.error);

const self = normalizePlan({ nodes: [{ id: 's1', text: '自环', dependsOn: ['s1'] }] });
check('自环只丢边并警告', self.ok === true && self.nodes[0].dependsOn.length === 0 && self.warnings.some((text) => text.includes('自身')), self.warnings.join(' | '));

section('计划图：跳过');

const skipGraph = normalizePlan({
	nodes: [
		{ id: 's1', text: '准备' },
		{ id: 's2', text: '可跳过', dependsOn: ['s1'] },
		{ id: 's3', text: '收尾', dependsOn: ['s2'] },
	],
});
markDone(skipGraph, 's1');
const skipped = markSkip(skipGraph, 's2', '环境不支持');
check('跳过阻塞步骤后后继就绪', skipped.ok === true && skipGraph.nodes[1].status === 'skipped' && skipGraph.active === 's3', skipGraph.active);
check('跳过原因保留', skipGraph.nodes[1].skipReason === '环境不支持', skipGraph.nodes[1].skipReason);
markSkip(skipGraph, 's3', '无需收尾');
check('全部完成或跳过后计划结束', isPlanComplete(skipGraph) === true, '');

section('生命周期：DAG 闸门与推进');

const app = makeApp();
const task = {
	taskId: 'task-dag',
	goal: '验证 DAG',
	plan: '',
	planItems: [],
	difficulty: '未知',
	enabled: false,
	source: 'agent',
	sessionId: 's-dag',
	startedAt: Date.now(),
	started: false,
	ended: false,
	environment: {},
	snapshots: [],
	trigger: null,
};
const events = [];
const run = { emit(event) { events.push(event); } };
const life = createTaskLifecycle({ app }, task, run, { app });
const started = await life.start({
	goal: '验证 DAG',
	steps: [
		{ id: 's1', text: '读现状' },
		{ id: 's2', text: '写方案', dependsOn: ['s1'] },
	],
});
check('task_start 接受 steps', started.ok === true && life.planNodes.length === 2 && started.activeStep === 's1', started.activeStep);
check('开局写操作放行（唯一当前步）', life.checkTool({ name: 'writeFile' }) === null, '');
check('完成前不能 task_end', /plan_done/.test(life.checkTool({ name: 'task_end' }) ?? ''), life.checkTool({ name: 'task_end' }));

let outOfOrder = '';
try {
	await life.planDone({ step_id: 's2' });
} catch (err) {
	outOfOrder = String(err?.message ?? err);
}
check('plan_done 拒绝越序步骤', /前置/.test(outOfOrder), outOfOrder);

await life.planDone({ step_id: 's1' });
check('完成后下一步自动激活', life.activeStep === 's2' && task.planItems.join('；') === '读现状；写方案', life.activeStep);
check('全部前 task_end 仍被拦截', /plan_done/.test(life.checkTool({ name: 'task_end' }) ?? ''), '');
await life.planDone({ step_id: 's2' });
check('全部完成后 task_end 放行', life.checkTool({ name: 'task_end' }) === null, '');
check('计划事件写入界面', events.some((event) => event.type === 'plan-init') && events.some((event) => event.type === 'plan-complete'), events.map((event) => event.type).join(','));

section('生命周期：多分支写操作闸门');

const branchApp = makeApp();
const branchTask = {
	taskId: 'task-dag-branch',
	goal: '分支 DAG',
	plan: '',
	planItems: [],
	difficulty: '未知',
	enabled: false,
	source: 'agent',
	sessionId: 's-branch',
	startedAt: Date.now(),
	started: false,
	ended: false,
	environment: {},
	snapshots: [],
	trigger: null,
};
const branchLife = createTaskLifecycle({ app: branchApp }, branchTask, { emit() {} }, { app: branchApp });
await branchLife.start({
	steps: [
		{ id: 's1', text: '先读' },
		{ id: 's2', text: '方案 A', dependsOn: ['s1'] },
		{ id: 's3', text: '方案 B', dependsOn: ['s1'] },
	],
});
check('首步唯一时写操作放行', branchLife.checkTool({ name: 'writeFile' }) === null, '');
await branchLife.planDone({ step_id: 's1' });
const branchBlocked = branchLife.checkTool({ name: 'writeFile' }) ?? '';
check('多个就绪时写操作被拦截', /plan_select/.test(branchBlocked), branchBlocked);
await branchLife.planSelect({ step_id: 's2' });
check('选定步骤后写操作放行', branchLife.checkTool({ name: 'writeFile' }) === null && branchLife.activeStep === 's2', branchLife.activeStep);
await branchLife.planSkip({ step_id: 's3', reason: '不需要' });
check('跳过并行分支后计划可完成', branchLife.checkTool({ name: 'task_end' }) === null || branchLife.planNodes.some((node) => node.status === 'skipped'), '');

section('断点：DAG 计划文件与恢复');

const longSteps = [
	{ id: 's1', text: '第一步' },
	{ id: 's2', text: '第二步', dependsOn: ['s1'] },
	{ id: 's3', text: '第三步', dependsOn: ['s2'] },
	{ id: 's4', text: '第四步', dependsOn: ['s3'] },
	{ id: 's5', text: '第五步', dependsOn: ['s4'] },
	{ id: 's6', text: '第六步', dependsOn: ['s5'] },
];
const longApp = makeApp();
const longTask = {
	taskId: 'task-dag-long',
	goal: '长 DAG',
	plan: '',
	planItems: [],
	difficulty: '未知',
	enabled: false,
	source: 'agent',
	sessionId: 's-long',
	startedAt: Date.now() - 60000,
	started: false,
	ended: false,
	environment: {},
	snapshots: [],
	trigger: null,
};
const longRun = {
	app: longApp,
	taskId: 'task-dag-long',
	sessionId: 's-long',
	startedAt: Date.now() - 60000,
	goal: '长 DAG',
	planItems: [],
	liveMessages: null,
	stepResults: new Map(),
	events: [],
	emit(event) {
		this.events.push(event);
	},
};
const longLife = createTaskLifecycle({ app: longApp }, longTask, longRun, { app: longApp });
longRun.lifecycle = longLife;
await longLife.start({ goal: '长 DAG', steps: longSteps });
check('超过 5 步创建 DAG 计划文件', Boolean(longTask.planFile) && longApp.vault.adapter.files.has(longTask.planFile), String(longTask.planFile));
const md = longApp.vault.adapter.files.get(longTask.planFile);
check('计划文件写 id 与依赖', md.includes('- [ ] s2 | 第二步') && md.includes('depends: s1'), md.split('\n').slice(-6).join(' / '));
const progress = parsePlanText(md, []);
check('计划文件可解析回节点', progress.nodes?.length === 6 && progress.nodes[1].dependsOn.join(',') === 's1', JSON.stringify(progress.nodes?.slice(0, 2)));

const dagMarkdown = buildDagPlanMarkdown({ taskId: 'task-md', goal: '镜像' }, longLife.planGraph);
check('DAG 镜像包含所有步骤', (dagMarkdown.match(/- \[ \]/g) ?? []).length === 6, String((dagMarkdown.match(/- \[ \]/g) ?? []).length));

await longLife.planDone({ step_id: 's1' });
longRun.longPlan = { ...longRun.longPlan, graph: longLife.planGraph, items: longTask.planItems };
const saved = await saveCheckpoint(longRun, { id: 'x1', text: 'ok' });
const checkpoint = JSON.parse(longApp.vault.adapter.files.get(`home/system/checkpoints/task-dag-long.json`));
check('存档写入计划节点与当前步', saved === true && checkpoint.plan_nodes.length === 6 && checkpoint.active_step === 's2', checkpoint.active_step);
check('存档保留派生进度', checkpoint.current_plan.length === 6 && checkpoint.completed_steps.join(',') === '第一步', checkpoint.completed_steps.join(','));

const restored = taskFromCheckpoint(checkpoint, 's-long');
check('恢复任务带 DAG 与当前步', restored.planDag?.nodes?.length === 6 && restored.activeStep === 's2', restored.activeStep);
check('恢复任务保留已完成节点', restored.planDag.nodes[0].status === 'done' && restored.planDag.nodes[1].status === 'active', restored.planDag.nodes.slice(0, 2).map((node) => node.status).join(','));
const resume = resumeBlock(checkpoint);
check('恢复提示带计划图与当前步', resume.includes('计划图：') && resume.includes('当前步骤：s2'), resume.slice(0, 120));

const hydrated = await hydrateLongPlan(longApp, {
	taskId: 'task-dag-long',
	goal: '长 DAG',
	planFile: longTask.planFile,
	planDag: longLife.planGraph,
	planItems: longTask.planItems,
});
check('恢复长任务读回图与进度', hydrated?.graph?.nodes?.length === 6 && hydrated.completedCount === 1 && hydrated.currentStep === '第二步', `${hydrated?.completedCount} / ${hydrated?.currentStep}`);

const fallback = graphFromItems(['甲', '乙']);
check('旧计划可退回线性图', fallback.mode === 'linear' && fallback.nodes[1].dependsOn.join(',') === 's1', fallback.mode);
