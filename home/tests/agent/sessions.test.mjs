import { createVaultAgent } from '../../lib/agent/index.js';
import {
	appendCompaction,
	appendNode,
	branchHeads,
	branchOutline,
	createBranch,
	displaySessionEntries,
	listSessions,
	openSession,
	readLastSession,
	readSessionEntries,
	replaySessionEntries,
	restoreSessionPath,
	startSession,
	persistDelta,
	switchBranch,
	writeLastSession,
} from '../../lib/agent/sessions.js';
import { namingContext, sanitizeTitle } from '../../lib/agent/titling.js';
import { pruneToolResults } from '../../lib/agent/hooks.js';
import { getActiveRun } from '../../lib/agent/events.js';
import * as taskEndTool from '../../lib/agent-tools/task-end.js';
import { factsPath, monthKey } from '../../lib/memory/paths.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

section('会话：列表缓存 / 上次会话 / 懒恢复 / 用量 / 裁剪');

const app = makeApp();
const adapter = app.vault.adapter;

// 1) 列表缓存 + 上次会话文件
const s1 = await startSession(app, { title: '旧会话', cwd: '' });
s1.messages.push({ role: 'user', content: '旧问题' }, { role: 'assistant', content: '旧回答' });
await persistDelta(app, s1, s1.messages);
const s2 = await startSession(app, { title: '', cwd: '' });
s2.messages.push({ role: 'user', content: '第二个会话的问题' });
await persistDelta(app, s2, s2.messages);
await writeLastSession(app, s1);

const readsBefore = adapter.reads;
const list1 = await listSessions(app, { limit: 10 });
const readsAfterFirst = adapter.reads;
const list2 = await listSessions(app, { limit: 10 });
const readsAfterSecond = adapter.reads;

const row1 = list1.find((item) => item.id === s1.id);
const row2 = list1.find((item) => item.id === s2.id);
check('会话列表含两份', list1.length === 2, String(list1.length));
check('标题与消息数', row1?.title === '旧会话' && row1?.messageCount === 2, `${row1?.title}/${row1?.messageCount}`);
check('默认标题回退到首条提问', row2?.title === '第二个会话的问题' && row2?.messageCount === 1, `${row2?.title}/${row2?.messageCount}`);
check(
	'列表带最近一条提问供会话识别',
	row2?.preview === '第二个会话的问题' && row2?.lastPreview === '第二个会话的问题',
	`${row2?.preview}/${row2?.lastPreview}`,
);
check('列表二次走缓存不读文件', readsAfterFirst - readsBefore === 2 && readsAfterSecond - readsAfterFirst === 0, `${readsAfterFirst - readsBefore} → ${readsAfterSecond - readsAfterFirst}`);
check('第二次列表结果一致', JSON.stringify(list1) === JSON.stringify(list2), '');

const lastBefore = await readLastSession(app);
check('上次会话往返', lastBefore?.id === s1.id && lastBefore?.title === '旧会话', JSON.stringify(lastBefore));

// 2) 懒恢复：第一次 prompt 接着上次会话
const runInputs = [];
const runtime = {
	run: async (input) => {
		runInputs.push(input);
		const messages = [...(input.messages ?? [])];
		if (input.text) messages.push({ role: 'user', content: input.text });
		const content = Array.isArray(input.tools) && input.tools.includes('task_end') ? '收尾完成' : '好的';
		messages.push({ role: 'assistant', content });
		return {
			content,
			messages,
			toolCalls: [],
			usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
			stopped: 'done',
		};
	},
	tools: async () => ['readFile', 'task_end'],
	quick: async () => '',
	utils: {
		estimateTokens: (value) => (typeof value === 'string' ? Math.ceil(value.length / 4) : 10),
		toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
	},
};
const events = [];
const agent = createVaultAgent({ app, agent: runtime }, { maxSteps: 2, autoCompactRatio: 0 });
agent.subscribe((event) => events.push(event));
await agent.prompt('继续');
const firstInput = runInputs[0];
const historyText = (firstInput?.messages ?? []).map((message) => `${message.role}:${message.content}`).join('|');
const turnEnd = events.find((event) => event.type === 'turn-end');

