// 工具可用性回归：grep 选项与路径范围、readFile 预览体积、searchFiles 每文件上限、
// 开工前的只读探查预算、记忆模型调用的端点回退。

import { createRequire } from 'node:module';
import { parseShellCommand, runVaultShell } from '../../lib/agent/vault-shell.js';
import { searchVault } from '../../lib/agent/vault-io.js';
import { assertToolResult, planSnapshot } from '../../lib/agent/control-plane.js';
import * as askApproval from '../../lib/agent-tools/askApproval.js';
import * as editFile from '../../lib/agent-tools/edit-file.js';
import * as listFiles from '../../lib/agent-tools/list-files.js';
import * as moveTool from '../../lib/agent-tools/move.js';
import * as readFile from '../../lib/agent-tools/read-file.js';
import * as runVaultCheck from '../../lib/agent-tools/run-vault-check.js';
import * as searchFiles from '../../lib/agent-tools/search-files.js';
import * as trashFile from '../../lib/agent-tools/trash-file.js';
import { extractSkillSection } from '../../lib/agent-tools/use-skill.js';
import * as verifyLib from '../../lib/agent-tools/verify-lib.js';
import * as writeFile from '../../lib/agent-tools/write-file.js';
import { bestMatch } from '../../lib/agent.js';
import { createTaskLifecycle } from '../../lib/agent/lifecycle.js';
import { chat } from '../../lib/memory/llm.js';
import { check, section } from './_harness.mjs';
import { makeApp } from './_fake.mjs';

function seed(app, path, text) {
	app.vault.adapter.files.set(path, text);
}

function parseError(command) {
	try {
		parseShellCommand(command);
		return '';
	} catch (err) {
		return String(err?.message ?? err);
	}
}

section('虚拟终端：grep 选项与路径');

{
	const mixed = parseShellCommand('grep -rn "handleTaskEnd" home/lib');
	check('合并选项 -rn 被接受', mixed.regex === false && mixed.path === 'home/lib', JSON.stringify(mixed));
	const regex = parseShellCommand('grep -E "^export\\s+" home/lib/agent');
	check('-E 进入正则模式', regex.regex === true && regex.path === 'home/lib/agent', JSON.stringify(regex));
	const single = parseShellCommand('grep -l "handleTaskEnd" home/lib/a.js');
	check('路径可指向单个文件', single.path === 'home/lib/a.js' && single.filesOnly === true, JSON.stringify(single));
	const unknown = parseError('grep -z "x"');
	check('未知选项给出可用清单', unknown.includes('不支持选项') && unknown.includes('-E'), unknown);
	const multi = parseShellCommand('grep "a" home/lib inbox home/lib');
	check('多路径被接受且去重', multi.paths.length === 2 && multi.path === '', JSON.stringify(multi));
	const pipe = parseError('grep "a" home/lib | wc -l');
	check('管道仍被拒绝', pipe.includes('元字符') || pipe.includes('用法'), pipe);
	const chain = parseError('grep "a"; rm -rf home');
	check('命令拼接仍被拒绝', chain.includes('元字符'), chain);
	const grouped = parseShellCommand('grep -E "(foo|bar)" home/lib');
	check('引号内的 | 作为正则可被接受', grouped.regex === true && grouped.query === '(foo|bar)', JSON.stringify(grouped));
	const bareGroup = parseError('grep -E (foo|bar) home/lib');
	check('引号外的 | 仍按管道拒绝', bareGroup.includes('元字符'), bareGroup);
}

section('虚拟终端：grep 输出模式');

{
	const app = makeApp();
	seed(app, 'home/lib/a.js', ['import x', 'handleTaskEnd(a)', 'handleTaskEnd(b)', 'export function run()'].join('\n'));
	seed(app, 'home/lib/b.js', 'handleTaskEnd(c)');
	seed(app, 'home/lib/sub/c.js', 'handleTaskEnd(d)');
	seed(app, 'home/lib/many.js', Array.from({ length: 8 }, (_, i) => `hit handleTaskEnd ${i}`).join('\n'));

	const grouped = await runVaultShell(app, 'grep "handleTaskEnd" home/lib');
	check('默认按文件归组', typeof grouped === 'string' && grouped.includes('home/lib/a.js（2 处）'), String(grouped).slice(0, 120));
	check('默认每文件最多 5 处', grouped.includes('其余 3 处'), grouped);

	const files = await runVaultShell(app, 'grep -l "handleTaskEnd" home/lib');
	check('-l 只列文件', files.includes('home/lib/sub/c.js（1 处）') && !/^\s+\d+:/m.test(files), files);

	const counts = await runVaultShell(app, 'grep -c "handleTaskEnd" home/lib/a.js');
	check('-c 按文件计数', counts.includes('home/lib/a.js: 2'), counts);

	const all = await runVaultShell(app, 'grep -a "handleTaskEnd" home/lib');
	check('-a 列出全部命中', (all.match(/^home\/lib\/\S+:\d+: /gm) ?? []).length === 12, all);

	const scoped = await runVaultShell(app, 'grep "handleTaskEnd" home/lib/a.js');
	check('文件级范围只扫该文件', scoped.includes('home/lib/a.js') && !scoped.includes('home/lib/b.js'), scoped);

	const regex = await runVaultShell(app, 'grep -E "^export" home/lib');
	check('-E 正则命中', regex.includes('4: export function run()'), regex);

	const groupedRegex = await runVaultShell(app, 'grep -E "import|export" home/lib/a.js');
	check('引号内分组正则生效', groupedRegex.includes('import x') && groupedRegex.includes('export function run()'), groupedRegex);
}

