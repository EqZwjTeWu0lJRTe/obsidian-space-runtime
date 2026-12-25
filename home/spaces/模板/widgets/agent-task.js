// agent-task.js — 交代 Agent 任务；执行过程由顶部灵动岛（system/widgets/agent-island.js）承接。
// 两个组件通过 plugin bus 的 'agent' 频道通信：submit / abort / new / ping → state。
// 「会话」打开一个挂到 body 的对话面板：左侧会话列表（按修改时间分组 / 搜索），右侧回放历史消息，
// 底部输入框可继续当前会话，或切换到选中的历史会话后再发送。

import { createCard } from 'lib/card.js';
import { displaySessionEntries, listSessions, readLastSession, readSessionEntries, sessionFilePath } from 'lib/agent/sessions.js';

const CHANNEL = 'agent';
const CHAT_KEY = '__srAgentTaskChat';
const PHASE_TEXT = {
	idle: '空闲',
	thinking: '思考中',
	tool: '执行中',
	writing: '输出中',
	reflection: '收尾反思',
	done: '完成',
	error: '出错',
	aborted: '已中止',
};

const DAY = 24 * 60 * 60 * 1000;
const BUCKETS = ['今天', '昨天', '7 天内', '30 天内', '更早'];
const HIDDEN_TOOLS = new Set(['task_start', 'task_end', 'load_tools']);
const TOOL_GLYPHS = [
	[/search|find|grep|glob/i, '⌕'],
	[/shell|command|terminal|exec|run_vault/i, '›_'],
	[/write|edit|create|move|delete|patch|append/i, '✎'],
	[/skill/i, '◇'],
	[/subagent|spawn/i, '⑂'],
	[/approval|confirm|ask/i, '?'],
	[/codemode|code_exec|eval/i, 'λ'],
	[/read|list|open|cat/i, '▤'],
];

function isHiddenTool(name) {
	return HIDDEN_TOOLS.has(String(name ?? ''));
}

function toolGlyph(name) {
	const text = String(name ?? '');
	for (const [pattern, glyph] of TOOL_GLYPHS) {
		if (pattern.test(text)) return glyph;
	}
	return '·';
}

function isBusy(phase) {
	return phase === 'thinking' || phase === 'tool' || phase === 'writing' || phase === 'reflection';
}

function phaseKind(phase) {
	if (phase === 'error') return 'is-err';
	if (phase === 'done') return 'is-ok';
	if (isBusy(phase)) return 'is-busy';
	return '';
}

