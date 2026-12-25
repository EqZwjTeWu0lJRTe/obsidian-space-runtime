// verify_lib：改完 home/lib 后，通过插件 loader 重新求值目标模块，确认语法与依赖能加载。
// 只做导入校验：当前运行实例仍是旧模块，行为要在下一轮任务里验证。

import { inspectToolCall } from '../agent/sandbox.js';
import { isProtectedPath, normalizeVaultPath } from '../agent/vault-io.js';

export const name = 'verify_lib';
export const group = 'agent';
export const description = [
	'重新导入 home/lib 下的模块，检查语法错误与依赖是否能加载；不执行行为测试。',
	'修改自己的工具或运行时代码后用：把「导入校验通过 / 失败原因」写进结论。',
	'注意：当前运行实例仍持有旧模块，同轮工具行为不能证明改动已生效；行为验证留给下一轮任务。',
].join('\n');

export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：改了什么、为什么需要校验。必填。' },
		paths: {
			type: 'array',
			items: { type: 'string' },
			description:
				'要校验的模块（Vault 相对路径，必须是 home/lib 下的 .js，最多 12 个）；省略时校验 lib/agent/index.js 与 lib/agent-tools 下全部工具。',
		},
	},
	required: ['reason'],
	additionalProperties: false,
};

const MAX_PATHS = 12;
const IMPORT_TIMEOUT_MS = 8000;
const MAX_EXPORTS = 24;
const PLUGIN_ID = 'space-runtime';

const withTimeout = (promise, ms, label) =>
	new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`${label} 导入超时（${ms}ms）`)), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});

/** 把 Vault 路径收敛成 home/lib 下的 .js；拒绝越界与保护目录。 */
export function normalizeLibPath(value) {
	const path = normalizeVaultPath(String(value ?? '').trim());
	if (!path) throw new Error('路径为空');
	if (!path.startsWith('home/lib/')) throw new Error(`只能校验 home/lib 下的模块：${path}`);
	if (!/\.js$/i.test(path)) throw new Error(`只能校验 .js 模块：${path}`);
	if (isProtectedPath(path)) throw new Error(`受保护路径不能校验：${path}`);
	return path;
}

/** home/lib/x.js → lib/x.js；loader.importModule 以 home/ 为基准。 */
export function toModulePath(vaultPath) {
	return normalizeLibPath(vaultPath).slice('home/'.length);
}

async function listToolShells(app) {
	const dir = 'home/lib/agent-tools';
	try {
		const listing = await app?.vault?.adapter?.list?.(dir);
		const files = Array.isArray(listing?.files) ? listing.files : [];
		return files
			.filter((path) => /\.js$/i.test(path) && !/\.test\./i.test(path))
			.sort()
			.map((path) => normalizeLibPath(path));
	} catch {
		return [];
	}
}

async function resolveTargets(app, raw) {
	const list = Array.isArray(raw) ? raw : [];
	if (list.length > MAX_PATHS) throw new Error(`paths 过多（上限 ${MAX_PATHS} 个）`);
	if (list.length > 0) {
		return [...new Set(list.map((item) => normalizeLibPath(item)))];
	}
	const shells = await listToolShells(app);
	const defaults = ['home/lib/agent/index.js', ...shells];
	return [...new Set(defaults)].slice(0, 200);
}

export async function run(app, args, ctx) {
	try {
		const verdict = inspectToolCall(name, args);
		if (!verdict.ok) return { error: verdict.message };

		const plugin = app?.plugins?.plugins?.[PLUGIN_ID];
		const loader = plugin?.loader;
		if (!loader || typeof loader.importModule !== 'function') {
			throw new Error('插件 loader 不可用，无法做导入校验');
		}
		const targets = await resolveTargets(app, args?.paths);
		if (targets.length === 0) throw new Error('没有可校验的模块');

		// 先清空模块缓存，确保读到的是磁盘上的新文件；与插件 watcher 的做法一致。
		try {
			loader.invalidateAll?.();
		} catch {
			/* 旧内核没有 invalidateAll 时退回逐项 import，能加载即可 */
		}

		const results = [];
		for (const path of targets) {
			if (ctx?.signal?.aborted) return { error: 'verify_lib 已随任务取消' };
			try {
				const mod = await withTimeout(
					loader.importModule(toModulePath(path)),
					IMPORT_TIMEOUT_MS,
					path,
				);
				// 只回导出数量：全量导出名会把 2–3KB 的清单塞进上下文，真正要确认的只是「能加载」。
				const exports = Object.keys(mod ?? {}).sort();
				results.push({ path, ok: true, exports: Math.min(exports.length, MAX_EXPORTS), exportTotal: exports.length });
			} catch (err) {
				results.push({ path, ok: false, error: String(err?.message ?? err).slice(0, 500) });
			}
		}

		const failed = results.filter((item) => !item.ok);
		return {
			ok: failed.length === 0,
			checked: results,
			failed: failed.length,
			hint:
				failed.length === 0
					? '模块均可重新加载。当前实例仍是旧模块，行为请在下一轮任务验证，不要写成“已生效”。'
					: '有模块导入失败：先修到全部可加载，再跑 run_vault_check。',
		};
	} catch (err) {
		return { error: `verify_lib 失败：${err?.message ?? String(err)}` };
	}
}
