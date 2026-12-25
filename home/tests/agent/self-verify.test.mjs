// 自改验证：文件收敛、下一轮行为验证提示、自动轮数与中止条件。

import {
	AUTO_VERIFY_LIMIT,
	buildVerifyPrompt,
	isVerifyableLibPath,
	normalizeVerifyFiles,
	shouldAutoVerify,
} from '../../lib/agent/self-verify.js';
import { check, section } from './_harness.mjs';

section('selfVerify：只收敛 home/lib 下的 .js');

{
	check('识别 home/lib 模块', isVerifyableLibPath('home/lib/agent/index.js') === true);
	check('拒绝其他目录', isVerifyableLibPath('home/spaces/x.js') === false);
	check('拒绝非 .js', isVerifyableLibPath('home/lib/x.txt') === false);

	const files = normalizeVerifyFiles([
		'home/lib/agent/index.js',
		'/home/lib/agent/index.js',
		'home/spaces/x.js',
		'home/lib/agent/codemode.js',
	]);
	check(
		'去重并过滤',
		files.join(',') === 'home/lib/agent/index.js,home/lib/agent/codemode.js',
		files.join(','),
	);
	check(
		'最多 12 个',
		normalizeVerifyFiles(Array.from({ length: 20 }, (_, i) => `home/lib/f${i}.js`)).length === 12,
	);
}

section('selfVerify：下一轮行为验证提示');

{
	check('没有 lib 改动就不生成提示', buildVerifyPrompt([]) === '');
	const prompt = buildVerifyPrompt(['home/lib/agent-tools/verify-lib.js']);
	check('列出改动文件', prompt.includes('- home/lib/agent-tools/verify-lib.js'), prompt);
	check(
		'要求行为验证而不是导入成功',
		prompt.includes('行为验证') && prompt.includes('不要用导入成功代替'),
		prompt,
	);
	check(
		'提示 run_vault_check 的入口限制',
		prompt.includes('run_vault_check') && prompt.includes('固定入口'),
		prompt,
	);
}

section('selfVerify：自动轮的条件与上限');

{
	check(
		'正常结束且有改动才自动继续',
		shouldAutoVerify({ files: ['home/lib/a.js'], depth: 0, stopped: 'done' }) === true,
	);
	check(
		'中止不自动继续',
		shouldAutoVerify({ files: ['home/lib/a.js'], depth: 0, stopped: 'aborted' }) === false,
	);
	check('没有改动不自动继续', shouldAutoVerify({ files: [], depth: 0, stopped: 'done' }) === false);
	check(
		'非 lib 改动不算',
		shouldAutoVerify({ files: ['home/spaces/x.js'], depth: 0, stopped: 'done' }) === false,
	);
	check(
		`到达上限 ${AUTO_VERIFY_LIMIT} 不再继续`,
		shouldAutoVerify({ files: ['home/lib/a.js'], depth: AUTO_VERIFY_LIMIT, stopped: 'done' }) === false,
	);
}
