import { errorText } from 'lib/agent/text.js';
import { INTENT_OUTCOMES } from 'lib/intents-log.js';
import { row } from '../ui.js';

export function formatAt(iso) {
	const value = String(iso ?? '');
	if (!value) return '—';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return value.slice(0, 16).replace('T', ' ');
	const pad = (n) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function timeOf(iso) {
	const date = new Date(String(iso ?? ''));
	if (Number.isNaN(date.getTime())) return '—';
	const pad = (n) => String(n).padStart(2, '0');
	const now = new Date();
	const sameDay =
		date.getFullYear() === now.getFullYear() &&
		date.getMonth() === now.getMonth() &&
		date.getDate() === now.getDate();
	const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
	return sameDay ? clock : `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}

/** 卡片顶部的时间段：同一天只写一次日期，跨天两边都带日期。 */
export function timeRangeOf(startIso, endIso) {
	const start = new Date(String(startIso ?? ''));
	const end = new Date(String(endIso ?? ''));
	if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return timeOf(startIso || endIso);
	const pad = (n) => String(n).padStart(2, '0');
	const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
	const sameDay =
		start.getFullYear() === end.getFullYear() &&
		start.getMonth() === end.getMonth() &&
		start.getDate() === end.getDate();
	return `${timeOf(startIso)} → ${sameDay ? clock(end) : timeOf(endIso)}`;
}

export function humanDuration(ms) {
	const value = Number(ms);
	if (!Number.isFinite(value) || value < 1000) return '';
	const seconds = value / 1000;
	if (seconds < 60) return `用时 ${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} 秒`;
	const minutes = Math.floor(seconds / 60);
	const rest = Math.round(seconds % 60);
	return `用时 ${minutes} 分${rest ? ` ${rest} 秒` : ''}`;
}

export function clockSeconds(iso) {
	const date = new Date(String(iso ?? ''));
	if (Number.isNaN(date.getTime())) return '—';
	const pad = (n) => String(n).padStart(2, '0');
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function fullAt(iso) {
	const date = new Date(String(iso ?? ''));
	if (Number.isNaN(date.getTime())) return String(iso ?? '—');
	const pad = (n) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
		date.getMinutes(),
	)}:${pad(date.getSeconds())}`;
}

export function durationDetail(ms) {
	const value = Number(ms);
	if (!Number.isFinite(value) || value < 0) return '';
	if (value < 1000) return `${Math.round(value)} 毫秒`;
	const seconds = value / 1000;
	if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} 秒`;
	const minutes = Math.floor(seconds / 60);
	const rest = Math.round(seconds % 60);
	return `${minutes} 分${rest ? ` ${rest} 秒` : ''}`;
}

export const NODE_TYPE_LABEL = {
	writing: '写作',
	file_open: '阅读',
	file_create: '新建',
	create_file: '新建',
	folder_create: '新建',
	create_folder: '新建',
	delete_file: '删除',
	delete_folder: '删除',
	rename_file: '重命名',
	rename_folder: '重命名',
	space_switch: '导航',
	widget_move: '整理',
	toggle_plugin: '配置',
	instruction: '提问',
};

export function prettyJson(value) {
	if (typeof value === 'string') {
		try {
			return JSON.stringify(JSON.parse(value), null, 2);
		} catch {
			return value;
		}
	}
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value ?? '');
	}
}

export const ROLE_META = {
	user: { icon: '🧑‍💻', label: '用户', name: '你' },
	agent: { icon: '🤖', label: 'Agent', name: 'Agent' },
	system: { icon: '⚙️', label: '系统', name: '系统' },
};

export const LOCATION_ICON = { file: '📄', space: '🗂️', session: '💬', anchor: '📌' };

// instruction 簇通常不带 paths；从原话里捞一个像文件路径的 token 填到元数据右侧。
export const PATH_PATTERN =
	/(?:[\w一-龥.-]+\/)+[\w一-龥.-]+\.(?:md|canvas|json|js|css|html|png|jpe?g|webp|pdf|txt)\b/i;

export function guessPath(text) {
	const value = String(text ?? '');
	const matched = value.match(PATH_PATTERN);
	if (!matched) return '';
	const index = matched.index ?? 0;
	if (value.slice(Math.max(0, index - 3), index).includes('://')) return '';
	return matched[0];
}

// 事件簇的动作取最高优先级节点，避免一条记录里「读文件」抢掉「发起提问」。
export const CLUSTER_ACTIONS = {
	instruction: { text: '💬 发起提问', cls: 'is-ask' },
	writing: { text: '✏️ 修改笔记', cls: 'is-write' },
	file_create: { text: '📝 新建笔记', cls: 'is-create' },
	create_file: { text: '📝 新建笔记', cls: 'is-create' },
	folder_create: { text: '📁 新建文件夹', cls: 'is-create' },
	create_folder: { text: '📁 新建文件夹', cls: 'is-create' },
	delete_file: { text: '🗑️ 删除文件', cls: 'is-danger' },
	delete_folder: { text: '🗑️ 删除文件夹', cls: 'is-danger' },
	rename_file: { text: '🏷️ 重命名文件', cls: 'is-write' },
	rename_folder: { text: '🏷️ 重命名文件夹', cls: 'is-write' },
	widget_move: { text: '🧩 调整布局', cls: 'is-config' },
	file_open: { text: '📖 阅读笔记', cls: 'is-read' },
	space_switch: { text: '🚶 切换空间', cls: 'is-nav' },
	toggle_plugin: { text: '⚙️ 修改配置', cls: 'is-config' },
};

export const CLUSTER_ACTION_ORDER = [
	'instruction',
	'writing',
	'file_create',
	'create_file',
	'folder_create',
	'create_folder',
	'delete_file',
	'delete_folder',
	'rename_file',
	'rename_folder',
	'widget_move',
	'file_open',
	'space_switch',
	'toggle_plugin',
];

export function clusterAction(item) {
	const types = new Set((Array.isArray(item?.nodes) ? item.nodes : []).map((node) => node?.type));
	for (const type of CLUSTER_ACTION_ORDER) {
		if (types.has(type)) return CLUSTER_ACTIONS[type];
	}
	const tags = Array.isArray(item?.tags) ? item.tags : [];
	if (tags.includes('提问')) return CLUSTER_ACTIONS.instruction;
	if (tags.includes('导航')) return CLUSTER_ACTIONS.space_switch;
	if (tags.includes('删除')) return CLUSTER_ACTIONS.delete_file;
	return { text: '📌 记录行为', cls: 'is-muted' };
}

// 不解析 Markdown，只给用户原文里的标签、双链和代码加记号笔底纹。
export const HIGHLIGHT_PATTERN =
	/(`{3}[\s\S]*?`{3}|`[^`\n]+`|!?\[\[[^\]]+\]\]|#[^\s#，。；、：！？()（）[\]【】"'“”]+)/g;

export function fillHighlighted(parent, text, cls) {
	const value = String(text ?? '');
	const box = parent.createDiv({ cls });
	if (!value) {
		box.setText('（空）');
		return box;
	}
	let last = 0;
	for (const match of value.matchAll(HIGHLIGHT_PATTERN)) {
		const index = match.index ?? 0;
		if (index > last) box.createSpan({ text: value.slice(last, index) });
		const token = match[0];
		const kind = token.startsWith('`')
			? 'is-code'
			: token.startsWith('[[') || token.startsWith('![')
				? 'is-link'
				: 'is-tag';
		box.createSpan({ cls: `sr-mem-hl ${kind}`, text: token });
		last = index + token.length;
	}
	if (last < value.length) box.createSpan({ text: value.slice(last) });
	return box;
}

export function shortText(value, limit = 160) {
	const text = String(value ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function argPath(args) {
	const value = String(args ?? '');
	try {
		const parsed = JSON.parse(value);
		if (parsed && typeof parsed === 'object') return String(parsed.path ?? '');
	} catch {
		/* 截断后的 JSON 可能不合法，退回正则 */
	}
	const matched = value.match(/"path"\s*:\s*"([^"]+)"/);
	return matched ? matched[1] : '';
}

export function instructionText(item) {
	const nodes = Array.isArray(item.nodes) ? item.nodes : [];
	const node = nodes.find((entry) => entry?.type === 'instruction' && entry.text);
	const raw = String(node?.text ?? '')
		.replace(/^提问[：:]\s*/, '')
		.trim();
	if (raw) return raw;
	return String(item.summary ?? '')
		.replace(/^提问[：:]\s*/, '')
		.trim();
}

/* ---------------- 任务卷宗（Agent 收尾反思的合成文本） ---------------- */
// 旧版会把 <task_dossier> 当成用户提问记进用户轨；数据已在入口堵住，
// 这里再把历史记录里残留的卷宗渲染成结构化区块，避免整段标签裸奔。
export const INTERNAL_TEXT_PREFIXES = ['<task_dossier>'];

export function isInternalText(value) {
	const text = String(value ?? '').trimStart();
	return INTERNAL_TEXT_PREFIXES.some((prefix) => text.startsWith(prefix));
}

export function isInternalCluster(item) {
	// 只看指令节点的正文：工具节点带路径不算用户说过话，否则夹着文件操作的
	// 旧卷宗簇会漏过过滤，把 <task_dossier> 原样摆回列表。
	const nodes = Array.isArray(item?.nodes) ? item.nodes : [];
	const texts = nodes
		.filter((node) => node?.type === 'instruction')
		.map((node) => String(node?.text ?? '').trim())
		.filter(Boolean);
	if (texts.length) return texts.every((text) => isInternalText(text));
	return isInternalText(instructionText(item));
}

export function parseDossierStep(line) {
	const cleaned = String(line ?? '')
		.trim()
		.replace(/^\d+\.\s*/, '')
		.replace(/^[-·]\s*/, '');
	const match = cleaned.match(
		/^\[(.*?)\]\s*→\s*([^()（）\s]+)(?:[（(]([^）)]*)[）)])?\s*→\s*(成功|失败)(?:[（(]([^）)]*)[）)])?/,
	);
	if (!match) return { raw: cleaned };
	return {
		reason: String(match[1] ?? '').trim(),
		tool: String(match[2] ?? '').trim(),
		target: String(match[3] ?? '').trim(),
		ok: match[4] === '成功',
		meta: String(match[5] ?? '').trim(),
	};
}

