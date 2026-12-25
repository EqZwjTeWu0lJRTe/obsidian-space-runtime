// 三层上下文压缩管道：
// 第一层（本地）工具结果 2000 落盘 / 历史 700 截断 / 写操作只留 Diff；
// 第二层（LLM）≤300 字核心记忆提纯；
// 第三层（滑窗）提纯后仍超预算就从最旧消息开始丢弃。

import {
	dedupeToolResults,
	foldStaleReads,
	foldWriteArguments,
	installAgentHooks,
	pruneToolResults,
} from '../../lib/agent/hooks.js';
import {
	clipDistill,
	completeCompaction,
	planCompaction,
	slideToBudget,
} from '../../lib/agent/compaction.js';
import { setActiveRun } from '../../lib/agent/events.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

const estimateTokens = (value) =>
	Array.isArray(value)
		? value.reduce((sum, message) => sum + Math.ceil(String(message.content ?? '').length / 4), 0)
		: Math.ceil(String(value ?? '').length / 4);

section('第一层：新工具结果超过 8000 字符落盘');

{
	const app = makeApp();
	const hooks = new Map();
	const pointers = [];
	const runtime = {
		registerHook(name, callback) {
			hooks.set(name, callback);
			return () => hooks.delete(name);
		},
		utils: {
			estimateTokens,
			toFilePointer: async (text) => {
				pointers.push(text);
				return { path: 'home/system/data/agent-cache/ptr.md', chars: text.length, preview: text.slice(0, 40) };
			},
		},
	};
	installAgentHooks(runtime);
	const run = { app, stepResults: new Map(), toolSteps: new Map(), toolNames: new Map(), toolSigs: new Map(), toolResults: [], elided: new Set(), emit() {} };
	const release = setActiveRun(run);
	const onToolResult = hooks.get('onToolResult');

	const big = await onToolResult({ name: 'searchFiles', id: 'big-1', args: {} }, 'x'.repeat(8100), { step: 0 });
	check('超过 8000 字符换成磁盘指针', String(big).startsWith('[工具结果过大，已落盘]') && pointers.length === 1, String(big).slice(0, 60));
	check('指针预览压到 700 字符级', String(big).length < 1000, String(big).length);

	const small = await onToolResult({ name: 'readFile', id: 'small-1', args: {} }, 'y'.repeat(7900), { step: 0 });
	check('7900 字符原样保留', small === undefined && pointers.length === 1, String(small));

	const writeText = JSON.stringify({
		path: '日记/a.md',
		chars: 9000,
		lines: 400,
		diff: { added: 80, removed: 1, snippet: Array.from({ length: 80 }, (_, i) => `+ 新行 ${i} ${'z'.repeat(110)}`).join('\n') },
	});
	const writeOut = await onToolResult({ name: 'editFile', id: 'write-1', args: {} }, writeText, { step: 0 });
	check(
		'写操作只回 Diff 摘要',
		String(writeOut).startsWith('[写操作结果]') &&
			String(writeOut).includes('文件 日记/a.md') &&
			String(writeOut).includes('+80/-1') &&
			!String(writeOut).includes('新行 19'),
		String(writeOut).slice(0, 100),
	);
	check('写操作不再额外落盘', pointers.length === 1, String(pointers.length));

	release();
}

section('第一层：历史工具结果超过 700 字符截断');

