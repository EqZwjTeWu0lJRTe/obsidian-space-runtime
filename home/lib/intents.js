// 被动意图：配置归一与条件匹配（纯函数，方便单测/冒烟）。
// 支持的条件：FolderMatch / TagMatch / WordCount / TextSelected。

const DAY = 24 * 60 * 60 * 1000;

function num(value, fallback, min, max) {
	const n = Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.max(min, Math.min(max, n));
}

function text(value) {
	return String(value ?? '').trim();
}

function stripTag(value) {
	return text(value).replace(/^#+/, '').toLowerCase();
}

function listOf(value) {
	if (Array.isArray(value)) return value.map(text).filter(Boolean);
	if (typeof value === 'string') {
		return value
			.split(/[,，、\s]+/)
			.map(text)
			.filter(Boolean);
	}
	return [];
}

/** 字数口径：去掉空白后的字符数（中文按字，英文按字母）。 */
export function countWords(value) {
	return String(value ?? '').replace(/\s+/g, '').length;
}

function normalizeCondition(raw) {
	if (!raw || typeof raw !== 'object') return null;
	const type = text(raw.type ?? raw.kind).toLowerCase();
	if (type === 'foldermatch' || type === 'folder') {
		const value = listOf(raw.value ?? raw.folder ?? raw.path);
		if (!value.length) return null;
		return { type: 'FolderMatch', value: value.map((item) => item.replace(/^\/+|\/+$/g, '')) };
	}
	if (type === 'tagmatch' || type === 'tag') {
		const value = listOf(raw.value ?? raw.tag ?? raw.tags).map(stripTag).filter(Boolean);
		if (!value.length) return null;
		return { type: 'TagMatch', value };
	}
	if (type === 'wordcount' || type === 'words') {
		const min = num(raw.min, 0, 0, 1000000);
		const max = num(raw.max, 0, 0, 1000000);
		return { type: 'WordCount', min, max: max || 0 };
	}
	if (type === 'textselected' || type === 'selection' || type === 'selected') {
		return {
			type: 'TextSelected',
			minChars: num(raw.minChars ?? raw.min, 1, 1, 100000),
			maxChars: num(raw.maxChars ?? raw.max, 0, 0, 1000000),
			contains: text(raw.contains),
		};
	}
	return null;
}

function conditionsOf(raw) {
	if (Array.isArray(raw)) return raw.map(normalizeCondition).filter(Boolean);
	if (raw && typeof raw === 'object') {
		const out = [];
		if (raw.folder !== undefined) out.push(normalizeCondition({ type: 'FolderMatch', value: raw.folder }));
		if (raw.tag !== undefined || raw.tags !== undefined) {
			out.push(normalizeCondition({ type: 'TagMatch', value: raw.tag ?? raw.tags }));
		}
		if (raw.minWords !== undefined || raw.maxWords !== undefined || raw.wordCount !== undefined) {
			out.push(
				normalizeCondition({
					type: 'WordCount',
					min: raw.minWords ?? raw.wordCount,
					max: raw.maxWords,
				}),
			);
		}
		if (raw.selection !== undefined || raw.textSelected !== undefined) {
			const value = raw.selection ?? raw.textSelected;
			out.push(normalizeCondition({ type: 'TextSelected', ...(typeof value === 'object' ? value : {}) }));
		}
		return out.filter(Boolean);
	}
	return [];
}

function normalizeButton(raw, index, rule) {
	if (typeof raw === 'string') return { label: raw, prompt: rule.prompt || rule.message };
	if (!raw || typeof raw !== 'object') return null;
	const label = text(raw.label ?? raw.text ?? raw.name);
	if (!label) return null;
	return {
		label,
		prompt: text(raw.prompt ?? raw.text ?? '') || rule.prompt || rule.message,
		...(raw.ignore === true ? { ignore: true } : {}),
		...(index === 0 && raw.primary !== false ? { primary: true } : {}),
	};
}

/** 归一化整份配置；损坏的规则单独跳过，不影响其它规则。 */
export function normalizeIntentConfig(raw) {
	const source = raw && typeof raw === 'object' ? raw : {};
	const out = {
		enabled: source.enabled !== false,
		cooldownMs: num(source.cooldownMs, 60 * 60 * 1000, 60 * 1000, 7 * DAY),
		countdownMs: num(source.countdownMs, 10000, 3000, 60000),
		pollMs: num(source.pollMs, 1000, 400, 10000),
		maxSelectionChars: num(source.maxSelectionChars, 4000, 200, 20000),
		rules: [],
	};
	for (const [index, item] of (Array.isArray(source.rules) ? source.rules : []).entries()) {
		if (!item || typeof item !== 'object') continue;
		if (item.enabled === false) continue;
		const conditions = conditionsOf(item.conditions ?? item.when);
		if (!conditions.length) continue;
		const message = text(item.message ?? item.prompt);
		if (!message) continue;
		const id = text(item.id) || `rule-${index + 1}`;
		const rule = {
			id,
			name: text(item.name) || id,
			message,
			conditions,
			cooldownMs: num(item.cooldownMs, out.cooldownMs, 60 * 1000, 7 * DAY),
			prompt: text(item.prompt),
			buttons: [],
		};
		const buttons = (Array.isArray(item.buttons) ? item.buttons : [])
			.map((button, i) => normalizeButton(button, i, rule))
			.filter(Boolean);
		rule.buttons = buttons.length
			? buttons
			: [
					{ label: '处理', prompt: rule.prompt || message, primary: true },
					{ label: '忽略', prompt: '', ignore: true },
				];
		out.rules.push(rule);
	}
	return out;
}

/** 条件全部命中才算命中（AND）。 */
export function matchRule(rule, ctx) {
	if (!rule || !Array.isArray(rule.conditions) || !ctx) return false;
	for (const condition of rule.conditions) {
		if (!matchCondition(condition, ctx)) return false;
	}
	return true;
}

export function matchCondition(condition, ctx) {
	const path = String(ctx.path ?? '').replace(/^\/+/, '');
	if (condition.type === 'FolderMatch') {
		const folders = Array.isArray(condition.value) ? condition.value : [condition.value];
		return folders.some((folder) => {
			const value = String(folder ?? '').replace(/^\/+|\/+$/g, '');
			return value === '' || path === value || path.startsWith(`${value}/`);
		});
	}
	if (condition.type === 'TagMatch') {
		const tags = new Set((Array.isArray(ctx.tags) ? ctx.tags : []).map(stripTag).filter(Boolean));
		const wanted = Array.isArray(condition.value) ? condition.value : [condition.value];
		return wanted.some((tag) => tags.has(stripTag(tag)));
	}
	if (condition.type === 'WordCount') {
		const count = Number(ctx.wordCount) || 0;
		if (condition.min && count < condition.min) return false;
		if (condition.max && count > condition.max) return false;
		return true;
	}
	if (condition.type === 'TextSelected') {
		const selection = String(ctx.selection ?? '');
		if (selection.trim().length < condition.minChars) return false;
		if (condition.maxChars && selection.length > condition.maxChars) return false;
		if (condition.contains && !selection.includes(condition.contains)) return false;
		return true;
	}
	return false;
}

/** 填充按钮 Prompt 里的占位符。 */
export function fillTemplate(value, ctx, maxSelectionChars = 4000) {
	const textValue = String(value ?? '');
	const selection = String(ctx?.selection ?? '').slice(0, Math.max(200, Number(maxSelectionChars) || 4000));
	return textValue
		.replaceAll('{{path}}', String(ctx?.path ?? ''))
		.replaceAll('{{title}}', String(ctx?.title ?? ''))
		.replaceAll('{{folder}}', String(ctx?.folder ?? ''))
		.replaceAll('{{space}}', String(ctx?.space ?? ''))
		.replaceAll('{{wordcount}}', String(Number(ctx?.wordCount) || 0))
		.replaceAll('{{selectionLength}}', String(countWords(selection)))
		.replaceAll('{{selection}}', selection);
}

/** 冷却键：同一规则 + 同一文件；选中文本不另分键，避免同一篇笔记反复弹出。 */
export function cooldownKey(rule, ctx) {
	return `${rule?.id ?? 'rule'}|${String(ctx?.path ?? '')}`;
}