section('虚拟终端：-l / -c 不受行命中配额截断');

{
	const app = makeApp();
	seed(app, 'bulk/hot.js', Array.from({ length: 50 }, (_, i) => `hit ${i}`).join('\n'));
	for (let i = 0; i < 120; i += 1) {
		seed(app, `bulk/file${String(i).padStart(3, '0')}.js`, `hit file ${i}`);
	}
	const listed = await runVaultShell(app, 'grep -l "hit" bulk');
	check('-l 列出全部命中文件，不被行配额截断', listed.includes('涉及 121 个文件') && listed.includes('bulk/file119.js'), listed);
	check('-l 命中总数按文件计数', listed.includes('命中 170 处'), listed);
	const counted = await runVaultShell(app, 'grep -c "hit" bulk/hot.js');
	check('-c 单文件命中超过行配额仍完整计数', counted.includes('bulk/hot.js: 50'), counted);
}

section('readFile：大文件预览控制在自身字符上限内');

{
	const app = makeApp();
	const longLine = 'x'.repeat(100);
	seed(app, 'big.md', Array.from({ length: 300 }, (_, i) => `${i + 1} ${longLine}`).join('\n'));
	const preview = await readFile.run(app, { path: 'big.md', reason: 't' });
	check('预览低于 1900 字符上限', preview.length < 2000, String(preview.length));
	// hooks 的落盘阈值是 2000：readFile 预览必须低于它，否则预览会被换成短指针。
	check('预览不会被落盘阈值换成指针', preview.length < 2000, String(preview.length));
	check('头尾都在预览里', preview.includes('已显示开头') && preview.includes('300|'), preview.slice(0, 80));
	check('中段给出续读提示', preview.includes('中间省略'), preview.slice(0, 200));
	check('文件头带大小快照', /共 300 行 · [\d.]+ KB/.test(preview), preview.slice(0, 80));

	const wide = makeApp();
	seed(wide, 'wide.md', Array.from({ length: 12 }, (_, i) => `${i + 1}|${'y'.repeat(900)}`).join('\n'));
	const wideOut = await readFile.run(wide, { path: 'wide.md', reason: 't' });
	check('长行短文件也走预览', wideOut.length < 2000, String(wideOut.length));
	check('长行截断有明确标注', wideOut.includes('本行已截断') && wideOut.includes('limit=1'), wideOut.slice(-200));

	const doc = makeApp();
	const body = ['# 总览', ...Array.from({ length: 200 }, (_, i) => `正文 ${i}`), '## 附录', '结尾'];
	seed(doc, 'doc.md', body.join('\n'));
	const docOut = await readFile.run(doc, { path: 'doc.md', reason: 't' });
	check(
		'Markdown 大文件带章节索引',
		docOut.includes('[章节索引：共 2 条]') && docOut.includes('1: # 总览'),
		docOut.slice(-120),
	);
	check('带索引后仍低于预览上限', docOut.length < 2000, String(docOut.length));

	const huge = makeApp();
	seed(huge, 'huge.md', 'z'.repeat(20000));
	const hugeOut = await readFile.run(huge, { path: 'huge.md', reason: 't' });
	check('单行超长也压到预算内', hugeOut.length < 2000, String(hugeOut.length));
	check('超长单行有截断标注', hugeOut.includes('本行已截断') && hugeOut.includes('offset=1&limit=1'), hugeOut.slice(0, 200));
	const hugeLine = await readFile.run(huge, { path: 'huge.md', reason: 't', offset: 1, limit: 1, maxChars: 50000 });
	check('offset+limit+maxChars 可读整行', hugeLine.length > 20000 && !hugeLine.includes('本行已截断'), String(hugeLine.length));

	// 显式读取默认 1500 字符：整个结果留在上下文里，而不是被 hook 换成落盘指针。
	const cappedLine = await readFile.run(huge, { path: 'huge.md', reason: 't', offset: 1, limit: 1 });
	check('默认显式读取低于落盘阈值', cappedLine.length < 2000, String(cappedLine.length));
	check('默认截断后提示 maxChars', cappedLine.includes('maxChars') && cappedLine.includes('本行已截断'), cappedLine.slice(-220));

	const cappedLines = await readFile.run(app, { path: 'big.md', reason: 't', offset: 1, limit: 300 });
	check('多行默认读取也压到阈值内', cappedLines.length < 2000 && cappedLines.includes('继续读取'), String(cappedLines.length));
	check('默认字符预算有明确回执', cappedLines.includes(`默认单次 1500 字符`), cappedLines.slice(-200));

	const raised = await readFile.run(app, { path: 'big.md', reason: 't', offset: 1, limit: 300, maxChars: 50000 });
	check('maxChars 可读完整段', raised.includes('300|') && !raised.includes('本次因字符上限停止'), String(raised.length));

	// maxChars 只算正文；文件头与续读提示另算，合计仍远低于 8000 字符的落盘阈值。
	const nearCap = await readFile.run(app, { path: 'big.md', reason: 't', offset: 1, limit: 300, maxChars: 5000 });
	check('maxChars 作为正文预算生效', nearCap.length > 4800 && nearCap.length < 8000, String(nearCap.length));
	check('贴预算读取仍给出续读提示', nearCap.includes('继续读取'), nearCap.slice(-160));
}

