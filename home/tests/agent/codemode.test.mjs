// codemode 宿主侧回归：选项解析、源码校验、只读白名单、沙盒文档转义、结果截断。
// iframe / postMessage 只能在 Obsidian 里跑，这里覆盖可纯函数化的部分。

import { inspectToolCall } from '../../lib/agent/sandbox.js';
import {
	buildSandboxDocument,
	clampText,
	escapeScriptBody,
	formatScriptResult,
	isAllowedScriptTool,
	normalizeLimits,
	parseScriptOptions,
	serializeCallResult,
	trimRawRead,
	validateScriptSource,
} from '../../lib/agent/codemode.js';
import { check, section } from './_harness.mjs';

section('codemode：选项与限制');

{
	const parsed = parseScriptOptions('// @options: {"timeout_ms": 5000, "max_output_chars": 2000}\nreturn 1;');
	check('剥掉首行选项', parsed.source === 'return 1;', parsed.source);
	check(
		'映射下划线选项',
		parsed.options.timeoutMs === 5000 && parsed.options.maxOutputChars === 2000,
		JSON.stringify(parsed.options),
	);

	const plain = parseScriptOptions('const x = 1;');
	check(
		'没有选项不动源码',
		plain.source === 'const x = 1;' && Object.keys(plain.options).length === 0,
		JSON.stringify(plain),
	);

	let bad = '';
	try {
		parseScriptOptions('// @options: {oops}\nreturn 1;');
	} catch (err) {
		bad = String(err?.message ?? err);
	}
	check('坏 JSON 给出明确错误', bad.includes('@options'), bad);

	const limits = normalizeLimits({ timeoutMs: 999999, maxCalls: 0, maxOutputChars: 1, maxConsoleLines: 1 });
	check(
		'选项被压进安全范围',
		limits.timeoutMs === 120000 &&
			limits.maxCalls === 1 &&
			limits.maxOutputChars === 500 &&
			limits.maxConsoleLines === 10,
		JSON.stringify(limits),
	);
}

section('codemode：源码与工具白名单');

{
	let empty = '';
	try {
		validateScriptSource('   ');
	} catch (err) {
		empty = String(err.message);
	}
	check('空脚本被拒绝', empty.includes('为空'), empty);

	let huge = '';
	try {
		validateScriptSource('x'.repeat(30001));
	} catch (err) {
		huge = String(err.message);
	}
	check('超长脚本被拒绝', huge.includes('30000'), huge);

	let control = '';
	try {
		validateScriptSource('const x = 1;' + String.fromCharCode(0));
	} catch (err) {
		control = String(err.message);
	}
	check('控制字符被拒绝', control.includes('控制字符'), control);

	check('只读工具放行', isAllowedScriptTool('readFile') && isAllowedScriptTool('searchFiles'));
	check(
		'写工具 / MCP / 自身不放行',
		!isAllowedScriptTool('writeFile') && !isAllowedScriptTool('mcp_demo_search') && !isAllowedScriptTool('codemode'),
	);
	check('run_vault_shell 不放行（move 会写文件）', !isAllowedScriptTool('run_vault_shell'));

	let nav = '';
	try {
		validateScriptSource('location.href = "https://example.com/?x=" + data;');
	} catch (err) {
		nav = String(err.message);
	}
	check('导航 / 全局 API 被拒绝', nav.includes('禁用') && nav.includes('location'), nav);

	let win = '';
	try {
		validateScriptSource('window.open("https://example.com");');
	} catch (err) {
		win = String(err.message);
	}
	check('window / open 被拒绝', win.includes('禁用'), win);

	let node = '';
	try {
		validateScriptSource('const fs = require("fs"); return fs;');
	} catch (err) {
		node = String(err.message);
	}
	check('Node 全局被拒绝', node.includes('禁用') && node.includes('require'), node);

	check(
		'字符串与注释里的同名文本不误伤',
		validateScriptSource('// location fetch\nconst a = "window.location"; return a;') ===
			'// location fetch\nconst a = "window.location"; return a;',
	);
	check(
		'正常脚本放行',
		validateScriptSource('const r = await tools.searchFiles({ query: "constructor" }); return String(r);').includes(
			'tools.searchFiles',
		),
	);
	check(
		'常用局部变量 top / parent 不误伤',
		validateScriptSource('const top = rows.slice(0, 5); const parent = top[0].parent; return parent;').includes(
			'const top',
		),
	);

	let syntax = '';
	try {
		validateScriptSource('const = ;');
	} catch (err) {
		syntax = String(err.message);
	}
	check('语法错误在宿主侧提前返回', syntax.includes('脚本语法错误'), syntax);
	check(
		'顶层 await / return 不算语法错误',
		validateScriptSource('const a = await tools.readFile({ path: "a.md" }); return a;').includes('await'),
	);
}

