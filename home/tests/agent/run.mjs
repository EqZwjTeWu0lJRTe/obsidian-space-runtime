// Agent 测试入口：node home/tests/agent/run.mjs [文件名片段…]
// 全部走内存假 Vault，不需要 Obsidian，也不会写真实笔记。

import { readdirSync } from 'node:fs';
import { report, crash } from './_harness.mjs';

// 直接扫描目录：以前这里是硬编码清单，新增的 *.test.mjs 不登记就永远不会被执行，
// 等于「写了测试但没跑」。_ 开头的辅助模块（_fake / _harness）不参与。
const FILES = readdirSync(new URL('.', import.meta.url))
	.filter((file) => file.endsWith('.test.mjs') && !file.startsWith('_'))
	.sort();
const filters = process.argv.slice(2).filter(Boolean);
const selected = filters.length ? FILES.filter((file) => filters.some((filter) => file.includes(filter))) : FILES;

if (selected.length === 0) {
	console.log(`没有匹配的测试文件：${filters.join(' ')}`);
	process.exitCode = 1;
} else {
	console.log(`Agent 测试：${selected.join(' · ')}`);
	const started = Date.now();
	for (const file of selected) {
		try {
			await import(new URL(file, import.meta.url));
		} catch (err) {
			crash(file, err);
		}
	}
	const failed = report();
	console.log(`${((Date.now() - started) / 1000).toFixed(2)}s`);
	process.exitCode = failed ? 1 : 0;
}