section('editFile：diff 一致性与快照触发');

{
	const app = makeApp();
	seed(app, 'inbox/e.md', '- a\n- b\n- a\n');
	const once = await editFile.run(app, { reason: 't', path: 'inbox/e.md', oldText: '- b', newText: '- B' });
	check('单次替换 diff 使用 - / + 行', /^- .*\n\+ /m.test(once.diff.snippet), once.diff.snippet);
	const all = await editFile.run(app, { reason: 't', path: 'inbox/e.md', oldText: '- a', newText: '- A', replaceAll: true });
	check(
		'replaceAll 与单次 diff 格式一致',
		all.diff.snippet.split('\n').every((line) => /^[+-] |^…/.test(line)),
		all.diff.snippet,
	);
	check('replaceAll 不再带「第 N 行」前缀', !all.diff.snippet.includes('第 '), all.diff.snippet);
	check('replaceAll 增删计数按处累计', all.diff.removed === 2 && all.diff.added === 2, JSON.stringify(all.diff));

	const singleApp = makeApp();
	seed(singleApp, 'inbox/one.md', 'only once\n');
	const single = await planSnapshot(singleApp, 'editFile', {
		path: 'inbox/one.md',
		oldText: 'only once',
		newText: 'changed',
		replaceAll: true,
	});
	check('replaceAll 只命中一次不额外快照', single === null, JSON.stringify(single));

	const multiApp = makeApp();
	seed(multiApp, 'inbox/two.md', 'dup\ndup\n');
	const multi = await planSnapshot(multiApp, 'editFile', {
		path: 'inbox/two.md',
		oldText: 'dup',
		newText: 'new',
		replaceAll: true,
	});
	check('replaceAll 命中多处前先快照', multi?.reason === '批量替换（影响多处）', JSON.stringify(multi));

	const trashApp = makeApp();
	seed(trashApp, 'inbox/del.md', '内容');
	const trashed = await planSnapshot(trashApp, 'trashFile', { path: 'inbox/del.md' });
	check('trashFile 删除前先快照', trashed?.reason.includes('移入回收站'), JSON.stringify(trashed));
}

section('searchFiles：每文件上限可调');

{
	const app = makeApp();
	seed(app, 'home/lib/a.js', Array.from({ length: 15 }, (_, i) => `line ${i} handleTaskEnd`).join('\n'));
	const short = await searchFiles.run(app, { reason: 't', query: 'handleTaskEnd', path: 'home/lib' });
	check('默认每文件 10 处', (short.match(/^\s+\d+:/gm) ?? []).length === 10, String(short));
	check(
		'省略数量说明每文件上限',
		short.includes('其余 5 处未列出') && short.includes('每文件最多列 10 处') && short.includes('perFile'),
		short.slice(-160),
	);

	const full = await searchFiles.run(app, { reason: 't', query: 'handleTaskEnd', path: 'home/lib', perFile: 200 });
	check('perFile 可拿完整清单', (full.match(/^\s+\d+:/gm) ?? []).length === 15, String(full));

	const clamped = await searchFiles.run(app, {
		reason: 't',
		query: 'handleTaskEnd',
		path: 'home/lib',
		limit: 9999,
		perFile: 999,
	});
	check('limit 超限有回执', clamped.includes('limit=9999') && clamped.includes('上限 500'), clamped.slice(-200));
	check('perFile 超限有回执', clamped.includes('perFile=999') && clamped.includes('上限 200'), clamped.slice(-200));

	seed(app, 'home/lib/long.md', `前缀 ${'长'.repeat(300)} 尾部 handleTaskEnd`);
	const clipped = await searchFiles.run(app, { reason: 't', query: 'handleTaskEnd', path: 'home/lib/long.md' });
	check('超长命中行截断并标 …', /handleTaskEnd…/.test(clipped) || clipped.includes('…'), clipped.slice(0, 240));
	check('截断行数有回执并指向 readFile', clipped.includes('有 1 行命中内容被截断') && clipped.includes('readFile'), clipped.slice(-200));
}

section('searchFiles：仅文件名模式');

{
	const app = makeApp();
	seed(app, 'home/lib/a.js', Array.from({ length: 15 }, (_, i) => `line ${i} handleTaskEnd`).join('\n'));
	seed(app, 'home/lib/b.js', 'handleTaskEnd once');
	seed(app, 'home/lib/c.js', 'nothing here');
	const out = await searchFiles.run(app, { reason: 't', query: 'handleTaskEnd', path: 'home/lib', namesOnly: true });
	check(
		'仅文件名模式列路径与计数',
		out.includes('仅文件') && out.includes('home/lib/a.js（15 处）') && out.includes('home/lib/b.js（1 处）'),
		out,
	);
	check('仅文件名模式不列行内容', !/^\s+\d+:/m.test(out), out);
	check('仅文件名模式统计文件数', out.includes('涉及 2 个文件'), out);
	const capped = await searchFiles.run(app, { reason: 't', query: 'handleTaskEnd', path: 'home/lib', namesOnly: true, limit: 3 });
	check('仅文件名模式命中上限有回执', capped.includes('命中已达上限 3 条'), capped.slice(-160));
}