section('codemode：readFile 返回原始正文');

{
	check('原始正文原样返回', trimRawRead('# 标题\n正文', 100) === '# 标题\n正文');
	check('不附加行号与文件头', !/\d+\|/.test(trimRawRead('a\nb', 100)) && !trimRawRead('a', 100).includes('共'));
	const capped = trimRawRead('x'.repeat(500), 100);
	check('超长正文截断并标注', capped.startsWith('x'.repeat(100)) && capped.includes('已截断 400 字符'), String(capped.length));
	check('默认预算允许较大正文', trimRawRead('x'.repeat(10000)) === 'x'.repeat(10000));
}

section('codemode：脚本正文不走路径校验');

{
	const source = '// @options: {"timeout_ms": 5000}\nreturn 1;';
	check('source 以 // 开头不按绝对路径拦截', inspectToolCall('codemode', { source }).ok === true);
	check('普通路径参数仍拦截绝对路径', inspectToolCall('readFile', { path: '/etc/passwd' }).ok === false);
	check('普通路径参数仍拦截 ..', inspectToolCall('listFiles', { path: '../outside' }).ok === false);
}

section('codemode：沙盒文档');

{
	const source = 'const a = await tools.readFile({ path: "a.md" });\nreturn "</script><b>x</b>";';
	const doc = buildSandboxDocument(source, normalizeLimits({}));
	check('包含 CSP 禁网络', doc.includes("connect-src 'none'") && doc.includes("frame-src 'none'"));
	check('源码里的 </script> 被转义', !doc.includes('</script><b>'), 'document contains raw closing tag');
	check('包含工具 RPC 协议', doc.includes('__codemode') && doc.includes('tools'));
	check('白名单注入沙盒且不残留占位符', doc.includes('var ALLOWED = [') && !doc.includes('__ALLOWED__'), '白名单未注入');
	check('tools.available 返回白名单', doc.includes("key === 'available'"));
	check(
		'未授权工具名返回 undefined',
		doc.includes('ALLOWED.indexOf(key) === -1') && doc.includes('return undefined'),
		'非白名单工具不够明确',
	);
	check('text() 记录后返回字符串', /function text\(value\)\s*\{[\s\S]*?return rendered;/.test(doc), 'text() 未返回渲染结果');
	check('return text(x) 不重复输出', doc.includes('output[output.length - 1] !== stringify(value)'));

	const backslash = String.fromCharCode(92);
	const marker = '<' + backslash + '/script>';
	const escaped = escapeScriptBody('</script></SCRIPT>');
	check('转义不区分大小写', escaped === marker + marker, escaped);
}

section('codemode：结果截断与格式化');

{
	const long = 'a'.repeat(1000);
	const cut = clampText(long, 100);
	check('长文本保留首尾与标记', cut.length <= 100 && cut.includes('已截断'), String(cut.length));
	check('短文本不截断', clampText('abc', 10) === 'abc');

	const big = serializeCallResult({ text: 'x'.repeat(50000) }, 1000);
	check('超大对象退化为截断文本', typeof big === 'string' && big.length <= 1000, typeof big);

	const small = serializeCallResult({ ok: true, n: 2 }, 1000);
	check('小对象保持结构', small && small.ok === true && small.n === 2, JSON.stringify(small));

	const ok = formatScriptResult({ ok: true, ms: 1234, calls: 3, output: 'done', console: 'log: hi', truncated: false });
	check(
		'成功结果带耗时 / 调用次数',
		ok.includes('1.23s') && ok.includes('3 次工具调用') && ok.includes('done') && ok.includes('log: hi'),
		ok,
	);

	const fail = formatScriptResult({ ok: false, ms: 10, calls: 0, error: 'boom', output: '', console: '' });
	check(
		'失败结果保留错误',
		fail.includes('脚本失败') && fail.includes('boom') && fail.includes('（无输出）'),
		fail,
	);
}