const DOSSIER_OPEN = '<task_dossier>';
const DOSSIER_CLOSE = '</task_dossier>';

export function parseDossier(value) {
	const source = String(value ?? '');
	const start = source.indexOf(DOSSIER_OPEN);
	if (start < 0) return null;
	const end = source.indexOf(DOSSIER_CLOSE, start + DOSSIER_OPEN.length);
	if (end < 0) return null;
	const data = {
		goal: '',
		plan: [],
		reply: '',
		space: '',
		file: '',
		changes: [],
		steps: [],
		declaredSteps: 0,
		errors: [],
	};
	let section = '';
	for (const rawLine of source.slice(start + DOSSIER_OPEN.length, end).split('\n')) {
		const line = rawLine.trim();
		if (!line) continue;
		const goal = line.match(/^任务目标[：:]\s*(.*)$/);
		if (goal) {
			data.goal = goal[1].trim();
			section = '';
			continue;
		}
		const plan = line.match(/^初始计划[：:]\s*(.*)$/);
		if (plan) {
			section = 'plan';
			if (plan[1].trim()) data.plan.push(plan[1].trim());
			continue;
		}
		const reply = line.match(/^最终回复(?:（节选）|\(节选\))?[：:]\s*(.*)$/);
		if (reply) {
			data.reply = reply[1].trim();
			section = '';
			continue;
		}
		const env = line.match(/^环境[：:]\s*(.*)$/);
		if (env) {
			const rest = env[1].trim();
			const pair = rest.match(/^空间\s*(.*?)\s*·\s*文件\s*(.*)$/);
			if (pair) {
				data.space = pair[1].trim();
				data.file = pair[2].trim();
			} else {
				data.space = rest;
			}
			section = '';
			continue;
		}
		const changes = line.match(/^最近环境变化[：:]\s*(.*)$/);
		if (changes) {
			data.changes = changes[1]
				.split('→')
				.map((part) => part.trim())
				.filter(Boolean);
			section = '';
			continue;
		}
		const trace = line.match(/^执行轨迹[（(]\s*(\d+)\s*步\s*[）)][：:]?$/);
		if (trace) {
			data.declaredSteps = Number(trace[1]) || 0;
			section = 'trace';
			continue;
		}
		if (/^工具报错[：:]?$/.test(line)) {
			section = 'errors';
			continue;
		}
		if (section === 'plan') {
			data.plan.push(line.replace(/^[-·]\s*/, ''));
			continue;
		}
		if (section === 'trace') {
			data.steps.push(parseDossierStep(line));
			continue;
		}
		if (section === 'errors') {
			data.errors.push(line.replace(/^[-·]\s*/, ''));
		}
	}
	return {
		data,
		before: source.slice(0, start).trim(),
		after: source.slice(end + DOSSIER_CLOSE.length).trim(),
	};
}