check('首次 prompt 复用上次会话', agent.sessionId === s1.id, String(agent.sessionId));
check('历史带出旧回答', historyText.includes('assistant:旧回答') && historyText.includes('user:旧问题'), '');
check('用量统一为 prompt/completion/total', turnEnd?.result?.usage?.total === 150 && turnEnd?.result?.usage?.prompt === 120, JSON.stringify(turnEnd?.result?.usage));
const lastAfter = await readLastSession(app);
check('轮次后刷新上次会话时间', lastAfter?.id === s1.id && lastAfter?.updatedAt >= lastBefore.updatedAt, `${lastBefore?.updatedAt} → ${lastAfter?.updatedAt}`);

// 3) 本地淘汰按「对话消息预算」判断，system / 工具 schema 不挤占对话额度
const chars = 4000;
const messages = ['t1', 't2', 't3'].map((id) => ({
	role: 'tool',
	tool_call_id: id,
	content: 'x'.repeat(chars),
}));
const pruneRuntime = {
	utils: {
		estimateTokens: (value) =>
			Array.isArray(value)
				? value.reduce((sum, message) => sum + Math.ceil(String(message.content ?? '').length / 4), 0)
				: Math.ceil(String(value ?? '').length / 4),
		toFilePointer: async () => ({ path: 'home/system/data/agent-cache/x.md', preview: 'x', chars }),
	},
};
const run = {
	toolSteps: new Map([['t1', 1], ['t2', 4], ['t3', 5]]),
	toolNames: new Map([['t1', 'readFile'], ['t2', 'readFile'], ['t3', 'readFile']]),
	elided: new Set(),
	emit() {},
};
const noOverhead = await pruneToolResults({ runtime: pruneRuntime, messages: messages.map((m) => ({ ...m })), run, step: 5, budget: 10000 });
const withOverhead = await pruneToolResults({ runtime: pruneRuntime, messages: messages.map((m) => ({ ...m })), run, step: 5, budget: 10000, overhead: 4000 });
check('无 overhead 时不裁剪', noOverhead.count === 0, JSON.stringify(noOverhead));
check('工具 schema 不再把短对话逼进淘汰', withOverhead.count === 0, JSON.stringify(withOverhead));

// 真实预算：system 约 7k tokens + 工具 schema，读一个 3750 字符文件不应被换成指针。
const systemHeavy = [
	{ role: 'system', content: 'y'.repeat(28000) },
	{ role: 'user', content: '读取主页' },
	{ role: 'tool', tool_call_id: 'big', content: '主页正文'.repeat(938) },
];
const realistic = await pruneToolResults({
	runtime: pruneRuntime,
	messages: systemHeavy.map((m) => ({ ...m })),
	run,
	step: 5,
	budget: 28000,
	overhead: 2000,
});
check(
	'system / 工具 schema 占大头时不裁剪对话',
	realistic.count === 0 && systemHeavy[2].content.length === '主页正文'.length * 938,
	JSON.stringify(realistic),
);