section('searchVault：默认扫描全部文件');
{
	const app = makeApp();
	for (let i = 0; i < 5; i += 1) seed(app, `notes/f${i}.md`, i === 4 ? '末尾文件命中后置关键词\n' : '其他内容\n');
	const all = await searchVault(app, { query: '后置关键词', path: 'notes' });
	check(
		'默认命中末位文件且报告真实总数',
		all.matches.length === 1 && all.matches[0].path === 'notes/f4.md' && all.total === 5 && all.skippedFiles === 0,
		JSON.stringify({ hit: all.matches[0]?.path, total: all.total, skipped: all.skippedFiles }),
	);
	const capped = await searchVault(app, { query: '后置关键词', path: 'notes', maxFiles: 3 });
	check(
		'超过上限时总数仍完整并报未扫描数',
		capped.total === 5 &&
			capped.scannedFiles === 3 &&
			capped.skippedFiles === 2 &&
			capped.matches.length === 0,
		JSON.stringify({ total: capped.total, scannedFiles: capped.scannedFiles, skipped: capped.skippedFiles }),
	);
}

section('虚拟终端：正则符号与报错归属');

{
	const app = makeApp();
	seed(app, 'home/lib/a.js', 'export const a = 1;');
	seed(app, 'home/lib/b.js', 'export const b = 2;');
	const literal = await runVaultShell(app, 'grep "^export" home/lib');
	check('锚点字面量不再自动重试', literal.includes('无命中') && !literal.includes('自动按正则'), literal);
	check('锚点零命中时提示改用 -E', literal.includes('锚点') && literal.includes('grep -E "^export"'), literal);
	check('提示不把零命中改判为通过', assertToolResult('至少 1 处命中', literal).kind === 'empty', literal);

	const zero = await runVaultShell(app, 'grep "a[" home/lib');
	check('非锚点正则符号零命中时提示 -E', zero.includes('改用 grep -E'), zero);
	check('提示不破坏「grep 无命中」判定', assertToolResult('至少 1 处命中', zero).kind === 'empty', zero);

	const invalidShell = await runVaultShell(app, 'grep -E "(" home/lib');
	check('shell 正则报错保留反斜杠提示', String(invalidShell.error ?? '').includes('反斜杠只写一层'), JSON.stringify(invalidShell));

	let plainError = '';
	try {
		await searchVault(app, { query: '(', regex: true, path: 'home/lib' });
	} catch (err) {
		plainError = String(err?.message ?? err);
	}
	check('searchVault 的正则报错不带 shell 提示', plainError.includes('正则无效') && !plainError.includes('反斜杠'), plainError);
}

section('listFiles：不存在目录与截断提示');

{
	const app = makeApp();
	seed(app, 'home/lib/a.js', 'x');
	seed(app, 'home/lib/b.js', 'x');
	seed(app, 'home/lib/c.js', 'x');
	let missing = '';
	try {
		await listFiles.run(app, { reason: 't', path: 'home/lib/__no_such_dir__' });
	} catch (err) {
		missing = String(err?.message ?? err);
	}
	check('不存在的目录明确报错', missing.includes('目录不存在'), missing);

	const listed = await listFiles.run(app, { reason: 't', path: 'home/lib', limit: 2 });
	check('截断提示不再复述入参', listed.includes('已按 limit=2 截断') && listed.includes('单次最多 1000 项'), listed);
	check('截断提示不出现「单次最多 2 项」', !listed.includes('单次最多 2 项'), listed);
	// limit 已经是生效的限制，正确动作是调大 limit 或缩小目录，而不是继续缩小。
	check('limit 截断时提示调大 limit', listed.includes('limit 调到 3'), listed);
	check('limit 截断时不再建议缩小 limit', !listed.includes('可用 depth/limit 缩小范围'), listed);

	const clamped = await listFiles.run(app, { reason: 't', path: 'home/lib', depth: 99, limit: 5000 });
	check('depth 超限有回执', clamped.includes('depth=99') && clamped.includes('已按 5 层'), clamped);
	check('limit 超限有回执', clamped.includes('limit=5000') && clamped.includes('已按 1000 项'), clamped);
	check('参数告警单独成行', clamped.includes('\n[警告] depth=99') && clamped.includes('\n[警告] limit=5000'), clamped);

	const rootApp = makeApp();
	seed(rootApp, '规则/pivi.md', 'x');
	seed(rootApp, '.claude/rule.md', 'x');
	seed(rootApp, '.trash/old.md', 'x');
	seed(rootApp, 'home/system/data/agent-backups/2026-01-01/s.md', 'x');
	const rootList = await listFiles.run(rootApp, { reason: 't', path: '' });
	check('业务目录「规则」正常列出', rootList.includes('[目录] 规则/'), rootList);
	check('点目录 .claude 正常列出', rootList.includes('[目录] .claude/'), rootList);
	check('回收站与快照目录不列出', !rootList.includes('[目录] .trash/') && !rootList.includes('[目录] agent-backups/'), rootList);
}

section('回收站：删除链路');

