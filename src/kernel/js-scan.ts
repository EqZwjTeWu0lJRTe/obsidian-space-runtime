// 轻量 JS 预处理：长度保留地屏蔽注释（字符串/模板字面量原样保留）。
// 供 import 解析与 widget 静态检查共用，避免把注释里的示例误判为真代码。
//
// 同时识别「正则字面量」：`/` 既可能是注释开头、除号，也可能是正则开头。
// 错误地把正则当成注释会把真实代码整段抹白，因此这里按前一个有效字符判断。

export function blankComments(code: string): string {
	let out = '';
	let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' | 'regex' = 'code';
	let regexClass = false;
	for (let i = 0; i < code.length; i++) {
		const c = code[i]!;
		const d = code[i + 1];
		if (state === 'code') {
			if (c === '/' && d === '/') {
				out += '  ';
				i++;
				state = 'line';
			} else if (c === '/' && d === '*') {
				out += '  ';
				i++;
				state = 'block';
			} else if (c === '/') {
				if (isRegexStart(out, code, i)) {
					out += c;
					state = 'regex';
					regexClass = false;
				} else {
					out += c;
				}
			} else if (c === "'") {
				out += c;
				state = 'single';
			} else if (c === '"') {
				out += c;
				state = 'double';
			} else if (c === '`') {
				out += c;
				state = 'template';
			} else {
				out += c;
			}
			continue;
		}
		if (state === 'line') {
			if (c === '\n') {
				out += c;
				state = 'code';
			} else {
				out += ' ';
			}
			continue;
		}
		if (state === 'block') {
			if (c === '*' && d === '/') {
				out += '  ';
				i++;
				state = 'code';
			} else {
				out += c === '\n' ? '\n' : ' ';
			}
			continue;
		}
		if (state === 'regex') {
			if (c === '\\') {
				out += c + (d ?? '');
				i++;
				continue;
			}
			if (c === '\n') {
				// 未闭合（多半是误判）→ 原样保留并安全退回代码态
				out += c;
				state = 'code';
				continue;
			}
			if (c === '[') regexClass = true;
			else if (c === ']') regexClass = false;
			else if (c === '/' && !regexClass) {
				out += c;
				state = 'code';
				continue;
			}
			out += c;
			continue;
		}
		// 字符串 / 模板：原样保留
		if (c === '\\') {
			out += c + (d ?? '');
			i++;
			continue;
		}
		out += c;
		if (state === 'single' && c === "'") state = 'code';
		else if (state === 'double' && c === '"') state = 'code';
		else if (state === 'template' && c === '`') state = 'code';
	}
	return out;
}

/** 判断 `code[i]`（一个 `/`）是否为正则开头。 */
function isRegexStart(out: string, code: string, i: number): boolean {
	if (isDivisionContext(out)) return false;
	return hasClosingSlashAhead(code, i);
}

/**
 * 从 `code[i]` 的 `/` 之后向前扫描：只有在本行内、字符类外、未被转义地遇到
 * 一个闭合 `/`（且它不是 `//`/`/*` 的开头）时，才认定这是正则。
 * 这样 `{}/2; // …`、`x = {}/2` 这类会被正确判为除号，不会吞掉后面的注释。
 */
function hasClosingSlashAhead(code: string, i: number): boolean {
	let inClass = false;
	for (let j = i + 1; j < code.length; j++) {
		const c = code[j]!;
		if (c === '\\') {
			j++;
			continue;
		}
		if (c === '\n') return false;
		if (c === '[') inClass = true;
		else if (c === ']') inClass = false;
		else if (c === '/' && !inClass) {
			const d = code[j + 1];
			if (d === '/' || d === '*') return false; // 更像注释，不是正则闭合
			return true;
		}
	}
	return false;
}

/** 依据已输出内容判断 `out` 末尾的 `/` 是除号（true）还是正则开头（false）。 */
function isDivisionContext(out: string): boolean {
	let j = out.length - 1;
	while (j >= 0 && (out[j] === ' ' || out[j] === '\t' || out[j] === '\n' || out[j] === '\r')) j--;
	if (j < 0) return false; // 行首 → 正则
	const prev = out[j]!;
	const prev2 = j > 0 ? out[j - 1]! : '';
	if (/[A-Za-z0-9_$]/.test(prev)) return true; // 标识符 / 数字结尾
	if (prev === ')' || prev === ']') return true; // 值 / 表达式已结束
	if (prev === "'" || prev === '"' || prev === '`') return true; // 字符串 / 模板结尾
	if ((prev === '+' && prev2 === '+') || (prev === '-' && prev2 === '-')) return true; // a++ / a--
	return false; // 其余（运算符、`(`、`,`、`;`、`{`、`=` 等）→ 正则
}