// 压力场景：对话确实超预算时才淘汰；小结果不动。最近 6 步内的读取保留头尾，
// 更早的结果折叠成「原路径」指针（不再是每条都留头尾）。
const longText = 'A'.repeat(1900) + '中'.repeat(2100);
const smallText = 'small-result-'.padStart(649, 'z');
const pressured = [
	...['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((id) => ({ role: 'tool', tool_call_id: id, content: longText })),
	{ role: 'tool', tool_call_id: 'tiny', content: smallText },
];
const pressureRun = {
	toolSteps: new Map([['p1', 1], ['p2', 2], ['p3', 3], ['p4', 4], ['p5', 5], ['p6', 6], ['tiny', 2]]),
	toolNames: new Map([['p1', 'readFile'], ['p2', 'readFile'], ['p3', 'readFile'], ['p4', 'readFile'], ['p5', 'readFile'], ['p6', 'readFile'], ['tiny', 'readFile']]),
	elided: new Set(),
	emit() {},
};
const pressureMessages = pressured.map((m) => ({ ...m }));
const pruned = await pruneToolResults({
	runtime: pruneRuntime,
	messages: pressureMessages,
	run: pressureRun,
	step: 9,
	budget: 10000,
	overhead: 4000,
});
const elidedRows = pressureMessages.filter((m) => m.content.startsWith('[已省略工具结果]'));
const foldedRows = pressureMessages.filter((m) => m.content.startsWith('[结果已折叠，原路径:'));
const tinyRow = pressureMessages.find((m) => m.tool_call_id === 'tiny');
check(
	'对话超预算时近期结果保留头尾摘录',
	pruned.count >= 2 &&
		pruned.stage === 'hard' &&
		elidedRows.length >= 1 &&
		elidedRows.every((m) => m.content.includes('头尾摘录') && m.content.includes('AAAAAAAA') && m.content.includes('中中中')),
	JSON.stringify(pruned),
);
check(
	'较旧结果折叠为原路径指针',
	foldedRows.length >= 1 &&
		foldedRows.every((m) => m.content.includes('需要时用 readFile') && !m.content.includes('AAAAAAAA')) &&
		foldedRows.length + elidedRows.length === pruned.count &&
		pruned.folded === foldedRows.length,
	JSON.stringify({ folded: pruned.folded, rows: foldedRows.length }),
);
check('淘汰只改内容，不删除 tool 消息', pressureMessages.length === pressured.length, String(pressureMessages.length));
check('小于 700 字符的结果不淘汰', tinyRow.content === smallText, tinyRow.content.slice(0, 40));

section('会话分支：节点树 / 切换 / 回放');

const branchSession = await startSession(app, { title: '分支测试', cwd: '' });
const node1 = appendNode(branchSession, { role: 'user', content: '问题一' });
const node2 = appendNode(branchSession, { role: 'assistant', content: '回答一' });
appendNode(branchSession, { role: 'user', content: '问题二' });
const node4 = appendNode(branchSession, { role: 'assistant', content: '回答二' });
await persistDelta(app, branchSession, branchSession.messages);
check('节点带 id 与 parentId', Boolean(node1.id) && node2.parentId === node1.id && node4.parentId && node4.parentId !== node2.id, `${node1.id}/${node2.parentId}/${node4.parentId}`);

const reopenedBranch = await openSession(app, branchSession.id);
check('回放恢复当前叶', reopenedBranch.leafId === node4.id && reopenedBranch.messages.map((m) => m.content).join('|') === '问题一|回答一|问题二|回答二', `${reopenedBranch.leafId}/${reopenedBranch.messages.length}`);
check('回放节点 id 稳定', reopenedBranch.nodes.has(node2.id) && reopenedBranch.nodes.has(node4.id), `${[...reopenedBranch.nodes.keys()].join(',')}`);

await createBranch(app, reopenedBranch, node2.id);
check('分支后只保留到分叉点', reopenedBranch.messages.map((m) => m.content).join('|') === '问题一|回答一', reopenedBranch.messages.map((m) => m.content).join('|'));
const pendingTree = branchOutline(reopenedBranch);
check(
	'分支树标记当前分叉点',
	pendingTree.leaves === 2 && pendingTree.rows[0]?.current === true && pendingTree.rows[0]?.pending === true,
	JSON.stringify(pendingTree.rows),
);
check('分支树按叶节点缩进', pendingTree.rows[1]?.leaf === true && String(pendingTree.rows[1]?.prefix ?? '').includes('└─'), JSON.stringify(pendingTree.rows[1]));
appendNode(reopenedBranch, { role: 'user', content: '分支追问' });
await persistDelta(app, reopenedBranch, reopenedBranch.messages);

const reopenedTwice = await openSession(app, branchSession.id);
check('新分支回放只含分支路径', reopenedTwice.messages.map((m) => m.content).join('|') === '问题一|回答一|分支追问', reopenedTwice.messages.map((m) => m.content).join('|'));
const heads = branchHeads(reopenedTwice);
check('树上有两个分支叶', heads.length === 2, JSON.stringify(heads.map((h) => h.label)));
check('当前分支标记在分支追问', heads[0]?.current === true && heads[0]?.label === '分支追问', JSON.stringify(heads[0]));
const branchTree = branchOutline(reopenedTwice);
const forkRow = branchTree.rows.find((row) => row.kind === 'fork' && !row.leaf);
check(
	'分支树含分叉点与两叶',
	branchTree.leaves === 2 && Boolean(forkRow) && forkRow.children === 2,
	JSON.stringify(branchTree.rows),
);
check(
	'分支树当前叶与缩进',
	branchTree.rows.some((row) => row.current && row.label === '分支追问' && row.leaf)
		&& branchTree.rows.filter((row) => row.leaf && row.prefix.startsWith('├─')).length === 1
		&& branchTree.rows.filter((row) => row.leaf && row.prefix.startsWith('└─')).length === 1,
	JSON.stringify(branchTree.rows.map((row) => [row.label, row.prefix, row.current])),
);

await switchBranch(app, reopenedTwice, node4.id);
check('切换回旧分支', reopenedTwice.messages.map((m) => m.content).join('|') === '问题一|回答一|问题二|回答二', reopenedTwice.messages.map((m) => m.content).join('|'));
appendNode(reopenedTwice, { role: 'user', content: '回到主线' });
await persistDelta(app, reopenedTwice, reopenedTwice.messages);

const entries = await readSessionEntries(app, branchSession.id);
check('JSONL 记录 branch / checkout', entries.some((e) => e.type === 'branch') && entries.some((e) => e.type === 'checkout'), '');
check('旧分支仍可回放', replaySessionEntries(entries).messages.map((m) => m.content).join('|') === '问题一|回答一|问题二|回答二|回到主线', replaySessionEntries(entries).messages.map((m) => m.content).join('|'));

await appendCompaction(app, reopenedTwice, {
	messages: [
		{ role: 'user', content: '[上下文摘要] 前文' },
		{ role: 'user', content: '压缩后的问题' },
	],
	summary: '压缩摘要',
});
const compacted = await openSession(app, branchSession.id);
check('压缩后节点基线可回放', compacted.messages.map((m) => m.content).join('|') === '[上下文摘要] 前文|压缩后的问题' && compacted.summary === '压缩摘要', `${compacted.messages.length}/${compacted.summary}`);
check('压缩后分支只剩一个叶', branchHeads(compacted).length === 1, String(branchHeads(compacted).length));
const compactedTree = branchOutline(compacted);
check(
	'压缩后树收拢为单叶',
	compactedTree.leaves === 1 && compactedTree.rows.length === 1 && compactedTree.rows[0]?.leaf === true,
	JSON.stringify(compactedTree.rows),
);

const display = displaySessionEntries([
	{ type: 'message', id: 'd1', message: { role: 'user', content: '问' } },
	{ type: 'message', id: 'd2', parentId: 'd1', message: { role: 'assistant', content: '答' } },
	{ type: 'message', id: 'd3', parentId: 'd2', message: { role: 'user', content: '再做' } },
	{ type: 'message', id: 'd4', parentId: 'd3', message: { role: 'assistant', content: '好' } },
	{
		type: 'compaction',
		nodes: [
			{ id: 'c0', parentId: '', message: { role: 'user', content: '[上下文摘要] 摘要' } },
			{ id: 'c1', parentId: 'c0', message: { role: 'user', content: '再做' } },
			{ id: 'c2', parentId: 'c1', message: { role: 'assistant', content: '好' } },
		],
		leafId: 'c2',
		summary: '摘要',
	},
]);
check(
	'压缩后界面保留此前对话且不重复尾部',
	display.map((item) => item.message.content).join('|') === '问|答|[上下文摘要] 摘要|再做|好',
	display.map((item) => item.message.content).join('|'),
);
check(
	'压缩前的历史标记为 archived',
	display[0]?.archived === true && display[1]?.archived === true && display[4]?.archived === false,
	JSON.stringify(display.map((item) => item.archived)),
);

const snapshotDisplay = displaySessionEntries([
	{ type: 'message', id: 's1', message: { role: 'user', content: '问' } },
	{ type: 'message', id: 's2', parentId: 's1', message: { role: 'assistant', content: '答' } },
	{
		type: 'snapshot',
		nodes: [
			{ id: 'n1', parentId: '', message: { role: 'user', content: '问' } },
			{ id: 'n2', parentId: 'n1', message: { role: 'assistant', content: '答' } },
			{ id: 'n3', parentId: 'n2', message: { role: 'user', content: '继续' } },
		],
		leafId: 'n3',
	},
	{ type: 'message', id: 'n4', parentId: 'n3', message: { role: 'assistant', content: '完成' } },
]);
check(
	'快照整段带回旧历史时不重复归档',
	snapshotDisplay.length === 4 && snapshotDisplay.every((item) => !item.archived),
	snapshotDisplay.map((item) => `${item.message.content}:${item.archived}`).join('|'),
);

const injectedDisplay = displaySessionEntries([
	{ type: 'message', id: 'i1', message: { role: 'user', content: '问' } },
	{
		type: 'snapshot',
		nodes: [
			{
				id: 'j1',
				parentId: '',
				message: { role: 'user', content: '问\n\n<memory_pack store="agent" tokens="9">\n<memory id="rules/x" />\n</memory_pack>\n<!-- memory-state: x -->' },
			},
		],
		leafId: 'j1',
	},
]);
check(
	'注入记忆包不把同一条用户消息重复归档',
	injectedDisplay.filter((item) => item.message.role === 'user').length === 1,
	injectedDisplay.map((item) => `${item.message.content.slice(0, 1)}:${item.archived}`).join('|'),
);

const incremental = displaySessionEntries([
	{ type: 'message', id: 'a1', message: { role: 'user', content: '问' } },
	{ type: 'message', id: 'a2', parentId: 'a1', message: { role: 'assistant', content: '答' } },
]);
const incrementalMore = displaySessionEntries([
	{ type: 'message', id: 'a1', message: { role: 'user', content: '问' } },
	{ type: 'message', id: 'a2', parentId: 'a1', message: { role: 'assistant', content: '答' } },
	{ type: 'message', id: 'a3', parentId: 'a2', message: { role: 'user', content: '继续' } },
]);
check(
	'追加消息时既有条目的 id 与顺序不变（面板可增量续画）',
	incrementalMore.length === incremental.length + 1 &&
		incremental.every((item, index) => item.id === incrementalMore[index].id),
	incrementalMore.map((item) => item.id).join('|'),
);

section('断点恢复：从分支叶继续');

const resumeSession = await startSession(app, { title: '断点分支', cwd: '' });
const resumeUser = appendNode(resumeSession, { role: 'user', content: '断点问题' });
appendNode(resumeSession, { role: 'assistant', content: '断点回答' });
await persistDelta(app, resumeSession, resumeSession.messages);
const restored = restoreSessionPath(resumeSession, {
	leafId: resumeUser.id,
	messages: [{ role: 'user', content: '断点问题' }, { role: 'assistant', content: '工具执行中' }],
});
check('从记录叶恢复并补尾部', restored.restored === 'leaf' && restored.overlap === 1 && resumeSession.messages.map((m) => m.content).join('|') === '断点问题|工具执行中', JSON.stringify(restored));
await persistDelta(app, resumeSession, resumeSession.messages);
const resumedOpen = await openSession(app, resumeSession.id);
check('恢复尾部落成节点', resumedOpen.messages.map((m) => m.content).join('|') === '断点问题|工具执行中', resumedOpen.messages.map((m) => m.content).join('|'));

section('会话命名：标题清理与上下文取样');

check('从 JSON 中取标题', sanitizeTitle('{"title":"整理 Obsidian 笔记"}') === '整理 Obsidian 笔记', sanitizeTitle('{"title":"整理 Obsidian 笔记"}'));
check('去掉句末标点与引号', sanitizeTitle('“修复 Agent 输入框。”') === '修复 Agent 输入框', sanitizeTitle('“修复 Agent 输入框。”'));
check('拒绝空泛标题', sanitizeTitle('新会话') === '', sanitizeTitle('新会话'));
const context = namingContext([
	{ role: 'user', content: '第一问' },
	{ role: 'assistant', content: '第一答' },
	{ role: 'user', content: '[上下文摘要] 旧摘要' },
	{ role: 'assistant', content: '最近答复' },
]);
check('命名上下文含首尾并跳过摘要', context.includes('第一问') && context.includes('最近答复') && !context.includes('旧摘要'), context);

section('会话命名：占位标题不被后续消息覆盖');

const stubSession = await startSession(app, { title: '', cwd: '' });
appendNode(stubSession, { role: 'user', content: '整理本周笔记' });
await persistDelta(app, stubSession, stubSession.messages);
check(
	'首条用户消息生成占位标题',
	stubSession.title === '整理本周笔记' && stubSession.titleSource === 'stub',
	`${stubSession.title}/${stubSession.titleSource}`,
);
appendNode(stubSession, { role: 'assistant', content: '好的' });
await persistDelta(app, stubSession, stubSession.messages);
appendNode(stubSession, { role: 'user', content: '继续' });
await persistDelta(app, stubSession, stubSession.messages);
check(
	'后续「继续」不覆盖占位标题',
	stubSession.title === '整理本周笔记' && stubSession.titleSource === 'stub',
	`${stubSession.title}/${stubSession.titleSource}`,
);
const titleEntries = (await readSessionEntries(app, stubSession.id)).filter((entry) => entry.type === 'title');
check(
	'标题事件只记录首条消息',
	titleEntries.length === 1 && titleEntries[0].title === '整理本周笔记',
	titleEntries.map((entry) => entry.title).join(','),
);
const reopenedStub = await openSession(app, stubSession.id);
check('重开会话后标题仍稳定', reopenedStub.title === '整理本周笔记', reopenedStub.title);

section('会话命名：注入的记忆包不进标题');

const packSession = await startSession(app, { title: '', cwd: '' });
const injected = '整理本周笔记\n\n<memory_pack store="agent" tokens="916">\n<memory id="a">规则正文</memory>\n</memory_pack>\n<!-- memory-state: agent | rules/文件管理 -->';
appendNode(packSession, { role: 'user', content: injected });
await persistDelta(app, packSession, packSession.messages);
check('占位标题只取用户原话', packSession.title === '整理本周笔记', packSession.title);
await persistDelta(app, packSession, packSession.messages);
const packTitleEntries = (await readSessionEntries(app, packSession.id)).filter((entry) => entry.type === 'title');
check(
	'注入段不产生额外的标题事件',
	packTitleEntries.length === 1 && packTitleEntries[0].title === '整理本周笔记',
	packTitleEntries.map((entry) => entry.title).join('|'),
);

section('主循环内 task_end：usage 后到也要补写');

{
	const usageApp = makeApp();
	const runtime = {
		run: async (input) => {
			// 模拟模型在主循环里直接调用 task_end：此时 runtime.run 还没返回 usage。
			const active = getActiveRun({ signal: input.signal });
			if (active && !active.lifecycle.ended) {
				await taskEndTool.run(
					usageApp,
					{
						reason: '读取完成，准备收尾',
						magnitude: 'micro',
						summary: '读取文件并概括',
						reflection: '只读了头部，未核对全文；未违背基础规则。',
						errors: [],
						evolution_feedback: [],
					},
					{ signal: input.signal },
				);
			}
			const messages = [...(input.messages ?? [])];
			if (input.text) messages.push({ role: 'user', content: input.text });
			messages.push({ role: 'assistant', content: '已完成。' });
			return {
				content: '已完成。',
				messages,
				toolCalls: [],
				usage: { prompt_tokens: 321, completion_tokens: 9, total_tokens: 330 },
				stopped: 'done',
			};
		},
		tools: async () => ['task_start', 'task_end'],
		quick: async () => '',
		utils: { estimateTokens: () => 10, toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }) },
	};
	const agent = createVaultAgent({ app: usageApp, agent: runtime }, { maxSteps: 2, autoCompactRatio: 0 });
	const events = [];
	agent.subscribe((event) => events.push(event));
	await agent.prompt('读取一个文件并概括');
	const raw = usageApp.vault.adapter.files.get(factsPath(usageApp, 'agent', monthKey())) ?? '';
	const rows = raw
		.trim()
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	const ends = rows.filter((row) => row.type === 'task_end');
	check(
		'主循环 task_end 的 usage 被补写',
		ends.length === 1 && ends[0]?.usage?.total === 330 && ends[0]?.usage?.prompt === 321,
		JSON.stringify(ends.map((row) => row.usage)),
	);
	check('补写不新增 task_end 行', ends.length === 1, String(ends.length));
	check(
		'补写后广播 task-usage',
		events.some((event) => event.type === 'task-usage' && event.usage?.total === 330),
		events.map((event) => event.type).join(','),
	);
}