{
	const runtime = {
		utils: {
			estimateTokens,
			toFilePointer: async (text) => ({ path: 'home/system/data/agent-cache/old.md', preview: '', chars: text.length }),
		},
	};
	const run = {
		toolSteps: new Map([['old', 1], ['tiny', 1], ['write', 1], ['new', 10]]),
		toolNames: new Map([['old', 'readFile'], ['tiny', 'readFile'], ['write', 'editFile'], ['new', 'readFile']]),
		elided: new Set(),
		emit() {},
	};
	const writeContent = JSON.stringify({
		path: '日记/b.md',
		chars: 120,
		lines: 4,
		diff: { added: 1, removed: 1, snippet: '+ 新\n- 旧' },
		note: 'n'.repeat(3000),
	});
	const messages = [
		{ role: 'tool', tool_call_id: 'old', content: 'a'.repeat(6000) },
		{ role: 'tool', tool_call_id: 'tiny', content: 't'.repeat(650) },
		{ role: 'tool', tool_call_id: 'write', content: writeContent },
		{ role: 'tool', tool_call_id: 'new', content: 'b'.repeat(6000) },
	];
	const out = await pruneToolResults({ runtime, messages, run, step: 10, budget: 5000 });
	const oldRow = messages.find((message) => message.tool_call_id === 'old');
	const tinyRow = messages.find((message) => message.tool_call_id === 'tiny');
	const writeRow = messages.find((message) => message.tool_call_id === 'write');
	const newRow = messages.find((message) => message.tool_call_id === 'new');
	check('超 700 字符的旧结果只剩指针', oldRow.content.startsWith('[结果已折叠') && oldRow.content.length < 6000, oldRow.content.slice(0, 60));
	check('650 字符的短结果不动', tinyRow.content === 't'.repeat(650), tinyRow.content.slice(0, 30));
	check(
		'旧写操作也保留 Diff 而不是裸指针',
		writeRow.content.startsWith('[写操作结果]') && writeRow.content.includes('+1/-1') && !writeRow.content.includes('nnnn'),
		writeRow.content.slice(0, 100),
	);
	check('最近两步不动', newRow.content === 'b'.repeat(6000), newRow.content.slice(0, 30));
	check('淘汰只改内容不删消息', messages.length === 4 && out.count >= 2, JSON.stringify(out));
}

section('第一层：同签名调用只保留最新结果');