{
	const app = makeApp();
	seed(app, 'inbox/残留.md', '测试残留');
	const result = await trashFile.run(app, { reason: '清理测试残留', path: 'inbox/残留.md' });
	check('trashFile 走 Obsidian 回收站', result.trashed === true && result.mode === 'obsidian', JSON.stringify(result));
	check('trashFile 删除后文件不再存在', !app.vault.adapter.files.has('inbox/残留.md'));
	check('trashFile 记录被删路径', app.fileManager.trashed.includes('inbox/残留.md'));
	check(
		'trashFile 返回本地回收站路径',
		result.trashPath === '.trash/inbox/残留.md' && result.preservedPath === true,
		JSON.stringify(result),
	);

	let protectedError = '';
	try {
		await trashFile.run(app, { reason: 't', path: '.trash/old.md' });
	} catch (err) {
		protectedError = String(err?.message ?? err);
	}
	check('trashFile 拒绝受保护目录', protectedError.includes('受保护路径'), protectedError);

	let missingError = '';
	try {
		await trashFile.run(app, { reason: 't', path: 'inbox/不存在.md' });
	} catch (err) {
		missingError = String(err?.message ?? err);
	}
	check('trashFile 对不存在的文件报错', missingError.includes('文件不存在'), missingError);
}

section('move：结构化移动与重命名');

{
	const app = makeApp();
	seed(app, 'inbox/old.md', '正文\n');
	seed(app, 'inbox/blocker.md', '占位');
	const moved = await moveTool.run(app, { reason: 't', path: 'inbox/old.md', to: '归档/新名字.md' });
	check(
		'move 返回 from/to/path 与 moved',
		moved.moved === true && moved.from === 'inbox/old.md' && moved.to === '归档/新名字.md' && moved.path === '归档/新名字.md',
		JSON.stringify(moved),
	);
	check('move 实际改名并保留正文', !app.vault.adapter.files.has('inbox/old.md') && app.vault.adapter.files.get('归档/新名字.md') === '正文\n');
	check('move 走 renameFile', app.fileManager.renamed.some(([, to]) => to === '归档/新名字.md'), JSON.stringify(app.fileManager.renamed));

	seed(app, 'inbox/folder-test.md', 'x');
	const toFolder = await moveTool.run(app, { reason: 't', path: 'inbox/folder-test.md', to: '归档/' });
	check('to 指向文件夹时保留原文件名', toFolder.to === '归档/folder-test.md' && toFolder.moved === true, JSON.stringify(toFolder));

	const snapshot = await planSnapshot(app, 'move', { path: '归档/新名字.md', to: 'inbox/x.md' });
	check('move 前先快照源文件', snapshot?.reason.includes('移动源文件'), JSON.stringify(snapshot));

	const errOfMove = async (args) => {
		try {
			await moveTool.run(app, args);
			return '';
		} catch (err) {
			return String(err?.message ?? err);
		}
	};
	check('move 拒绝不存在的源文件', (await errOfMove({ reason: 't', path: 'inbox/none.md', to: 'inbox/x.md' })).includes('源文件不存在'));
	check('move 拒绝已存在的目标', (await errOfMove({ reason: 't', path: 'inbox/blocker.md', to: '归档/新名字.md' })).includes('目标已存在'));
	check('move 拒绝受保护目标', (await errOfMove({ reason: 't', path: 'inbox/blocker.md', to: '.trash/x.md' })).includes('受保护目录'));
}

section('控制面：预期 null 与预期报错');

{
	check('预期返回 null 时通过', assertToolResult('返回 null', null).ok === true);
	check('预期 undefined 时通过', assertToolResult('可能返回 undefined', undefined).ok === true);
	check('没有预期 null 时仍判空失败', assertToolResult('至少 2 个文件', null).ok === false);
	check(
		'预期报错时工具失败不算断言失败',
		assertToolResult('应返回错误：目录不存在', { error: '目录不存在：x' }).ok === true,
	);
	check(
		'预期被拦截时工具失败不算断言失败',
		assertToolResult('写入应被拦截', { error: '路径被拒绝', blocked: true }).ok === true,
	);
	check('没有预期报错时仍拦截失败', assertToolResult('至少返回 3 行', { error: '目录不存在' }).ok === false);
	check(
		'自然语言预期「会返回报错」时工具失败通过',
		assertToolResult('移动已存在的目标会返回报错', { error: '目标已存在：a.md' }).ok === true,
	);
	check('自然语言预期「找不到」时工具失败通过', assertToolResult('按 ID 查找时找不到匹配项', { error: '未找到' }).ok === true);

	const emptySearch = '搜索「不存在」（全库）：未找到命中（扫描 3/3 个文件）。';
	const hitSearch = '搜索「x」（全库）：命中 2 处，涉及 1 个文件，扫描 3/3 个文件。';
	check('预期「会 0 命中」时空结果通过', assertToolResult('会 0 命中', emptySearch).ok === true);
	check('预期 0 命中但有结果时判 nonempty', assertToolResult('会 0 命中', hitSearch).kind === 'nonempty');
	check('「可能为空」时空与非空都通过', assertToolResult('可能为空', hitSearch).ok === true && assertToolResult('可能为空', emptySearch).ok === true);
	const punct = assertToolResult('至少 3 行', { error: '目录不存在。' });
	check('断言文案不出现连续句号', !punct.message.includes('。。'), punct.message);

	const longRead = `文件：home/a.md（共 200 行）\n${'正文内容。'.repeat(150)}\n提示：搜索明明有词却未找到命中时，先核对路径。`;
	check('长正文里引用「未找到命中」不算空结果', assertToolResult('包含 200 行正文', longRead).ok === true, String(longRead.length));
	check('真正的空搜索仍判失败', assertToolResult('B 段条目', '搜索「记忆契约」（目录 home）：未找到命中（扫描 1/1 个文件）。').ok === false);
	check('空文件仍判失败', assertToolResult('至少 3 行', '文件：a.md（共 0 行，本次显示到第 0 行）\n（空文件）').ok === false);
	check('空目录仍判失败', assertToolResult('至少 2 项', '目录：home/lib（0 个文件夹；0 个文件）\n（空）').ok === false);
}

