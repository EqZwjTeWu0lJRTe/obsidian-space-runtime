// 自改验证：把「本轮改了哪些 home/lib 模块」转成下一轮可执行的行为验证提示。
// 纯函数，界面与测试共用；是否进入下一轮由灵动岛按深度上限控制。

export const AUTO_VERIFY_LIMIT = 2;

const LIB_PATH_RE = /^home\/lib\/.+\.js$/i;
const MAX_FILES = 12;

export function isVerifyableLibPath(path) {
	return LIB_PATH_RE.test(String(path ?? '').trim().replace(/^\/+/, ''));
}

/** 去重、只留 home/lib 下的 .js，最多 12 个。 */
export function normalizeVerifyFiles(paths) {
	return [
		...new Set(
			(Array.isArray(paths) ? paths : [])
				.map((path) => String(path ?? '').trim().replace(/^\/+/, ''))
				.filter((path) => LIB_PATH_RE.test(path)),
		),
	].slice(0, MAX_FILES);
}

export function buildVerifyPrompt(paths) {
	const files = normalizeVerifyFiles(paths);
	if (files.length === 0) return '';
	return [
		'[自改验证] 上一轮修改了这些模块：',
		...files.map((path) => `- ${path}`),
		'',
		'当前运行实例已切换到新模块（不是旧代码）。请直接做行为验证，不要用导入成功代替：',
		'1) 调用改动过的工具，或搭一个最小复现场景，确认新逻辑按预期工作；',
		'2) 核对关键输出；需要回归时用 run_vault_check（只支持固定入口）；',
		'3) 结论写清「已验证生效」或「仍有问题：…」；发现问题先修，修完再验证。',
	].join('\n');
}

/** 只有正常结束、确有 lib 改动、且未到自动轮数上限时才进入下一轮。 */
export function shouldAutoVerify({ files, depth, stopped } = {}) {
	if (String(stopped ?? '') === 'aborted') return false;
	if (normalizeVerifyFiles(files).length === 0) return false;
	return Number(depth ?? 0) < AUTO_VERIFY_LIMIT;
}