{
	const pointers = [];
	const runtime = {
		utils: {
			estimateTokens,
			toFilePointer: async (text) => {
				pointers.push(text);
				return { path: 'home/system/data/agent-cache/dup.md', preview: '', chars: text.length };
			},
		},
	};
	const sig = 'readFile|{"path":"a.md"}';
	const sameRun = {
		toolResults: [
			{ callId: 's1', sig, name: 'readFile', hash: 7, length: 5000, pointer: '' },
			{ callId: 's2', sig, name: 'readFile', hash: 7, length: 5000, pointer: '' },
		],
		elided: new Set(),
		emit() {},
	};
	const sameMessages = [
		{ role: 'tool', tool_call_id: 's1', content: 'a'.repeat(5000) },
		{ role: 'tool', tool_call_id: 's2', content: 'a'.repeat(5000) },
	];
	const same = await dedupeToolResults({ runtime, messages: sameMessages, run: sameRun });
	check(
		'相同结果：旧调用指向最新调用',
		same.count === 1 &&
			sameMessages[0].content.startsWith('[与上次相同]') &&
			sameMessages[0].content.includes('s2') &&
			sameMessages[1].content === 'a'.repeat(5000),
		sameMessages[0].content.slice(0, 120),
	);
	check('相同结果不重复落盘', pointers.length === 0 && same.spilled === 0, String(pointers.length));

	const diffRun = {
		toolResults: [
			{ callId: 'd1', sig, name: 'readFile', hash: 1, length: 5000, pointer: '' },
			{ callId: 'd2', sig, name: 'readFile', hash: 2, length: 5000, pointer: '' },
		],
		elided: new Set(),
		emit() {},
	};
	const diffMessages = [
		{ role: 'tool', tool_call_id: 'd1', content: 'old-content'.repeat(500) },
		{ role: 'tool', tool_call_id: 'd2', content: 'new-content'.repeat(500) },
	];
	const diff = await dedupeToolResults({ runtime, messages: diffMessages, run: diffRun });
	check(
		'结果不同：旧结果先落盘再换标记',
		diff.count === 1 &&
			pointers.length === 1 &&
			diffMessages[0].content.startsWith('[已被后续同参数调用取代]') &&
			diffMessages[0].content.includes('home/system/data/agent-cache/dup.md') &&
			diffMessages[0].content.includes('d2'),
		diffMessages[0].content.slice(0, 160),
	);
	check('最新一次结果原样保留', diffMessages[1].content === 'new-content'.repeat(500), '');

	const again = await dedupeToolResults({ runtime, messages: diffMessages, run: diffRun });
	check('去重幂等，不重复发事件', again.count === 0 && pointers.length === 1, JSON.stringify(again));

	const spilledPointers = [];
	const spilledRuntime = {
		utils: {
			estimateTokens,
			toFilePointer: async (text) => {
				spilledPointers.push(text);
				return { path: 'home/system/data/agent-cache/again.md', preview: '', chars: text.length };
			},
		},
	};
	const header = (path) =>
		`[工具结果过大，已落盘] readFile 返回 6000 字符，完整内容保存到 ${path}。\n预览（头尾节选）：\n${'摘要内容'.repeat(120)}`;
	const headerRun = {
		toolResults: [
			{ callId: 'h1', sig, name: 'readFile', hash: 9, length: 6000, pointer: 'a.md' },
			{ callId: 'h2', sig, name: 'readFile', hash: 9, length: 6000, pointer: 'b.md' },
		],
		elided: new Set(),
		emit() {},
	};
	const headerMessages = [
		{ role: 'tool', tool_call_id: 'h1', content: header('home/system/data/agent-cache/a.md') },
		{ role: 'tool', tool_call_id: 'h2', content: header('home/system/data/agent-cache/b.md') },
	];
	const headerOut = await dedupeToolResults({ runtime: spilledRuntime, messages: headerMessages, run: headerRun });
	check(
		'重复大文件读取（落盘指针）也去重',
		headerOut.count === 1 && headerMessages[0].content.startsWith('[与上次相同]') && headerMessages[0].content.includes('h2'),
		headerMessages[0].content.slice(0, 100),
	);

	const differRun = {
		toolResults: [
			{ callId: 'x1', sig, name: 'readFile', hash: 3, length: 6000, pointer: 'a.md' },
			{ callId: 'x2', sig, name: 'readFile', hash: 4, length: 6000, pointer: 'b.md' },
		],
		elided: new Set(),
		emit() {},
	};
	const differMessages = [
		{ role: 'tool', tool_call_id: 'x1', content: header('home/system/data/agent-cache/a.md') },
		{ role: 'tool', tool_call_id: 'x2', content: header('home/system/data/agent-cache/b.md') },
	];
	const differOut = await dedupeToolResults({ runtime: spilledRuntime, messages: differMessages, run: differRun });
	check(
		'落盘指针内容不同：直接引用原文路径，不二次落盘',
		differOut.count === 1 &&
			spilledPointers.length === 0 &&
			differMessages[0].content.startsWith('[已被后续同参数调用取代]') &&
			differMessages[0].content.includes('home/system/data/agent-cache/a.md'),
		differMessages[0].content.slice(0, 160),
	);
}

section('第一层：超过 8 步的结果即使未超预算也折叠');

