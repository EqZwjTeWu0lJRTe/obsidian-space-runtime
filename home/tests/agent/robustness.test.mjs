import { createVaultAgent } from '../../lib/agent/index.js';
import { registerAgent } from '../../lib/agent.js';
import { sessionFilePath } from '../../lib/agent/sessions.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

async function storedMessages(app, sessionId) {
	const raw = await app.vault.adapter.read(sessionFilePath(app, sessionId));
	return raw
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line))
		.filter((entry) => entry.type === 'message')
		.map((entry) => entry.message);
}

section('中止收尾');
{
	const app = makeApp();
	let startedResolve;
	const started = new Promise((resolve) => {
		startedResolve = resolve;
	});
	const runtime = {
		run: ({ signal }) => {
			startedResolve();
			return new Promise((_, reject) => {
				signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
			});
		},
		tools: async () => ['task_start', 'task_end'],
		quick: async () => '',
		utils: { estimateTokens: () => 10, toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }) },
	};
	const agent = createVaultAgent({ app, agent: runtime }, { autoCompactRatio: 0 });
	const events = [];
	agent.subscribe((event) => events.push(event));
	const pending = agent.prompt('会被中止');
	await started;
	agent.abort();
	const result = await pending;
	check('中止结果标记 aborted', result.stopped === 'aborted' && result.aborted === true, `${result.stopped}/${result.aborted}`);
	check('发出 abort 与 turn-end', events.some((event) => event.type === 'abort') && events.some((event) => event.type === 'turn-end'), events.map((event) => event.type).join(','));
	const messages = await storedMessages(app, agent.sessionId);
	check('会话补 assistant 中止标记', messages.map((message) => message.role).join(',') === 'user,assistant' && String(messages.at(-1)?.content).startsWith('[本轮已中止]'), JSON.stringify(messages.at(-1)?.content));
}

section('失败轮收尾');
{
	const app = makeApp();
	const runtime = {
		run: async () => {
			throw new Error('模拟网络中断');
		},
		tools: async () => ['readFile', 'task_start', 'task_end'],
		quick: async () => '',
		utils: { estimateTokens: () => 10, toFilePointer: async () => ({ path: 'x', preview: '', chars: 0 }) },
	};
	const agent = createVaultAgent({ app, agent: runtime }, { maxSteps: 2, autoCompactRatio: 0 });
	const events = [];
	agent.subscribe((event) => events.push(event));
	const first = agent.prompt('第一轮');
	await Promise.resolve();
	const second = agent.prompt('排队第二轮');
	const settled = await Promise.allSettled([first, second]);
	const dropped = events.find((event) => event.type === 'queued-dropped');
	check('主轮失败、排队轮补跑', settled.map((item) => item.status).join(',') === 'rejected,fulfilled', settled.map((item) => item.status).join(','));
	check('丢弃的排队文本进事件', JSON.stringify(dropped?.texts) === JSON.stringify(['排队第二轮']), JSON.stringify(dropped?.texts));
	const messages = await storedMessages(app, agent.sessionId);
	check('会话补 assistant 失败标记', messages.map((message) => message.role).join(',') === 'user,assistant' && String(messages.at(-1)?.content).startsWith('[本轮执行失败]'), JSON.stringify(messages.at(-1)?.content));
	const month = new Date();
	const monthKey = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
	const facts = (app.vault.adapter.files.get(`home/system/memory/facts/facts-${monthKey}-agent.jsonl`) ?? '').trim().split('\n').filter(Boolean);
	check('任务事实有 start 与 end', facts.some((line) => line.includes('"task_start"')) && facts.some((line) => line.includes('"task_end"')), `rows=${facts.length}`);
}

section('appendToNote：写保护与 diff');
{
	const defs = new Map();
	const runtime = {
		registerTool(definition) {
			defs.set(definition.name, definition);
		},
		registerSkillGroup() {},
		registerHook() {
			return () => {};
		},
	};
	registerAgent(runtime);
	const tool = defs.get('appendToNote');
	check('appendToNote 已注册', Boolean(tool?.run), '');

	const app = makeApp();
	const adapter = app.vault.adapter;
	adapter.files.set('inbox/t.md', 'a\n');
	const first = await tool.run(app, { reason: 't', path: 'inbox/t.md', text: 'b\n' });
	check('追加已有文件返回 diff', first.path === 'inbox/t.md' && first.diff?.added === 1 && first.diff?.removed === 0 && adapter.files.get('inbox/t.md') === 'a\nb\n', JSON.stringify(first.diff));

	// 新建 .md 必须带 YAML 属性（文件管理规则），且已有文件不被补 frontmatter。
	const created = await tool.run(app, { reason: 't', path: 'inbox/new.md', text: 'x\ny\n' });
	const createdText = adapter.files.get('inbox/new.md') ?? '';
	check(
		'追加新文件自动创建',
		created.path === 'inbox/new.md' && createdText.endsWith('x\ny\n') && created.diff?.added > 2,
		JSON.stringify(created.diff),
	);
	check(
		'新文件补 date/updated/tags/permalink',
		/^---\ndate: \d{4}-\d{2}-\d{2}\nupdated: \d{4}-\d{2}-\d{2} \d{2}:\d{2}\ntags: \[\]\npermalink: inbox\/new\n---\n\nx\ny\n$/.test(createdText),
		createdText.slice(0, 200),
	);
	check('已有文件追加不补 frontmatter', adapter.files.get('inbox/t.md') === 'a\nb\n');

	const plain = await tool.run(app, { reason: 't', path: 'inbox/note.txt', text: 'plain\n' });
	check('非 Markdown 新文件不补 frontmatter', plain.path === 'inbox/note.txt' && adapter.files.get('inbox/note.txt') === 'plain\n');

	const withFm = await tool.run(app, { reason: 't', path: 'inbox/fm.md', text: '---\ntitle: 自带\n---\n\n正文\n' });
	check('自带 frontmatter 不重复添加', adapter.files.get('inbox/fm.md') === '---\ntitle: 自带\n---\n\n正文\n', adapter.files.get('inbox/fm.md'));

	const currentTool = defs.get('readCurrentNote');
	const noFile = await currentTool.run(app);
	check(
		'无活动笔记时返回可读的错误说明',
		typeof noFile?.error === 'string' && noFile.error.includes('没有活动笔记'),
		JSON.stringify(noFile),
	);

	const blocked = [];
	for (const bad of ['规则/__agent-test.md', '.obsidian/__agent-test.md', '../escape.md', '/abs.md']) {
		try {
			await tool.run(app, { reason: 't', path: bad, text: 'x' });
			blocked.push(`${bad}:未拦截`);
		} catch (err) {
			blocked.push(`${bad}:${err.message}`);
		}
	}
	check('受保护目录与越界路径全部拦截', blocked.every((line) => !line.endsWith('未拦截')), blocked.join(' | '));
	check(
		'被拦截的路径没有落盘',
		[...adapter.files.keys()].sort().join(',') === 'inbox/fm.md,inbox/new.md,inbox/note.txt,inbox/t.md',
		[...adapter.files.keys()].join(','),
	);
}