export function renderDossier(parent, parsed) {
	if (!parsed) return false;
	if (parsed.before) parent.createDiv({ cls: 'sr-mem-dossier-lead', text: parsed.before });
	const { data } = parsed;
	const box = parent.createDiv({ cls: 'sr-mem-dossier' });
	const head = box.createDiv({ cls: 'sr-mem-dossier-head' });
	head.createSpan({ cls: 'sr-mem-dossier-title', text: '任务卷宗' });
	const stepCount = data.declaredSteps || data.steps.length;
	if (stepCount) {
		head.createSpan({ cls: 'sr-mem-dossier-chip', text: `${stepCount} 步` });
	}
	const kv = (label, render) => {
		const line = box.createDiv({ cls: 'sr-mem-dossier-row' });
		line.createDiv({ cls: 'sr-mem-dossier-key', text: label });
		const value = line.createDiv({ cls: 'sr-mem-dossier-value' });
		render(value);
	};
	if (data.goal) kv('任务目标', (value) => value.setText(data.goal));
	if (data.plan.length) {
		kv('初始计划', (value) => {
			const list = value.createDiv({ cls: 'sr-mem-dossier-list' });
			for (const item of data.plan) list.createDiv({ cls: 'sr-mem-dossier-item', text: item });
		});
	}
	if (data.reply) kv('最终回复', (value) => value.setText(data.reply));
	if (data.space || data.file) {
		kv('环境', (value) => {
			const chips = value.createDiv({ cls: 'sr-mem-env' });
			if (data.space) chips.createSpan({ cls: 'sr-mem-env-chip', text: `空间 ${data.space}` });
			if (data.file) chips.createSpan({ cls: 'sr-mem-env-chip', text: `文件 ${data.file}` });
		});
	}
	if (data.changes.length) {
		kv('环境变化', (value) => {
			const line = value.createDiv({ cls: 'sr-mem-dossier-changes' });
			data.changes.forEach((change, index) => {
				if (index) line.createSpan({ cls: 'sr-mem-dossier-arrow', text: '→' });
				line.createSpan({ cls: 'sr-mem-env-chip', text: change });
			});
		});
	}
	if (data.steps.length) {
		kv('执行轨迹', (value) => {
			const list = value.createDiv({ cls: 'sr-mem-trace' });
			data.steps.forEach((step, index) => {
				if (step.raw) {
					list.createDiv({ cls: 'sr-mem-dossier-item', text: step.raw });
					return;
				}
				const row = list.createDiv({ cls: 'sr-mem-trace-row' });
				row.createSpan({ cls: 'sr-mem-trace-index', text: `${index + 1}.` });
				if (step.reason) {
					const reason = row.createSpan({ cls: 'sr-mem-trace-reason', text: step.reason });
					reason.setAttribute('title', step.reason);
				}
				row.createSpan({ cls: 'sr-mem-trace-arrow', text: '→' });
				row.createSpan({ cls: 'sr-mem-trace-tool', text: step.tool });
				if (step.target) {
					const target = row.createSpan({ cls: 'sr-mem-trace-target', text: `(${step.target})` });
					target.setAttribute('title', step.target);
				}
				row.createSpan({
					cls: `sr-mem-trace-status ${step.ok ? 'is-ok' : 'is-bad'}`.trim(),
					text: step.ok ? '✓' : '✕',
				});
				if (step.meta) row.createSpan({ cls: 'sr-mem-trace-meta', text: step.meta });
			});
		});
	}
	if (data.errors.length) {
		kv('工具报错', (value) => {
			const list = value.createDiv({ cls: 'sr-mem-dossier-list' });
			for (const item of data.errors) {
				list.createDiv({ cls: 'sr-mem-dossier-item is-bad', text: item });
			}
		});
	}
	if (parsed.after) parent.createDiv({ cls: 'sr-mem-dossier-lead', text: parsed.after });
	return true;
}