{
	const runtime = {
		utils: {
			estimateTokens,
			toFilePointer: async (text) => ({ path: 'home/system/data/agent-cache/age.md', preview: '', chars: text.length }),
		},
	};
	const writeJson = JSON.stringify({
		path: '日记/c.md',
		chars: 2000,
		lines: 50,
		diff: { added: 3, removed: 1, snippet: '+ 新\n- 旧' },
		note: 'n'.repeat(3000),
	});
	const run = {
		toolSteps: new Map([['a1', 1], ['a4', 4], ['a9', 9], ['w2', 2]]),
		toolNames: new Map([['a1', 'readFile'], ['a4', 'readFile'], ['a9', 'readFile'], ['w2', 'editFile']]),
		elided: new Set(),
		emit() {},
	};
	const messages = [
		{ role: 'tool', tool_call_id: 'a1', content: 'A'.repeat(4000) },
		{ role: 'tool', tool_call_id: 'a4', content: 'B'.repeat(4000) },
		{ role: 'tool', tool_call_id: 'a9', content: 'C'.repeat(4000) },
		{ role: 'tool', tool_call_id: 'w2', content: writeJson },
	];
	// 预算给到极大，确认折叠不是预算触发的。
	const out = await pruneToolResults({ runtime, messages, run, step: 10, budget: 500000 });
	check(
		'超 8 步的旧结果折成指针',
		out.stage === 'age' &&
			out.count === 2 &&
			messages[0].content.startsWith('[结果已折叠，原路径:') &&
			messages[0].content.includes('readFile'),
		JSON.stringify({ out, row: messages[0].content.slice(0, 80) }),
	);
	check(
		'旧写操作按步龄换成 Diff 摘要',
		messages[3].content.startsWith('[写操作结果]') &&
			messages[3].content.includes('+3/-1') &&
			!messages[3].content.includes('nnnn'),
		messages[3].content.slice(0, 100),
	);
	check('未满 8 步与最近两步不动', messages[1].content === 'B'.repeat(4000) && messages[2].content === 'C'.repeat(4000), '');
	const repeat = await pruneToolResults({ runtime, messages, run, step: 10, budget: 500000 });
	check('步龄折叠幂等', repeat.count === 0 && repeat.stage === 'age', JSON.stringify(repeat));
}

section('第一层：成功写入后折叠旧 assistant 的写参数');

{
	const big = 'x'.repeat(3000);
	const writeArgs = JSON.stringify({ path: '笔记/a.md', content: big, reason: '写' });
	const editArgs = JSON.stringify({ path: '笔记/b.md', oldText: 'y'.repeat(900), newText: 'z'.repeat(900) });
	const failArgs = JSON.stringify({ path: '笔记/c.md', content: big });
	const messages = [
		{ role: 'assistant', content: '', tool_calls: [{ id: 'w1', type: 'function', function: { name: 'writeFile', arguments: writeArgs } }] },
		{ role: 'tool', tool_call_id: 'w1', content: JSON.stringify({ path: '笔记/a.md', chars: 3000, lines: 40 }) },
		{ role: 'assistant', content: '', tool_calls: [{ id: 'w9', type: 'function', function: { name: 'editFile', arguments: editArgs } }] },
		{ role: 'tool', tool_call_id: 'w9', content: JSON.stringify({ path: '笔记/b.md', chars: 900, lines: 10 }) },
		{ role: 'assistant', content: '', tool_calls: [{ id: 'wf', type: 'function', function: { name: 'writeFile', arguments: failArgs } }] },
		{ role: 'tool', tool_call_id: 'wf', content: JSON.stringify({ error: '写入失败' }) },
	];
	const run = { toolSteps: new Map([['w1', 3], ['w9', 9], ['wf', 3]]), emit() {} };
	const out = foldWriteArguments({ messages, run, step: 10 });
	const folded = JSON.parse(messages[0].tool_calls[0].function.arguments);
	check(
		'成功写入的旧参数换成短标记',
		out.count === 1 &&
			out.chars > 2000 &&
			folded.path === '笔记/a.md' &&
			folded.content.startsWith('[已折叠 3000 字符') &&
			folded.reason === '写',
		JSON.stringify({ out, folded: folded.content.slice(0, 60) }),
	);
	check(
		'折叠占位保留头尾预览',
		folded.content.includes('开头：' + 'x'.repeat(120)) &&
			folded.content.includes('结尾：' + 'x'.repeat(80)) &&
			folded.content.length < 400,
		`${folded.content.length} 字符`,
	);
	check(
		'最近两步与失败写入不折叠',
		JSON.parse(messages[2].tool_calls[0].function.arguments).oldText.length === 900 &&
			JSON.parse(messages[4].tool_calls[0].function.arguments).content.length === 3000,
		'',
	);
	const again = foldWriteArguments({ messages, run, step: 10 });
	check('写参数折叠幂等', again.count === 0 && again.chars === 0, JSON.stringify(again));
}

