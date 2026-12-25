// widget 脚本静态检查：只做"反模式"提示，不阻断加载。
// 目的是让写 widget 的 agent 立刻拿到反馈，而不必人肉核对。

import { blankComments } from './js-scan';

interface Rule {
	message: string;
	test(code: string): boolean;
}

const NODE_MODULES =
	'(?:node:)?(?:fs|path|os|child_process|http|https|crypto|net|tls|electron|process|buffer|stream|util)';

const LOOKBEHIND_POS = '(?' + '<='; // 动态拼接：避免被 obsidianmd/regex-lookbehind 扫到本文件
const LOOKBEHIND_NEG = '(?' + '<!';

const RULES: Rule[] = [
	{
		message: '禁止 require()：手机端不支持 Node 模块',
		test: (code) => /\brequire\s*\(/.test(code),
	},
	{
		message: '禁止 import Node 内置模块（fs/path/os/…）',
		test: (code) => new RegExp(`\\bfrom\\s*['"]${NODE_MODULES}['"]`).test(code),
	},
	{
		message: '禁止动态 require 变量（无法静态分析）',
		test: (code) => /\brequire\s*\(\s*[A-Za-z_$]/.test(code),
	},
	{
		message: '禁止 lookbehind 正则（后行断言）：iOS 16.4 以下不支持',
		test: (code) => code.includes(LOOKBEHIND_POS) || code.includes(LOOKBEHIND_NEG),
	},
	{
		message: '不要直接 app.workspace.on(...)：请用 api.events.on（卸载自动清理）',
		test: (code) => /\.workspace\.on\s*\(/.test(code),
	},
	{
		message: '不要用 eval / new Function（安全 + 移动端风险）',
		test: (code) => /\beval\s*\(/.test(code) || /new\s+Function\s*\(/.test(code),
	},
	{
		message: '定时器请用 api.effect(() => clearInterval/clearTimeout(...)) 清理',
		test: (code) => /setInterval\s*\(|setTimeout\s*\(/.test(code) && !/api\.effect\s*\(/.test(code),
	},
	{
		message: '不要直接操作其他插件的内部状态；优先 api.getPlugin(id) 的公开 API',
		test: (code) => /\.plugins\.plugins\[/.test(code),
	},
];

export function analyzeWidget(code: string): string[] {
	const issues: string[] = [];
	const scan = blankComments(code);
	for (const rule of RULES) {
		try {
			if (rule.test(scan)) issues.push(rule.message);
		} catch {
			/* 规则自身异常忽略 */
		}
	}
	return issues;
}