export function sameText(left, right) {
	const flatLeft = String(left ?? '').replace(/\s+/g, ' ').trim();
	const flatRight = String(right ?? '').replace(/\s+/g, ' ').trim();
	if (!flatLeft || !flatRight) return false;
	return flatLeft === flatRight || flatRight.startsWith(flatLeft) || flatLeft.startsWith(flatRight);
}

export function renderClusterRow(item) {
	const paths = Array.isArray(item.paths) ? item.paths.filter(Boolean) : [];
	const spaces = Array.isArray(item.spaces) ? item.spaces.filter(Boolean) : [];
	const text = instructionText(item) || '（未概括）';
	const guessed = paths[0] ? '' : guessPath(text);
	const location = paths[0] || guessed || spaces[0] || '';
	return {
		key: `c:${item.clusterId || item.at}`,
		kind: 'cluster',
		role: 'user',
		raw: item,
		time: timeOf(item.endAt || item.at),
		title: formatAt(item.endAt || item.at),
		text,
		action: clusterAction(item),
		location,
		locationKind: paths[0] || guessed ? 'file' : spaces[0] ? 'space' : '',
		locationTitle: paths.length ? paths.join('\n') : guessed || spaces[0] || '',
		tags: item.isMajor ? [{ text: '重大', cls: 'is-major', raw: true }] : [],
		weight: Number(item.weight ?? 0.5),
	};
}

export const TASK_STATUS = {
	success: { label: '完成', cls: 'is-ok' },
	failed: { label: '失败', cls: 'is-bad' },
	aborted: { label: '中止', cls: 'is-muted' },
};

export const TASK_ACTION = {
	success: { text: '✅ 完成任务', cls: 'is-ok' },
	failed: { text: '❌ 任务失败', cls: 'is-bad' },
	aborted: { text: '⏹️ 任务中止', cls: 'is-muted' },
};

/** 被动意图的三种触发入口；新增入口时同时补这里和 passive-intents.js。 */
export const INTENT_ENTRY = {
	'file-open': { icon: '📂', label: '打开文件', desc: '打开、新建或从最近文件进入时评估；同一规则按「规则 + 文件」冷却。' },
	'leaf-change': { icon: '🗂️', label: '切换标签', desc: '在标签页或分栏之间切换、焦点回到编辑器时评估；与打开文件共用一次去抖。' },
	selection: { icon: '✍️', label: '选中文字', desc: '拖选结束后连续两次轮询读到同一段才评估，避免选择过程中反复弹出。' },
	event: { icon: '📂', label: '打开 / 切换', desc: '旧记录：未区分打开文件与切换标签。' },
};

export const TRIGGER_KIND = {
	'passive-intent': '被动意图',
	environment: '环境触发',
	manual: '用户输入',
	background: '后台服务',
};

export const SOURCE_LABEL = {
	user: '用户输入',
	agent: 'Agent',
	background: '后台服务',
	environment: '环境触发',
};

