// 新任务交接：上一任务摘要 <previous_task> 的生成、会话隔离与一次性注入。
// 旧会话必须原样保留；摘要只进新会话的第一条用户消息。

import { createVaultAgent } from '../../lib/agent/index.js';
import {
	buildHandoff,
	clearPendingHandoff,
	handoffPath,
	readPendingHandoff,
	renderSessionHandoff,
	renderTaskHandoff,
	takeHandoff,
	writePendingHandoff,
} from '../../lib/agent/handoff.js';
import { factsPath } from '../../lib/memory/paths.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

function seedEnd(app, row) {
	const path = factsPath(app, 'agent');
	const prev = app.vault.adapter.files.get(path) ?? '';
	app.vault.adapter.files.set(path, prev + `${JSON.stringify(row)}\n`);
}

function endRow(overrides = {}) {
	return {
		type: 'task_end',
		taskId: 'task-handoff-test',
		sessionId: 's-old',
		at: '2026-11-01T03:00:00.000Z',
		status: 'success',
		stopped: 'done',
		goal: '审计 home/lib/agent 的模块职责',
		summary: '完成审计并写入一份自测笔记',
		errors: [{ tag: 'tool.timeout', detail: 'searchFiles 命中上限，改用 listFiles' }],
		trace: [
			{ tool: 'readFile', target: 'home/lib/agent/hooks.js', ok: true },
			{ tool: 'writeFile', target: 'inbox/上下文维护自测.md', ok: true },
		],
		...overrides,
	};
}

const estimateTokens = (value) =>
	typeof value === 'string' ? Math.ceil(value.length / 4) : Math.ceil(String(value ?? '').length / 4);

function runtimeFor(calls) {
	return {
		run: async (input) => {
			calls.push(input);
			const messages = [...(input.messages ?? [])];
			if (input.text) messages.push({ role: 'user', content: input.text });
			messages.push({ role: 'assistant', content: '收到新任务' });
			return {
				content: '收到新任务',
				messages,
				toolCalls: [],
				usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
				stopped: 'done',
			};
		},
		tools: async () => ['readFile'],
		quick: async () => '',
		utils: {
			estimateTokens,
			toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }),
		},
	};
}

function userTextOf(input) {
	const messages = [...(input.messages ?? [])];
	if (input.text) messages.push({ role: 'user', content: input.text });
	const lastUser = [...messages].reverse().find((message) => message?.role === 'user');
	return String(lastUser?.content ?? input.text ?? '');
}

section('交接块：任务卷宗渲染');

