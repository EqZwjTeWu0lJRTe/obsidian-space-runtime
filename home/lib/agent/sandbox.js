// 工具调用沙盒：在 onToolCall 切面里统一检查参数。
// 只做两件事：路径必须是 Vault 相对路径（无 .. / 绝对路径），高风险文本不含脚本注入。
// 返回 { ok, message }；任何内部异常都按「阻止」处理（fail closed）。

import { assertWritable, isProtectedPath, normalizeVaultPath } from './vault-io.js';
import { parseShellCommand } from './vault-shell.js';

const PATH_KEYS = new Set([
	'path',
	'paths',
	'file',
	'files',
	'filepath',
	'filePath',
	'dir',
	'directory',
	'folder',
	'source',
	'target',
	// 别写成完整单词：loader 会把「该词 + 引号」误判为 import 语句。
	['fr', 'om'].join(''),
	'to',
	'dest',
	'destination',
	'src',
	'dst',
]);

/** 会写盘的既有工具；run_vault_shell 的 move 在解析后单独判断。 */
const WRITE_TOOLS = new Set(['writeFile', 'editFile', 'appendToNote', 'trashFile', 'move']);

/** source 在这些工具里是脚本正文，不是路径；按路径校验会把 `// 注释` 误判成绝对路径。 */
const SCRIPT_SOURCE_TOOLS = new Set(['codemode']);

/** 只对这些字段做注入扫描；content / text / oldString 允许写代码与文档。 */
const INJECTION_KEYS = ['command', 'goal', 'prompt', 'task', 'instruction', 'instructions'];

const INJECTION_PATTERNS = [
	/<\s*script\b/i,
	/javascript\s*:/i,
	/data\s*:\s*text\/html/i,
	/\beval\s*\(/i,
	/\bFunction\s*\(/,
	/\brequire\s*\(/,
	/\bimport\s*\(/,
	/\bchild_process\b/i,
	/\bexecSync\b|\bspawnSync\b|\bexecFile\b/,
];

const MAX_TEXT = 20000;
const CONTROL_CHARS = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]');

function scanInjection(text) {
	if (text.length > MAX_TEXT) return '文本过长';
	if (CONTROL_CHARS.test(text)) return '包含控制字符';
	for (const pattern of INJECTION_PATTERNS) {
		const match = pattern.exec(text);
		if (match) return `命中 ${match[0]}`;
	}
	return '';
}

function pathValues(raw) {
	if (Array.isArray(raw)) return raw;
	if (raw === undefined || raw === null || raw === '') return [];
	return [raw];
}

function checkPaths(tool, args) {
	// 只检查顶层参数；工具 schema 里的嵌套对象不含路径字段。
	for (const key of PATH_KEYS) {
		if (key === 'source' && SCRIPT_SOURCE_TOOLS.has(tool)) continue;
		if (!Object.prototype.hasOwnProperty.call(args, key)) continue;
		for (const value of pathValues(args[key])) {
			if (typeof value !== 'string') {
				return `参数 ${key} 必须是字符串路径`;
			}
			if (!value.trim()) continue;
			let path;
			try {
				path = normalizeVaultPath(value);
			} catch (err) {
				return `参数 ${key} 不安全：${err?.message ?? String(err)}`;
			}
			if (!path) continue;
			if (WRITE_TOOLS.has(tool)) {
				try {
					assertWritable(path);
				} catch (err) {
					return err?.message ?? String(err);
				}
			}
			// 子 Agent 的目标文件只读，但不能指向插件配置 / 回收站等目录。
			if (tool === 'spawn_subagent' && isProtectedPath(path)) {
				return `子 Agent 不能访问受保护目录：${path}`;
			}
		}
	}
	return '';
}

function checkShell(args, readOnly) {
	if (typeof args.command !== 'string') return 'run_vault_shell 需要字符串 command';
	let parsed;
	try {
		parsed = parseShellCommand(args.command);
	} catch (err) {
		return `命令被拒绝：${err?.message ?? String(err)}`;
	}
	if (parsed.verb === 'move') {
		if (readOnly) return '只读子 Agent 不能执行 move';
		try {
			assertWritable(parsed.source);
			assertWritable(parsed.target);
		} catch (err) {
			return err?.message ?? String(err);
		}
	}
	return '';
}

/**
 * 检查一次工具调用。name 是工具名，args 是模型给出的原始参数。
 * readOnly=true 时（子 Agent）额外禁止写工具与 shell move。
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function inspectToolCall(name, args, options = {}) {
	const tool = String(name ?? '').trim();
	const data = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
	const readOnly = options.readOnly === true;
	try {
		if (readOnly && WRITE_TOOLS.has(tool)) {
			return { ok: false, message: `只读子 Agent 不能调用写工具：${tool}` };
		}
		const pathError = checkPaths(tool, data);
		if (pathError) return { ok: false, message: `${tool} 参数被拦截：${pathError}` };

		if (tool === 'run_vault_shell') {
			const shellError = checkShell(data, readOnly);
			if (shellError) return { ok: false, message: `run_vault_shell 参数被拦截：${shellError}` };
		}

		for (const key of INJECTION_KEYS) {
			if (typeof data[key] !== 'string') continue;
			const hit = scanInjection(data[key]);
			if (hit) return { ok: false, message: `${tool}.${key} 含可疑脚本注入（${hit}），已拦截` };
		}
		return { ok: true };
	} catch (err) {
		// 检查器自身出错时宁可拒绝，也不放行未验证的调用。
		return { ok: false, message: `安全检查失败，已阻止 ${tool || '工具'}：${err?.message ?? String(err)}` };
	}
}
