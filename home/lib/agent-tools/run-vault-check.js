// run_vault_check：在 Vault 根目录运行仓库自带的验证脚本（Agent 测试 / 架构图一致性检查）。
// 只接受固定脚本与受限过滤词，不接收任意命令；桌面端通过 Node 子进程执行，移动端直接报不支持。

import { inspectToolCall } from '../agent/sandbox.js';

export const name = 'run_vault_check';
export const group = 'agent';
export const description = [
	'运行仓库自带的验证脚本，在 Vault 根目录用 node 执行；只支持固定入口，不接受任意命令。',
	'scope=agent：node home/tests/agent/run.mjs [过滤词]；scope=architecture：node home/tests/architecture/check.mjs [--strict]；scope=all：两个都跑。',
	'改完 home/lib 或 home/architecture 后用它验证；失败时读输出里的 FAIL 行再修。',
].join('\n');

export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：改了什么、要验证哪一部分。必填。' },
		scope: {
			type: 'string',
			enum: ['agent', 'architecture', 'all'],
			description: '运行哪组检查；默认 agent。',
		},
		filters: {
			type: 'array',
			items: { type: 'string' },
			description: '只对 scope=agent 生效：测试文件名片段（如 tools、codemode），最多 6 个。',
		},
		strict: {
			type: 'boolean',
			description: '只对架构检查生效：WARN 也算失败（--strict）。',
		},
		timeoutMs: {
			type: 'number',
			description: '单组检查超时（毫秒，10–300 秒，默认 120 秒）。',
		},
	},
	required: ['reason'],
	additionalProperties: false,
};

const SCOPES = new Set(['agent', 'architecture', 'all']);
const MAX_FILTERS = 6;
const MAX_FILTER_CHARS = 60;
const MAX_OUTPUT = 6000;
const MAX_BUFFER = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120000;
const MIN_TIMEOUT_MS = 10000;
const MAX_TIMEOUT_MS = 300000;

const CHECKS = {
	agent: { label: 'Agent 测试', script: 'home/tests/agent/run.mjs' },
	architecture: { label: '架构检查', script: 'home/tests/architecture/check.mjs' },
};

export function normalizeFilter(value) {
	const text = String(value ?? '').trim();
	if (!text) throw new Error('过滤词不能为空');
	if (text.length > MAX_FILTER_CHARS) throw new Error(`过滤词过长（上限 ${MAX_FILTER_CHARS} 字符）`);
	if (text.includes('..')) throw new Error(`过滤词不能包含 ..：${text}`);
	if (!/^[A-Za-z0-9_.-]+$/.test(text)) throw new Error(`过滤词只允许字母、数字、下划线、点和短横线：${text}`);
	return text;
}

/** 生成要执行的脚本清单；纯函数，便于单测。 */
export function buildCheckPlan(args = {}) {
	const scope = String(args?.scope ?? 'agent').trim() || 'agent';
	if (!SCOPES.has(scope)) throw new Error(`scope 只能是 agent / architecture / all：${scope}`);
	const plan = [];
	if (scope === 'agent' || scope === 'all') {
		const raw = Array.isArray(args?.filters) ? args.filters : [];
		if (raw.length > MAX_FILTERS) throw new Error(`filters 过多（上限 ${MAX_FILTERS} 个）`);
		const filters = [...new Set(raw.map((item) => normalizeFilter(item)))];
		plan.push({ ...CHECKS.agent, args: filters });
	}
	if (scope === 'architecture' || scope === 'all') {
		plan.push({ ...CHECKS.architecture, args: args?.strict === true ? ['--strict'] : [] });
	}
	return plan;
}

export function clampTimeout(value) {
	const number = Number(value);
	if (!Number.isFinite(number) || number <= 0) return DEFAULT_TIMEOUT_MS;
	return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(number)));
}

