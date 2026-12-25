// 工具控制面：把工具参数里的 expectedOutput / confidence / reversible
// 变成两个可执行动作——结果断言与不可逆快照。
// 断言只做保守判断（空结果、报错、明显的形态不符），宁可漏判也不误伤正常结果。

import { baseName, ensureFolder, isProtectedPath, normalizeVaultPath } from './vault-io.js';
import { parseShellCommand } from './vault-shell.js';

export const SNAPSHOT_ROOT = 'home/system/data/agent-backups';
export const SNAPSHOT_TRIGGER_CHARS = 500;

const CONTENT_TOOLS = new Set(['writeFile', 'editFile', 'appendToNote']);
const PATH_TOOLS = new Set([...CONTENT_TOOLS, 'trashFile', 'move']);
const MUTATION_TOOLS = new Set([...PATH_TOOLS, 'run_vault_shell']);
const EXPECTED_CHARS = 240;
const ASSERT_PREVIEW_CHARS = 140;
const SNAPSHOT_MAX_CHARS = 2_000_000;
const KEEP_DAYS = 14;
const KEEP_PER_DAY = 60;

function textOf(value) {
	return typeof value === 'string' ? value.trim() : '';
}

function capText(value, limit) {
	const chars = Array.from(String(value ?? ''));
	if (chars.length <= limit) return chars.join('');
	return `${chars.slice(0, limit - 1).join('')}…`;
}

function dataOf(args) {
	return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
}

/** 从工具参数里读控制字段；非法值一律降级为 null。 */
export function readControl(args) {
	const data = dataOf(args);
	const expectedOutput = capText(textOf(data.expectedOutput), EXPECTED_CHARS);
	const rawConfidence = Number(data.confidence);
	const confidence =
		Number.isFinite(rawConfidence) && rawConfidence >= 0 && rawConfidence <= 1 ? rawConfidence : null;
	const reversible = data.reversible === true ? true : data.reversible === false ? false : null;
	return { expectedOutput, confidence, reversible };
}

/** 结果是否“实际上为空”；返回空串表示有内容。 */
function emptyReason(result) {
	if (result === null || result === undefined) return '返回 null';
	if (typeof result === 'string') {
		const text = result.trim();
		if (!text) return '返回空字符串';
		// 空结果提示都很短；长结果里的「未找到命中」可能只是正文引用，不能据此判空。
		if (text.length > 600) return '';
		const markers = [
			[/^（空文件）$/m, '文件为空'],
			[/^搜索「[^\n]*：未找到命中/m, '搜索无命中'],
			[/：无命中（扫描 \d+\/\d+ 个文件[^）]*）。?\s*$/m, 'grep 无命中'],
			[/^命中 0 处/m, '0 处命中'],
			[/^共 0 行/m, '文件为 0 行'],
			[/^（空）\s*$/m, '目录为空'],
		];
		for (const [pattern, label] of markers) {
			if (pattern.test(text)) return label;
		}
		return '';
	}
	if (Array.isArray(result)) return result.length === 0 ? '返回空数组' : '';
	if (typeof result === 'object') {
		if (Object.keys(result).length === 0) return '返回空对象';
		if (typeof result.content === 'string' && !result.content.trim()) return 'content 为空';
	}
	return '';
}

function resultText(result) {
	if (typeof result === 'string') return result;
	try {
		return JSON.stringify(result) ?? '';
	} catch {
		return String(result);
	}
}

function previewOf(text) {
	return capText(String(text ?? '').replace(/\s+/g, ' ').trim(), ASSERT_PREVIEW_CHARS) || '（无内容）';
}

function errorOf(result) {
	if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
	if (!('error' in result)) return '';
	return String(result.error ?? '').trim();
}

/** 去掉句末标点，避免断言文案里再接一个句号变成「。。」。 */
function stripEnd(text) {
	return String(text ?? '').trim().replace(/[。.!！?？；;]+$/, '');
}