export function triggerEntryOf(trigger) {
	return trigger?.entry ? INTENT_ENTRY[trigger.entry] ?? null : null;
}

/**
 * 原始事实仍按 task_start / task_end 各一行落盘；列表里按 taskId 合成一条，
 * 开局的目标与计划挂在收尾记录上，避免同一任务出现两张卡片。
 * distilled（演化完成标记）与 tool 等非任务事实不进 Agent 轨，否则会被
 * renderAgentRow 当成工具调用，出现「调用 工具 · 工具执行失败」的假卡片。
 */
export function mergeAgentTasks(rows) {
	const list = Array.isArray(rows) ? rows : [];
	const slots = new Map();
	const ordered = [];
	for (const row of list) {
		const type = row?.type;
		if (type !== 'task_start' && type !== 'task_end') continue;
		if (!row.taskId) {
			ordered.push(row);
			continue;
		}
		const taskId = String(row.taskId);
		let slot = slots.get(taskId);
		if (!slot) {
			slot = { __slot: true, taskId };
			slots.set(taskId, slot);
			ordered.push(slot);
		}
		if (type === 'task_end') slot.end = row;
		else slot.start = row;
	}
	return ordered.map((item) => {
		if (!item || item.__slot !== true) return item;
		const start = item.start;
		const end = item.end;
		if (!start || !end) return start || end;
		return {
			...start,
			...end,
			threadId: start.threadId || end.threadId || start.sessionId || end.sessionId || '',
			goal: start.goal || end.goal,
			plan: start.plan || end.plan,
			planItems: start.planItems || end.planItems,
			difficulty: start.difficulty || end.difficulty,
			environment: end.environment || start.environment,
			snapshots: (end.snapshots?.length ? end.snapshots : start.snapshots) || [],
			startedAt: start.at,
			endedAt: end.at,
			merged: true,
		};
	});
}

export const AGENT_TOOL_LABEL = {
	readFile: '读取文件',
	writeFile: '写入文件',
	editFile: '编辑文件',
	listFiles: '浏览目录',
	searchFiles: '搜索文件',
	readCurrentNote: '读取当前笔记',
	appendToNote: '追加笔记',
	findBestMatch: '匹配笔记',
	askApproval: '请求确认',
	task_start: '登记任务',
	task_end: '收尾反思',
};

export function planLinesOf(item) {
	if (Array.isArray(item?.planItems) && item.planItems.length) {
		return item.planItems.map((line) => String(line ?? '').trim()).filter(Boolean);
	}
	const text = String(item?.plan ?? '').trim();
	if (!text) return [];
	return text
		.split(/[；;\n]/)
		.map((line) => line.trim())
		.filter(Boolean);
}

export const EVOLUTION_LABELS = {
	tool_issue: '工具不足',
	suggested_tool: '新工具建议',
	environment: '环境限制',
};

export function evolutionItemsOf(item) {
	const list = Array.isArray(item?.evolutionFeedback) ? item.evolutionFeedback : [];
	const out = [];
	for (const raw of list) {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
		const type = EVOLUTION_LABELS[raw.type] ? raw.type : 'tool_issue';
		const name = String(raw.name ?? '').trim();
		const tool = String(raw.tool ?? '').trim();
		const purpose = String(raw.purpose ?? '').trim();
		const parameters = String(raw.parameters ?? '').trim();
		const detail = String(raw.detail ?? '').trim();
		if (!name && !tool && !purpose && !detail) continue;
		out.push({ type, label: EVOLUTION_LABELS[type], name: name || tool, purpose, parameters, detail });
		if (out.length >= 12) break;
	}
	return out;
}

export function appendDiff(parent, diff) {
	if (!diff || (!diff.added && !diff.removed)) return;
	const pre = parent.createEl('pre', { cls: 'sr-mem-diff' });
	const lines = String(diff.snippet ?? '').split('\n').filter((line) => line !== '');
	for (const line of lines.slice(0, 10)) {
		const cls = line.startsWith('+') ? 'is-add' : line.startsWith('-') ? 'is-del' : 'is-ctx';
		pre.createSpan({ cls: `sr-mem-diff-line ${cls}`, text: line });
	}
}

function tokenShort(value) {
	const num = Math.max(0, Number(value) || 0);
	if (!num) return '';
	if (num >= 1000000) return `${(num / 1000000).toFixed(1)}m`;
	if (num >= 1000) return `${(num / 1000).toFixed(num >= 100000 ? 0 : 1)}k`;
	return String(Math.round(num));
}

function usageShort(usage) {
	if (!usage || typeof usage !== 'object') return '';
	const total = Number(usage.total) || (Number(usage.prompt) || 0) + (Number(usage.completion) || 0);
	const text = tokenShort(total);
	return text ? `${text} tokens` : '';
}

function errorCountOf(item) {
	if (Array.isArray(item?.errors)) {
		return item.errors.filter((entry) => entry && (entry.tag || entry.detail)).length;
	}
	return errorText(item?.errors ?? item?.errorText) ? 1 : 0;
}

