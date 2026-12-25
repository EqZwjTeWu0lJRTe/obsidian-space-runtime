// codemode 的宿主侧实现：解析脚本选项、生成沙盒文档、驱动 iframe 与工具 RPC。
// 工具壳在 lib/agent-tools/codemode.js；这里尽量只放纯函数与可注入 document 的执行器，便于测试。

// 注意：run_vault_shell 带 move 子命令，会写文件，不属于只读，不能放进来。
export const CODEMODE_READ_ONLY_TOOLS = [
	'readFile',
	'listFiles',
	'searchFiles',
	'readCurrentNote',
	'findBestMatch',
	'use_skill',
];

const READ_ONLY = new Set(CODEMODE_READ_ONLY_TOOLS);

export const CODEMODE_LIMITS = {
	maxOutputChars: 10000,
	timeoutMs: 30000,
	maxCalls: 60,
	maxSourceChars: 30000,
	maxConsoleLines: 200,
	maxResultChars: 30000,
};

const HARD_LIMITS = {
	maxOutputChars: 30000,
	timeoutMs: 120000,
	maxCalls: 100,
	maxConsoleLines: 500,
};

const OPTIONS_LINE = /^\s*\/\/\s*@options:\s*(\{.*\})\s*$/;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

// 沙盒能挡住网络请求，但挡不住 iframe 自己跳转（CSP navigate-to 在 Chromium 不生效）。
// 因此直接禁用能拿到全局、发请求或导航的标识符；字符串与注释先剥掉，避免误伤普通文本。
const LITERALS = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
const DANGEROUS_TOKEN =
	/(?:^|[^\w$])(window|globalThis|location|document|navigator|postMessage|fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|Worker|SharedWorker|ServiceWorker|importScripts|RTCPeerConnection|webkitRTCPeerConnection|WebTransport|eval|Function|import|process|require|module|exports|Buffer)(?![\w$])/;

function pickNumber(value, fallback, min, max) {
	const num = Number(value);
	if (!Number.isFinite(num)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(num)));
}

/** 解析首行 // @options，返回剥离后的脚本与选项。 */
export function parseScriptOptions(source) {
	const text = String(source ?? '');
	const newline = text.indexOf('\n');
	const first = newline < 0 ? text : text.slice(0, newline);
	const match = OPTIONS_LINE.exec(first);
	if (!match) return { source: text, options: {} };
	let parsed;
	try {
		parsed = JSON.parse(match[1]);
	} catch (err) {
		throw new Error(`@options 不是合法 JSON：${err?.message ?? String(err)}`);
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('@options 必须是 JSON 对象');
	}
	const options = {};
	if (parsed.max_output_chars !== undefined) options.maxOutputChars = parsed.max_output_chars;
	if (parsed.timeout_ms !== undefined) options.timeoutMs = parsed.timeout_ms;
	if (parsed.max_calls !== undefined) options.maxCalls = parsed.max_calls;
	if (parsed.max_console_lines !== undefined) options.maxConsoleLines = parsed.max_console_lines;
	return { source: newline < 0 ? '' : text.slice(newline + 1), options };
}

/** 把用户选项压进安全范围；脚本长度与单次工具结果上限不允许脚本自己放大。 */
export function normalizeLimits(options = {}) {
	return {
		maxOutputChars: pickNumber(options.maxOutputChars, CODEMODE_LIMITS.maxOutputChars, 500, HARD_LIMITS.maxOutputChars),
		timeoutMs: pickNumber(options.timeoutMs, CODEMODE_LIMITS.timeoutMs, 1000, HARD_LIMITS.timeoutMs),
		maxCalls: pickNumber(options.maxCalls, CODEMODE_LIMITS.maxCalls, 1, HARD_LIMITS.maxCalls),
		maxSourceChars: CODEMODE_LIMITS.maxSourceChars,
		maxConsoleLines: pickNumber(options.maxConsoleLines, CODEMODE_LIMITS.maxConsoleLines, 10, HARD_LIMITS.maxConsoleLines),
		maxResultChars: CODEMODE_LIMITS.maxResultChars,
	};
}