/**
 * 预期本身要验证错误路径时，工具报错是正常结果。
 * 模型常用「预期报错」「文件不存在」「应被拦截」等自然语言描述错误路径，这里放宽到这些说法；
 * 宁可漏判（放行一个预期内的错误）也不要把正常的错误验证包装成 AssertionError。
 */
const EXPECTED_ERROR =
	/报错|抛错|出错|异常|失败|被拦截|被拦下|拦截|被拒绝|拒绝执行|拒绝写入|拒绝删除|不可执行|不能执行|无法执行|不应执行|不存在|找不到|未找到|无效|非法|越界|超出范围|返回\s*(?:一个)?\s*\{?\s*["']?error\b|error\s*字段|\bthrow\b|提示.{0,16}(?:错误|失败|异常|无效|不存在|不可|不能|拒绝|拦截)/i;

/** 预期结果明确是「空」时为真：0 命中 / 无结果 / 为空等。用「可能」描述时走更宽松的分支。 */
const EXPECTED_EMPTY =
	/(?:^|[^\d])0\s*(?:处|条|个|行|项|次)?\s*(?:命中|结果|匹配|文件|行|项)|(?:命中|结果|匹配|文件|行|项)\s*[:：]?\s*0\b|零(?:处)?命中|无(?:任何)?命中|没有命中|未命中|无(?:任何)?匹配|没有匹配|查不到|搜不到|找不到|无结果|没有结果|结果为空|正文为空|为空|空数组|空对象|空清单|空目录|空文件|（空）/;

/** 允许空结果：预期里写了「可能为空」时，空与不空都算通过。 */
const MAY_BE_EMPTY = /可能(?:为空|没有|无)|允许空|空结果/;

/** 条件式预期：「若…则…」「如果…应…」是分支描述，两侧都可能成立，
 * 既不能当成「预期为空」，也不能拿其中一支当必然结果。 */
const CONDITIONAL = /(?:若|如果|假如|倘若)[^。；\n]{0,40}(?:则|应|就|才|便|说明)/;

/** readFile 的结果行带 `12|` 前缀；判断形态前先剥掉，否则表格行看起来不像表格。 */
function stripLineNumbers(text) {
	return String(text ?? '').replace(/^\s*\d+\|/gm, '');
}

const SHAPE_RULES = [
	{
		test: /表格/,
		label: 'Markdown 表格',
		ok: (text) => {
			const plain = stripLineNumbers(text);
			return /\|\s*:?-{3,}/.test(plain) || plain.split('\n').filter((line) => line.trim().startsWith('|')).length >= 3;
		},
	},
	{
		test: /\bJSON\s*(?:数组|对象|结构|格式|字符串)|(?:返回|输出|得到)(?:一个)?\s*JSON/i,
		label: 'JSON',
		ok: (text) => /^\s*[[{]/.test(text) || /"[^"\n]+"\s*:/.test(text),
	},
];

/**
 * 对比预期与真实结果。只在空结果、执行报错、明显形态不符时判失败。
 * @returns {{ ok: true } | { ok: false, message: string, kind: 'empty'|'nonempty'|'error'|'shape' }}
 */
export function assertToolResult(expectedOutput, result) {
	const expected = textOf(expectedOutput);
	if (!expected) return { ok: true };
	const failed = errorOf(result);
	const preview = previewOf(resultText(result));
	const prefix = `[AssertionError: 预期「${expected}」`;
	if (failed) {
		if (EXPECTED_ERROR.test(expected)) return { ok: true };
		return {
			ok: false,
			kind: 'error',
			message: `${prefix}，实际执行失败：${stripEnd(capText(failed, 200))}。请修正参数后重试。]`,
		};
	}
	// 条件式预期（「若…则…」）是分支描述：既不能当「预期为空」，也不能拿其中一支当必然结果，
	// 所以必须放在空/非空判定之前，否则「若为空则说明…」会被误读成预期 0 命中。
	if (CONDITIONAL.test(expected)) return { ok: true };
	// 预期本身允许空结果时，不再拿“空”判失败。
	if (MAY_BE_EMPTY.test(expected)) return { ok: true };
	// 返回值就是 null / undefined 且预期明确写了它时，这是正常结果，不算空结果失败。
	if ((result === null || result === undefined) && /\b(?:null|undefined)\b|返回空值|返回无/i.test(expected)) {
		return { ok: true };
	}
	const empty = emptyReason(result);
	// 预期明确是「0 命中 / 无结果 / 为空」：空就是通过；有内容才说明预期与事实不符。
	if (EXPECTED_EMPTY.test(expected)) {
		if (empty) return { ok: true };
		return {
			ok: false,
			kind: 'nonempty',
			message: `${prefix}，但实际有内容：${preview}。请核对预期或筛选条件后重试。]`,
		};
	}
	if (empty) {
		return {
			ok: false,
			kind: 'empty',
			message: `${prefix}，实际返回空结果（${empty}）。请核对路径、关键词或筛选条件后再试。]`,
		};
	}
	// 预期里带“可能”时只查空结果与报错，不把推测当成断言。
	if (/可能/.test(expected)) return { ok: true };
	const text = resultText(result);
	for (const rule of SHAPE_RULES) {
		if (!rule.test.test(expected)) continue;
		if (rule.ok(text)) continue;
		return {
			ok: false,
			kind: 'shape',
			message: `${prefix}，但结果中没有检测到 ${rule.label} 结构。实际返回：${preview}。请调整调用或修正预期后重试。]`,
		};
	}
	// 数量预期要真的比对：「至少 30 个文件」不能因为结果非空就算通过。
	// 优先取带单位（处/条/个/行/项/次/文件）的数字，避免被 readFile 的行号误导。
	const atLeast = /(?:至少|不少于|不低于|>=|≥|大于等于)\s*(\d+)/.exec(expected);
	if (atLeast) {
		const want = Number(atLeast[1]);
		const counted = (text.match(/\d[\d,]*\s*(?:处|条|个|行|项|次|文件)/g) ?? [])
			.map((item) => Number(item.replace(/[^\d]/g, '')))
			.filter((value) => Number.isFinite(value));
		const numbers = counted.length > 0 ? counted : (text.match(/\d{1,9}/g) ?? []).map(Number);
		const max = numbers.length > 0 ? Math.max(...numbers) : 0;
		if (max < want) {
			return {
				ok: false,
				kind: 'count',
				message: `${prefix}，但结果里最大的数量只有 ${max}（不足 ${want}）。实际返回：${preview}。请核对数量或修正预期后重试。]`,
			};
		}
	}
	return { ok: true };
}

async function readExisting(app, path) {
	if (!path || isProtectedPath(path)) return '';
	const adapter = app?.vault?.adapter;
	if (!adapter) return '';
	try {
		if (!(await adapter.exists(path))) return '';
		const stat = await adapter.stat(path);
		if (stat?.type === 'folder') return '';
		if (Number(stat?.size) > SNAPSHOT_MAX_CHARS) return '';
		return await adapter.read(path);
	} catch {
		return '';
	}
}

function shellMoveSource(args) {
	const command = String(dataOf(args).command ?? '');
	if (!command) return '';
	try {
		const parsed = parseShellCommand(command);
		return parsed.verb === 'move' ? parsed.source : '';
	} catch {
		return '';
	}
}

function targetOf(tool, args) {
	const data = dataOf(args);
	if (tool === 'run_vault_shell') return shellMoveSource(data);
	if (!PATH_TOOLS.has(tool)) return '';
	try {
		return normalizeVaultPath(data.path);
	} catch {
		return '';
	}
}

function countOccurrences(text, part) {
	if (!part) return 0;
	let count = 0;
	let index = 0;
	while ((index = text.indexOf(part, index)) >= 0) {
		count += 1;
		index += Math.max(1, part.length);
	}
	return count;
}

/** 哪些情况需要先备份；返回原因文本或空串。 */
function snapshotReason(tool, args, existing) {
	const data = dataOf(args);
	if (data.reversible === false) return '调用方标记为不可逆';
	if (!existing) return '';
	if (tool === 'run_vault_shell' || tool === 'move') return '移动源文件（原路径将被删除）';
	if (tool === 'trashFile') return '移入回收站（原路径将被删除）';
	if (tool === 'writeFile') {
		const chars = String(data.content ?? '').length;
		return chars > SNAPSHOT_TRIGGER_CHARS ? `覆盖写入 ${chars} 字（超过 ${SNAPSHOT_TRIGGER_CHARS}）` : '覆盖已有文件';
	}
	if (tool === 'editFile') {
		const oldChars = String(data.oldText ?? '').length;
		const newChars = String(data.newText ?? '').length;
		if (!newChars) return `删除 ${oldChars} 字原文`;
		// 只有真的改到多处才按「批量替换」备份；replaceAll 命中一次时与单次替换没有区别。
		const oldText = String(data.oldText ?? '');
		if (data.replaceAll === true && oldText && countOccurrences(existing, oldText) > 1) {
			return '批量替换（影响多处）';
		}
		if (oldChars > SNAPSHOT_TRIGGER_CHARS || newChars > SNAPSHOT_TRIGGER_CHARS) {
			return `替换 ${oldChars} → ${newChars} 字（超过 ${SNAPSHOT_TRIGGER_CHARS}）`;
		}
		return '';
	}
	if (tool === 'appendToNote') {
		const chars = String(data.text ?? '').length;
		return chars > SNAPSHOT_TRIGGER_CHARS ? `追加 ${chars} 字（超过 ${SNAPSHOT_TRIGGER_CHARS}）` : '';
	}
	return '';
}

function localDay(now) {
	const pad = (value) => String(value).padStart(2, '0');
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function stampOf(now) {
	const pad = (value) => String(value).padStart(2, '0');
	return `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${String(now.getMilliseconds()).padStart(3, '0')}`;
}

function safeName(path) {
	return capText(String(path ?? '').replace(/\//g, '__').replace(/[\\:*?"<>|]/g, '_'), 120) || 'snapshot';
}

async function prune(app, dayDir) {
	const adapter = app.vault.adapter;
	try {
		const root = await adapter.list(SNAPSHOT_ROOT);
		const days = (root.folders ?? [])
			.map((folder) => baseName(folder))
			.filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name))
			.sort()
			.reverse();
		for (const old of days.slice(KEEP_DAYS)) {
			await adapter.rmdir(`${SNAPSHOT_ROOT}/${old}`, true);
		}
	} catch {
		/* 清理失败不影响本次快照 */
	}
	try {
		const listing = await adapter.list(dayDir);
		const files = (listing.files ?? []).sort().reverse();
		for (const old of files.slice(KEEP_PER_DAY)) {
			await adapter.remove(old);
		}
	} catch {
		/* 同上 */
	}
}

async function writeSnapshot(app, source, text, reason) {
	const now = new Date();
	const day = localDay(now);
	const dir = `${SNAPSHOT_ROOT}/${day}`;
	await ensureFolder(app, dir);
	const path = `${dir}/${stampOf(now)}-${safeName(source)}`;
	await app.vault.adapter.write(path, text);
	await prune(app, dir);
	return { path, source, chars: text.length, reason, at: now.toISOString() };
}

/**
 * 在执行写操作前生成快照。返回 null 表示不需要或无法备份；
 * 备份失败不阻止工具执行（由调用方决定是否记录警告）。
 */
export async function planSnapshot(app, tool, args) {
	const name = String(tool ?? '');
	if (!MUTATION_TOOLS.has(name)) return null;
	const target = targetOf(name, args);
	if (!target) return null;
	const existing = await readExisting(app, target);
	if (!existing || existing.length > SNAPSHOT_MAX_CHARS) return null;
	const reason = snapshotReason(name, args, existing);
	if (!reason) return null;
	return writeSnapshot(app, target, existing, reason);
}