// 反思常是一整段：编号「1. 2.」和「一是 / 二是」都挤在同一行，直接铺开就是一面墙。
// 这里只做「断开」，不改写任何字；断点保留在句号 / 分号 / 冒号之后，避免切碎句子。
const REFLECTION_MARKER = '(?:\\d{1,2}[.、)）]|[(（]\\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩]|[一二三四五六七八九十]是)';

export function splitReflectionItems(value) {
	const text = String(value ?? '').replace(/\r\n?/g, '\n').trim();
	if (!text) return [];
	const broken = text
		.replace(new RegExp(`(^|[。；！？：:\\n])\\s*(?=${REFLECTION_MARKER}\\s*)`, 'g'), '$1\n')
		.replace(new RegExp(`\\s+(?=${REFLECTION_MARKER}\\s)`, 'g'), '\n')
		// 句号后紧跟「规则层面：」这类短小标题时也另起一条。
		.replace(/([。；])\s*(?=[^：:。；！？\n]{2,14}[：:]\s*\S)/g, '$1\n');
	const lines = broken
		.split(/\n+/)
		.map((line) => line.trim().replace(new RegExp(`^${REFLECTION_MARKER}\\s*`), '').trim())
		.filter(Boolean);
	const merged = [];
	for (const line of lines) {
		// 「不足有三：」单独成行时并入下一条，避免只剩一个冒号。
		if (merged.length && /[：:]$/.test(merged[merged.length - 1])) merged[merged.length - 1] += line;
		else merged.push(line);
	}
	return merged;
}

/** 反思拆成「总起句 / 分点」；自动收尾不算反思点。 */
export function reflectionParts(value) {
	const text = String(value ?? '').trim();
	if (!text) return { auto: false, intro: '', items: [] };
	const auto = /^(?:自动收尾|轻量问答)[：:]/.test(text);
	const body = auto ? text.replace(/^(?:自动收尾|轻量问答)[：:]\s*/, '') : text;
	const items = splitReflectionItems(body);
	let intro = '';
	if (items.length > 1 && items[0].length <= 16 && /[。！？，]$/.test(items[0])) intro = items.shift();
	return { auto, intro, items };
}

/** 卡片上的「反思 N」：只数分点，自动收尾与总起句不计。 */
function reflectionCountOf(item) {
	const text = String(item?.reflection ?? '').trim();
	if (!text) return 0;
	const parts = reflectionParts(text);
	return parts.auto ? 0 : parts.items.length;
}

function feedbackCounts(item) {
	const list = Array.isArray(item?.evolutionFeedback) ? item.evolutionFeedback : [];
	let tools = 0;
	let environment = 0;
	for (const entry of list) {
		if (!entry || typeof entry !== 'object') continue;
		if (entry.type === 'environment') environment += 1;
		else tools += 1;
	}
	return { tools, environment };
}

function stat(text, title, tone = '') {
	return { text, title, tone };
}

/** 线程 ID 常是 UUID；卡片只留尾部，完整值放 tooltip。 */
function shortThread(value) {
	const text = String(value ?? '').trim();
	if (!text) return '';
	return text.length > 14 ? `…${text.slice(-8)}` : text;
}

/** 卡片只留一眼能判断的信息：状态、需求、结果与关键计数；其余细节交给详情弹窗。 */
function taskCardStats(item) {
	const stats = [];
	const thread = String(item.threadId ?? '').trim();
	if (thread && thread !== String(item.sessionId ?? '').trim()) {
		stats.push(stat(`线程 ${shortThread(thread)}`, `线程：${thread}`));
	}
	const usage = usageShort(item.usage);
	if (usage) stats.push(stat(usage, 'Token 用量（输入 + 输出）'));
	const tools = Array.isArray(item.toolsUsed) ? item.toolsUsed.length : 0;
	if (tools) stats.push(stat(`工具 ${tools}`, `使用 ${tools} 种工具`));
	const reflections = reflectionCountOf(item);
	if (reflections) stats.push(stat(`反思 ${reflections}`, '收尾反思条数'));
	const feedback = feedbackCounts(item);
	if (feedback.tools) stats.push(stat(`建议 ${feedback.tools}`, `工具改进建议 ${feedback.tools} 条`));
	if (feedback.environment) stats.push(stat(`环境 ${feedback.environment}`, `环境问题 ${feedback.environment} 条`));
	const errors = errorCountOf(item);
	if (errors) stats.push(stat(`错误 ${errors}`, '记录的错误条数', 'bad'));
	return stats;
}