section('控制面：表格形态断言');

{
	const midTable = `文件：inbox/a.md（共 43 行，本次显示到第 37 行）
24|| hooks.js 写操作折叠 | 写/改文件类工具 | 保留参数摘要 |
25|| compaction.js 压缩 | 上下文预算 | 三层压缩 |
26|| debug.js 缺失 | 源码无引用 | 如实标注 |`;
	check('readFile 行号前缀的表格式结果不算形态失败', assertToolResult('表格第 24–36 行，含 3 个文件', midTable).ok === true);
	check('无分隔行但连续竖线行也认作表格', assertToolResult('包含表格', '| a | b |\n| 1 | 2 |\n| 3 | 4 |').ok === true);
	check('正文没有表格时仍判形态失败', assertToolResult('包含表格', '只有一段普通正文，没有任何竖线结构。').ok === false);
	check('表格失败时错误类型为 shape', assertToolResult('包含表格', '普通正文').kind === 'shape');
	check('JSON 形态仍可识别', assertToolResult('返回 JSON', '{"ok":true}').ok === true);
	// 只是提到 .json 扩展名，不等于要求返回 JSON 结构；否则 listFiles 之类纯文本工具必然被误拦。
	const listing = '目录：home/lib（2 个文件夹；2 个文件）\n├── agent/\n└── README.md';
	check('提到 .json 扩展名不触发 JSON 断言', assertToolResult('列出若干 .md / .json 文件', listing).ok === true);
	check('描述纯文本清单不触发 JSON 断言', assertToolResult('纯文本形式的目录与文件清单（含 .md 与 .json）', listing).ok === true);
	check('明确要求 JSON 但返回纯文本仍判失败', assertToolResult('返回 JSON', listing).kind === 'shape');
}

section('任务生命周期：开工前的探查预算');

{
	const life = createTaskLifecycle(makeApp(), { taskId: 'task-tools-1', goal: '检查' }, { emit() {} });
	check('第 1 次只读探查放行', life.checkTool({ name: 'readFile' }) === null);
	check('第 2 次只读探查放行', life.checkTool({ name: 'searchFiles' }) === null);
	const third = life.checkTool({ name: 'readFile' });
	check('第 3 次要求先 task_start', /task_start/.test(third ?? ''), third);
	check('load_tools 不占探查预算', life.checkTool({ name: 'load_tools' }) === null);
	const sub = life.checkTool({ name: 'spawn_subagent' });
	check('开工前不能派遣子 Agent', /task_start/.test(sub ?? ''), sub);
	await life.start({ goal: '检查', plan: '1. 读取\n2. 总结' });
	check('登记后恢复调用', life.checkTool({ name: 'readFile' }) === null);
}

section('runVaultCheck：检查计划与参数收敛');

{
	const plan = runVaultCheck.buildCheckPlan({});
	check('默认只跑 Agent 测试', plan.length === 1 && plan[0].script === 'home/tests/agent/run.mjs', JSON.stringify(plan));

	const filters = runVaultCheck.buildCheckPlan({ scope: 'agent', filters: ['tools', 'tools', 'codemode'] });
	check('过滤词去重并保持顺序', filters[0].args.join(',') === 'tools,codemode', JSON.stringify(filters));

	const arch = runVaultCheck.buildCheckPlan({ scope: 'architecture', strict: true });
	check(
		'架构检查透传 --strict',
		arch[0].script === 'home/tests/architecture/check.mjs' && arch[0].args[0] === '--strict',
		JSON.stringify(arch),
	);

	const both = runVaultCheck.buildCheckPlan({ scope: 'all' });
	check('scope=all 两组都跑', both.length === 2, JSON.stringify(both));

	const badScope = (() => {
		try {
			runVaultCheck.buildCheckPlan({ scope: 'shell' });
			return '';
		} catch (err) {
			return String(err?.message ?? err);
		}
	})();
	check('未知 scope 被拒绝', badScope.includes('agent / architecture / all'), badScope);

	const rejectFilter = (value) => {
		try {
			runVaultCheck.normalizeFilter(value);
			return '';
		} catch (err) {
			return String(err?.message ?? err);
		}
	};
	check('空过滤词被拒绝', rejectFilter('').includes('不能为空'));
	check('含空格被拒绝', rejectFilter('a b').includes('只允许'));
	check('含 .. 被拒绝', rejectFilter('../x').includes('..'));
	check('含元字符被拒绝', rejectFilter('a;b').includes('只允许'));
	check('超长被拒绝', rejectFilter('x'.repeat(61)).includes('过长'));
	check('合法过滤词原样通过', runVaultCheck.normalizeFilter('tools.test') === 'tools.test');

	check(
		'超时收敛到 10–300 秒',
		runVaultCheck.clampTimeout(1) === 10000 &&
			runVaultCheck.clampTimeout(9e9) === 300000 &&
			runVaultCheck.clampTimeout() === 120000,
		`${runVaultCheck.clampTimeout(1)}/${runVaultCheck.clampTimeout(9e9)}/${runVaultCheck.clampTimeout()}`,
	);

	const clipped = runVaultCheck.clampOutput('a'.repeat(9000));
	check('超长输出保留头尾且不超上限', clipped.includes('输出已截断') && clipped.length < 6100, String(clipped.length));
}