section('第一层：同路径写入后旧读取折成指针');

{
	const pointers = [];
	const runtime = {
		utils: {
			estimateTokens,
			toFilePointer: async (text) => {
				pointers.push(text);
				return { path: 'home/system/data/agent-cache/stale-read.md', preview: '', chars: text.length };
			},
		},
	};
	const call = (id, name, args) => ({
		id,
		type: 'function',
		function: { name, arguments: JSON.stringify(args) },
	});
	const messages = [
		{ role: 'assistant', content: '', tool_calls: [call('r1', 'readFile', { path: '笔记/a.md' })] },
		{ role: 'tool', tool_call_id: 'r1', content: 'R'.repeat(4000) },
		{ role: 'assistant', content: '', tool_calls: [call('w1', 'writeFile', { path: '笔记/a.md', content: '新正文' })] },
		{ role: 'tool', tool_call_id: 'w1', content: JSON.stringify({ path: '笔记/a.md', chars: 200, lines: 5 }) },
		{ role: 'assistant', content: '', tool_calls: [call('r2', 'readFile', { path: '笔记/a.md' })] },
		{ role: 'tool', tool_call_id: 'r2', content: 'S'.repeat(4000) },
		{ role: 'assistant', content: '', tool_calls: [call('r3', 'readFile', { path: '笔记/b.md' })] },
		{ role: 'tool', tool_call_id: 'r3', content: 'T'.repeat(4000) },
		{ role: 'assistant', content: '', tool_calls: [call('w2', 'editFile', { path: '笔记/b.md', oldText: '旧', newText: '新' })] },
		{ role: 'tool', tool_call_id: 'w2', content: JSON.stringify({ error: '编辑失败' }) },
	];
	const run = {
		toolSteps: new Map([['r1', 3], ['w1', 6], ['r2', 8], ['r3', 3], ['w2', 6]]),
		elided: new Set(),
		emit() {},
	};
	const out = await foldStaleReads({ runtime, messages, run, step: 10 });
	check(
		'写前读取折成指针并指向写入调用',
		out.count === 1 &&
			messages[1].content.startsWith('[已被后续写入取代]') &&
			messages[1].content.includes('笔记/a.md') &&
			messages[1].content.includes('w1') &&
			messages[1].content.includes('stale-read.md'),
		messages[1].content.slice(0, 160),
	);
	check(
		'写入后的重读与失败写入不动',
		messages[5].content === 'S'.repeat(4000) && messages[7].content === 'T'.repeat(4000),
		'',
	);
	const again = await foldStaleReads({ runtime, messages, run, step: 10 });
	check('写后失效折叠幂等', again.count === 0 && pointers.length === 1, JSON.stringify(again));

	const recentMessages = [
		{ role: 'assistant', content: '', tool_calls: [call('r4', 'readFile', { path: '笔记/c.md' })] },
		{ role: 'tool', tool_call_id: 'r4', content: 'U'.repeat(4000) },
		{ role: 'assistant', content: '', tool_calls: [call('w3', 'writeFile', { path: '笔记/c.md', content: '新' })] },
		{ role: 'tool', tool_call_id: 'w3', content: JSON.stringify({ path: '笔记/c.md', chars: 10 }) },
	];
	const recentRun = { toolSteps: new Map([['r4', 9], ['w3', 10]]), elided: new Set(), emit() {} };
	const recent = await foldStaleReads({ runtime, messages: recentMessages, run: recentRun, step: 10 });
	check('最近两步的读取保护', recent.count === 0 && recentMessages[1].content === 'U'.repeat(4000), JSON.stringify(recent));
}

