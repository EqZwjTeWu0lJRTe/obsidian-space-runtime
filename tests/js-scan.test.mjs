// 内核纯函数回归测试（node 直接跑，不依赖 Obsidian）。
// 用法：npm test   （会先用 esbuild 把 src/kernel/js-scan.ts 打包成临时 ESM 再 import）
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const outDir = mkdtempSync(join(tmpdir(), 'sr-test-'));
const outFile = join(outDir, 'js-scan.mjs');
const bundled = await build({
	entryPoints: ['src/kernel/js-scan.ts'],
	bundle: true,
	format: 'esm',
	write: false,
	logLevel: 'silent',
});
writeFileSync(outFile, bundled.outputFiles[0].text);
const { blankComments } = await import(pathToFileURL(outFile).href);

let failed = 0;
let passed = 0;

function check(name, fn) {
	try {
		fn();
		passed++;
	} catch (err) {
		failed++;
		console.error(`✗ ${name}\n    ${err instanceof Error ? err.message : String(err)}`);
	}
}

// 断言：屏蔽后长度 1:1
function sameLength(src) {
	const out = blankComments(src);
	if (out.length !== src.length) throw new Error(`长度不符：${out.length} != ${src.length}`);
	return out;
}
// 断言：整段（去空白后）被抹白
function blanked(src) {
	const out = sameLength(src);
	if (out.trim() !== '') throw new Error(`应被抹白，实际：${JSON.stringify(out)}`);
}
// 断言：原样保留
function kept(src) {
	const out = sameLength(src);
	if (out !== src) throw new Error(`应原样保留，实际：${JSON.stringify(out)}`);
}

// ---- 注释屏蔽（不得回退）----
check('行注释被抹白', () => blanked('// 注释'));
check('块注释被抹白', () => blanked('/* 注释 */'));
check('注释里的 import 被抹白', () => {
	const out = sameLength("const a=1; // import x from 'y'\nconst b=2;");
	if (out.includes('import x')) throw new Error('注释里的 import 泄漏了');
});
check('字符串里的 // 保留', () => kept('const s="// not comment";'));
check('模板原样', () => kept('const t=`${a/*keep*/}`;'));

// ---- 正则 / 除号（P0 修复点）----
check('正则含 \\/ 与 \\/*$ 保留', () => kept('const r=/([^\\/]+|\\/)\\/*$/;'));
check('正则里的 // 保留', () => kept('const r=/\\/\\//;'));
check('行首正则保留', () => kept('/re/.test(s);'));
check('除号不被当注释', () => kept('const r=a/b;'));
check('a++ / b 除号', () => kept('let x=a++/b;'));
check('字符串后除号', () => kept('"a"/b'));

// ---- 边界：`}` 后跟 `/`（本轮修复的真 bug：不得漏抹后续注释）----
check('{}/2; // 注释（不得漏抹）', () => {
	const out = sameLength("{}/2; // import z from 'w'");
	if (out.includes("import z from")) throw new Error('`}` 后的注释被漏抹');
});
check('x={}/2; /* 注释 */（不得漏抹）', () => {
	const out = sameLength("x={}/2; /* import z from 'w' */ done");
	if (out.includes('import z from')) throw new Error('`}` 后的块注释被漏抹');
});
check('if(x){}/re/ 仍识别为正则', () => kept('if(x){}/re/.test(s);'));
check('{} / 2（纯除号）', () => kept('const y = {} / 2;'));

// ---- 属性：任何输入长度 1:1、且 idempotent ----
const samples = [
	"const r=/([^\\/]+|\\/)\\/*$/;",
	'// hi\nx=1;',
	'/* a */ const b=2;',
	'const s="a//b";',
	'`t ${x/*y*/}`',
	'a/b//c',
	'{}/2;//c',
];
check('长度 1:1（批量）', () => {
	for (const s of samples) sameLength(s);
});
check('幂等（二次屏蔽不变）', () => {
	for (const s of samples) {
		const once = blankComments(s);
		const twice = blankComments(once);
		if (once !== twice) throw new Error(`不幂等：${JSON.stringify(s)}`);
	}
});

// ---- 可选：扫描真实库内所有 .js，断言长度 1:1（SR_VAULT_HOME 指向 <vault>/home）----
const vaultHome = process.env.SR_VAULT_HOME;
if (vaultHome) {
	check('真实文件长度 1:1', () => {
		const files = [];
		const walk = (d) => {
			for (const e of readdirSync(d)) {
				const p = join(d, e);
				const st = statSync(p);
				if (st.isDirectory()) {
					if (e !== 'node_modules') walk(p);
				} else if (/\.js$/i.test(e)) files.push(p);
			}
		};
		walk(vaultHome);
		for (const f of files) sameLength(readFileSync(f, 'utf8'));
		console.log(`  （扫描 ${files.length} 个 .js，长度均 1:1）`);
	});
}

rmSync(outDir, { recursive: true, force: true });

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