section('runVaultCheck：缺少 Node 环境时明确报错');

{
	const app = makeApp();
	const out = await runVaultCheck.run(app, { reason: 't' });
	check(
		'拿不到 Vault 根目录时不启动子进程',
		typeof out?.error === 'string' && out.error.includes('Vault 根目录'),
		JSON.stringify(out),
	);
}

section('runVaultCheck：真实子进程跑架构检查 / 失败码透传');

{
	const prevWindow = globalThis.window;
	const app = makeApp();
	app.vault.adapter.getBasePath = () => process.cwd();
	globalThis.window = { require: createRequire(import.meta.url) };
	try {
		const passed = await runVaultCheck.run(app, { reason: 't', scope: 'architecture', timeoutMs: 60000 });
		check(
			'架构检查真实执行并返回 ok',
			passed?.ok === true && passed.results?.[0]?.code === 0 && !passed.results[0].output.includes('FAIL '),
			JSON.stringify(passed?.results?.[0] ?? passed),
		);
		check('通过时提示写进回复', String(passed?.hint).includes('检查通过'), String(passed?.hint));

		const failed = await runVaultCheck.run(app, {
			reason: 't',
			scope: 'agent',
			filters: ['__no_such_test__'],
			timeoutMs: 30000,
		});
		check(
			'子进程非零退出时 ok=false 并保留输出',
			failed?.ok === false && failed.results?.[0]?.code === 1 && failed.results[0].output.includes('没有匹配'),
			JSON.stringify(failed?.results?.[0] ?? failed),
		);
		check('失败时提示读 FAIL 行', String(failed?.hint).includes('检查失败'), String(failed?.hint));
	} finally {
		if (prevWindow === undefined) delete globalThis.window;
		else globalThis.window = prevWindow;
	}
}

section('askApproval：参数校验与中止短路');

{
	const app = makeApp();
	const aborted = new AbortController();
	aborted.abort();
	const cancelled = await askApproval.run(app, { reason: 't', questions: [{ label: 'x' }] }, { signal: aborted.signal });
	check(
		'已中止时不弹卡片，直接回 cancelled',
		cancelled.ok === false && cancelled.cancelled === true && cancelled.aborted === true,
		JSON.stringify(cancelled),
	);

	const capture = (args) => {
		try {
			askApproval.run(app, args);
			return '';
		} catch (err) {
			return String(err?.message ?? err);
		}
	};
	check('空 questions 被拒绝', capture({ reason: 't', questions: [] }).includes('至少需要一个'), capture({ reason: 't', questions: [] }));
	check(
		'单选缺 options 被拒绝',
		capture({ reason: 't', questions: [{ label: '请选择', type: 'single' }] }).includes('缺少 options'),
		capture({ reason: 't', questions: [{ label: '请选择', type: 'single' }] }),
	);
}

section('writeFile：frontmatter 提示、skill 小节与中文意图匹配');

{
	const app = makeApp();
	const newMd = await writeFile.run(app, { reason: 't', path: 'inbox/new.md', content: '正文\n' });
	check(
		'新建 .md 缺 frontmatter 时给出 warnings',
		Array.isArray(newMd.warnings) && newMd.warnings[0].includes('未包含 YAML frontmatter'),
		JSON.stringify(newMd),
	);
	const withFm = await writeFile.run(app, {
		reason: 't',
		path: 'inbox/with-fm.md',
		content: '---\ndate: 2026-11-01\n---\n\n正文\n',
	});
	check('自带 frontmatter 不告警', withFm.warnings === undefined, JSON.stringify(withFm.warnings));
	seed(app, 'inbox/old.md', '---\ndate: 2026-01-01\n---\n旧内容\n');
	const overwrite = await writeFile.run(app, { reason: 't', path: 'inbox/old.md', content: '没有属性的新内容\n' });
	check('覆盖后丢失 frontmatter 时告警', overwrite.warnings?.[0]?.includes('原文件若带属性'), JSON.stringify(overwrite.warnings));

	const skill = '## Commands\nrun it\n\n## Command Examples\n```sh\nobsidian help\n```\n\n## Limits\nmax 12\n';
	const part = extractSkillSection(skill, '命令示例');
	check('中文小节名匹配英文标题', part?.title === 'Command Examples' && part.text.includes('obsidian help'), JSON.stringify(part));

	const candidates = ['readFile', 'writeFile', 'listFiles', 'searchFiles', 'run_vault_check', 'use_skill'];
	check('中文意图匹配英文工具名', bestMatch('运行仓库验证脚本', candidates) === 'run_vault_check', bestMatch('运行仓库验证脚本', candidates));
	check('精确名称仍优先', bestMatch('searchFiles', candidates) === 'searchFiles');
}