section('第二层：≤300 字核心记忆提纯');

{
	const history = [
		{ role: 'system', content: '系统提示' },
		{ role: 'user', content: '第一问'.repeat(800) },
		{ role: 'assistant', content: '第一答'.repeat(800) },
		{ role: 'user', content: '第二问'.repeat(800) },
		{ role: 'assistant', content: '第二答'.repeat(800) },
		{ role: 'user', content: '最近问题' },
		{ role: 'assistant', content: '最近回答' },
	];
	let prompt = '';
	const runtime = {
		utils: { estimateTokens },
		quick: async (system, text) => {
			prompt = `${system}\n${text}`;
			return `目标：测试\n进度：${'进'.repeat(600)}`;
		},
	};
	const plan = planCompaction({ runtime, messages: history, keepRecentTokens: 1000 });
	const completed = await completeCompaction({ runtime, plan });
	check('提纯结果硬上限 300 字', completed.compacted && completed.summary.length <= 300, String(completed.summary.length));
	check('摘要消息进入上下文', completed.summaryMessage.content.startsWith('[上下文摘要') && completed.messages.filter((m) => m.role === 'system').length === 1, '');
	check('提纯提示词写明 300 字与四项', prompt.includes('300') && prompt.includes('目标') && prompt.includes('易错') && prompt.includes('路径'), prompt.slice(0, 120));
	check('clipDistill 直接截到上限', clipDistill('一'.repeat(600)).length === 300, String(clipDistill('一'.repeat(600)).length));

	const fallbackRuntime = {
		utils: { estimateTokens },
		quick: async () => {
			throw new Error('模型不可用');
		},
	};
	const fallbackPlan = planCompaction({ runtime: fallbackRuntime, messages: history, keepRecentTokens: 1000 });
	const fallback = await completeCompaction({ runtime: fallbackRuntime, plan: fallbackPlan });
	check(
		'提纯模型不可用时机械回退仍 ≤300 字',
		fallback.compacted && fallback.summary.length <= 300 && fallback.summary.includes('目标'),
		fallback.summary.slice(0, 80),
	);
}

section('第三层：滑动窗口兜底');

{
	const runtime = { utils: { estimateTokens } };
	const summary = { role: 'user', content: '[上下文摘要 · 早期对话已压缩]\n目标：跑测试\n进度：已过半' };
	const messages = [
		{ role: 'system', content: 'sys'.repeat(100) },
		summary,
		...Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: `m${i}`.repeat(200) })),
		{ role: 'user', content: '最新问题' },
	];
	const out = slideToBudget({ runtime, messages, messageBudget: 300 });
	check('滑窗后低于预算', out.changed && out.tokensAfter <= 300, JSON.stringify({ before: out.tokensBefore, after: out.tokensAfter }));
	check('保留 system 与提纯摘要', out.messages[0].role === 'system' && out.messages[1] === summary, '');
	check('保留最新消息', out.messages.at(-1)?.content === '最新问题', String(out.messages.at(-1)?.content));
	check('丢弃的是最旧消息', !out.messages.some((message) => message.content === 'm0'.repeat(200)), '');

	const paired = [
		{ role: 'system', content: 'sys' },
		{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'searchFiles', arguments: '{}' } }] },
		{ role: 'tool', tool_call_id: 'c1', content: 'r'.repeat(400) },
		{ role: 'user', content: '完成了吗' },
	];
	const slid = slideToBudget({ runtime, messages: paired, messageBudget: 60 });
	check(
		'切点不留下孤儿 tool 结果',
		slid.changed && !slid.messages.some((message) => message.role === 'tool') && slid.messages.at(-1)?.content === '完成了吗',
		JSON.stringify(slid.messages.map((message) => message.role)),
	);
}
