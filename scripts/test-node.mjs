// Node 集成测试跑法：把 tests/*.test.ts 用 esbuild 打包（obsidian → 桩）后在 node 里跑，
// 再逐个跑 tests/*.test.mjs。不启动 Obsidian。
//   npm test            跑全部
//   node scripts/test-node.mjs kernel   只跑名字含 "kernel" 的用例
import { build } from 'esbuild';
import { mkdirSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const testsDir = resolve(root, 'tests');
const outDir = resolve(testsDir, '.out');
mkdirSync(outDir, { recursive: true });

const filter = process.argv[2] ?? '';
const entries = existsSync(testsDir) ? readdirSync(testsDir) : [];
const tsTests = entries.filter((f) => f.endsWith('.test.ts') && f.includes(filter));
const mjsTests = entries.filter((f) => f.endsWith('.test.mjs') && f.includes(filter));

if (tsTests.length === 0 && mjsTests.length === 0) {
	console.error(`未找到匹配 "${filter}" 的测试文件`);
	process.exit(1);
}

let failed = 0;
const failedNames = [];

for (const file of tsTests) {
	const outfile = resolve(outDir, file.replace(/\.ts$/, '.mjs'));
	await build({
		entryPoints: [resolve(testsDir, file)],
		bundle: true,
		platform: 'node',
		format: 'esm',
		target: 'es2022',
		outfile,
		alias: { obsidian: resolve(testsDir, 'obsidian-stub.ts') },
		logLevel: 'warning',
	});
	console.log(`\n== ${file} ==`);
	const result = spawnSync(process.execPath, [outfile], { stdio: 'inherit', cwd: root });
	if (result.status !== 0) {
		failed++;
		failedNames.push(file);
	}
}

for (const file of mjsTests) {
	console.log(`\n== ${file} ==`);
	const result = spawnSync(process.execPath, [resolve(testsDir, file)], { stdio: 'inherit', cwd: root });
	if (result.status !== 0) {
		failed++;
		failedNames.push(file);
	}
}

console.log("");
if (failed > 0) {
	console.error(`${failed} 个测试文件失败：${failedNames.join(', ')}`);
	process.exit(1);
}
console.log('ALL TESTS PASSED');