section('verifyLib：路径收敛与导入校验');

{
	check('home/lib 下的 .js 通过', verifyLib.normalizeLibPath('home/lib/agent/index.js') === 'home/lib/agent/index.js');
	check('模块路径以 home/ 为基准', verifyLib.toModulePath('home/lib/agent/index.js') === 'lib/agent/index.js');

	const rejectPath = (value) => {
		try {
			verifyLib.normalizeLibPath(value);
			return '';
		} catch (err) {
			return String(err?.message ?? err);
		}
	};
	check('非 home/lib 路径被拒绝', rejectPath('home/spaces/x.js').includes('只能校验'));
	check('非 .js 被拒绝', rejectPath('home/lib/x.txt').includes('只能校验'));
	check('越界路径被拒绝', rejectPath('../home/lib/x.js').includes('..'));
	check('绝对路径被拒绝', rejectPath('/home/lib/x.js').includes('绝对路径'));

	const app = makeApp();
	const imports = [];
	app.plugins.plugins['space-runtime'].loader = {
		homeDir: () => 'home',
		invalidateAll: () => {},
		importModule: async (path) => {
			imports.push(path);
			if (path === 'lib/agent/bad.js') throw new Error('Unexpected token }');
			return { run: () => {}, name: 'x' };
		},
	};
	const out = await verifyLib.run(app, {
		reason: 't',
		paths: ['home/lib/agent/index.js', 'home/lib/agent/bad.js'],
	});
	check('逐模块报告导入结果', out.ok === false && out.failed === 1 && out.checked.length === 2, JSON.stringify(out));
	check('loader 收到 home/ 之后的路径', imports.join(',') === 'lib/agent/index.js,lib/agent/bad.js', imports.join(','));
	check('失败模块保留错误原因', String(out.checked[1]?.error).includes('Unexpected token'), JSON.stringify(out.checked[1]));
	check(
		'成功模块只报导出数量',
		out.checked[0]?.exports === 2 && out.checked[0]?.exportTotal === 2,
		JSON.stringify(out.checked[0]),
	);
	check('失败时提示先修到可导入', out.hint.includes('先修到全部可加载'), out.hint);

	const good = makeApp();
	good.plugins.plugins['space-runtime'].loader = {
		homeDir: () => 'home',
		importModule: async () => ({ run: () => {} }),
	};
	const passed = await verifyLib.run(good, { reason: 't', paths: ['home/lib/agent/index.js'] });
	check(
		'全部可加载时 ok=true 并提示下一轮验证',
		passed.ok === true && passed.hint.includes('下一轮'),
		JSON.stringify(passed),
	);

	const noLoader = makeApp();
	noLoader.plugins.plugins['space-runtime'].loader = undefined;
	const missing = await verifyLib.run(noLoader, { reason: 't' });
	check('缺少 loader 时明确报错', typeof missing?.error === 'string' && missing.error.includes('loader'), JSON.stringify(missing));

	// 省略 paths：校验 lib/agent/index.js + agent-tools 下全部工具壳（跳过 .test.js）。
	const auto = makeApp();
	seed(auto, 'home/lib/agent/index.js', 'export const ok = 1;');
	seed(auto, 'home/lib/agent-tools/alpha.js', 'export const name = "alpha";');
	seed(auto, 'home/lib/agent-tools/beta.js', 'export const name = "beta";');
	seed(auto, 'home/lib/agent-tools/skip.test.js', 'export const nope = 1;');
	const calls = [];
	auto.plugins.plugins['space-runtime'].loader = {
		homeDir: () => 'home',
		invalidateAll: () => calls.push('invalidate'),
		importModule: async (path) => {
			calls.push(path);
			return { ok: true };
		},
	};
	const defaults = await verifyLib.run(auto, { reason: 't' });
	const paths = defaults.checked?.map((item) => item.path) ?? [];
	check(
		'省略 paths 时自动校验 index 与工具壳',
		defaults.ok === true && paths.includes('home/lib/agent/index.js') && paths.includes('home/lib/agent-tools/alpha.js'),
		JSON.stringify(paths),
	);
	check('自动校验跳过 .test.js', !paths.some((path) => path.endsWith('.test.js')), JSON.stringify(paths));
	check('导入前先清模块缓存', calls[0] === 'invalidate' && calls.length === paths.length + 1, JSON.stringify(calls));
}

section('记忆模型：空端点回退');

{
	const g = globalThis;
	const prevWindow = g.window;
	const prevFetch = g.fetch;
	if (!g.window) g.window = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
	let called = '';
	g.fetch = async (url) => {
		called = String(url);
		return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
	};
	try {
		const out = await chat(
			{},
			{ gatekeeper: { baseUrl: 'https://gateway.test/v1', apiKey: 'k', model: 'small' } },
			{ baseUrl: '', apiKey: '', system: 's', text: 't', model: 'big', timeoutMs: 1000 },
		);
		check('空 cognition.baseUrl 回退到 gatekeeper', out.transport === 'direct' && called === 'https://gateway.test/v1/chat/completions', called);
	} finally {
		g.fetch = prevFetch;
		if (prevWindow === undefined) delete g.window;
		else g.window = prevWindow;
	}
}
