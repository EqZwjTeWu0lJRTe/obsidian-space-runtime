// 2026-11-03 非 MCP 工具实测的回归用例：move 目录识别、trashFile 落点回报、
// expectedOutput 数量/条件断言、readFile 章节索引采样、listFiles 元信息、editFile 失配提示。
// 全部使用内存假 Vault，不写真实笔记。

import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';
import { assertToolResult } from '../../lib/agent/control-plane.js';
import { run as runMove } from '../../lib/agent-tools/move.js';
import { run as runTrash } from '../../lib/agent-tools/trash-file.js';
import { run as runEdit } from '../../lib/agent-tools/edit-file.js';
import { run as runList } from '../../lib/agent-tools/list-files.js';
import { run as runRead } from '../../lib/agent-tools/read-file.js';

async function caught(fn) {
	try {
		await fn();
		return '';
	} catch (error) {
		return String(error?.message ?? error);
	}
}

section('move 目标目录');

{
	const app = makeApp();
	await app.vault.adapter.write('a/keep.md', '内容\n');
	const result = await runMove(app, { path: 'a/keep.md', to: 'a/sub/' });
	check(
		'move 目标以 / 结尾时按目录处理，保留原文件名',
		result.to === 'a/sub/keep.md' && app.vault.adapter.files.has('a/sub/keep.md'),
		JSON.stringify(result),
	);
	check(
		'move 不会再把目录名当成新文件名',
		!app.vault.adapter.files.has('a/sub') && !app.vault.adapter.files.has('a/keep.md'),
		'',
	);
}

{
	const app = makeApp();
	await app.vault.adapter.write('b/x.md', '内容\n');
	const result = await runMove(app, { path: 'b/x.md', to: 'b/x' });
	check(
		'move 改成无扩展名时给出 warnings',
		Array.isArray(result.warnings) && result.warnings.length === 1 && result.to === 'b/x',
		JSON.stringify(result),
	);
}

section('trashFile 落点回报');

{
	const app = makeApp();
	await app.vault.adapter.write('c/local.md', '内容\n');
	const result = await runTrash(app, { path: 'c/local.md' });
	check(
		'本地 .trash 模式回报可核验路径',
		result.trashed === true && result.trashPath === '.trash/c/local.md' && result.preservedPath === true,
		JSON.stringify(result),
	);
}

{
	const app = makeApp();
	await app.vault.adapter.write('c/system.md', '内容\n');
	app.vault.getConfig = (key) => (key === 'trashOption' ? 'system' : undefined);
	app.fileManager.trashFile = async (file) => {
		app.vault.adapter.files.delete(file.path);
	};
	const result = await runTrash(app, { path: 'c/system.md' });
	check(
		'系统回收站模式说明落点不可核验，而不是只给 null',
		result.trashed === true &&
			result.trashPath === null &&
			result.trashOption === 'system' &&
			/系统回收站/.test(String(result.note ?? '')),
		JSON.stringify(result),
	);
}

section('expectedOutput 断言');

{
	const fail = assertToolResult('至少 30 个文件', '目录：home/widget-templates（0 个目录，11 个文件）');
	check('数量预期不足时拦截', fail.ok === false && fail.kind === 'count', JSON.stringify(fail));
}

{
	const pass = assertToolResult('至少 3 处命中', '命中 34 处，涉及 10 个文件');
	check('数量预期满足时放行', pass.ok === true, JSON.stringify(pass));
}

{
	const conditional = assertToolResult(
		'若搜 .mjs 生效，应命中多个文件；若为空则说明扩展名过滤有缺陷',
		'命中 34 处，涉及 10 个文件',
	);
	check('条件式预期不再被当成「预期为空」', conditional.ok === true, JSON.stringify(conditional));
}

section('readFile 章节索引');

{
	const app = makeApp();
	const lines = [];
	for (let i = 0; i < 200; i += 1) lines.push(i % 2 === 0 ? `## 标题${i}` : '正文');
	await app.vault.adapter.write('d/big.md', `${lines.join('\n')}\n`);
	const text = await runRead(app, { path: 'd/big.md' });
	check(
		'章节索引标明总数与采样条数',
		/\[章节索引：共 100 条，此处仅列前 \d+ 条\]/.test(text),
		text.slice(0, 200),
	);
}

section('listFiles 元信息');

{
	const app = makeApp();
	await app.vault.adapter.write('e/note.md', '十二个字符的正文\n');
	const plain = await runList(app, { path: 'e' });
	const withMeta = await runList(app, { path: 'e', withMeta: true });
	check('默认不附带大小与时间', !/·\s*\d{4}-\d{2}-\d{2}/.test(plain), plain);
	check('withMeta 附带大小与修改时间', /\d+ B · \d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(withMeta), withMeta);
}

section('editFile 失配提示');

{
	const app = makeApp();
	await app.vault.adapter.write('f/note.md', '第一行\n这是正确的内容\n第三行\n');
	const error = await caught(() =>
		runEdit(app, { path: 'f/note.md', oldText: '这段完全不在文件里', newText: 'x' }),
	);
	check('锚点失配时报错带定位提示', /最接近|没有与 oldText 相近/.test(error), error);
}