export function renderAgentRow(item) {
	const time = timeOf(item.at);
	const title = formatAt(item.at);
	if (item.merged) {
		const startedAt = item.startedAt || item.at;
		const endedAt = item.endedAt || item.at;
		const goal = String(item.goal ?? '').trim();
		const summary = String(item.summary ?? '').trim();
		const guessed = guessPath(summary || goal);
		return {
			key: `a:${item.taskId || `${startedAt}:${endedAt}`}:task`,
			kind: 'agent',
			role: 'agent',
			raw: item,
			time: timeRangeOf(startedAt, endedAt),
			title: endedAt !== startedAt ? `${formatAt(startedAt)} → ${formatAt(endedAt)}` : formatAt(startedAt),
			text: goal || summary || '（未命名任务）',
			sub: goal && summary && !sameText(summary, goal) ? shortText(summary, 180) : '',
			location: guessed,
			locationKind: guessed ? 'file' : '',
			locationTitle: guessed,
			action: TASK_ACTION[item.status] ?? TASK_ACTION.failed,
			meta: humanDuration(item.durationMs),
			stats: taskCardStats(item),
			tags: [],
			weight: Number(item.weight ?? 0.5),
		};
	}
	if (item.type === 'task_start') {
		const difficulty = item.difficulty && item.difficulty !== '未知' ? item.difficulty : '';
		const goal = String(item.goal ?? '').trim() || '（未命名任务）';
		const plan = planLinesOf(item);
		const guessed = guessPath(goal);
		const stats = [];
		if (difficulty) stats.push(stat(`难度 ${difficulty}`, '任务难度'));
		if (plan.length) stats.push(stat(`计划 ${plan.length} 步`, `计划共 ${plan.length} 步`));
		return {
			key: `a:${item.taskId || item.at}:start`,
			kind: 'agent',
			role: 'agent',
			raw: item,
			time,
			title,
			text: goal,
			sub: plan.length ? `计划：${plan.map((line) => line.trim()).join('；')}` : '',
			location: guessed,
			locationKind: guessed ? 'file' : '',
			locationTitle: guessed,
			action: { text: '🚀 开始任务', cls: 'is-agent' },
			stats,
			tags: [],
			weight: Number(item.weight ?? 0.5),
		};
	}
	if (item.type === 'task_end') {
		const goal = String(item.goal ?? '').trim();
		const summary = String(item.summary ?? '').trim() || '（无摘要）';
		const guessed = guessPath(summary);
		return {
			key: `a:${item.taskId || item.at}:end`,
			kind: 'agent',
			role: 'agent',
			raw: item,
			time,
			title,
			text: summary,
			sub: goal && !sameText(summary, goal) ? shortText(goal, 180) : '',
			location: guessed,
			locationKind: guessed ? 'file' : '',
			locationTitle: guessed,
			action: TASK_ACTION[item.status] ?? TASK_ACTION.failed,
			meta: humanDuration(item.durationMs),
			stats: taskCardStats(item),
			tags: [],
			weight: Number(item.weight ?? 0.5),
		};
	}
	const path = argPath(item.args);
	const result = shortText(item.result, 300);
	return {
		key: `a:${item.traceId || item.at}:${item.tool || 'tool'}`,
		kind: 'agent',
		role: 'agent',
		raw: item,
		time,
		title,
		text: result || `调用 ${item.tool || '工具'}`,
		action: { text: `🔧 调用 ${item.tool || '工具'}`, cls: 'is-tool' },
		location: path,
		locationKind: path ? 'file' : '',
		locationTitle: path,
		meta: humanDuration(item.durationMs),
		tags: item.ok ? [] : [{ text: '失败', cls: 'is-bad', raw: true }],
		weight: Number(item.weight ?? 0.5),
	};
}

export function renderIntentRow(item) {
	const outcome = INTENT_OUTCOMES[item.outcome] ?? INTENT_OUTCOMES.pending;
	const size = item.selectionLength
		? `已选 ${item.selectionLength} 字`
		: item.wordCount
			? `${item.wordCount} 字`
			: '';
	const chosen = item.action ? `选择「${item.action}」` : '';
	const entry = INTENT_ENTRY[item.source] ?? null;
	return {
		key: `i:${item.id}`,
		kind: 'intent',
		role: 'system',
		raw: item,
		time: timeOf(item.shownAt),
		title: formatAt(item.shownAt),
		text: item.message || '（无提示文案）',
		action: { text: `${outcome.icon} ${outcome.label}`, cls: outcome.cls },
		meta: [item.name, entry?.label, size, chosen].filter(Boolean).join(' · '),
		note: item.resolvedAt ? `处理于 ${formatAt(item.resolvedAt)}` : '',
		location: item.path || item.folder || item.space || '',
		locationKind: item.path ? 'file' : item.space ? 'space' : '',
		locationTitle: item.path || item.folder || item.space || '',
		tags: [
			...(Array.isArray(item.tags) ? item.tags : []).map((tag) => ({ text: tag, cls: 'is-tag', raw: false })),
			item.countdownMs
				? { text: `${Math.round(item.countdownMs / 1000)} 秒倒计时`, cls: 'is-muted', raw: true }
				: null,
		].filter(Boolean),
		weight: 0.5,
	};
}