/** 保留头尾：测试结论通常在尾部，头部用来确认命令与起点。 */
export function clampOutput(text, limit = MAX_OUTPUT) {
	const value = String(text ?? '').trim();
	if (value.length <= limit) return value;
	const head = value.slice(0, 1200);
	const tail = value.slice(-(limit - 1200 - 80));
	return `${head}\n…[输出已截断：共 ${value.length} 字符，仅保留头尾]…\n${tail}`;
}

export function resolveVaultRoot(app) {
	const adapter = app?.vault?.adapter;
	const root =
		typeof adapter?.getBasePath === 'function' ? adapter.getBasePath() : adapter?.basePath ?? '';
	return String(root ?? '').trim();
}

function runOne(cp, root, item, timeoutMs, signal) {
	return new Promise((resolve) => {
		const started = Date.now();
		let settled = false;
		let removeAbort = () => {};
		const done = (result) => {
			if (settled) return;
			settled = true;
			removeAbort();
			resolve({ label: item.label, script: item.script, args: item.args, ms: Date.now() - started, ...result });
		};
		let child;
		try {
			child = cp.execFile(
				'node',
				[item.script, ...item.args],
				{
					cwd: root,
					timeout: timeoutMs,
					maxBuffer: MAX_BUFFER,
					windowsHide: true,
					env: { ...(globalThis.process?.env ?? {}), FORCE_COLOR: '0', NO_COLOR: '1' },
				},
				(err, stdout, stderr) => {
					const output = clampOutput(`${stdout ?? ''}${stderr ?? ''}`);
					const code = typeof err?.code === 'number' ? err.code : err ? 1 : 0;
					const timedOut = Boolean(err && (err.killed || err.signal));
					done({
						code,
						ok: !err && code === 0,
						timedOut,
						error: err && !timedOut ? String(err.message ?? err) : timedOut ? `超时（${timeoutMs}ms）` : '',
						output,
					});
				},
			);
		} catch (err) {
			done({ code: 1, ok: false, timedOut: false, error: String(err?.message ?? err), output: '' });
			return;
		}
		if (signal) {
			const onAbort = () => {
				try {
					child.kill?.('SIGTERM');
				} catch {
					/* 进程可能已退出 */
				}
				done({ code: 1, ok: false, timedOut: false, error: '已随任务取消', output: '' });
			};
			if (signal.aborted) onAbort();
			else {
				signal.addEventListener('abort', onAbort, { once: true });
				removeAbort = () => signal.removeEventListener('abort', onAbort);
			}
		}
	});
}

export async function run(app, args, ctx) {
	try {
		const verdict = inspectToolCall(name, args);
		if (!verdict.ok) return { error: verdict.message };

		const plan = buildCheckPlan(args ?? {});
		const root = resolveVaultRoot(app);
		if (!root) throw new Error('拿不到 Vault 根目录（移动端或非文件系统适配器）');

		const win = globalThis.window ?? globalThis;
		const requireFn = win?.require ?? globalThis.require;
		if (typeof requireFn !== 'function') {
			throw new Error('当前平台不支持 Node 子进程（移动端？）；只能改用 verify_lib 做导入校验');
		}
		const processObj = win?.process ?? globalThis.process;
		if (!processObj) throw new Error('当前平台没有 process，无法运行 node');

		const cp = requireFn('child_process');
		const timeoutMs = clampTimeout(args?.timeoutMs);
		const results = [];
		for (const item of plan) {
			if (ctx?.signal?.aborted) return { error: 'run_vault_check 已随任务取消' };
			results.push(await runOne(cp, root, item, timeoutMs, ctx?.signal));
		}

		const ok = results.every((item) => item.ok);
		return {
			ok,
			results,
			hint: ok
				? '检查通过。把命令与结论写进回复；自改的运行时行为仍要留到下一轮验证。'
				: '检查失败：读 output 里的 FAIL / 断言行定位问题，修完重跑。',
		};
	} catch (err) {
		return { error: `run_vault_check 失败：${err?.message ?? String(err)}` };
	}
}
