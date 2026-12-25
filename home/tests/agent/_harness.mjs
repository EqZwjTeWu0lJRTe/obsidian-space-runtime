// 极简测试登记器：测试文件只管 check()，由 run.mjs 统一汇总、决定退出码。

const results = [];
let current = '';

export function section(name) {
	current = String(name ?? '');
}

export function check(name, ok, detail = '') {
	results.push({
		section: current,
		name: String(name),
		ok: Boolean(ok),
		detail: detail == null ? '' : String(detail),
	});
}

/** 文件在 import 阶段抛错时也要留下一条 FAIL，而不是整轮无声退出。 */
export function crash(label, err) {
	section(label);
	check(`${label} 加载失败`, false, String(err?.stack ?? err).split('\n').slice(0, 3).join(' | '));
}

export function report() {
	let lastSection = '';
	for (const item of results) {
		if (item.section && item.section !== lastSection) {
			console.log(`\n[${item.section}]`);
			lastSection = item.section;
		}
		console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
	}
	const failed = results.filter((item) => !item.ok);
	console.log(failed.length ? `\nFAILED ${failed.length}/${results.length}` : `\nALL PASS ${results.length}`);
	// 失败明细单独再列一遍：全量输出很长时会被截断成头尾，只列一遍的话
	// 失败行常常正好落在被省略的中段，等于「知道有几项挂了，不知道是哪几项」。
	for (const item of failed) {
		console.log(`  ✗ [${item.section}] ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
	}
	return failed.length;
}