export function cooldownText(ms) {
	const minutes = Math.round(Number(ms) / 60000);
	if (!Number.isFinite(minutes) || minutes <= 0) return '—';
	if (minutes < 60) return `${minutes} 分钟`;
	const hours = minutes / 60;
	return Number.isInteger(hours) ? `${hours} 小时` : `${hours.toFixed(1)} 小时`;
}

export function conditionText(condition) {
	const list = (value) => (Array.isArray(value) ? value : [value]).filter(Boolean).join('、');
	switch (condition?.type) {
		case 'FolderMatch':
			return `目录在 ${list(condition.value)}`;
		case 'TagMatch':
			return `标签含 ${(Array.isArray(condition.value) ? condition.value : [condition.value])
				.filter(Boolean)
				.map((tag) => `#${tag}`)
				.join('、')}`;
		case 'WordCount':
			if (condition.min && condition.max) return `字数 ${condition.min}–${condition.max}`;
			if (condition.min) return `字数 ≥ ${condition.min}`;
			if (condition.max) return `字数 ≤ ${condition.max}`;
			return '字数不限';
		case 'TextSelected':
			if (condition.minChars && condition.maxChars) return `选中 ${condition.minChars}–${condition.maxChars} 字`;
			if (condition.minChars) return `选中 ≥ ${condition.minChars} 字`;
			if (condition.maxChars) return `选中 ≤ ${condition.maxChars} 字`;
			return '选中文字';
		default:
			return String(condition?.type ?? '未知条件');
	}
}

export function renderEvolutionRow(item) {
	const time = timeOf(item.at);
	const title = formatAt(item.at);
	if (item.type === 'evolution_error') {
		return {
			key: `e:${item.traceId || item.at}`,
			kind: 'evolution',
			role: 'system',
			raw: item,
			time,
			title,
			text: shortText(item.error, 300) || '（无错误信息）',
			action: { text: '⚠️ 演化失败', cls: 'is-bad' },
			meta: item.source === 'auto' ? '自动演化' : item.source || '',
			tags: [],
			location: item.path || '',
			locationKind: item.path ? 'file' : '',
			locationTitle: item.path || '',
		};
	}
	return {
		key: `e:${item.traceId || item.at}`,
		kind: 'evolution',
		role: 'system',
		raw: item,
		time,
		title,
		text: String(item.summary ?? '').trim() || `${item.level || '—'} 已更新`,
		action: { text: '🧬 更新认知', cls: 'is-evolve' },
		meta: shortText(
			[
				item.reason && item.reason !== item.source ? item.reason : '',
				humanDuration(item.ms),
			]
				.filter(Boolean)
				.join(' · '),
			200,
		),
		tags: [
			item.level ? { text: item.level, cls: 'is-tag', raw: true } : null,
			item.version != null ? { text: `v${item.version}`, cls: 'is-muted', raw: true } : null,
		].filter(Boolean),
		location: item.path || '',
		locationKind: item.path ? 'file' : '',
		locationTitle: item.path || '',
	};
}

export function renderGatekeeperRow(item) {
	const time = timeOf(item.at);
	const title = formatAt(item.at);
	return {
		key: `g:${item.traceId || item.at}`,
		kind: 'gatekeeper',
		role: 'system',
		raw: item,
		time,
		title,
		text: item.error
			? shortText(item.error, 240)
			: item.reason ||
				shortText(item.preview, 240) ||
				(item.is_major ? '判定为重大认知变化' : '判定为普通事件'),
		action: item.error ? { text: '⚠️ 判定失败', cls: 'is-bad' } : { text: '🧭 门卫判定', cls: 'is-ask' },
		meta: item.error ? '' : item.model || '',
		tags: [
			{
				text: item.is_major ? '重大' : '普通',
				cls: item.is_major ? 'is-major' : 'is-muted',
				raw: true,
			},
		],
		location: item.path || '',
		locationKind: item.path ? 'file' : '',
		locationTitle: item.path || '',
		weight: Number(item.weight ?? 0.5),
	};
}
export function clone(value) {
	try {
		return JSON.parse(JSON.stringify(value));
	} catch {
		return value;
	}
}

export function weightsToText(weights) {
	return Object.entries(weights ?? {})
		.map(([prefix, weight]) => `${prefix}=${weight}`)
		.join('\n');
}

export function parseWeights(text) {
	const out = {};
	for (const line of String(text ?? '').split('\n')) {
		const raw = line.trim();
		if (!raw || raw.startsWith('#')) continue;
		const eq = raw.lastIndexOf('=');
		if (eq <= 0) continue;
		const prefix = raw.slice(0, eq).trim().replace(/^\/+|\/+$/g, '');
		const value = Number(raw.slice(eq + 1).trim());
		if (prefix && Number.isFinite(value)) out[prefix] = value;
	}
	return out;
}

export function passwordInput(parent, label, desc, value, onchange) {
	const control = row(parent, label, desc);
	const input = control.createEl('input', { cls: 'sr-input' });
	input.type = 'password';
	input.value = value ?? '';
	input.autocomplete = 'off';
	input.addEventListener('change', () => onchange(input.value.trim()));
	return input;
}