export function validateScriptSource(source, limits = CODEMODE_LIMITS) {
	const text = String(source ?? '');
	if (!text.trim()) throw new Error('脚本为空');
	if (text.length > limits.maxSourceChars) throw new Error(`脚本超过 ${limits.maxSourceChars} 字符`);
	if (CONTROL_CHARS.test(text)) throw new Error('脚本包含控制字符');
	const stripped = text.replace(LITERALS, ' ');
	const blocked = DANGEROUS_TOKEN.exec(stripped);
	if (blocked) throw new Error(`脚本包含禁用的全局或网络/导航 API：${blocked[1]}`);
	// 在宿主里只编译不执行：语法错误直接返回，避免进沙盒后表现为「超时、calls:0」。
	// 若环境 CSP 连 new Function 都禁用（EvalError），跳过预检，不误报成语法错误。
	try {
		new Function(`return (async () => {\n${text}\n})`);
	} catch (err) {
		if (err?.name === 'SyntaxError') throw new Error(`脚本语法错误：${err?.message ?? String(err)}`);
	}
	return text;
}

export function isAllowedScriptTool(name) {
	return READ_ONLY.has(String(name ?? '').trim());
}

/** 防止源码里的 </script> 提前结束内联脚本。 */
export function escapeScriptBody(source) {
	return String(source ?? '').replace(/<\/script/gi, '<\\/script');
}

function trimText(text, limit) {
	const value = String(text ?? '');
	const max = Math.max(1, Math.floor(Number(limit) || 1));
	if (value.length <= max) return value;
	const marker = `\n…（已截断 ${value.length - max} 字符）…\n`;
	const keep = Math.max(0, max - marker.length);
	if (keep <= 0) return value.slice(0, max);
	const head = value.slice(0, Math.ceil(keep * 0.6));
	const tail = value.slice(value.length - Math.floor(keep * 0.4));
	return head + marker + tail;
}

export { trimText as clampText };

export const RAW_READ_DEFAULT_CHARS = 20000;
// 留出截断标记的余量，避免序列化时再被裁一次。
const RAW_READ_MAX_CHARS = 29000;

/** codemode 里的 readFile 只给原始正文：可直接解析，不附加行号、文件头与「本次显示到第 N 行」。 */
export function trimRawRead(text, maxChars = RAW_READ_DEFAULT_CHARS) {
	const value = String(text ?? '');
	const cap = pickNumber(maxChars, RAW_READ_DEFAULT_CHARS, 100, RAW_READ_MAX_CHARS);
	if (value.length <= cap) return value;
	return `${value.slice(0, cap)}\n…（已截断 ${value.length - cap} 字符；可调大 maxChars 或分段读取）`;
}