{
	const row = endRow({ errors: Array.from({ length: 6 }, (_, i) => ({ tag: `e${i}`, detail: `问题 ${i} ${'x'.repeat(130)}` })) });
	const handoff = renderTaskHandoff(row);
	check('带任务 id 与来源', handoff.text.includes('source="task"') && handoff.text.includes('task-handoff-test'), handoff.text.slice(0, 120));
	check('包含目标、结果与关键路径', handoff.text.includes('目标：') && handoff.text.includes('结果：') && handoff.text.includes('home/lib/agent/hooks.js'), handoff.text);
	check('遗留问题最多 4 条', (handoff.text.match(/^- \[/gm) ?? []).length === 4, String((handoff.text.match(/^- \[/gm) ?? []).length));
	check('总长压到 1000 字符以内', handoff.chars <= 1000 && handoff.text.length <= 1000, String(handoff.chars));
	check('关闭标签完整', handoff.text.endsWith('</previous_task>'), handoff.text.slice(-60));
	check('成功任务不重复带原计划', !handoff.text.includes('原计划：'), handoff.text);
	const planRow = renderTaskHandoff(endRow({ status: 'error', stopped: 'error', plan: '先读，再写' }));
	check('未完成任务带原计划', planRow.text.includes('原计划：先读，再写'), planRow.text);
	check('没有目标与结果时不生成', renderTaskHandoff({ type: 'task_end', taskId: 't' }) === null, '');
}

section('交接块：会话兜底');

{
	const session = {
		id: 's-1',
		updatedAt: '2026-11-01T04:00:00.000Z',
		messages: [
			{ role: 'user', content: '帮我核对一下预算配置' },
			{ role: 'assistant', content: '已核对，预算为 64k，压缩阈值 72%。' },
		],
	};
	const handoff = renderSessionHandoff(session);
	check('兜底块标记来源会话', handoff.text.includes('source="session"'), handoff.text);
	check('带上一轮指令与回答', handoff.text.includes('上一轮指令：帮我核对') && handoff.text.includes('上一轮回答：已核对'), handoff.text);
	check('空会话不生成兜底', renderSessionHandoff({ id: 's', messages: [] }) === null, '');
}

section('交接块：取最近任务并可排除');

{
	const app = makeApp();
	seedEnd(app, endRow({ taskId: 'task-old', sessionId: 's-old', at: '2026-10-31T01:00:00.000Z', summary: '旧任务' }));
	seedEnd(app, endRow({ taskId: 'task-new', sessionId: 's-other', at: '2026-11-01T01:00:00.000Z', summary: '新任务' }));
	const latest = await buildHandoff(app, {});
	check('没有当前会话时取最新 task_end', latest.taskId === 'task-new' && latest.text.includes('新任务'), latest.taskId);
	const skipped = await buildHandoff(app, { excludeTaskId: 'task-new' });
	check('排除后可退到上一条', skipped.taskId === 'task-old', skipped.taskId);
	const scoped = await buildHandoff(app, { session: { id: 's-old', messages: [] } });
	check('优先取当前会话的卷宗', scoped.taskId === 'task-old', scoped.taskId);
	const nothing = await buildHandoff(app, { session: { id: 's-empty', messages: [] } });
	check('当前空会话没有卷宗时不串到别的会话', nothing === null, String(nothing?.taskId));
	const sessionFallback = await buildHandoff(app, {
		session: { id: 's-chat', updatedAt: '2026-11-01T02:00:00.000Z', messages: [{ role: 'assistant', content: '只聊过一句' }] },
	});
	check('当前会话有内容时退回会话问答', sessionFallback?.source === 'session', String(sessionFallback?.source));
}

section('交接块：待用文件只归一个会话');

{
	const app = makeApp();
	const session = { id: 's-new', messages: [] };
	await writePendingHandoff(app, { ...renderTaskHandoff(endRow()), sessionId: 's-new' });
	const stored = await readPendingHandoff(app);
	check('写入后可按会话读回', stored?.sessionId === 's-new' && stored.text.includes('task-handoff-test'), String(stored?.sessionId));
	const wrong = await takeHandoff({ app, session: { id: 's-other', messages: [] } });
	check('会话 id 不符不取出也不清除', wrong === null && (await readPendingHandoff(app)) !== null, '');
	const taken = await takeHandoff({ app, session });
	check('空会话取出交接', taken?.sessionId === 's-new', String(taken?.sessionId));
	check('取出后删除待用文件', (await readPendingHandoff(app)) === null && !app.vault.adapter.files.has(handoffPath(app)), '');

	await writePendingHandoff(app, { ...renderTaskHandoff(endRow()), sessionId: 's-run' });
	const skipped = await takeHandoff({ app, session: { id: 's-run', messages: [{ role: 'user', content: '已有消息' }] } });
	check('已开跑的会话不注入并清掉过期交接', skipped === null && (await readPendingHandoff(app)) === null, '');
	await writePendingHandoff(app, { ...renderTaskHandoff(endRow()), sessionId: 's-new' });
	await clearPendingHandoff(app);
	check('可显式清理待用交接', (await readPendingHandoff(app)) === null, '');
}

section('Agent：新任务换会话并注入摘要');

{
	const app = makeApp();
	seedEnd(app, endRow());
	const calls = [];
	const agent = createVaultAgent({ app, agent: runtimeFor(calls) }, { maxSteps: 1, autoCompactRatio: 0 });
	const oldId = agent.sessionId;
	const created = await agent.newTask();
	check('新任务生成新会话', Boolean(created.id) && created.id !== oldId, `${oldId} -> ${created.id}`);
	check('返回交接摘要元信息', created.handoff?.taskId === 'task-handoff-test' && created.handoff.chars <= 1000, JSON.stringify(created.handoff));
	await agent.prompt('换一个完全不相关的新任务');
	const text = userTextOf(calls[0]);
	check('第一条用户消息带 <previous_task>', text.startsWith('换一个完全不相关的新任务') && text.includes('<previous_task'), text.slice(0, 120));
	check('摘要内容进入请求', text.includes('审计 home/lib/agent 的模块职责') && text.includes('task-handoff-test'), text.slice(0, 300));
	check('注入后待用文件已清空', (await readPendingHandoff(app)) === null, '');

	await agent.prompt('继续当前任务');
	check('后续用户消息不重复贴摘要', !userTextOf(calls[1]).includes('<previous_task'), userTextOf(calls[1]).slice(0, 120));
}

section('Agent：旧会话保留，硬新会话不带摘要');

{
	const app = makeApp();
	seedEnd(app, endRow());
	const calls = [];
	const agent = createVaultAgent({ app, agent: runtimeFor(calls) }, { maxSteps: 1, autoCompactRatio: 0 });
	await agent.prompt('第一段任务');
	const firstId = agent.sessionId;
	const firstPath = `home/system/data/agent-sessions/${firstId}.jsonl`;
	check('首个会话文件已落盘', app.vault.adapter.files.has(firstPath), firstPath);

	await agent.newTask();
	check('旧会话文件仍在', app.vault.adapter.files.has(firstPath), firstPath);
	await agent.newSession();
	check('硬新会话清掉待用交接', (await readPendingHandoff(app)) === null, '');
	await agent.prompt('直接开新会话');
	check('硬新会话不注入摘要', !userTextOf(calls[calls.length - 1]).includes('<previous_task'), userTextOf(calls[calls.length - 1]).slice(0, 120));
}

section('Agent：空会话复用与重载后仍能注入');

{
	const app = makeApp();
	seedEnd(app, endRow());
	const calls = [];
	const agent = createVaultAgent({ app, agent: runtimeFor(calls) }, { maxSteps: 1, autoCompactRatio: 0 });
	const fresh = await agent.newTask();
	const again = await agent.newTask();
	check('连续新任务各自换会话', fresh.id !== again.id, `${fresh.id} / ${again.id}`);
	const pending = await readPendingHandoff(app);
	check('待用摘要跟随最新会话', pending?.sessionId === again.id, `${pending?.sessionId} / ${again.id}`);

	// 模拟界面重载：新实例通过 agent-last-session 找回那个空会话，待用交接仍能生效。
	const reloaded = createVaultAgent({ app, agent: runtimeFor(calls) }, { maxSteps: 1, autoCompactRatio: 0 });
	await reloaded.prompt('重载后的新任务');
	check('重载后第一条消息仍带摘要', userTextOf(calls[calls.length - 1]).includes('<previous_task'), userTextOf(calls[calls.length - 1]).slice(0, 120));
}