function shortText(value, limit) {
	const text = String(value ?? '').replace(/\s+/g, ' ').trim();
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function shortTime(iso) {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '';
	const now = new Date();
	const pad = (n) => String(n).padStart(2, '0');
	if (date.toDateString() === now.toDateString()) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
	if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`;
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 历史分组：今天 / 昨天 / 7 天内 / 30 天内 / 更早（按最后修改时间）。 */
function dayBucket(iso) {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '更早';
	const now = new Date();
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const time = date.getTime();
	if (time >= today) return '今天';
	if (time >= today - DAY) return '昨天';
	if (time >= today - 6 * DAY) return '7 天内';
	if (time >= today - 29 * DAY) return '30 天内';
	return '更早';
}

/** 会话改动（标题 / 消息数 / 修改时间 / 叶节点）的指纹，用来触发列表重读。 */
function sessionSignature(session) {
	if (!session) return '';
	return [session.id, session.title, session.messageCount ?? '', session.updatedAt ?? '', session.leafId ?? ''].join('|');
}

/** 取消息里的正文与工具调用；工具结果只在失败时留一行提示。 */
function extractMessage(message) {
	const content = message?.content;
	const texts = [];
	const tools = [];
	if (typeof content === 'string') {
		texts.push(content);
	} else if (Array.isArray(content)) {
		for (const block of content) {
			if (!block || typeof block !== 'object') continue;
			if (block.type === 'text') {
				const text = String(block.text ?? '');
				if (text.trim()) texts.push(text);
			} else if (block.type === 'tool_use') {
				tools.push({
					id: String(block.id ?? ''),
					name: String(block.name || '工具'),
					arg: toolArg(block.input),
				});
			} else if (block.type === 'tool_result' && block.is_error) {
				tools.push({ id: String(block.tool_use_id ?? ''), name: '工具失败', error: true });
			}
		}
	}
	if (Array.isArray(message?.tool_calls)) {
		for (const call of message.tool_calls) {
			const fn = call?.function ?? call;
			tools.push({
				id: String(call?.id ?? ''),
				name: String(fn?.name || '工具'),
				arg: toolArg(parseArguments(fn?.arguments)),
			});
		}
	}
	return { text: texts.join('\n\n').trim(), tools };
}

function parseArguments(value) {
	if (typeof value !== 'string') return value;
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

function contentText(content) {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		const parts = [];
		for (const block of content) {
			if (typeof block === 'string') parts.push(block);
			else if (block && typeof block === 'object') {
				if (block.type === 'text') parts.push(String(block.text ?? ''));
				else if (block.type === 'tool_result') parts.push(contentText(block.content));
			}
		}
		return parts.join('\n').trim();
	}
	return '';
}

function toolArg(input) {
	if (typeof input === 'string') return shortText(input, 80);
	if (!input || typeof input !== 'object') return '';
	for (const key of ['command', 'path', 'file', 'query', 'pattern', 'title', 'text', 'url', 'name']) {
		const value = input[key];
		if (typeof value === 'string' && value.trim()) return shortText(value, 80);
	}
	try {
		return shortText(JSON.stringify(input), 80);
	} catch {
		return '';
	}
}

/** JSONL 回放：显示当前分支；压缩前的对话保留为历史，摘要只作为后续起点。 */
function transcriptFromEntries(entries) {
	return displaySessionEntries(entries);
}

// 用户消息里可能带着 Agent 注入的 <memory_pack>（落盘时没有剥离）。
// 展示时拆出来单独折叠，复制时只复制用户自己写的那段。
const MEMORY_PACK_RE = /<memory_pack\b[^>]*>[\s\S]*?<\/memory_pack>/gi;
const MEMORY_STATE_RE = /<!--\s*memory-state:[^>]*-->/gi;

function splitInjectedMemory(text) {
	const raw = String(text ?? '');
	const packs = (raw.match(MEMORY_PACK_RE) ?? []).map((pack) => pack.trim());
	const body = raw.replace(MEMORY_PACK_RE, '').replace(MEMORY_STATE_RE, '').trim();
	return { body, packs };
}

function memoryPackInfo(pack) {
	const tokens = /<memory_pack\b[^>]*\btokens="(\d+)"/i.exec(pack)?.[1] ?? '';
	const ids = [];
	for (const match of pack.matchAll(/<memory\b[^>]*\bid="([^"]+)"/gi)) {
		if (match[1]) ids.push(match[1]);
	}
	return { tokens, ids };
}

export default {
	id: 'agent-task',
	name: 'Agent 任务',
	meta: {
		name: 'Agent 任务',
		category: '效率',
		previewType: 'form',
		description: '交代一件事，Agent 在后台执行；进度磁吸在窗口顶部。',
	},
	icon: 'sparkles',
	mount(el, api) {
		el.addClass('agent-task-root');
		const { body, metaEl, actionsEl } = createCard(el, {
			title: '交代任务',
			meta: '后台执行',
		});

		api.css(`
			.agent-task-root{position:relative}
			.agent-task .is-hidden{display:none}
			.agent-task-new{padding:5px 10px}
			.agent-task-abort{color:var(--ek-clay);border-color:var(--ek-line)}
			.agent-task-abort:hover{background:var(--ek-clay-soft);color:var(--ek-clay)}
			.agent-task-state{font-size:var(--font-smallest);color:var(--ek-faint)}
			.agent-task-state.is-busy{color:var(--ek-accent)}
			.agent-task-state.is-ok{color:var(--ek-success)}
			.agent-task-state.is-err{color:var(--ek-danger)}
			.agent-task-steps{display:flex;flex-direction:column;gap:var(--sr-space-xs)}
			.agent-task-row{display:flex;align-items:center;gap:var(--sr-space-sm);font-size:var(--font-smallest);color:var(--ek-ink-3)}
			.agent-task-row.is-running{color:var(--ek-accent)}
			.agent-task-row-mark{flex:0 0 auto;width:1em;text-align:center}
			.agent-task-row-label{flex:0 0 auto}
			.agent-task-row-target{flex:1 1 auto;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--ek-faint)}
			.agent-task-note{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:var(--font-smaller);line-height:1.55;color:var(--ek-ink-3);white-space:pre-wrap;overflow-wrap:anywhere}
			.agent-task-note.is-err{color:var(--ek-danger)}
			.agent-task-session.is-active{background:var(--ek-soft);border-color:var(--ek-line-strong)}
			.agent-task-head-btn{padding:2px 8px}

			/* 对话面板：挂到 body，覆盖整个视口；左会话列表 + 右对话记录。 */
			.agent-chat-overlay{position:fixed;inset:0;z-index:4000;display:none;align-items:center;justify-content:center;padding:var(--sr-space-xl);background:color-mix(in srgb,var(--ek-ink) 38%,transparent)}
			.agent-chat-overlay.is-open{display:flex}
			.agent-chat-panel{--input-shadow:none;position:relative;display:grid;grid-template-columns:minmax(16rem,19rem) minmax(0,1fr);width:min(72rem,100%);height:min(52rem,100%);min-height:0;background:var(--ek-paper);border:1px solid var(--ek-line);border-radius:var(--ek-radius-lg);box-shadow:var(--ek-shadow-hover);overflow:hidden;animation:agent-chat-in .16s ease;user-select:text;-webkit-user-select:text}
			@keyframes agent-chat-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
			.agent-chat-panel button{user-select:none;-webkit-user-select:none}
			.agent-chat-sidebar{display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--ek-raised)}
			.agent-chat-side-head{display:flex;align-items:baseline;gap:var(--sr-space-sm);flex:0 0 auto;padding:var(--sr-space-lg) calc(var(--sr-space-xl) + var(--sr-space-lg)) var(--sr-space-sm) var(--sr-space-lg)}
			.agent-chat-side-title{font-size:var(--font-smaller);font-weight:var(--font-semibold);color:var(--ek-ink)}
			.agent-chat-count{margin-left:auto;font-size:var(--font-smallest);color:var(--ek-ink-3);font-variant-numeric:tabular-nums}
			.agent-chat-tools{display:flex;flex-direction:column;gap:var(--sr-space-sm);flex:0 0 auto;padding:0 var(--sr-space-lg) var(--sr-space-md)}
			.agent-chat-panel .agent-chat-new{display:flex;align-items:center;justify-content:flex-start;width:100%;box-sizing:border-box;padding:var(--sr-space-xs) var(--sr-space-sm);text-align:left;background:transparent;border:0;box-shadow:none;color:var(--ek-accent);font-weight:500}
			.agent-chat-panel .agent-chat-new:hover{background:var(--ek-accent-soft);border:0;color:var(--ek-accent)}
			.agent-chat-new[disabled]{opacity:.55;cursor:default}
			.agent-chat-panel .agent-chat-search{width:100%;box-sizing:border-box;padding:var(--sr-space-xs) var(--sr-space-sm);border:1px solid var(--ek-line);border-radius:var(--ek-radius-sm);background-color:var(--ek-paper);color:var(--ek-ink);font-size:var(--font-smallest);box-shadow:none;appearance:none}
			.agent-chat-panel .agent-chat-search::placeholder{color:var(--ek-faint)}
			.agent-chat-panel .agent-chat-search:focus{border-color:var(--ek-accent);outline:none;box-shadow:none}
			.agent-chat-list{display:flex;flex-direction:column;gap:var(--sr-space-xs);flex:1 1 auto;min-height:0;overflow-x:hidden;overflow-y:auto;padding:0 var(--sr-space-sm) var(--sr-space-md)}
			.agent-chat-section{display:flex;align-items:baseline;justify-content:space-between;flex:0 0 auto;padding:var(--sr-space-md) var(--sr-space-sm) var(--sr-space-xs);font-size:var(--font-smallest);letter-spacing:.04em;color:var(--ek-ink-3)}
			.agent-chat-panel .agent-chat-row{display:flex;flex-direction:column;align-items:flex-start;gap:var(--sr-space-xs);flex:0 0 auto;box-sizing:border-box;width:100%;height:auto;min-height:0;padding:var(--sr-space-sm);border:0;border-radius:var(--ek-radius-base);background-color:transparent;color:var(--ek-ink);text-align:left;box-shadow:none;appearance:none;cursor:pointer;transition:background-color .15s ease}
			.agent-chat-panel .agent-chat-row:hover{background-color:var(--ek-hover)}
			.agent-chat-panel .agent-chat-row.is-selected{background-color:var(--ek-accent-soft);box-shadow:inset 2px 0 0 var(--ek-accent)}
			.agent-chat-panel .agent-chat-row.is-current:not(.is-selected){box-shadow:inset 2px 0 0 var(--ek-line-strong)}
			.agent-chat-panel .agent-chat-row:focus-visible{outline:2px solid var(--ek-focus);outline-offset:-2px}
			.agent-chat-row-title{flex:0 0 auto;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--font-smaller);line-height:1.5;color:var(--ek-ink)}
			.agent-chat-row-sub{display:flex;align-items:baseline;gap:var(--sr-space-xs);flex:0 0 auto;width:100%;min-width:0}
			.agent-chat-row-last{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--font-smallest);line-height:1.5;color:var(--ek-ink-3)}
			.agent-chat-row-time{flex:0 0 auto;font-size:var(--font-smallest);color:var(--ek-faint);font-variant-numeric:tabular-nums}
			.agent-chat-list-empty{padding:var(--sr-space-md);text-align:center;font-size:var(--font-smallest);color:var(--ek-faint)}

			.agent-chat-main{display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--ek-paper)}
			.agent-chat-main-head{position:relative;display:flex;align-items:center;gap:var(--sr-space-sm);flex:0 0 auto;box-sizing:border-box;min-height:4rem;padding:var(--sr-space-md) calc(var(--sr-space-xl) + var(--sr-space-lg)) var(--sr-space-md) var(--sr-space-xl);border-bottom:1px solid var(--ek-line)}
			.agent-chat-panel .agent-chat-back{display:none;flex:0 0 auto;padding:var(--sr-space-xs) var(--sr-space-sm);border:0;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;color:var(--ek-ink-3);font-size:var(--font-ui-medium);line-height:1;cursor:pointer}
			.agent-chat-panel .agent-chat-back:hover{background-color:var(--ek-hover);color:var(--ek-ink)}
			.agent-chat-head-text{display:flex;flex-direction:column;gap:2px;min-width:0}
			.agent-chat-title-row{display:flex;align-items:center;gap:var(--sr-space-xs);min-width:0}
			.agent-chat-title{min-width:0;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--font-ui-medium);font-weight:var(--font-semibold);color:var(--ek-ink)}
			.agent-chat-panel .agent-chat-icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:1.5rem;height:1.5rem;padding:0;border:0;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;color:var(--ek-faint);font-size:var(--font-smallest);line-height:1;cursor:pointer;opacity:.6;transition:opacity .15s ease,background-color .15s ease,color .15s ease}
			.agent-chat-panel .agent-chat-icon-btn:hover{background-color:var(--ek-hover);color:var(--ek-ink);opacity:1}
			.agent-chat-panel .agent-chat-icon-btn:disabled{opacity:.25;cursor:default;background-color:transparent}
			.agent-chat-panel .agent-chat-branch-btn{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto;padding:0 var(--sr-space-xs);height:1.5rem;border:0;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;color:var(--ek-ink-3);font-size:var(--font-smallest);line-height:1;cursor:pointer}
			.agent-chat-panel .agent-chat-branch-btn:hover{background-color:var(--ek-hover);color:var(--ek-ink)}
			.agent-chat-panel .agent-chat-branch-btn:disabled{opacity:.35;cursor:default}
			.agent-chat-branch-count{min-width:.9em;font-size:var(--font-smallest);color:var(--ek-accent);font-variant-numeric:tabular-nums}
			.agent-chat-panel .agent-chat-title-input{min-width:8rem;max-width:22rem;box-sizing:border-box;padding:2px var(--sr-space-xs);border:1px solid var(--ek-accent);border-radius:var(--ek-radius-sm);background-color:var(--ek-paper);color:var(--ek-ink);font-size:var(--font-ui-medium);font-weight:var(--font-semibold);box-shadow:none;outline:none}
			.agent-chat-meta{max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--font-smallest);color:var(--ek-ink-3)}
			.agent-chat-panel .agent-chat-close{position:absolute;top:var(--sr-space-md);right:var(--sr-space-sm);z-index:3;display:flex;align-items:center;justify-content:center;width:2rem;height:2rem;padding:0;border:0;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;color:var(--ek-faint);font-size:var(--font-ui-medium);line-height:1;cursor:pointer}
			.agent-chat-panel .agent-chat-close:hover{background-color:var(--ek-hover);color:var(--ek-ink)}

			/* overflow-anchor: 流式追加时关掉浏览器滚动锚定，避免它和逐帧贴底互相拉扯造成抖动。 */
			.agent-chat-transcript{display:flex;flex-direction:column;gap:var(--sr-space-lg);flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overflow-anchor:none;scroll-behavior:auto;padding:var(--sr-space-lg) var(--sr-space-xl);cursor:text}
			.agent-chat-msg{display:flex;flex-direction:column;gap:var(--sr-space-xs);max-width:100%}
			.agent-chat-msg.is-user{align-items:flex-end;margin-top:var(--sr-space-sm)}
			.agent-chat-msg.is-assistant{align-items:stretch}
			.agent-chat-msg.is-context{align-items:stretch}
			.agent-chat-msg-head{display:flex;align-items:baseline;gap:var(--sr-space-xs);max-width:100%;padding:0 var(--sr-space-xs);font-size:var(--font-smallest);line-height:1.4;color:var(--ek-ink-3)}
			.agent-chat-msg-role{color:var(--ek-ink-3)}
			.agent-chat-msg-time{color:var(--ek-faint);font-variant-numeric:tabular-nums}
			.agent-chat-msg-head.is-toggle{width:100%;box-sizing:border-box;margin:0;border:0;padding:0 var(--sr-space-xs);background:transparent;box-shadow:none;text-align:left;font:inherit;cursor:pointer;color:inherit}
			.agent-chat-msg-head.is-toggle:hover .agent-chat-msg-role{color:var(--ek-ink-2)}
			.agent-chat-msg-hint{color:var(--ek-faint)}
			.agent-chat-msg-chevron{margin-left:auto;color:var(--ek-faint)}
			.agent-chat-bubble{box-sizing:border-box;max-width:100%;padding:0;border:0;border-radius:0;background:transparent;color:var(--ek-ink);font-size:var(--font-smaller);line-height:1.7;overflow-wrap:anywhere}
			.agent-chat-msg.is-assistant .agent-chat-bubble{width:100%}
			.agent-chat-msg.is-user .agent-chat-bubble{max-width:min(34rem,82%);padding:var(--sr-space-sm) var(--sr-space-md);border-radius:var(--ek-radius-lg);border-bottom-right-radius:var(--ek-radius-sm);background:var(--ek-accent-soft);white-space:pre-wrap}
			.agent-chat-msg.is-context .agent-chat-bubble{max-width:100%;padding:var(--sr-space-sm) var(--sr-space-md);border-radius:var(--ek-radius-sm);background:var(--ek-soft);color:var(--ek-ink-2);font-size:var(--font-smallest);line-height:1.65}
			.agent-chat-msg.is-context .agent-chat-msg-role{color:var(--ek-faint)}
			.agent-chat-msg.is-context .agent-chat-bubble h1,.agent-chat-msg.is-context .agent-chat-bubble h2,.agent-chat-msg.is-context .agent-chat-bubble h3,.agent-chat-msg.is-context .agent-chat-bubble h4,.agent-chat-msg.is-context .agent-chat-bubble h5,.agent-chat-msg.is-context .agent-chat-bubble h6{margin:var(--sr-space-sm) 0 var(--sr-space-xs);font-size:1em;font-weight:var(--font-semibold);line-height:1.5;color:var(--ek-ink-3)}
			.agent-chat-bubble>:first-child{margin-top:0}
			.agent-chat-bubble>:last-child{margin-bottom:0}
			.agent-chat-bubble p{margin:.45em 0}
			.agent-chat-bubble pre{margin:var(--sr-space-sm) 0;padding:var(--sr-space-sm) var(--sr-space-md);border:1px solid var(--ek-line);border-radius:var(--ek-radius-sm);background:var(--ek-soft);overflow-x:auto}
			.agent-chat-bubble code{font-family:var(--font-monospace);font-size:var(--font-smallest)}
			.agent-chat-bubble :not(pre)>code{padding:0 .3em;border-radius:var(--ek-radius-sm);background:var(--ek-soft)}
			.agent-chat-bubble img{max-width:100%}
			.agent-chat-bubble ul,.agent-chat-bubble ol{margin:.45em 0;padding-left:1.4em}
			.agent-chat-optimistic{opacity:.72}
			/* 新落盘的对话块与实时行轻推一下进场；动画只在新增 / 替换时打标，复用节点不会重播。 */
			@keyframes agent-chat-enter{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
			.agent-chat-transcript .is-enter{animation:agent-chat-enter .18s cubic-bezier(.22,1,.36,1)}
			/* 实时执行过程：思考 / 计划 / 工具轨迹 / 流式正文。 */
			.agent-chat-live{display:flex;flex-direction:column;gap:var(--sr-space-sm);flex:0 0 auto;min-width:0}
			/* 轮末交接：等落盘消息画好后再收起实时块，而不是到点直接抽走。 */
			.agent-chat-live.is-leaving{pointer-events:none;overflow:hidden;transition:height .18s ease,opacity .18s ease}
			.agent-chat-live-head{display:flex;align-items:baseline;gap:var(--sr-space-sm);font-size:var(--font-smallest);color:var(--ek-ink-3)}
			.agent-chat-live-led{color:var(--ek-accent);animation:agent-chat-pulse 1.2s ease-in-out infinite}
			.agent-chat-live-phase{font-weight:500;color:var(--ek-accent)}
			.agent-chat-live-elapsed{color:var(--ek-faint);font-variant-numeric:tabular-nums}
			.agent-chat-live-note{font-size:var(--font-smallest);line-height:1.6;color:var(--ek-ink-3)}
			.agent-chat-live-plan{display:flex;flex-direction:column;gap:2px;padding:var(--sr-space-xs) var(--sr-space-sm);border-left:2px solid var(--ek-line);font-size:var(--font-smallest);line-height:1.6;color:var(--ek-ink-2)}
			.agent-chat-live-plan-title{align-self:flex-start;margin-bottom:2px;font-weight:500;color:var(--ek-ink-3)}
			.agent-chat-live-plan-list{display:flex;flex-direction:column;gap:1px}
			.agent-chat-live-plan-item{overflow-wrap:anywhere}
			/* 运行中逐条追加的正文段与工具行：间距对齐正式消息，轮末由落盘消息接管。 */
			.agent-chat-live-items{display:flex;flex-direction:column;gap:var(--sr-space-lg);min-width:0}
			.agent-chat-live-steps{display:flex;flex-direction:column;gap:2px;padding:var(--sr-space-xs) var(--sr-space-sm);border:1px solid var(--ek-line);border-radius:var(--ek-radius-sm);background:var(--ek-soft);font-family:var(--font-monospace);font-size:var(--font-smallest);line-height:1.7;color:var(--ek-ink-3)}
			.agent-chat-live-step{display:flex;align-items:baseline;gap:var(--sr-space-sm);min-width:0}
			.agent-chat-live-step-mark{flex:0 0 auto;width:1em;text-align:center;color:var(--ek-faint)}
			.agent-chat-live-step.is-running{color:var(--ek-accent)}
			.agent-chat-live-step.is-running .agent-chat-live-step-mark{color:var(--ek-accent)}
			.agent-chat-live-step.is-error{color:var(--ek-danger)}
			.agent-chat-live-step.is-error .agent-chat-live-step-mark{color:var(--ek-danger)}
			.agent-chat-live-step-name{flex:0 0 auto;max-width:44%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500;color:var(--ek-ink-2)}
			.agent-chat-live-step-target{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--ek-ink-3)}
			.agent-chat-live-thought{display:flex;flex-direction:column;gap:2px;padding:var(--sr-space-xs) var(--sr-space-sm);border-left:2px solid var(--ek-line);font-size:var(--font-smallest);line-height:1.7;color:var(--ek-ink-3);white-space:pre-wrap;overflow-wrap:anywhere;max-height:12em;overflow:auto}
			.agent-chat-live-thought-title{font-weight:500;color:var(--ek-ink-3)}
			.agent-chat-live-msg{margin-top:var(--sr-space-xs)}
			.agent-chat-live-bubble{white-space:pre-wrap;overflow-wrap:anywhere}
			@keyframes agent-chat-pulse{0%,100%{opacity:.35}50%{opacity:1}}
			/* 回复下方操作：低调出现，悬停/聚焦时清晰，触屏常显。 */
			.agent-chat-actions{display:flex;align-items:center;gap:var(--sr-space-xs);padding:0 var(--sr-space-xs);opacity:0;transition:opacity .15s ease}
			.agent-chat-msg:hover .agent-chat-actions,.agent-chat-msg:focus-within .agent-chat-actions{opacity:1}
			@media (hover:none){.agent-chat-actions{opacity:.75}}
			.agent-chat-panel .agent-chat-action{padding:1px var(--sr-space-sm);border:1px solid transparent;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;color:var(--ek-ink-3);font-size:var(--font-smallest);line-height:1.6;cursor:pointer}
			.agent-chat-panel .agent-chat-action:hover{border-color:var(--ek-line);background-color:var(--ek-hover);color:var(--ek-ink)}
			.agent-chat-panel .agent-chat-action:focus-visible{outline:2px solid var(--ek-focus);outline-offset:-2px}
			/* 注入的记忆包：默认只露一行摘要，展开看原文；不混进用户正文。 */
			.agent-chat-memory{display:flex;flex-direction:column;max-width:100%;min-width:0}
			.agent-chat-msg.is-assistant .agent-chat-memory{width:100%}
			.agent-chat-msg.is-user .agent-chat-memory{max-width:min(34rem,82%)}
			.agent-chat-panel .agent-chat-memory-head{display:flex;align-items:baseline;gap:var(--sr-space-xs);max-width:100%;box-sizing:border-box;padding:1px var(--sr-space-sm);border:0;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;appearance:none;color:var(--ek-ink-3);font-size:var(--font-smallest);line-height:1.5;text-align:left;cursor:pointer}
			.agent-chat-panel .agent-chat-memory-head:hover{background-color:var(--ek-hover);color:var(--ek-ink-2)}
			.agent-chat-panel .agent-chat-memory-head:focus-visible{outline:2px solid var(--ek-focus);outline-offset:-2px}
			.agent-chat-memory-chevron{flex:0 0 auto;width:1em;text-align:center;color:var(--ek-faint)}
			.agent-chat-memory-title{flex:0 0 auto;font-weight:500;color:var(--ek-ink-3)}
			.agent-chat-memory-meta{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--ek-faint)}
			.agent-chat-memory-body{margin-top:var(--sr-space-xs);padding:var(--sr-space-sm) var(--sr-space-md);border-left:2px solid var(--ek-line);font-family:var(--font-monospace);font-size:var(--font-smallest);line-height:1.7;color:var(--ek-ink-3);white-space:pre-wrap;overflow-wrap:anywhere;max-height:14em;overflow:auto}
			.agent-chat-memory-body[hidden]{display:none}

			.agent-chat-branch-pop{position:absolute;top:calc(100% - var(--sr-space-xs));right:calc(var(--sr-space-xl) + var(--sr-space-lg));z-index:6;display:flex;flex-direction:column;gap:2px;width:min(20rem,82%);max-height:17rem;overflow-y:auto;padding:var(--sr-space-xs);border:1px solid var(--ek-line);border-radius:var(--ek-radius-base);background:var(--ek-raised);box-shadow:var(--ek-shadow-hover)}
			.agent-chat-branch-pop.is-hidden{display:none}
			/* 面板挂在 body 上，不在 .agent-task 内，需要单独处理隐藏态。 */
			.agent-chat-panel .is-hidden{display:none}
			.agent-chat-branch-head{display:flex;align-items:baseline;justify-content:space-between;gap:var(--sr-space-sm);padding:var(--sr-space-xs) var(--sr-space-sm) var(--sr-space-xs);font-size:var(--font-smallest);color:var(--ek-ink-3)}
			.agent-chat-branch-title{font-weight:500;color:var(--ek-ink)}
			.agent-chat-branch-note{color:var(--ek-faint);font-variant-numeric:tabular-nums}
			.agent-chat-branch-empty{padding:var(--sr-space-sm);font-size:var(--font-smallest);line-height:1.6;color:var(--ek-ink-3)}
			.agent-chat-panel .agent-chat-branch-row{display:flex;flex-direction:column;align-items:stretch;gap:1px;width:100%;box-sizing:border-box;padding:var(--sr-space-xs) var(--sr-space-sm);border:0;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;text-align:left;cursor:pointer}
			.agent-chat-panel .agent-chat-branch-row:hover{background-color:var(--ek-hover)}
			.agent-chat-panel .agent-chat-branch-row.is-current{background-color:var(--ek-accent-soft)}
			.agent-chat-panel .agent-chat-branch-row.is-fork{cursor:default}
			.agent-chat-panel .agent-chat-branch-row.is-fork:hover{background-color:transparent}
			.agent-chat-branch-row-main{display:flex;align-items:baseline;gap:var(--sr-space-xs);min-width:0}
			.agent-chat-branch-prefix{flex:0 0 auto;white-space:pre;font-family:var(--font-monospace);font-size:var(--font-smallest);line-height:1.6;color:var(--ek-faint)}
			.agent-chat-branch-mark{flex:0 0 auto;color:var(--ek-accent);font-size:var(--font-smallest)}
			.agent-chat-branch-row.is-fork .agent-chat-branch-mark{color:var(--ek-faint)}
			.agent-chat-branch-label{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--font-smaller);color:var(--ek-ink)}
			.agent-chat-branch-row.is-fork .agent-chat-branch-label{color:var(--ek-ink-3)}
			.agent-chat-branch-meta{font-size:var(--font-smallest);color:var(--ek-ink-3);font-variant-numeric:tabular-nums}

			/* 工具调用合并成「执行步骤」，默认折叠，展开后是浅底代码区。 */
			.agent-chat-run{display:flex;flex-direction:column;gap:var(--sr-space-xs);max-width:100%}
			.agent-chat-panel .agent-chat-run-head{display:flex;align-items:baseline;gap:var(--sr-space-xs);width:100%;box-sizing:border-box;padding:var(--sr-space-xs) var(--sr-space-sm);border:0;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;appearance:none;color:var(--ek-ink-3);text-align:left;font-size:var(--font-smallest);line-height:1.5;cursor:pointer}
			.agent-chat-panel .agent-chat-run-head:hover{background-color:var(--ek-hover);color:var(--ek-ink)}
			.agent-chat-panel .agent-chat-run-head:focus-visible{outline:2px solid var(--ek-focus);outline-offset:-2px}
			.agent-chat-run-chevron{flex:0 0 auto;width:1em;text-align:center;color:var(--ek-faint)}
			.agent-chat-run-title{flex:0 0 auto;font-weight:500;color:var(--ek-ink-2)}
			.agent-chat-run-meta{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--ek-ink-3)}
			.agent-chat-run-meta.is-err{color:var(--ek-danger)}
			.agent-chat-run-body{display:flex;flex-direction:column;gap:var(--sr-space-xs);padding:var(--sr-space-sm) var(--sr-space-md);border-radius:var(--ek-radius-sm);background:var(--ek-soft)}
			.agent-chat-run-body[hidden]{display:none}
			.agent-chat-tool{display:flex;align-items:baseline;gap:var(--sr-space-sm);max-width:100%;font-family:var(--font-monospace);font-size:var(--font-smallest);line-height:1.7;color:var(--ek-ink-3)}
			.agent-chat-tool-mark{flex:0 0 auto;width:1em;text-align:center;color:var(--ek-faint)}
			.agent-chat-tool-name{flex:0 0 auto;max-width:40%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500;color:var(--ek-ink-2)}
			.agent-chat-tool-arg{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--ek-ink-3)}
			.agent-chat-tool.is-result .agent-chat-tool-name{color:var(--ek-ink-3)}
			.agent-chat-tool.is-err,.agent-chat-tool.is-err .agent-chat-tool-mark,.agent-chat-tool.is-err .agent-chat-tool-name{color:var(--ek-danger)}
			.agent-chat-system{align-self:center;max-width:80%;text-align:center;font-size:var(--font-smallest);color:var(--ek-ink-3);line-height:1.6}
			.agent-chat-selfupd{align-self:flex-start;max-width:100%;box-sizing:border-box;padding:var(--sr-space-xs) var(--sr-space-sm);border-left:2px solid var(--ek-line);text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--font-monospace)}
			.agent-chat-selfupd.is-error{border-left-color:var(--ek-danger);color:var(--ek-danger)}
			.agent-chat-empty{margin:auto;padding:var(--sr-space-xl);text-align:center;font-size:var(--font-smaller);color:var(--ek-ink-3);line-height:1.7}
			.agent-chat-empty strong{display:block;margin-bottom:var(--sr-space-xs);color:var(--ek-ink);font-weight:var(--font-semibold)}

			.agent-chat-composer{display:flex;flex-direction:column;gap:var(--sr-space-sm);flex:0 0 auto;padding:var(--sr-space-md) var(--sr-space-xl) var(--sr-space-lg);border-top:1px solid var(--ek-line);background:var(--ek-paper)}
			.agent-chat-composer-actions{display:flex;align-items:center;gap:var(--sr-space-xs);flex:0 0 auto}
			.agent-chat-panel .agent-chat-quick{padding:2px var(--sr-space-sm);border:1px solid transparent;border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;color:var(--ek-accent);font-size:var(--font-smallest);line-height:1.7;cursor:pointer}
			.agent-chat-panel .agent-chat-quick:hover{border-color:var(--ek-line);background-color:var(--ek-accent-soft);color:var(--ek-accent)}
			.agent-chat-panel .agent-chat-quick:disabled{opacity:.5;cursor:default;border-color:transparent;background-color:transparent}
			.agent-chat-panel .agent-chat-abort{padding:2px var(--sr-space-sm);border:1px solid var(--ek-line);border-radius:var(--ek-radius-sm);background-color:transparent;box-shadow:none;color:var(--ek-clay);font-size:var(--font-smallest);line-height:1.7;cursor:pointer}
			.agent-chat-panel .agent-chat-abort:hover{background-color:var(--ek-clay-soft);border-color:var(--ek-clay);color:var(--ek-clay)}
			.agent-chat-panel .agent-chat-abort.is-hidden{display:none}
			.agent-chat-input{width:100%;box-sizing:border-box;resize:none;padding:var(--sr-space-sm) var(--sr-space-md);border:1px solid var(--ek-line);border-radius:var(--ek-radius-base);background:var(--ek-raised);color:var(--ek-ink);font-size:var(--font-smaller);line-height:1.6;box-shadow:none;cursor:text}
			.agent-chat-input:focus{border-color:var(--ek-accent);outline:none}
			.agent-chat-input[disabled]{opacity:.6}
			.agent-chat-composer-bar{display:flex;align-items:center;gap:var(--sr-space-sm)}
			.agent-chat-hint{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--font-smallest);color:var(--ek-ink-3)}
			.agent-chat-send{flex:0 0 auto}
			.agent-chat-send[disabled]{opacity:.55;cursor:default}

			@media (max-width:720px){
				.agent-chat-overlay{padding:0}
				.agent-chat-panel{grid-template-columns:minmax(0,1fr);width:100%;height:100%;border:0;border-radius:0}
				.agent-chat-panel .agent-chat-main{display:none}
				.agent-chat-panel.is-viewing .agent-chat-sidebar{display:none}
				.agent-chat-panel.is-viewing .agent-chat-main{display:flex}
				.agent-chat-panel .agent-chat-back{display:inline-flex}
				.agent-chat-main-head{padding-left:var(--sr-space-lg);padding-right:calc(var(--sr-space-xl) + var(--sr-space-lg))}
				.agent-chat-transcript{padding:var(--sr-space-md) var(--sr-space-lg)}
				.agent-chat-composer{padding:var(--sr-space-md) var(--sr-space-lg)}
				.agent-chat-msg.is-user .agent-chat-bubble{max-width:92%}
			}
			@media (prefers-reduced-motion: reduce){.agent-chat-panel{animation:none}.agent-chat-row,.agent-chat-run-head{transition:none}.agent-chat-transcript .is-enter{animation:none}.agent-chat-live.is-leaving{transition:none}}
		`);

		const box = body.createDiv({ cls: 'memo-composer agent-task' });
		const input = box.createEl('textarea', {
			cls: 'memo-input agent-task-input',
			attr: {
				rows: '3',
				placeholder: '想让 Agent 做什么？例如：把今天的新笔记归到对应领域，标题保持原样。',
			},
		});
		input.value = String(api.settings?.get?.('draft', '') ?? '');

		const bar = box.createDiv({ cls: 'memo-toolbar' });
		bar.createSpan({ cls: 'memo-hint', text: '⌘ / Ctrl + Enter 交代' });
		bar.createDiv({ cls: 'sr-card-spacer' });
		const abortBtn = bar.createEl('button', { cls: 'memo-btn agent-task-abort is-hidden', text: '中止' });
		const send = bar.createEl('button', { cls: 'memo-btn is-primary', text: '交给 Agent' });

		// 会话入口放在卡片头部；点击后打开覆盖视口的对话面板。
		const sessionBtn = actionsEl.createEl('button', {
			cls: 'memo-btn agent-task-session agent-task-head-btn',
			text: '会话',
		});
		sessionBtn.setAttribute('title', '历史会话与对话记录');
		sessionBtn.setAttribute('aria-haspopup', 'dialog');
		sessionBtn.setAttribute('aria-expanded', 'false');
		const newBtn = actionsEl.createEl('button', {
			cls: 'memo-btn agent-task-new agent-task-head-btn',
			text: '新会话',
		});
		newBtn.setAttribute('title', '清空上下文，开一个新会话');
		const newTaskBtn = actionsEl.createEl('button', {
			cls: 'memo-btn agent-task-newtask agent-task-head-btn',
			text: '新任务',
		});
		newTaskBtn.setAttribute('title', '换新会话，但保留上一任务的目标、结果与遗留问题摘要');

		const stateLine = body.createDiv({ cls: 'agent-task-state', text: '等待灵动岛…' });
		const stepsEl = body.createDiv({ cls: 'agent-task-steps' });
		const noteEl = body.createDiv({ cls: 'agent-task-note is-hidden' });

		const plugin = api.getPlugin('space-runtime');
		const connected = Boolean(plugin?.busOn && plugin?.busEmit);
		if (!connected) {
			stateLine.setText('缺少插件 bus，无法交给后台服务');
			stateLine.addClass('is-err');
			send.disabled = true;
		}

		const emit = (event, payload) => {
			try {
				plugin?.busEmit?.(CHANNEL, event, payload);
			} catch (err) {
				console.warn('[agent-task] 广播失败', err);
			}
		};

		const autoSize = () => {
			input.style.height = 'auto';
			input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
		};
		input.addEventListener('input', autoSize);
		autoSize();
		const measureFrame = window.requestAnimationFrame(autoSize);
		api.effect(() => window.cancelAnimationFrame(measureFrame));
		api.host?.onResize?.(autoSize);

		let draftTimer = 0;
		const saveDraft = () => {
			window.clearTimeout(draftTimer);
			draftTimer = window.setTimeout(() => {
				void api.settings?.set?.('draft', input.value);
			}, 400);
		};
		input.addEventListener('input', saveDraft);
		api.effect(() => window.clearTimeout(draftTimer));

		let connectedOnce = false;
		let pingTimer = 0;

		const stopPing = () => {
			window.clearInterval(pingTimer);
			pingTimer = 0;
		};

		// ---- 对话面板 ----
		const doc = el.ownerDocument;
		const overlay = doc.createElement('div');
		overlay.className = 'agent-chat-overlay';
		overlay.setAttribute('aria-hidden', 'true');
		// 面板挂在 body，已离开当前 workspace leaf；Obsidian 的 window focusin
		// 会把焦点抢回 leaf 里第一个可聚焦元素（8ms 后输入框就失去焦点）。
		overlay.addEventListener('focusin', (event) => event.stopPropagation());
		doc.body.appendChild(overlay);
		globalThis[CHAT_KEY] = overlay;

		const chatPanel = overlay.createDiv({ cls: 'agent-chat-panel' });
		const sidebar = chatPanel.createDiv({ cls: 'agent-chat-sidebar' });
		const sideHead = sidebar.createDiv({ cls: 'agent-chat-side-head' });
		sideHead.createSpan({ cls: 'agent-chat-side-title', text: '会话' });
		const chatCount = sideHead.createSpan({ cls: 'agent-chat-count', text: '' });
		const toolsEl = sidebar.createDiv({ cls: 'agent-chat-tools' });
		const chatNewBtn = toolsEl.createEl('button', { cls: 'memo-btn agent-chat-new', text: '＋ 开启新会话' });
		const chatNewTaskBtn = toolsEl.createEl('button', { cls: 'memo-btn agent-chat-new', text: '＋ 新任务' });
		chatNewTaskBtn.setAttribute('title', '换新会话，但保留上一任务摘要');
		const chatSearch = toolsEl.createEl('input', {
			cls: 'agent-chat-search',
			attr: { type: 'search', placeholder: '搜索会话', 'aria-label': '搜索会话' },
		});
		const chatList = sidebar.createDiv({ cls: 'agent-chat-list' });

		const chatMain = chatPanel.createDiv({ cls: 'agent-chat-main' });
		const mainHead = chatMain.createDiv({ cls: 'agent-chat-main-head' });
		const chatBack = mainHead.createEl('button', {
			cls: 'agent-chat-back',
			text: '←',
			attr: { 'aria-label': '返回会话列表', title: '返回' },
		});
		const headText = mainHead.createDiv({ cls: 'agent-chat-head-text' });
		const titleRow = headText.createDiv({ cls: 'agent-chat-title-row' });
		const chatTitle = titleRow.createDiv({ cls: 'agent-chat-title', text: '会话' });
		const chatRenameBtn = titleRow.createEl('button', {
			cls: 'agent-chat-icon-btn',
			text: '✎',
			attr: { type: 'button', 'aria-label': '重命名会话', title: '重命名会话' },
		});
		const chatRetitleBtn = titleRow.createEl('button', {
			cls: 'agent-chat-icon-btn',
			text: '↻',
			attr: { type: 'button', 'aria-label': '根据上下文重新命名', title: '用模型根据上下文重新命名' },
		});
		const chatBranchBtn = titleRow.createEl('button', {
			cls: 'agent-chat-branch-btn is-hidden',
			text: '⑂',
			attr: { type: 'button', 'aria-label': '切换会话分支', title: '切换会话分支' },
		});
		const branchCount = chatBranchBtn.createSpan({ cls: 'agent-chat-branch-count', text: '' });
		const titleInput = titleRow.createEl('input', {
			cls: 'agent-chat-title-input is-hidden',
			attr: { type: 'text', 'aria-label': '会话标题', maxlength: '60' },
		});
		const chatMeta = headText.createDiv({ cls: 'agent-chat-meta', text: '' });
		const branchPop = mainHead.createDiv({ cls: 'agent-chat-branch-pop is-hidden' });
		const chatTranscript = chatMain.createDiv({ cls: 'agent-chat-transcript' });
		const composerEl = chatMain.createDiv({ cls: 'agent-chat-composer' });
		const chatActions = composerEl.createDiv({ cls: 'agent-chat-composer-actions' });
		const chatQuickNew = chatActions.createEl('button', {
			cls: 'agent-chat-quick',
			text: '＋ 新会话',
			attr: { type: 'button', title: '清空上下文，开一个新会话' },
		});
		const chatQuickNewTask = chatActions.createEl('button', {
			cls: 'agent-chat-quick',
			text: '＋ 新任务',
			attr: { type: 'button', title: '换新会话，保留上一任务的目标与遗留问题摘要' },
		});
		const chatInput = composerEl.createEl('textarea', {
			cls: 'agent-chat-input',
			attr: { rows: '3', placeholder: '继续这个会话…', 'aria-label': '给 Agent 发消息' },
		});
		const composerBar = composerEl.createDiv({ cls: 'agent-chat-composer-bar' });
		const chatHint = composerBar.createSpan({ cls: 'agent-chat-hint', text: '' });
		const chatAbort = composerBar.createEl('button', {
			cls: 'agent-chat-abort is-hidden',
			text: '中止',
			attr: { type: 'button', title: '中止当前执行' },
		});
		const chatSend = composerBar.createEl('button', { cls: 'memo-btn is-primary agent-chat-send', text: '发送' });
		const chatClose = chatPanel.createEl('button', {
			cls: 'agent-chat-close',
			text: '×',
			attr: { 'aria-label': '关闭会话面板', title: '关闭' },
		});

		// ---- 面板状态与数据 ----
		let currentState = null;
		let selfUpdEl = null;
		let selfUpdSig = '';
		let lastSessionInfo = null;
		let sessionItems = [];
		let lastSessionSig = '';
		let chatOpen = false;
		let loadingSessions = false;
		let sessionsRefreshPending = false;
		let viewingId = null;
		let newChat = false;
		let awaitingNewFrom = null;
		let pendingPrompt = null;
		let previousFocus = null;
		let transcriptToken = 0;
		let transcriptCount = 0;
		let transcriptLoadedId = null;
		// 已画出的会话文件指纹：计划中的静默刷新先比 mtime+size，没变就不重建整段对话。
		let transcriptStamp = '';
		let transcriptStampId = '';
		// 已画出的对话块：key 按内容认领，压缩 / 快照换 id 后仍复用同一块 DOM，只增删挪动真正变化的块。
		let renderedKeys = [];
		let renderedNodes = new Map();
		let renderedId = null;
		// 运行中每帧贴底：只在状态广播那一拍滚动的话，长文本会出现一跳一跳的观感。
		let pinRafId = 0;
		let lastScrollTop = 0;
		let lastScrollHeight = 0;
		// 逐帧贴底只在内容高度变化时写 scrollTop，避免每帧无效写入带来的微抖。
		let pinnedHeight = 0;
		// 是否贴着底部看。内容增长本身不触发 scroll，只有用户自己滚走才停止跟随——
		// 用 isNearBottom() 现算会把「实时块刚长高」误判成用户离开了底部。
		let followTail = true;
		let lastStateCount = -1;
		let lastStateLeaf = null;
		let editingTitle = false;
		let escapeHandler = null;
		let branchOutsideHandler = null;
		let pendingBranchPop = false;
		let sessionsRefreshTimer = 0;
		let transcriptRefreshTimer = 0;
		let pendingTimer = 0;
		let liveRenderTimer = 0;
		let liveTickTimer = 0;
		let liveHandoffTimer = 0;
		let liveHandoffRunning = false;
		// 实时过程块按节点复用，只改文本：每 160ms 整块重建会让文字闪、滚动位置跳。
		let liveEls = null;
		const expandedRuns = new Set();
		// 上下文摘要默认折叠；按节点 id 记住展开状态。
		const expandedContexts = new Set();
		// 用户消息里被注入的记忆包同样默认折叠。
		const expandedMemory = new Set();

		const busyNow = () => Boolean(currentState?.busy) || isBusy(currentState?.phase);

		const clearPendingTimer = () => {
			window.clearTimeout(pendingTimer);
			pendingTimer = 0;
		};

		const autoSizeChat = () => {
			chatInput.style.height = 'auto';
			chatInput.style.height = `${Math.min(chatInput.scrollHeight, 180)}px`;
		};

		const isNearBottom = () =>
			chatTranscript.scrollHeight - chatTranscript.scrollTop - chatTranscript.clientHeight < 80;

		const scrollTranscriptBottom = ({ smooth = false } = {}) => {
			if (!followTail) return;
			const top = Math.max(0, chatTranscript.scrollHeight - chatTranscript.clientHeight);
			if (Math.abs(chatTranscript.scrollTop - top) < 2) return;
			// 跨度很大时平滑滚动会拖很久，直接跳到底。
			const far = top - chatTranscript.scrollTop > chatTranscript.clientHeight * 2;
			if (smooth && !far && typeof chatTranscript.scrollTo === 'function') {
				try {
					// 平滑滚动会持续发 scroll 事件，lastScrollTop 交给监听器逐帧更新，
					// 否则一启动就会被误判成「用户往上翻」。
					chatTranscript.scrollTo({ top, behavior: 'smooth' });
					return;
				} catch {
					/* 老环境退回直接赋值 */
				}
			}
			chatTranscript.scrollTop = top;
			lastScrollTop = chatTranscript.scrollTop;
			lastScrollHeight = chatTranscript.scrollHeight;
			pinnedHeight = lastScrollHeight;
		};

		// 运行中正文持续长高：内容按批次到达，一次写到底会整块上跳，看起来就是「上方抖动」。
		// 这里把与底部的剩余距离分几帧吃掉，追加就变成连续上移。每帧无条件赋值会让浏览器
		// 与重排互相拉扯，所以只在还有距离时写。
		const pinEaseStep = () => {
			const target = Math.max(0, chatTranscript.scrollHeight - chatTranscript.clientHeight);
			const delta = target - chatTranscript.scrollTop;
			if (delta <= 0.5) return false;
			// 每帧最多前进 14px：按比例一次吃掉太多时，第一批增量仍会「跳」上去。
			const step = delta > chatTranscript.clientHeight ? delta : Math.min(14, Math.max(2, delta * 0.2));
			chatTranscript.scrollTop = Math.min(target, chatTranscript.scrollTop + step);
			lastScrollTop = chatTranscript.scrollTop;
			lastScrollHeight = chatTranscript.scrollHeight;
			pinnedHeight = lastScrollHeight;
			return true;
		};
		const pinLoopStep = () => {
			pinRafId = 0;
			if (!chatOpen || !followTail || !chatTranscript.isConnected) return;
			pinEaseStep();
			if (liveActive()) pinRafId = window.requestAnimationFrame(pinLoopStep);
		};
		const startPinLoop = () => {
			if (pinRafId) return;
			pinnedHeight = chatTranscript.scrollHeight;
			pinRafId = window.requestAnimationFrame(pinLoopStep);
		};
		const stopPinLoop = () => {
			if (pinRafId) window.cancelAnimationFrame(pinRafId);
			pinRafId = 0;
			pinnedHeight = 0;
		};

		// 只有用户把对话往上翻才停止跟随。内容自己长高、平滑滚动动画、浏览器夹紧滚动位置
		// 都不应误判成「用户离开了底部」——旧实现只要往上动就关掉跟随，压缩 / 撤实时块后
		// 滚动位置被夹紧，几轮后就再也不自动滚了。
		chatTranscript.addEventListener(
			'scroll',
			() => {
				const top = chatTranscript.scrollTop;
				const height = chatTranscript.scrollHeight;
				const shrank = height < lastScrollHeight - 1;
				if (isNearBottom()) followTail = true;
				else if (!shrank && top < lastScrollTop - 1) followTail = false;
				lastScrollTop = top;
				lastScrollHeight = height;
			},
			{ passive: true },
		);

		const showEmpty = (title, note) => {
			chatTranscript.textContent = '';
			lastScrollTop = 0;
			lastScrollHeight = 0;
			pinnedHeight = 0;
			renderedKeys = [];
			renderedNodes = new Map();
			renderedId = null;
			const empty = chatTranscript.createDiv({ cls: 'agent-chat-empty' });
			empty.createEl('strong', { text: title });
			empty.createSpan({ text: note });
		};

		const viewingCurrent = () => Boolean(viewingId && currentState?.session?.id === viewingId);
		const currentBranches = () => (viewingCurrent() && Array.isArray(currentState?.session?.branches)
			? currentState.session.branches
			: []);
		const currentTree = () => {
			if (!viewingCurrent()) return { rows: [], leaves: 0 };
			const tree = currentState?.session?.tree;
			if (tree && Array.isArray(tree.rows) && tree.rows.length) return tree;
			// 旧版灵动岛可能还没带 tree：用扁平分支兜底，至少能切换。
			const branches = currentBranches();
			if (!branches.length) return { rows: [], leaves: 0 };
			return {
				leaves: branches.length,
				currentLeafId: currentState?.session?.leafId ?? '',
				rows: branches.map((branch) => ({
					id: branch.leafId,
					parentId: '',
					kind: 'leaf',
					depth: 0,
					prefix: '',
					leafId: branch.leafId,
					leaf: true,
					current: branch.current === true,
					pending: branch.pending === true,
					role: '',
					label: branch.label || '分支',
					messageCount: branch.messageCount ?? 0,
					children: 0,
					at: branch.at ?? '',
				})),
			};
		};

		const LIVE_PHASE = {
			thinking: '思考中…',
			tool: '执行工具',
			writing: '生成回复…',
			reflection: '收尾反思…',
		};

		const liveActive = () => {
			if (!chatOpen || !viewingCurrent() || !currentState?.live) return false;
			const live = currentState.live;
			if (live.sessionId && currentState.session?.id && live.sessionId !== currentState.session.id) return false;
			return isBusy(live.phase);
		};

		const liveElapsed = (live) => {
			const start = Number(live?.startedAt) || 0;
			if (!start) return '';
			const total = Math.max(0, Math.floor(((Number(live.endedAt) || Date.now()) - start) / 1000));
			return total >= 60 ? `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}` : `${total}s`;
		};

		const stopLiveTick = () => {
			window.clearInterval(liveTickTimer);
			liveTickTimer = 0;
		};

		const dropLive = () => {
			window.clearTimeout(liveHandoffTimer);
			liveHandoffTimer = 0;
			liveHandoffRunning = false;
			stopLiveTick();
			stopPinLoop();
			const wasBottom = followTail;
			liveEls?.root.remove();
			liveEls = null;
			for (const node of chatTranscript.querySelectorAll('.agent-chat-live')) node.remove();
			// 实时块没了，内容变短；贴底时立刻补回底部，避免视口被浏览器夹得跳一下。
			if (wasBottom) scrollTranscriptBottom();
		};

		// 落盘的最终回复是否已经画进对话流。用来避免「实时块撤了、正文还没画出来」的空白期。
		const finalReplyShown = () => {
			const expected = String(
				currentState?.live?.text ?? currentState?.live?.result ?? currentState?.result ?? '',
			).trim();
			if (!expected) return true;
			// Markdown 渲染会吃掉 `*` `#` 之类的符号：两边都去掉空白与标记再比前 16 个字。
			const plain = (value) => String(value ?? '').replace(/[\s*_`#>\[\]()~|]+/g, '');
			const needle = plain(expected).slice(0, 16);
			if (!needle) return true;
			const bubbles = chatTranscript.querySelectorAll(
				'.agent-chat-msg.is-assistant:not(.agent-chat-live-msg) .agent-chat-bubble',
			);
			for (let index = bubbles.length - 1; index >= 0; index -= 1) {
				if (plain(bubbles[index].textContent).includes(needle)) return true;
			}
			return false;
		};

		// 轮末交接：先等对话刷新把落盘消息（含 Markdown）画完，再淡出实时块。
		const handoffLive = () => {
			window.clearTimeout(liveHandoffTimer);
			liveHandoffTimer = 0;
			const node = liveEls?.root?.isConnected
				? liveEls.root
				: chatTranscript.querySelector('.agent-chat-live');
			if (!node) {
				dropLive();
				return;
			}
			const wasBottom = followTail || isNearBottom();
			stopLiveTick();
			stopPinLoop();
			liveEls = null;
			// 高度 + 透明度一起收：块在底部收缩时浏览器会逐帧夹紧滚动位置，
			// 比直接 remove 少一次整屏跳动；收完再补一次贴底，保证停在正文末尾。
			// 起始高度写完先强制一次布局，让浏览器把它当成过渡起点——用 rAF 启动的话
			// 窗口在后台时不触发，过渡就退化成直接抽走的一跳。
			const height = node.getBoundingClientRect().height;
			node.classList.add('is-leaving');
			if (height > 0) {
				node.style.height = `${height}px`;
				void node.offsetHeight;
				node.style.height = '0px';
				node.style.opacity = '0';
			}
			window.setTimeout(() => {
				node.remove();
				if (wasBottom) {
					followTail = true;
					scrollTranscriptBottom();
				}
			}, 200);
			if (wasBottom) followTail = true;
		};

		const scheduleLiveHandoff = (attempt = 0) => {
			if (liveHandoffRunning || chatTranscript.querySelector('.agent-chat-live.is-leaving')) return;
			liveHandoffRunning = true;
			window.clearTimeout(liveHandoffTimer);
			liveHandoffTimer = window.setTimeout(async () => {
				liveHandoffTimer = 0;
				try {
					if (!chatOpen || liveActive()) return;
					const id = viewingId;
					if (id && viewingId === id) {
						// 取消排队的刷新，直接以「最终消息已画完」为准。
						window.clearTimeout(transcriptRefreshTimer);
						transcriptRefreshTimer = 0;
						try {
							await loadTranscript(id, { silent: true, instant: true });
						} catch {
							/* 读失败也要把实时块收掉，别一直挂着 */
						}
					}
					if (!chatOpen || liveActive()) return;
					if (!finalReplyShown() && attempt < 2) {
						liveHandoffRunning = false;
						liveHandoffTimer = window.setTimeout(() => {
							liveHandoffTimer = 0;
							scheduleLiveHandoff(attempt + 1);
						}, 500);
						return;
					}
					handoffLive();
				} finally {
					liveHandoffRunning = false;
				}
			}, 120);
		};

		// 灵动岛轮末会自检本轮改过的 home/lib 模块。把结果留在对话流末尾：
		// 这是「自改是否生效」唯一看得见的交接，不能只停在控制台。
		const renderSelfUpdate = (state = currentState) => {
			const info = state?.selfUpdate;
			const sessionId = String(info?.sessionId ?? '');
			const mine = info && (!sessionId || !viewingId || sessionId === viewingId);
			if (!chatOpen || !mine) {
				selfUpdEl?.remove();
				selfUpdEl = null;
				selfUpdSig = '';
				return;
			}
			const text = info.checking
				? `自更新校验中：${info.files.length} 个模块…`
				: info.ok
					? `自更新已校验：${info.files.length} 个模块可重新加载，下一轮任务生效。`
					: `自更新校验失败：${info.error || '导入错误'}`;
			const sig = `${info.at}|${info.checking}|${info.ok}|${text}`;
			if (selfUpdEl?.isConnected && sig === selfUpdSig) return;
			selfUpdEl?.remove();
			selfUpdEl = chatTranscript.createDiv({
				cls: `agent-chat-system agent-chat-selfupd${info.ok === false ? ' is-error' : ''}`,
				text,
			});
			const live = chatTranscript.querySelector('.agent-chat-live');
			if (live) chatTranscript.insertBefore(selfUpdEl, live);
			selfUpdSig = sig;
		};

		// 实时块的骨架只建一次，之后只改文本，避免每 160ms 整块重建造成闪烁和滚动跳动。
		const ensureLive = () => {
			if (liveEls?.root.isConnected) return liveEls;
			const root = chatTranscript.createDiv({ cls: 'agent-chat-live is-enter' });
			const head = root.createDiv({ cls: 'agent-chat-live-head' });
			head.createSpan({ cls: 'agent-chat-live-led', text: '●' });
			const phase = head.createSpan({ cls: 'agent-chat-live-phase', text: '' });
			const elapsed = head.createSpan({ cls: 'agent-chat-live-elapsed', text: '' });
			const note = root.createDiv({ cls: 'agent-chat-live-note' });
			const planBox = root.createDiv({ cls: 'agent-chat-live-plan' });
			planBox.createSpan({ cls: 'agent-chat-live-plan-title', text: '计划' });
			const planList = planBox.createDiv({ cls: 'agent-chat-live-plan-list' });
			// 本轮逐条轨迹：正文段 + 工具行按发生顺序追加，轮末整体被落盘消息替换。
			const itemsBox = root.createDiv({ cls: 'agent-chat-live-items' });
			const stepsBox = root.createDiv({ cls: 'agent-chat-live-steps' });
			const thought = root.createDiv({ cls: 'agent-chat-live-thought' });
			thought.createDiv({ cls: 'agent-chat-live-thought-title', text: '思考' });
			const thoughtText = thought.createDiv();
			const msg = root.createDiv({ cls: 'agent-chat-msg is-assistant agent-chat-live-msg' });
			const msgHead = msg.createDiv({ cls: 'agent-chat-msg-head' });
			msgHead.createSpan({ cls: 'agent-chat-msg-role', text: 'Agent' });
			const msgTime = msgHead.createSpan({ cls: 'agent-chat-msg-time', text: '' });
			const bubble = msg.createDiv({ cls: 'agent-chat-bubble agent-chat-live-bubble' });
			const hint = root.createDiv({ cls: 'agent-chat-live-note' });
			for (const el of [note, planBox, itemsBox, stepsBox, thought, msg, hint]) el.style.display = 'none';
			liveEls = {
				root,
				phase,
				elapsed,
				note,
				planBox,
				planList,
				planSig: '',
				itemsBox,
				itemsKeys: [],
				itemRows: new Map(),
				itemGroup: null,
				stepsBox,
				stepsSig: '',
				thought,
				thoughtText,
				thoughtSig: '',
				thoughtShown: '',
				msg,
				msgTime,
				bubble,
				textSig: '',
				textShown: '',
				hint,
			};
			return liveEls;
		};

		// 流式文本只追加增量：每 160ms 整段重设 textContent 会重排整块气泡，
		// 长回复时表现为持续抖动，也会让浏览器的滚动锚定反复修正位置。
		const appendStreamText = (node, text, key) => {
			const previous = String(node[key] ?? '');
			if (text === previous) return false;
			if (previous && text.startsWith(previous)) node.appendText(text.slice(previous.length));
			else node.setText(text);
			node[key] = text;
			return true;
		};

		const renderLiveActivity = () => {
			if (!liveActive()) {
				dropLive();
				return;
			}
			const live = currentState.live;
			const stick = followTail;
			const show = (el, visible) => {
				if (!el) return;
				el.style.display = visible ? '' : 'none';
			};
			const els = ensureLive();
			// 实时块保持在对话流末尾；已经在末尾时不要重插，重复的 DOM 移动会扰动滚动位置。
			if (chatTranscript.lastElementChild !== els.root) chatTranscript.appendChild(els.root);

			els.phase.setText(LIVE_PHASE[live.phase] ?? '处理中…');
			const elapsed = liveElapsed(live);
			els.elapsed.setText(elapsed ? `已用 ${elapsed}` : '');
			// 长时间工具调用期间没有新状态广播，靠本地计时器维持「还在动」的感觉。
			if (!liveTickTimer) {
				liveTickTimer = window.setInterval(() => {
					if (!liveActive()) {
						stopLiveTick();
						return;
					}
					if (!liveEls) return;
					const now = liveElapsed(currentState.live);
					liveEls.elapsed.setText(now ? `已用 ${now}` : '');
				}, 1000);
			}

			const note = String(live.retry ?? '').trim();
			els.note.setText(note);
			show(els.note, Boolean(note));

			const plan = Array.isArray(live.plan) ? live.plan.filter(Boolean).slice(0, 8) : [];
			const planSig = plan.join('\n');
			if (planSig !== els.planSig) {
				els.planSig = planSig;
				els.planList.textContent = '';
				for (const item of plan) els.planList.createDiv({ cls: 'agent-chat-live-plan-item', text: `· ${item}` });
			}
			show(els.planBox, plan.length > 0);

			// 逐条轨迹只追加：正文段画成消息，连续工具行并进同一个步骤框；状态变化只改标记。
			const liveItems = Array.isArray(live.items) ? live.items : [];
			if (liveItems.length) {
				const itemKeys = liveItems.map((item) =>
					item.kind === 'text'
						? `t:${item.at || ''}:${String(item.text ?? '').length}`
						: `s:${item.id}`,
				);
				const samePrefix =
					itemKeys.length >= els.itemsKeys.length &&
					els.itemsKeys.every((key, index) => key === itemKeys[index]);
				if (!samePrefix) {
					els.itemsBox.textContent = '';
					els.itemsKeys = [];
					els.itemRows = new Map();
					els.itemGroup = null;
				}
				let group = els.itemGroup;
				for (let index = els.itemsKeys.length; index < liveItems.length; index += 1) {
					const item = liveItems[index];
					if (item.kind === 'text') {
						group = null;
						const msg = els.itemsBox.createDiv({ cls: 'agent-chat-msg is-assistant agent-chat-live-msg is-enter' });
						const msgHead = msg.createDiv({ cls: 'agent-chat-msg-head' });
						msgHead.createSpan({ cls: 'agent-chat-msg-role', text: 'Agent' });
						if (item.at) msgHead.createSpan({ cls: 'agent-chat-msg-time', text: shortTime(item.at) });
						msg.createDiv({
							cls: 'agent-chat-bubble agent-chat-live-bubble',
							text: String(item.text ?? ''),
						});
					} else {
						if (!group) group = els.itemsBox.createDiv({ cls: 'agent-chat-live-steps' });
						const row = group.createDiv({ cls: `agent-chat-live-step is-${item.status || 'done'} is-enter` });
						const mark = row.createSpan({ cls: 'agent-chat-live-step-mark', text: '·' });
						row.createSpan({ cls: 'agent-chat-live-step-name', text: item.label || item.name || '工具' });
						if (item.target) {
							const target = row.createSpan({ cls: 'agent-chat-live-step-target', text: item.target });
							target.setAttribute('title', item.target);
						}
						els.itemRows.set(item.id, { row, mark });
					}
					els.itemsKeys.push(itemKeys[index]);
				}
				els.itemGroup = group;
				const marks = { running: '·', error: '×', blocked: '⊘', done: '✓' };
				for (const item of liveItems) {
					if (item.kind !== 'step') continue;
					const rec = els.itemRows.get(item.id);
					if (!rec) continue;
					rec.row.className = `agent-chat-live-step is-${item.status || 'done'}`;
					rec.mark.setText(marks[item.status] ?? '✓');
					if (item.error) rec.row.setAttribute('title', item.error);
				}
			}
			show(els.itemsBox, liveItems.length > 0);

			const steps = Array.isArray(live.steps) ? live.steps : [];
			const stepsSig = steps
				.map((step) => [step.id, step.status, step.label || step.name, step.target, step.error || ''].join('|'))
				.join('\n');
			if (stepsSig !== els.stepsSig) {
				els.stepsSig = stepsSig;
				els.stepsBox.textContent = '';
				for (const step of steps) {
					const row = els.stepsBox.createDiv({ cls: `agent-chat-live-step is-${step.status || 'done'}` });
					row.createSpan({
						cls: 'agent-chat-live-step-mark',
						text: step.status === 'running'
							? '·'
							: step.status === 'error'
								? '×'
								: step.status === 'blocked'
									? '⊘'
									: '✓',
					});
					row.createSpan({ cls: 'agent-chat-live-step-name', text: step.label || step.name || '工具' });
					if (step.target) {
						const target = row.createSpan({ cls: 'agent-chat-live-step-target', text: step.target });
						target.setAttribute('title', step.target);
					}
					if (step.error) row.setAttribute('title', step.error);
				}
			}
			// 有逐条轨迹时不再重复画底部的汇总步骤列表；旧版灵动岛没有 items 时仍用汇总。
			show(els.stepsBox, !liveItems.length && steps.length > 0);

			const reasoning = String(live.reasoning ?? '').trim();
			const thought = reasoning.slice(-1200);
			if (thought !== els.thoughtSig) {
				els.thoughtSig = thought;
				const thoughtAtBottom =
					els.thought.scrollHeight - els.thought.scrollTop - els.thought.clientHeight < 24;
				if (appendStreamText(els.thoughtText, thought, 'thoughtShown') && thoughtAtBottom) {
					// 思考框有最大高度：继续显示最新一行，而不是每次重设后跳回开头。
					els.thought.scrollTop = els.thought.scrollHeight;
				}
			}
			show(els.thought, Boolean(thought));

			const text = String(live.text ?? '');
			if (text !== els.textSig) {
				els.textSig = text;
				appendStreamText(els.bubble, text, 'textShown');
			}
			els.msgTime.setText(live.phase === 'writing' ? '生成中' : '进行中');
			show(els.msg, Boolean(text));
			const waiting = !text && live.phase === 'thinking' && !steps.length && !reasoning;
			els.hint.setText(waiting ? '正在准备上下文…' : '');
			show(els.hint, waiting);
			if (stick) {
				// 第一批内容或一次长高一截时先贴底；日常小增量先走一小步再交给逐帧缓动，
				// 避免每批都整块上跳。先走一步也让 rAF 被系统节流时仍能逐步追到底部。
				const gap = chatTranscript.scrollHeight - chatTranscript.clientHeight - chatTranscript.scrollTop;
				if (gap > chatTranscript.clientHeight * 0.6) scrollTranscriptBottom();
				else pinEaseStep();
				startPinLoop();
			}
		};

		// 灵动岛约 110ms 广播一次；去抖压到 90ms，基本一批一画，增量更细。
		const scheduleLiveRender = () => {
			if (liveRenderTimer) return;
			liveRenderTimer = window.setTimeout(() => {
				liveRenderTimer = 0;
				try {
					renderLiveActivity();
				} catch (err) {
					console.warn('[agent-task] 渲染实时过程失败', err);
				}
			}, 90);
		};

		const renderBranches = () => {
			const branches = currentBranches();
			const tree = currentTree();
			const leafCount = Number(tree.leaves) || branches.length;
			chatBranchBtn.classList.toggle('is-hidden', !viewingId);
			chatBranchBtn.disabled = Boolean(!viewingId || busyNow());
			chatBranchBtn.title = viewingCurrent() ? '切换会话分支' : '查看历史会话的分支（会先切换过去）';
			branchCount.setText(leafCount > 1 ? String(leafCount) : '');
			// 关闭时不重建列表，避免运行期间每次状态广播都打乱悬浮菜单。
			if (branchPop.classList.contains('is-hidden')) return;
			branchPop.textContent = '';
			if (!viewingCurrent()) {
				branchPop.classList.add('is-hidden');
				return;
			}
			const head = branchPop.createDiv({ cls: 'agent-chat-branch-head' });
			head.createSpan({ cls: 'agent-chat-branch-title', text: '会话分支' });
			head.createSpan({
				cls: 'agent-chat-branch-note',
				text: `${leafCount} 个叶节点${leafCount <= 1 ? ' · 单线' : ''}`,
			});
			const rows = Array.isArray(tree.rows) ? tree.rows : [];
			if (rows.length === 0) {
				branchPop.createDiv({ cls: 'agent-chat-branch-empty', text: '还没有分支。回复下方的「分支」会把当前叶移回该消息，下一条消息从那里分叉。' });
				return;
			}
			for (const node of rows) {
				const clickable = Boolean(node.leafId) && !node.current;
				const row = branchPop.createEl(clickable ? 'button' : 'div', {
					cls: 'agent-chat-branch-row',
					attr: clickable ? { type: 'button' } : {},
				});
				row.classList.toggle('is-current', node.current === true);
				row.classList.toggle('is-fork', node.kind === 'fork' && !node.leaf);
				const line = row.createDiv({ cls: 'agent-chat-branch-row-main' });
				line.createSpan({ cls: 'agent-chat-branch-prefix', text: node.prefix || '' });
				line.createSpan({
					cls: 'agent-chat-branch-mark',
					text: node.current ? '●' : node.leaf ? '○' : '┬',
				});
				line.createSpan({ cls: 'agent-chat-branch-label', text: node.label || '分支' });
				const meta = node.leaf
					? [node.current ? '当前' : '', `${node.messageCount ?? 0} 条`, shortTime(node.at)]
						.filter(Boolean)
						.join(' · ')
					: `${node.children ?? 0} 个分支`;
				row.createSpan({
					cls: 'agent-chat-branch-meta',
					text: node.pending ? `${meta} · 等待新消息` : meta,
				});
				if (!clickable) {
					row.setAttribute('title', node.leaf ? '当前分支' : '分叉点；在回复下方点「分支」可从这里继续');
					continue;
				}
				row.addEventListener('click', () => {
					branchPop.classList.add('is-hidden');
					emit('branch:switch', { leafId: node.leafId, sessionId: viewingId });
					chatHint.setText('正在切换分支…');
				});
			}
			if (leafCount <= 1) {
				branchPop.createDiv({
					cls: 'agent-chat-branch-empty',
					text: '当前只有一条线。点较早回复下的「⑂ 分支」，再发一条消息，就会在这里看到分叉。',
				});
			}
		};

		// 选中行只跟 viewingId 走：切换会话时不必重画整张列表，避免丢滚动位置和焦点。
		const markSelectedRow = () => {
			for (const row of chatList.querySelectorAll('.agent-chat-row')) {
				row.classList.toggle('is-selected', Boolean(viewingId) && row.dataset.id === viewingId);
			}
		};

		const updateChatHeader = () => {
			if (newChat) {
				chatTitle.setText('新会话');
				chatMeta.setText('输入消息后创建');
			} else if (viewingId) {
				const info = sessionItems.find((item) => item.id === viewingId);
				const current = viewingCurrent();
				const title = current
					? currentState.session?.title || '会话'
					: info?.title || '会话';
				if (!editingTitle) chatTitle.setText(title);
				chatTitle.setAttribute('title', title);
				const bits = [];
				if (transcriptLoadedId === viewingId) bits.push(`${transcriptCount} 条`);
				else bits.push('读取中…');
				const branchTotal = currentBranches().length;
				if (branchTotal > 1) bits.push(`${branchTotal} 个分支`);
				const time = shortTime(current ? currentState.session?.updatedAt || info?.updatedAt : info?.updatedAt);
				if (time) bits.push(time);
				// 执行中把阶段与步数常驻在标题下，不必盯浮动条也能看到进度。
				const live = current ? currentState?.live : null;
				if (live && busyNow()) {
					const phase = LIVE_PHASE[live.phase] ?? '执行中';
					const steps = Array.isArray(live.steps) ? live.steps.length : 0;
					bits.push(steps ? `${phase} · ${steps} 步` : phase);
				}
				bits.push(current ? '当前会话' : '历史会话');
				chatMeta.setText(bits.join(' · '));
			} else {
				chatTitle.setText('会话');
				chatMeta.setText('选择一个会话');
			}
			const current = viewingCurrent();
			const canEdit = Boolean(viewingId) && !busyNow() && !newChat;
			chatRenameBtn.disabled = !canEdit;
			chatRetitleBtn.disabled = !canEdit;
			chatRenameBtn.title = current ? '重命名会话' : '重命名历史会话（会先切换到该会话）';
			chatRetitleBtn.title = current ? '用模型根据上下文重新命名' : '重新命名历史会话（会先切换到该会话）';
			renderBranches();
			chatPanel.classList.toggle('is-viewing', newChat || Boolean(viewingId));
			markSelectedRow();
		};

		const updateComposer = () => {
			const busy = busyNow();
			const currentId = currentState?.session?.id ?? null;
			const isCurrent = Boolean(viewingId && currentId === viewingId);
			const previewing = Boolean(viewingId && !isCurrent);
			chatNewBtn.disabled = busy;
			chatNewTaskBtn.disabled = busy;
			chatQuickNew.disabled = busy;
			chatQuickNewTask.disabled = busy;
			chatAbort.classList.toggle('is-hidden', !busy);
			let disabled = false;
			let label = '发送';
			let hint = '';

			if (pendingPrompt) {
				disabled = true;
				hint = '正在切换会话…';
			} else if (newChat) {
				hint = busy ? 'Agent 执行中，稍后再开新会话' : '新会话：输入任务后发送';
			} else if (previewing) {
				if (busy) {
					disabled = true;
					hint = 'Agent 执行中，结束后可切换会话';
				} else {
					label = '切换并继续';
					hint = '这是历史会话；发送后会切换过来';
				}
			} else if (isCurrent) {
				if (busy) {
					label = '排队发送';
					hint = 'Agent 执行中 · 新消息会排队';
				} else {
					hint = 'Enter 发送 · Shift+Enter 换行';
				}
			} else {
				disabled = true;
				hint = '选择一个会话，或开启新会话';
			}

			chatSend.disabled = disabled;
			chatSend.setText(label);
			chatHint.setText(hint);
			chatInput.disabled = !(newChat || viewingId);
			chatInput.placeholder = newChat
				? '描述一个任务…'
				: viewingId
					? '继续这个会话…'
					: '选择一个会话后输入';
		};

		const appendOptimistic = (text) => {
			if (chatTranscript.querySelector('.agent-chat-empty')) chatTranscript.textContent = '';
			const wrap = chatTranscript.createDiv({ cls: 'agent-chat-msg is-user agent-chat-optimistic is-enter' });
			const head = wrap.createDiv({ cls: 'agent-chat-msg-head' });
			head.createSpan({ cls: 'agent-chat-msg-role', text: '你' });
			head.createSpan({ cls: 'agent-chat-msg-time', text: shortTime(new Date().toISOString()) });
			const bubble = wrap.createDiv({ cls: 'agent-chat-bubble' });
			bubble.setText(text);
			const liveEl = chatTranscript.querySelector('.agent-chat-live');
			if (liveEl) chatTranscript.appendChild(liveEl);
			followTail = true;
			lastScrollTop = chatTranscript.scrollTop;
			lastScrollHeight = chatTranscript.scrollHeight;
			pinnedHeight = lastScrollHeight;
			scrollTranscriptBottom({ smooth: !liveActive() });
		};

		const copyText = async (text) => {
			try {
				if (navigator?.clipboard?.writeText) {
					await navigator.clipboard.writeText(text);
					return true;
				}
			} catch {
				/* 退回 execCommand */
			}
			try {
				const area = doc.createElement('textarea');
				area.value = text;
				area.setAttribute('readonly', '');
				area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
				doc.body.appendChild(area);
				area.select();
				const ok = doc.execCommand('copy');
				area.remove();
				return ok;
			} catch {
				return false;
			}
		};

		const pushToolEntry = (blocks, entry) => {
			const last = blocks[blocks.length - 1];
			if (last?.type === 'run') last.entries.push(entry);
			else blocks.push({ type: 'run', entries: [entry] });
		};

		const buildBlocks = (items) => {
			const toolNames = new Map();
			for (const item of items) {
				for (const tool of extractMessage(item.message).tools) {
					if (tool.id) toolNames.set(tool.id, tool.name);
				}
			}
			const blocks = [];
			for (const item of items) {
				const message = item?.message;
				const role = String(message?.role ?? 'assistant');
				if (role === 'system') {
					const text = extractMessage(message).text;
					if (text) blocks.push({ type: 'system', text });
					continue;
				}
				if (role === 'tool') {
					const result = contentText(message?.content);
					if (!result) continue;
					const id = String(message?.tool_call_id ?? '');
					const name = toolNames.get(id) || '工具';
					if (isHiddenTool(name)) continue;
					pushToolEntry(blocks, {
						kind: 'result',
						name,
						id,
						text: result,
						error: message?.is_error === true,
					});
					continue;
				}
				const { text, tools } = extractMessage(message);
				if (text) {
					const type = role === 'user' && text.trimStart().startsWith('[上下文摘要') ? 'context' : 'msg';
					blocks.push({ type, role, text, at: item.at, id: item.id, archived: Boolean(item.archived) });
				}
				for (const tool of tools) {
					if (isHiddenTool(tool.name)) continue;
					pushToolEntry(blocks, {
						kind: 'call',
						name: tool.name,
						id: tool.id,
						text: tool.arg,
						error: Boolean(tool.error),
					});
				}
			}
			// 旧记录 / 旧版本留下的坏尾：当前分支停在工具结果上，说明这轮当时没有文字结论。
			// 补一条界面提示，别让人误以为还在执行。
			const last = items[items.length - 1];
			if (last && String(last.message?.role ?? '') === 'tool') {
				blocks.push({
					type: 'system',
					text: '本轮在工具结果后结束，没有文字结论（可能是中断、达到步数上限，或模型未输出）。',
				});
			}
			return blocks;
		};

		const renderMessage = (block, markdownJobs, index) => {
			const isContext = block.type === 'context';
			const isUser = !isContext && block.role === 'user';
			const wrap = chatTranscript.createDiv({
				cls: isContext ? 'agent-chat-msg is-context' : `agent-chat-msg ${isUser ? 'is-user' : 'is-assistant'}`,
			});
			const contextKey = block.id || `context-${index}`;
			const open = isContext && expandedContexts.has(contextKey);
			const head = isContext
				? wrap.createEl('button', {
						cls: 'agent-chat-msg-head is-toggle',
						attr: { type: 'button', 'aria-expanded': open ? 'true' : 'false' },
					})
				: wrap.createDiv({ cls: 'agent-chat-msg-head' });
			head.createSpan({ cls: 'agent-chat-msg-role', text: isContext ? '上下文摘要' : isUser ? '你' : 'Agent' });
			const time = shortTime(block.at);
			if (time) head.createSpan({ cls: 'agent-chat-msg-time', text: time });
			let chevron = null;
			if (isContext) {
				head.createSpan({ cls: 'agent-chat-msg-hint', text: `${block.text.length} 字` });
				chevron = head.createSpan({ cls: 'agent-chat-msg-chevron', text: open ? '▾' : '▸' });
			}
			// 角色标签已经写明「上下文摘要」，去掉正文里重复的方括号抬头。
			const rawText = isContext ? block.text.replace(/^\s*\[上下文摘要[^\]]*\]\s*/, '') : block.text;
			// 用户消息可能带着 Agent 注入的 <memory_pack>：正文只读用户自己的话，注入内容另起折叠块。
			const memory = isUser ? splitInjectedMemory(rawText) : null;
			const bodyText = memory ? memory.body : rawText;
			const bubble = wrap.createDiv({ cls: 'agent-chat-bubble' });
			if (isUser) bubble.hidden = !bodyText;
			let painted = false;
			const paint = () => {
				if (painted) return;
				painted = true;
				if (isUser) {
					bubble.setText(bodyText);
				} else if (typeof api.render?.markdown === 'function') {
					markdownJobs.push(
						api.render.markdown(bubble, bodyText).catch(() => {
							bubble.setText(bodyText);
						}),
					);
				} else {
					bubble.setText(bodyText);
				}
			};
			if (isContext) {
				// 摘要默认折叠：头部一行足够，需要时再展开。
				bubble.hidden = !open;
				if (open) paint();
				head.addEventListener('click', () => {
					const next = !expandedContexts.has(contextKey);
					if (next) expandedContexts.add(contextKey);
					else expandedContexts.delete(contextKey);
					bubble.hidden = !next;
					head.setAttribute('aria-expanded', next ? 'true' : 'false');
					chevron?.setText(next ? '▾' : '▸');
					if (next) paint();
				});
			} else {
				paint();
			}
			// 注入的记忆包不塞进正文：默认只露一行摘要，展开看原文。
			if (memory?.packs.length) {
				const memoryKey = block.id || `memory-${index}`;
				const expanded = expandedMemory.has(memoryKey);
				const info = memoryPackInfo(memory.packs.join('\n'));
				const box = wrap.createDiv({ cls: 'agent-chat-memory' });
				const toggle = box.createEl('button', {
					cls: 'agent-chat-memory-head',
					attr: {
						type: 'button',
						'aria-expanded': expanded ? 'true' : 'false',
						title: '本轮注入的记忆模块；点开查看原文',
					},
				});
				const memoryChevron = toggle.createSpan({
					cls: 'agent-chat-memory-chevron',
					text: expanded ? '▾' : '▸',
				});
				toggle.createSpan({ cls: 'agent-chat-memory-title', text: '记忆注入' });
				const bits = [];
				if (info.ids.length) bits.push(info.ids.join(' · '));
				if (info.tokens) bits.push(`${info.tokens} tokens`);
				toggle.createSpan({ cls: 'agent-chat-memory-meta', text: bits.join(' · ') });
				const memoryBody = box.createDiv({
					cls: 'agent-chat-memory-body',
					text: memory.packs.join('\n\n'),
				});
				memoryBody.hidden = !expanded;
				toggle.addEventListener('click', () => {
					const next = !expandedMemory.has(memoryKey);
					if (next) expandedMemory.add(memoryKey);
					else expandedMemory.delete(memoryKey);
					memoryBody.hidden = !next;
					toggle.setAttribute('aria-expanded', next ? 'true' : 'false');
					memoryChevron.setText(next ? '▾' : '▸');
				});
			}
			// 消息下方操作：用户消息只有复制，Agent 回复还有从此处分支。
			if (!isContext) {
				const actions = wrap.createDiv({ cls: 'agent-chat-actions' });
				// 压缩前的历史消息已不在节点树里，只保留复制。
				const branchBtn =
					isUser || block.archived
						? null
						: actions.createEl('button', {
								cls: 'agent-chat-action',
								text: '⑂ 分支',
								attr: { type: 'button', title: '从这条回复开一条新分支' },
							});
				const copyBtn = actions.createEl('button', {
					cls: 'agent-chat-action',
					text: '⧉ 复制',
					attr: { type: 'button', title: isUser ? '复制这条消息' : '复制这条回复' },
				});
				branchBtn?.addEventListener('click', () => {
					if (busyNow()) {
						chatHint.setText('Agent 执行中，结束后再分支');
						return;
					}
					if (!block.id) {
						chatHint.setText('这条消息没有节点 id，无法分支');
						return;
					}
					emit('branch:create', { messageId: block.id, sessionId: viewingId });
					const atLeaf = viewingCurrent() && block.id === currentState?.session?.leafId;
					chatHint.setText(
						atLeaf
							? '这是当前最后一条回复；直接发送仍属同一条线，想分叉请点较早回复下的「分支」'
							: '已切到这条回复，下一条消息会写入新分支',
					);
				});
				copyBtn.addEventListener('click', async () => {
					// 用户消息只复制自己写的正文，不带注入包与状态注释。
					const ok = await copyText(bodyText);
					copyBtn.setText(ok ? '已复制' : '复制失败');
					window.setTimeout(() => copyBtn.setText('⧉ 复制'), 1200);
				});
			}
			return wrap;
		};

		const runKeyOf = (block, index) => {
			const id = block.entries.find((entry) => entry.id)?.id;
			return id || `run-${index}`;
		};

		const renderRun = (block, index) => {
			const key = runKeyOf(block, index);
			const calls = block.entries.filter((entry) => entry.kind === 'call').length;
			const results = block.entries.filter((entry) => entry.kind === 'result').length;
			const errors = block.entries.filter((entry) => entry.error).length;
			const open = expandedRuns.has(key);
			const wrap = chatTranscript.createDiv({ cls: 'agent-chat-run' });
			const head = wrap.createEl('button', {
				cls: 'agent-chat-run-head',
				attr: { type: 'button', 'aria-expanded': open ? 'true' : 'false' },
			});
			const chevron = head.createSpan({ cls: 'agent-chat-run-chevron', text: open ? '▾' : '▸' });
			head.createSpan({ cls: 'agent-chat-run-title', text: '执行步骤' });
			const bits = [];
			if (calls) bits.push(`${calls} 次调用`);
			if (results) bits.push(`${results} 条结果`);
			if (errors) bits.push(`${errors} 个报错`);
			const meta = head.createSpan({
				cls: `agent-chat-run-meta${errors ? ' is-err' : ''}`.trim(),
				text: bits.join(' · '),
			});
			meta.setAttribute(
				'title',
				block.entries
					.map((entry) => `${entry.kind === 'result' ? '↳' : '·'} ${entry.name}${entry.text ? ` ${entry.text}` : ''}`)
					.join('\n'),
			);
			const runBody = wrap.createDiv({ cls: 'agent-chat-run-body' });
			runBody.hidden = !open;
			head.addEventListener('click', () => {
				const next = !expandedRuns.has(key);
				if (next) expandedRuns.add(key);
				else expandedRuns.delete(key);
				runBody.hidden = !next;
				head.setAttribute('aria-expanded', next ? 'true' : 'false');
				chevron.setText(next ? '▾' : '▸');
			});
			for (const entry of block.entries) {
				const row = runBody.createDiv({
					cls: `agent-chat-tool${entry.kind === 'result' ? ' is-result' : ''}${entry.error ? ' is-err' : ''}`,
				});
				row.createSpan({
					cls: 'agent-chat-tool-mark',
					text: entry.error ? '×' : entry.kind === 'result' ? '↳' : toolGlyph(entry.name),
				});
				row.createSpan({ cls: 'agent-chat-tool-name', text: entry.name });
				if (entry.text) {
					const preview = row.createSpan({
						cls: 'agent-chat-tool-arg',
						text: shortText(entry.text, entry.kind === 'result' ? 160 : 100),
					});
					preview.setAttribute('title', entry.text);
				}
			}
			return wrap;
		};

		const fileStamp = async (id) => {
			try {
				const stat = await api.app?.vault?.adapter?.stat?.(sessionFilePath(api.app, id));
				return stat ? `${stat.mtime ?? 0}:${stat.size ?? 0}` : '';
			} catch {
				return '';
			}
		};

		// 对话块的稳定签名按内容算：压缩 / 快照会给带回的消息换新 id，按 id 认领会整段失配。
		const textDigest = (text) => {
			const value = String(text ?? '');
			let hash = 2166136261;
			for (let index = 0; index < value.length; index += 1) {
				hash ^= value.charCodeAt(index);
				hash = Math.imul(hash, 16777619);
			}
			return `${(hash >>> 0).toString(36)}:${value.length}`;
		};

		const blockBaseKey = (block) => {
			if (block.type === 'run') {
				// 运行块会边跑边追加结果：key 只看首条调用，条目变化由内容签名处理。
				const first = block.entries[0];
				return `run:${first?.id || `${first?.kind ?? ''}:${first?.name ?? ''}`}:${textDigest(first?.text ?? '')}`;
			}
			if (block.type === 'system') return `sys:${textDigest(block.text)}`;
			return `${block.type}:${block.role || ''}:${textDigest(block.text)}${block.archived ? ':a' : ''}`;
		};

		// 同一段文字可能出现多次（重发、分支）：按出现次序附加 #2、#3 保持唯一。
		const blockKeysOf = (blocks) => {
			const seen = new Map();
			return blocks.map((block) => {
				const base = blockBaseKey(block);
				const count = (seen.get(base) ?? 0) + 1;
				seen.set(base, count);
				return count > 1 ? `${base}#${count}` : base;
			});
		};

		// key 相同但内容变了（运行块追加结果）时只重画这一块，不整段重建。
		const blockContentSig = (block) => {
			if (block.type !== 'run') return '';
			return block.entries
				.map((entry) => `${entry.kind}:${entry.id || entry.name}:${entry.error ? 1 : 0}`)
				.join('|');
		};

		// 按目标顺序摆块；只在位置不对时移动，保留展开状态、已渲染的 markdown 与滚动锚点。
		const reorderTranscriptChildren = (desired) => {
			const wanted = new Set(desired);
			let boundary = null;
			for (const child of chatTranscript.children) {
				if (!wanted.has(child)) {
					boundary = child;
					break;
				}
			}
			let next = boundary;
			for (let index = desired.length - 1; index >= 0; index -= 1) {
				const node = desired[index];
				if (node.nextSibling !== next) chatTranscript.insertBefore(node, next);
				next = node;
			}
		};

		const loadTranscript = async (id, options = {}) => {
			const token = ++transcriptToken;
			if (!options.silent) {
				// 换会话 / 打开面板：重新从底部开始看。
				followTail = true;
				chatTranscript.textContent = '';
				lastScrollTop = 0;
				lastScrollHeight = 0;
				pinnedHeight = 0;
				renderedKeys = [];
				renderedNodes = new Map();
				renderedId = null;
				chatTranscript.createDiv({ cls: 'agent-chat-empty', text: '读取对话…' });
			}
			let entries = [];
			try {
				// 先记文件指纹再读：读完到记指纹之间若正好落盘，下次刷新仍能识别出变化。
				transcriptStampId = id;
				transcriptStamp = await fileStamp(id);
				if (token !== transcriptToken) return;
				entries = await readSessionEntries(api.app, id);
			} catch (err) {
				console.warn('[agent-task] 读取会话失败', err);
				if (token === transcriptToken) showEmpty('读取失败', '会话文件暂时不可用，可稍后重试。');
				return;
			}
			if (token !== transcriptToken) return;
			const items = transcriptFromEntries(entries);
			transcriptCount = items.filter((item) => {
				const role = String(item.message?.role ?? 'assistant');
				if (role === 'tool' || role === 'system') return false;
				return Boolean(extractMessage(item.message).text);
			}).length;
			transcriptLoadedId = id;
			updateChatHeader();
			if (items.length === 0) {
				showEmpty('还没有消息', '在下面输入一个任务，Agent 会在这里回复。');
				return;
			}
			const stick = options.silent ? followTail : true;
			const previousTop = chatTranscript.scrollTop;
			// 先解析再清屏：解析失败时不能让对话区变成一片空白（整块面板看起来就是白屏）。
			let blocks = null;
			try {
				blocks = buildBlocks(items);
			} catch (err) {
				console.warn('[agent-task] 解析对话失败，退回纯文本', err);
			}
			const keys = blocks ? blockKeysOf(blocks) : [];
			const sigs = blocks ? blocks.map(blockContentSig) : [];
			const sameSession = Boolean(blocks) && options.silent && renderedId === id;
			// 同会话里按 key 复用节点：压缩只是在中间插一块摘要、归档几块，
			// 不该让整段对话重建——那正是「重置区块」的来源。只有真正换会话才整段重画。
			const changed =
				!sameSession ||
				keys.length !== renderedKeys.length ||
				keys.some((key, index) => key !== renderedKeys[index]) ||
				keys.some((key, index) => {
					const record = renderedNodes.get(key);
					// 上一次渲染失败的块没有记录：下次刷新重试，别让它永远缺一块。
					return !record || record.sig !== sigs[index];
				});
			let plain = false;
			const renderPlain = () => {
				plain = true;
				chatTranscript.textContent = '';
				for (const item of items) {
					const role = String(item?.message?.role ?? '');
					if (role === 'tool' || role === 'system') continue;
					const text = extractMessage(item?.message).text;
					if (!text) continue;
					const wrap = chatTranscript.createDiv({
						cls: `agent-chat-msg ${role === 'user' ? 'is-user' : 'is-assistant'}`,
					});
					wrap.createDiv({ cls: 'agent-chat-bubble', text });
				}
				chatTranscript.createDiv({
					cls: 'agent-chat-system',
					text: '这段对话有部分内容无法按富文本渲染，已改用纯文本显示。',
				});
			};
			const markdownJobs = [];
			// 单块渲染失败只丢这一块；返回节点，供下一次刷新复用与重排。
			const renderBlockNode = (block, index, animate) => {
				try {
					let node = null;
					if (block.type === 'system') {
						node = chatTranscript.createDiv({ cls: 'agent-chat-system', text: block.text });
					} else if (block.type === 'msg' || block.type === 'context') {
						node = renderMessage(block, markdownJobs, index);
					} else {
						node = renderRun(block, index);
					}
					if (node && animate) {
						node.classList.add('is-enter');
						window.setTimeout(() => node.classList.remove('is-enter'), 320);
					}
					return node;
				} catch (err) {
					console.warn('[agent-task] 渲染单条消息失败', err);
					return null;
				}
			};
			if (blocks && changed) {
				for (const node of chatTranscript.querySelectorAll('.agent-chat-empty')) node.remove();
				if (!sameSession) {
					// 换会话 / 首次打开：整段重建。
					chatTranscript.textContent = '';
					const built = blocks.map((block, index) => renderBlockNode(block, index, false));
					// 解析失败或所有块都没画出来时退回纯文本，避免空面板。
					if (chatTranscript.childElementCount === 0) renderPlain();
					renderedKeys = plain ? [] : keys;
					renderedNodes = plain
						? new Map()
						: new Map(
								keys.flatMap((key, index) =>
									built[index] ? [[key, { node: built[index], sig: sigs[index] }]] : [],
								),
							);
					renderedId = plain ? null : id;
				} else {
					// 同会话的改写（压缩 / 快照 / 分支）：按内容认领旧节点，只新增、删除、挪动真正变化的块。
					// 乐观插入的气泡已被落盘版本取代；先摘掉，避免同一句话出现两遍。
					for (const node of chatTranscript.querySelectorAll('.agent-chat-optimistic')) node.remove();
					const nextNodes = new Map();
					const desired = [];
					keys.forEach((key, index) => {
						const previous = renderedNodes.get(key);
						const reuse = previous && previous.sig === sigs[index] && previous.node.isConnected;
						const node = reuse ? previous.node : renderBlockNode(blocks[index], index, !previous);
						if (!node) return;
						nextNodes.set(key, { node, sig: sigs[index] });
						desired.push(node);
					});
					for (const [key, record] of renderedNodes) {
						const now = nextNodes.get(key);
						if (!now || now.node !== record.node) record.node.remove();
					}
					if (desired.length === 0) {
						renderPlain();
						renderedKeys = [];
						renderedNodes = new Map();
						renderedId = null;
					} else {
						reorderTranscriptChildren(desired);
						renderedKeys = keys;
						renderedNodes = nextNodes;
						renderedId = id;
					}
				}
			} else if (!blocks) {
				// 解析失败：退回纯文本，并且不记签名，下次刷新重新尝试富文本。
				chatTranscript.textContent = '';
				renderPlain();
				renderedKeys = [];
				renderedNodes = new Map();
				renderedId = null;
			}
			await Promise.allSettled(markdownJobs);
			if (token !== transcriptToken) return;
			if (liveActive()) {
				try {
					renderLiveActivity();
				} catch (err) {
					console.warn('[agent-task] 渲染实时过程失败', err);
				}
			}
			renderSelfUpdate();
			lastScrollHeight = chatTranscript.scrollHeight;
			pinnedHeight = lastScrollHeight;
			// 跟随底部时把新增块露出来；轮末交接用 instant，避免平滑动画和实时块淡出互相叠加。
			if (stick) scrollTranscriptBottom({ smooth: changed && !liveActive() && !options.instant });
			else {
				chatTranscript.scrollTop = previousTop;
				lastScrollTop = previousTop;
			}
		};

		const previewSession = (id, options = {}) => {
			const target = String(id ?? '').trim();
			if (!target) return;
			viewingId = target;
			newChat = false;
			chatPanel.classList.add('is-viewing');
			updateChatHeader();
			updateComposer();
			void loadTranscript(target);
			if (options.focus) chatInput.focus({ preventScroll: true });
		};

		const scheduleTranscriptRefresh = (delay = 500) => {
			window.clearTimeout(transcriptRefreshTimer);
			const id = viewingId;
			if (!id) return;
			transcriptRefreshTimer = window.setTimeout(() => {
				void (async () => {
					if (!chatOpen || viewingId !== id) return;
					// 面板刚打开时状态广播会再排一次刷新；文件没变就别整段重画。
					if (transcriptStampId === id) {
						const stamp = await fileStamp(id);
						if (stamp && stamp === transcriptStamp) return;
					}
					if (chatOpen && viewingId === id) void loadTranscript(id, { silent: true });
				})();
			}, delay);
		};

		const scheduleSessionsRefresh = (delay = 800) => {
			window.clearTimeout(sessionsRefreshTimer);
			sessionsRefreshTimer = window.setTimeout(() => {
				if (chatOpen) void refreshSessions({ silent: true });
			}, delay);
		};

		const flushPending = () => {
			if (!pendingPrompt || !chatOpen || busyNow()) return;
			const stateId = currentState?.session?.id ?? null;
			if (pendingPrompt.sessionId) {
				if (stateId !== pendingPrompt.sessionId) return;
			} else {
				if (!stateId) return;
				if (awaitingNewFrom != null && stateId === awaitingNewFrom) return;
				viewingId = stateId;
				newChat = false;
				awaitingNewFrom = null;
				chatPanel.classList.add('is-viewing');
				updateChatHeader();
			}
			const text = pendingPrompt.text;
			pendingPrompt = null;
			clearPendingTimer();
			emit('task:submit', { text });
			appendOptimistic(text);
			scheduleTranscriptRefresh(1500);
			scheduleSessionsRefresh(1200);
			updateComposer();
		};

		const keepPendingText = (text) => {
			if (!chatInput.value.trim()) {
				chatInput.value = text;
				autoSizeChat();
			}
			chatHint.setText('切换超时，文本已保留，可重试');
		};

		const sendChat = () => {
			const text = chatInput.value.trim();
			if (!text) {
				chatInput.focus();
				return;
			}
			const currentId = currentState?.session?.id ?? null;
			const busy = busyNow();
			if (newChat) {
				if (busy) {
					updateComposer();
					return;
				}
				pendingPrompt = { text, sessionId: null };
				chatInput.value = '';
				autoSizeChat();
				clearPendingTimer();
				pendingTimer = window.setTimeout(() => {
					if (!pendingPrompt) return;
					const kept = pendingPrompt.text;
					pendingPrompt = null;
					keepPendingText(kept);
					updateComposer();
				}, 6000);
				flushPending();
				updateComposer();
				return;
			}
			if (!viewingId) return;
			if (viewingId === currentId) {
				emit('task:submit', { text });
				chatInput.value = '';
				autoSizeChat();
				appendOptimistic(text);
				scheduleTranscriptRefresh(1500);
				scheduleSessionsRefresh(1200);
				updateComposer();
				return;
			}
			if (busy) {
				updateComposer();
				return;
			}
			pendingPrompt = { text, sessionId: viewingId };
			chatInput.value = '';
			autoSizeChat();
			clearPendingTimer();
			emit('task:open', { id: viewingId });
			pendingTimer = window.setTimeout(() => {
				if (!pendingPrompt) return;
				const kept = pendingPrompt.text;
				pendingPrompt = null;
				keepPendingText(kept);
				updateComposer();
			}, 6000);
			updateComposer();
		};

		const startNewChat = () => {
			if (busyNow()) return;
			pendingPrompt = null;
			clearPendingTimer();
			awaitingNewFrom = currentState?.session?.id ?? null;
			viewingId = null;
			newChat = true;
			chatPanel.classList.add('is-viewing');
			updateChatHeader();
			showEmpty('新会话', '在下面描述一个任务，Agent 会在这个新会话里执行。');
			updateComposer();
			chatInput.focus({ preventScroll: true });
			emit('task:new');
			scheduleSessionsRefresh(600);
			scheduleSessionsRefresh(1600);
		};

		const startNewTaskChat = () => {
			if (busyNow()) return;
			pendingPrompt = null;
			clearPendingTimer();
			awaitingNewFrom = currentState?.session?.id ?? null;
			viewingId = null;
			newChat = true;
			chatPanel.classList.add('is-viewing');
			updateChatHeader();
			showEmpty('新任务', '换一个新会话，但会带上上一任务的目标与遗留问题摘要。');
			updateComposer();
			chatInput.focus({ preventScroll: true });
			emit('task:newtask');
			scheduleSessionsRefresh(600);
			scheduleSessionsRefresh(1600);
		};

		const openChat = () => {
			if (chatOpen) return;
			// 热重载可能把 overlay 从 body 上摘掉，或留下旧实例：打开时自愈一次
			if (!overlay.isConnected) doc.body.appendChild(overlay);
			globalThis[CHAT_KEY] = overlay;
			for (const node of doc.querySelectorAll('.agent-chat-overlay')) {
				if (node !== overlay) node.remove();
			}
			chatOpen = true;
			emit('panel:open');
			// 面板可能在灵动岛状态过期后才打开：先要一次快照，避免「当前会话」判定错位导致看不到实时过程。
			emit('task:ping');
			previousFocus = doc.activeElement;
			overlay.classList.add('is-open');
			overlay.removeAttribute('aria-hidden');
			sessionBtn.setAttribute('aria-expanded', 'true');
			sessionBtn.classList.add('is-active');
			escapeHandler = (event) => {
				if (event.key !== 'Escape' || !chatOpen) return;
				event.preventDefault();
				event.stopPropagation();
				if (!branchPop.classList.contains('is-hidden')) {
					hideBranchPop();
					return;
				}
				if (editingTitle) {
					finishTitleEdit(false);
					return;
				}
				closeChat();
			};
			doc.addEventListener('keydown', escapeHandler, true);
			void refreshSessions();
			const currentId = currentState?.session?.id ?? null;
			if (currentId) {
				previewSession(currentId);
			} else if (newChat) {
				updateChatHeader();
				showEmpty('新会话', '输入一个任务，Agent 会从这里开始。');
				updateComposer();
			} else if (viewingId) {
				newChat = false;
				updateChatHeader();
				updateComposer();
				void loadTranscript(viewingId);
			} else {
				// 灵动岛刚热重载时 state.session 还是空的：打开面板先接着上次会话，
				// 否则分支 / 改名都会因为没有「当前会话」而不可用。
				updateChatHeader();
				showEmpty('读取会话…', '正在恢复上次对话。');
				updateComposer();
				void readLastSession(api.app)
					.then((last) => {
						if (!chatOpen || pendingPrompt) return;
						const currentNow = currentState?.session?.id ?? null;
						if (currentNow) {
							previewSession(currentNow);
							return;
						}
						if (last?.id) {
							previewSession(last.id);
							emit('task:open', { id: last.id });
							return;
						}
						newChat = true;
						updateChatHeader();
						showEmpty('新会话', '输入一个任务，Agent 会从这里开始。');
						updateComposer();
					})
					.catch(() => {
						if (!chatOpen) return;
						newChat = true;
						updateChatHeader();
						showEmpty('新会话', '输入一个任务，Agent 会从这里开始。');
						updateComposer();
					});
			}
			autoSizeChat();
			window.setTimeout(() => {
				if (!chatOpen) return;
				const target = window.innerWidth <= 720 ? chatClose : chatInput;
				target.focus({ preventScroll: true });
			}, 0);
		};

		const closeChat = () => {
			if (!chatOpen) return;
			chatOpen = false;
			pendingBranchPop = false;
			emit('panel:close');
			window.clearTimeout(liveRenderTimer);
			liveRenderTimer = 0;
			stopPinLoop();
			dropLive();
			editingTitle = false;
			titleInput.classList.add('is-hidden');
			chatTitle.classList.remove('is-hidden');
			if (branchOutsideHandler) {
				doc.removeEventListener('click', branchOutsideHandler, true);
				branchOutsideHandler = null;
			}
			branchPop.classList.add('is-hidden');
			overlay.classList.remove('is-open');
			overlay.setAttribute('aria-hidden', 'true');
			sessionBtn.setAttribute('aria-expanded', 'false');
			sessionBtn.classList.remove('is-active');
			chatSearch.value = '';
			window.clearTimeout(sessionsRefreshTimer);
			window.clearTimeout(transcriptRefreshTimer);
			if (escapeHandler) {
				doc.removeEventListener('keydown', escapeHandler, true);
				escapeHandler = null;
			}
			if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
				previousFocus.focus({ preventScroll: true });
			} else {
				sessionBtn.focus({ preventScroll: true });
			}
		};

		const showSessionList = () => {
			chatPanel.classList.remove('is-viewing');
		};

		// ---- 会话列表 ----
		const sessionStamp = (info) => {
			const own = String(info?.updatedAt || info?.createdAt || '');
			const current = currentState?.session;
			// 当前会话刚改过、文件还没重读时，先用运行时的时间，避免落到旧分组。
			if (current && current.id === info?.id && current.updatedAt && current.updatedAt > own) {
				return String(current.updatedAt);
			}
			return own;
		};

		const renderSessionRow = (info, currentId) => {
			const current = info.id === currentId;
			const selected = info.id === viewingId;
			const row = chatList.createEl('button', { cls: 'agent-chat-row' });
			row.type = 'button';
			row.dataset.id = info.id;
			row.classList.toggle('is-selected', selected);
			row.classList.toggle('is-current', current);
			// 当前会话以运行时为准：改名 / 自动命名后立刻生效，不必等文件重读。
			const live = current ? currentState?.session : null;
			const title = live?.title || info.title || '新会话';
			const count = live?.messageCount ?? info.messageCount;
			row.createSpan({ cls: 'agent-chat-row-title', text: title });
			const last = String(info.lastPreview ?? '');
			const sub = row.createDiv({ cls: 'agent-chat-row-sub' });
			sub.createSpan({
				cls: 'agent-chat-row-last',
				text: last && last !== title ? `最近：${shortText(last, 30)}` : `${count} 条`,
			});
			const time = shortTime(sessionStamp(info));
			if (time) sub.createSpan({ cls: 'agent-chat-row-time', text: time });
			const flags = [current ? '当前' : '', info.id === lastSessionInfo?.id ? '上次' : '', `${count} 条`]
				.filter(Boolean)
				.join(' · ');
			row.setAttribute('title', [title, flags, last ? `最近：${last}` : ''].filter(Boolean).join('\n'));
			row.addEventListener('click', () => previewSession(info.id, { focus: true }));
		};

		const renderSessionList = () => {
			const currentId = currentState?.session?.id ?? null;
			const query = chatSearch.value.trim().toLowerCase();
			const hit = (text) => !query || String(text).toLowerCase().includes(query);
			const sessions = sessionItems
				.filter((info) => hit(`${info.title} ${info.lastPreview} ${info.id}`))
				.slice()
				.sort((a, b) => sessionStamp(b).localeCompare(sessionStamp(a)));
			chatList.textContent = '';
			chatCount.setText(
				query ? `${sessions.length}/${sessionItems.length} 会话` : sessionItems.length ? `${sessionItems.length} 会话` : '',
			);
			if (sessions.length === 0) {
				chatList.createDiv({
					cls: 'agent-chat-list-empty',
					text: query ? '没有匹配的会话' : '还没有会话。交代第一个任务后会出现在这里。',
				});
				return;
			}
			const groups = new Map();
			for (const info of sessions) {
				const bucket = dayBucket(sessionStamp(info));
				if (!groups.has(bucket)) groups.set(bucket, []);
				groups.get(bucket).push(info);
			}
			for (const bucket of BUCKETS) {
				const items = groups.get(bucket);
				if (!items?.length) continue;
				const section = chatList.createDiv({ cls: 'agent-chat-section' });
				section.createSpan({ text: bucket });
				section.createSpan({ text: String(items.length) });
				for (const info of items) renderSessionRow(info, currentId);
			}
		};

		const refreshSessions = async (options = {}) => {
			if (loadingSessions) {
				// 正在读取时又有改名 / 落盘：读完再补一次，别把这次变化吞掉。
				sessionsRefreshPending = true;
				return;
			}
			loadingSessions = true;
			const previousTop = chatList.scrollTop;
			if (!options.silent) {
				chatCount.setText('读取中…');
				chatList.textContent = '';
				chatList.createDiv({ cls: 'agent-chat-list-empty', text: '读取会话…' });
			}
			try {
				const [list, last] = await Promise.all([
					listSessions(api.app, { limit: 50 }),
					readLastSession(api.app),
				]);
				sessionItems = Array.isArray(list) ? list : [];
				lastSessionInfo = last;
				renderSessionList();
				chatList.scrollTop = previousTop;
				updateChatHeader();
			} catch (err) {
				console.warn('[agent-task] 读取会话失败', err);
				if (!options.silent) {
					sessionItems = [];
					chatCount.setText('');
					chatList.textContent = '';
					chatList.createDiv({ cls: 'agent-chat-list-empty', text: '会话列表读取失败' });
				}
			} finally {
				loadingSessions = false;
				if (sessionsRefreshPending) {
					sessionsRefreshPending = false;
					if (chatOpen) scheduleSessionsRefresh(300);
				}
			}
		};

		const renderSteps = (steps) => {
			stepsEl.textContent = '';
			for (const step of steps.slice(-3)) {
				const row = stepsEl.createDiv({
					cls: `agent-task-row is-${step.status || 'done'}`,
				});
				row.createSpan({ cls: 'agent-task-row-mark', text: step.status === 'running' ? '·' : '✓' });
				row.createSpan({ cls: 'agent-task-row-label', text: step.label || step.name || '工具' });
				if (step.target) {
					const target = row.createSpan({ cls: 'agent-task-row-target', text: step.target });
					target.setAttribute('title', step.target);
				}
			}
		};

		const render = (state) => {
			if (!state) return;
			connectedOnce = true;
			stopPing();

			const phase = state.phase || 'idle';
			const busy = Boolean(state.busy) || isBusy(phase);
			currentState = state;
			// 标题 / 消息数 / 修改时间任一变化（自动命名、改名、本轮落盘）都重读列表。
			const sig = sessionSignature(state.session);
			if (sig !== lastSessionSig) {
				const hadSession = Boolean(lastSessionSig);
				lastSessionSig = sig;
				if (hadSession && chatOpen) scheduleSessionsRefresh(500);
			}
			stateLine.setText(
				`${PHASE_TEXT[phase] ?? phase}${state.queued ? ` · ${state.queued} 条排队` : ''}`,
			);
			stateLine.className = `agent-task-state ${phaseKind(phase)}`.trim();
			metaEl.setText(busy ? '执行中' : PHASE_TEXT[phase] ?? '后台执行');

			send.setText(busy ? '排队追加' : '交给 Agent');
			abortBtn.toggleClass('is-hidden', !busy);
			newBtn.toggleClass('is-hidden', busy);
			sessionBtn.toggleClass('is-hidden', false);
			sessionBtn.setAttribute('title', state.session?.title ? `历史会话（当前：${state.session.title}）` : '历史会话与对话记录');

			if (chatOpen) {
				const stateId = state.session?.id ?? null;
				if (awaitingNewFrom != null && stateId && stateId !== awaitingNewFrom) {
					awaitingNewFrom = null;
					viewingId = stateId;
					newChat = false;
					chatPanel.classList.add('is-viewing');
					lastStateCount = -1;
					lastStateLeaf = null;
					updateChatHeader();
					scheduleTranscriptRefresh(300);
					scheduleSessionsRefresh(500);
				} else if (newChat && !viewingId && stateId && awaitingNewFrom == null) {
					viewingId = stateId;
					newChat = false;
					chatPanel.classList.add('is-viewing');
					lastStateCount = -1;
					lastStateLeaf = null;
					updateChatHeader();
					scheduleTranscriptRefresh(300);
				}
				flushPending();
				updateComposer();
				updateChatHeader();
				if (pendingBranchPop && viewingCurrent()) {
					pendingBranchPop = false;
					showBranchPop();
				}
				if (viewingId && stateId === viewingId) {
					const count = Number(state.session?.messageCount ?? 0);
					const leaf = String(state.session?.leafId ?? '');
					if (count !== lastStateCount || leaf !== lastStateLeaf) {
						lastStateCount = count;
						lastStateLeaf = leaf;
						scheduleTranscriptRefresh(400);
					}
					if (phase === 'done' || phase === 'error' || phase === 'aborted') scheduleTranscriptRefresh(300);
				}
			} else {
				lastStateCount = -1;
				lastStateLeaf = null;
			}

			// 会话在前台时，把「思考 / 计划 / 工具 / 流式回复」直接画进对话流。
			if (chatOpen && liveActive()) {
				scheduleLiveRender();
			} else {
				window.clearTimeout(liveRenderTimer);
				liveRenderTimer = 0;
				// 本轮结束：等落盘消息画完再淡出实时块（不再用固定 900ms 定时器）。
				if (chatOpen && (liveEls || chatTranscript.querySelector('.agent-chat-live'))) {
					scheduleLiveHandoff();
				} else {
					dropLive();
				}
			}
			renderSelfUpdate(state);

			renderSteps(Array.isArray(state.steps) ? state.steps : []);

			const note =
				phase === 'error'
					? state.error
					: phase === 'done' || phase === 'aborted'
						? state.result || ''
						: '';
			noteEl.setText(note || '');
			noteEl.toggleClass('is-hidden', !note);
			noteEl.toggleClass('is-err', phase === 'error');
		};

		const submit = () => {
			const text = input.value.trim();
			if (!text) {
				input.focus();
				return;
			}
			emit('task:submit', { text });
			input.value = '';
			autoSize();
			void api.settings?.set?.('draft', '');
			stateLine.setText('已交给 Agent');
			stateLine.className = 'agent-task-state is-busy';
		};

		const startNewSession = () => {
			emit('task:new');
			stateLine.setText('已开启新会话');
			stateLine.className = 'agent-task-state';
			noteEl.setText('');
			noteEl.addClass('is-hidden');
			stepsEl.textContent = '';
		};

		const startNewTask = () => {
			emit('task:newtask');
			stateLine.setText('已开启新任务（继承上一任务摘要）');
			stateLine.className = 'agent-task-state';
			noteEl.setText('');
			noteEl.addClass('is-hidden');
			stepsEl.textContent = '';
		};

		const startTitleEdit = () => {
			if (!viewingId || busyNow() || newChat) return;
			editingTitle = true;
			hideBranchPop();
			const info = sessionItems.find((item) => item.id === viewingId);
			titleInput.value = (viewingCurrent() ? currentState?.session?.title : info?.title) || chatTitle.textContent || '';
			titleInput.classList.remove('is-hidden');
			chatTitle.classList.add('is-hidden');
			titleInput.focus({ preventScroll: true });
			titleInput.select();
		};

		const finishTitleEdit = (save) => {
			if (!editingTitle) return;
			editingTitle = false;
			const value = titleInput.value.trim();
			titleInput.classList.add('is-hidden');
			chatTitle.classList.remove('is-hidden');
			if (!save || !value) {
				updateChatHeader();
				return;
			}
			const info = sessionItems.find((item) => item.id === viewingId);
			const previous = viewingCurrent() ? currentState?.session?.title : info?.title;
			if (value === previous) {
				updateChatHeader();
				return;
			}
			chatTitle.setText(value);
			emit('session:rename', { title: value, sessionId: viewingId });
			chatHint.setText('已重命名');
			if (info) info.title = value;
			if (viewingCurrent() && currentState?.session) currentState.session.title = value;
			updateChatHeader();
		};

		const hideBranchPop = () => {
			branchPop.classList.add('is-hidden');
			if (branchOutsideHandler) {
				doc.removeEventListener('click', branchOutsideHandler, true);
				branchOutsideHandler = null;
			}
		};

		const showBranchPop = () => {
			if (!viewingCurrent() || !branchPop.classList.contains('is-hidden')) return;
			branchPop.classList.remove('is-hidden');
			renderBranches();
			branchOutsideHandler = (event) => {
				if (branchPop.contains(event.target) || chatBranchBtn.contains(event.target)) return;
				hideBranchPop();
			};
			doc.addEventListener('click', branchOutsideHandler, true);
		};

		const toggleBranchPop = () => {
			if (!viewingId) return;
			if (!branchPop.classList.contains('is-hidden')) {
				hideBranchPop();
				return;
			}
			if (!viewingCurrent()) {
				// 历史会话先切到前台，灵动岛会带回它的完整分支树。
				pendingBranchPop = true;
				emit('task:open', { id: viewingId });
				chatHint.setText('正在切换到该会话…');
				return;
			}
			showBranchPop();
		};

		send.addEventListener('click', submit);
		abortBtn.addEventListener('click', () => emit('task:abort'));
		sessionBtn.addEventListener('click', () => {
			if (chatOpen) closeChat();
			else openChat();
		});
		newBtn.addEventListener('click', startNewSession);
		newTaskBtn.addEventListener('click', startNewTask);
		chatClose.addEventListener('click', closeChat);
		chatBack.addEventListener('click', showSessionList);
		chatNewBtn.addEventListener('click', startNewChat);
		chatNewTaskBtn.addEventListener('click', startNewTaskChat);
		chatQuickNew.addEventListener('click', startNewChat);
		chatQuickNewTask.addEventListener('click', startNewTaskChat);
		chatAbort.addEventListener('click', () => emit('task:abort'));
		chatSearch.addEventListener('input', renderSessionList);
		chatRenameBtn.addEventListener('click', startTitleEdit);
		chatRetitleBtn.addEventListener('click', () => {
			if (!viewingId || busyNow() || newChat) return;
			emit('session:retitle', { sessionId: viewingId });
			chatHint.setText(viewingCurrent() ? '正在根据上下文命名…' : '正在切换会话并命名…');
			window.setTimeout(() => {
				if (String(chatHint.textContent ?? '').startsWith('正在')) chatHint.setText('');
			}, 10000);
		});
		chatBranchBtn.addEventListener('click', (event) => {
			event.stopPropagation();
			toggleBranchPop();
		});
		titleInput.addEventListener('keydown', (event) => {
			if (event.key === 'Enter') {
				event.preventDefault();
				event.stopPropagation();
				finishTitleEdit(true);
			} else if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				finishTitleEdit(false);
			}
		});
		titleInput.addEventListener('blur', () => finishTitleEdit(true));
		chatSend.addEventListener('click', sendChat);
		chatInput.addEventListener('input', autoSizeChat);
		chatInput.addEventListener('keydown', (event) => {
			if (event.key !== 'Enter' || event.isComposing) return;
			if (event.shiftKey) return;
			event.preventDefault();
			sendChat();
		});
		overlay.addEventListener('click', (event) => {
			if (event.target === overlay) closeChat();
		});
		input.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
				event.preventDefault();
				submit();
			}
		});
		api.host?.onResize?.(() => {
			if (chatOpen) autoSizeChat();
		});

		api.effect(() => {
			window.clearTimeout(draftTimer);
			window.clearTimeout(sessionsRefreshTimer);
			window.clearTimeout(transcriptRefreshTimer);
			window.clearTimeout(pendingTimer);
			window.clearTimeout(liveRenderTimer);
			dropLive();
			if (chatOpen) emit('panel:close');
			if (escapeHandler) doc.removeEventListener('keydown', escapeHandler, true);
			if (branchOutsideHandler) doc.removeEventListener('click', branchOutsideHandler, true);
			overlay.remove();
			if (globalThis[CHAT_KEY] === overlay) delete globalThis[CHAT_KEY];
		});

		if (connected) {
			api.effect(plugin.busOn(CHANNEL, 'task:state', render));
			emit('task:ping');
			pingTimer = window.setInterval(() => {
				if (connectedOnce) {
					stopPing();
					return;
				}
				emit('task:ping');
			}, 2500);
			api.effect(stopPing);
			const offlineTimer = window.setTimeout(() => {
				if (connectedOnce) return;
				stateLine.setText('灵动岛服务未运行，可在「后台服务」里启动');
				stateLine.className = 'agent-task-state is-err';
			}, 4500);
			api.effect(() => window.clearTimeout(offlineTimer));
		}
	},
};