/** 工具结果先变成可 postMessage 的纯数据；超大结果截成文本。 */
export function serializeCallResult(value, maxChars = CODEMODE_LIMITS.maxResultChars) {
	if (value === undefined) return null;
	if (typeof value === 'string') return trimText(value, maxChars);
	if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
	let text;
	try {
		text = JSON.stringify(value);
	} catch {
		return trimText(String(value), maxChars);
	}
	if (typeof text !== 'string') return trimText(String(value), maxChars);
	if (text.length > maxChars) return trimText(text, maxChars);
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

const BOOTSTRAP_HEAD = `(function () {
  var LIMITS = __LIMITS__;
  var pending = new Map();
  var seq = 0;
  var output = [];
  var logs = [];
  var finished = false;
  function post(message) {
    try {
      parent.postMessage(Object.assign({ __codemode: 1 }, message), '*');
      return true;
    } catch (err) {
      return false;
    }
  }
  function stringify(value) {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    try {
      var text = JSON.stringify(value);
      return typeof text === 'string' ? text : String(value);
    } catch (err) {
      return String(value);
    }
  }
  function text(value) {
    // 两种用法都成立：text(x) 单独成行时把结果送进输出通道，作为表达式时返回渲染后的字符串。
    var rendered = stringify(value);
    if (output.length < 200) output.push(rendered);
    return rendered;
  }
  function log(kind, args) {
    if (logs.length >= LIMITS.maxConsoleLines) return;
    logs.push(kind + ': ' + Array.prototype.map.call(args, stringify).join(' '));
  }
  var console = {
    log: function () { log('log', arguments); },
    info: function () { log('info', arguments); },
    warn: function () { log('warn', arguments); },
    error: function () { log('error', arguments); },
    debug: function () { log('debug', arguments); }
  };
  function callTool(name, args) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      var data = args && typeof args === 'object' ? args : {};
      if (!post({ type: 'tool', id: id, name: String(name), args: data })) {
        reject(new Error('工具参数无法序列化'));
        return;
      }
      pending.set(id, { resolve: resolve, reject: reject });
    });
  }
  var ALLOWED = __ALLOWED__;
  var tools = new Proxy({}, {
    get: function (_target, key) {
      if (typeof key !== 'string') return undefined;
      if (key === 'available') return ALLOWED.slice();
      // 不在白名单里的工具返回 undefined，而不是一个「调用时才报错」的桩：
      // 否则 typeof tools.writeFile === 'function' 会让能力探测误判。
      if (ALLOWED.indexOf(key) === -1) return undefined;
      return function (args) { return callTool(key, args); };
    }
  });
  function finish(value) {
    if (finished) return;
    finished = true;
    // text() 作为表达式时既返回又记录；return 同一个值时不重复输出。
    if (value !== undefined && output[output.length - 1] !== stringify(value)) text(value);
    post({ type: 'done', items: output.slice(0, 200), console: logs.slice(0, LIMITS.maxConsoleLines) });
  }
  function fail(err) {
    if (finished) return;
    finished = true;
    post({
      type: 'error',
      message: err && err.message ? String(err.message) : String(err),
      items: output.slice(0, 200),
      console: logs.slice(0, LIMITS.maxConsoleLines)
    });
  }
  addEventListener('message', function (event) {
    var message = event.data;
    if (!message || message.__codemode !== 1 || message.type !== 'tool-result') return;
    var item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    if (message.ok) item.resolve(message.value);
    else item.reject(new Error(message.error || '工具调用失败'));
  });
  addEventListener('error', function (event) { fail(event.error || event.message || '脚本错误'); });
  addEventListener('unhandledrejection', function (event) { fail(event.reason || '未处理的 Promise 拒绝'); });
  ['Worker','SharedWorker','ServiceWorker','fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','indexedDB','caches','localStorage','sessionStorage','RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','WebTransport','Image','Audio','Notification'].forEach(function (key) {
    try { delete window[key]; } catch (err) {}
    try { if (key in window) window[key] = undefined; } catch (err) {}
  });
  try {
    if (navigator && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon = function () { return false; };
    }
  } catch (err) {}
  // 断掉 [].constructor.constructor 之类拿回 Function / 全局的路径。
  try {
    var __fnProto = Object.getPrototypeOf(function () {});
    if (__fnProto) __fnProto.constructor = undefined;
    var __asyncProto = Object.getPrototypeOf(async function () {});
    if (__asyncProto) __asyncProto.constructor = undefined;
    var __genProto = Object.getPrototypeOf(function* () {});
    if (__genProto) __genProto.constructor = undefined;
  } catch (err) {}
  // 用 with + Proxy 屏蔽全局对象和导航入口：不像 var 声明那样与用户自己的 const/let 撞名。
  const __blockedKeys = Object.freeze(['window','self','globalThis','top','parent','frames','frameElement','opener','location','document','navigator','open','fetch','XMLHttpRequest','WebSocket','EventSource','sendBeacon','Worker','SharedWorker','ServiceWorker','importScripts','RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','WebTransport','eval','Function','postMessage','require','process','module','exports','Buffer','global','Image','Audio','Notification','caches','indexedDB','localStorage','sessionStorage']);
  const __blocked = new Proxy({}, {
    has: function (_target, key) {
      return typeof key === 'string' && __blockedKeys.indexOf(key) !== -1;
    },
    get: function () { return undefined; }
  });
  // 外层保持非严格模式才能用 with；用无原型对象当 this，避免 this.constructor 拿回 Function。
  function __invoke() {
    var __run = (async () => {
      with (__blocked) {
`;

const BOOTSTRAP_TAIL = `      }
    })();
    __run.then(function (value) { finish(value); }, function (err) { fail(err); });
  }
  __invoke.call(Object.create(null));
})();`;

/** 生成沙盒 iframe 的 HTML 文档（调用方再编码成 data: URL）：CSP 禁网络/子框架，bootstrap 只暴露 tools/text/console/return。 */
export function buildSandboxDocument(source, limits = CODEMODE_LIMITS) {
	const limitsJson = JSON.stringify({ maxConsoleLines: limits.maxConsoleLines });
	const body = escapeScriptBody(source);
	const head =
		'<!doctype html><html><head><meta charset="utf-8">' +
		'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; connect-src \'none\'; img-src \'none\'; style-src \'none\'; font-src \'none\'; media-src \'none\'; frame-src \'none\'; worker-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">' +
		'</head><body><script>';
	const tail = '</script></body></html>';
	return (
		head +
		BOOTSTRAP_HEAD.replace('__LIMITS__', limitsJson).replace(
			'__ALLOWED__',
			JSON.stringify(CODEMODE_READ_ONLY_TOOLS),
		) +
		body +
		'\n' +
		BOOTSTRAP_TAIL +
		tail
	);
}

function appendItems(output, outputChars, items, limit) {
	let chars = outputChars;
	let truncated = false;
	if (!Array.isArray(items)) return { truncated };
	for (const item of items) {
		const piece = typeof item === 'string' ? item : String(item ?? '');
		if (!piece) continue;
		const separator = output.length > 0 ? 1 : 0;
		const remaining = limit - chars - separator;
		if (remaining <= 0) {
			truncated = true;
			break;
		}
		if (piece.length > remaining) {
			output.push(trimText(piece, remaining));
			chars = limit;
			truncated = true;
			break;
		}
		output.push(piece);
		chars += piece.length + separator;
	}
	return { chars, truncated };
}

function appendLogs(logs, lines, limit) {
	if (!Array.isArray(lines)) return;
	for (const line of lines) {
		if (logs.length >= limit) break;
		logs.push(trimText(String(line ?? ''), 500));
	}
}

/**
 * 在 sandbox="allow-scripts" 的 iframe 里执行脚本，通过 postMessage 调工具。
 * callTool(name, args) 由工具壳提供，负责白名单、沙盒检查与任务检查。
 * @param {object} input
 * @param {string} input.source
 * @param {(name: string, args: object) => Promise<any>} input.callTool
 * @param {AbortSignal} [input.signal]
 * @param {Document} [input.document]
 * @param {object} [input.options] 已归一或原始选项
 */
export async function runScriptInIframe(input = {}) {
	const doc = input.document ?? globalThis.document;
	if (!doc || !doc.body || typeof doc.createElement !== 'function') {
		throw new Error('当前环境不支持 iframe 沙盒');
	}
	if (typeof input.callTool !== 'function') throw new Error('缺少工具调用桥');
	const limits = normalizeLimits(input.options);
	const source = validateScriptSource(input.source, limits);
	const win = doc.defaultView ?? globalThis;
	const started = Date.now();

	return await new Promise((resolve) => {
		let settled = false;
		let calls = 0;
		let outputChars = 0;
		let truncated = false;
		let timer = 0;
		let onAbort = null;
		const output = [];
		const logs = [];

		// Obsidian（Electron）里 `sandbox="allow-scripts"` + `srcdoc`（以及 blob:）不会加载或执行脚本，
		// data: URL 可以。沙盒仍给它 opaque origin；不要加 `allow-same-origin`，否则脚本能碰父页面。
		const documentText = buildSandboxDocument(source, limits);
		const dataUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(documentText);

		const frame = doc.createElement('iframe');
		frame.setAttribute('sandbox', 'allow-scripts');
		frame.setAttribute('aria-hidden', 'true');
		frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:0;height:0;border:0;opacity:0;pointer-events:none;';
		frame.src = dataUrl;

		const cleanup = () => {
			if (timer) win.clearTimeout(timer);
			win.removeEventListener?.('message', onMessage);
			input.signal?.removeEventListener?.('abort', onAbort);
			try {
				frame.remove?.();
			} catch {
				/* 已移除 */
			}
		};

		const finish = (result) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve({
				ok: result.ok === true,
				error: result.error ? String(result.error) : '',
				output: output.join('\n'),
				console: logs.join('\n'),
				calls,
				ms: Date.now() - started,
				truncated: truncated || result.truncated === true,
			});
		};

		const reply = (id, ok, value) => {
			if (settled) return;
			const target = frame.contentWindow;
			if (!target) return;
			try {
				target.postMessage(
					ok
						? { __codemode: 1, type: 'tool-result', id, ok: true, value }
						: { __codemode: 1, type: 'tool-result', id, ok: false, error: String(value) },
					'*',
				);
			} catch {
				/* iframe 已移除 */
			}
		};

		const handleTool = async (message) => {
			const id = message.id;
			const tool = String(message.name ?? '').trim();
			const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
			if (calls >= limits.maxCalls) {
				reply(id, false, `工具调用超过上限 ${limits.maxCalls}`);
				return;
			}
			calls += 1;
			if (!isAllowedScriptTool(tool)) {
				reply(id, false, `codemode 的只读沙盒不开放「${tool || '(空工具名)'}」（写工具、MCP 与 codemode 自身都不可用）。可用：${CODEMODE_READ_ONLY_TOOLS.join(' / ')}`);
				return;
			}
			try {
				const value = await input.callTool(tool, args);
				reply(id, true, serializeCallResult(value, limits.maxResultChars));
			} catch (err) {
				reply(id, false, err?.message ?? String(err));
			}
		};

		function onMessage(event) {
			if (settled || event.source !== frame.contentWindow) return;
			const message = event.data;
			if (!message || message.__codemode !== 1) return;
			if (message.type === 'tool') {
				void handleTool(message);
				return;
			}
			if (message.type === 'done' || message.type === 'error') {
				const added = appendItems(output, outputChars, message.items, limits.maxOutputChars);
				outputChars = added.chars ?? outputChars;
				if (added.truncated) truncated = true;
				appendLogs(logs, message.console, limits.maxConsoleLines);
				finish({ ok: message.type === 'done', error: message.type === 'error' ? message.message : '' });
			}
		}

		win.addEventListener('message', onMessage);
		if (input.signal) {
			if (input.signal.aborted) {
				finish({ ok: false, error: '脚本已取消' });
				return;
			}
			onAbort = () => finish({ ok: false, error: '脚本已取消' });
			input.signal.addEventListener('abort', onAbort, { once: true });
		}
		timer = win.setTimeout(() => finish({ ok: false, error: `脚本超时（${limits.timeoutMs}ms）` }), limits.timeoutMs);
		doc.body.appendChild(frame);
	});
}

/** 给模型看的文本结果；输出已在上游截断。 */
export function formatScriptResult(result, limits = CODEMODE_LIMITS) {
	const ms = Number(result?.ms) || 0;
	const calls = Number(result?.calls) || 0;
	const seconds = (ms / 1000).toFixed(2);
	const head = result?.ok
		? `脚本完成（${seconds}s，${calls} 次工具调用${result?.truncated ? '，输出已截断' : ''}）`
		: `脚本失败（${seconds}s，${calls} 次工具调用）：${result?.error || '未知错误'}`;
	const parts = [head, '--- 输出 ---', String(result?.output ?? '') || '（无输出）'];
	const consoleText = String(result?.console ?? '').trim();
	if (consoleText) parts.push('--- 控制台 ---', consoleText);
	const max = Math.max(Number(limits?.maxOutputChars) || CODEMODE_LIMITS.maxOutputChars, 1000) + 500;
	return trimText(parts.join('\n'), max);
}
