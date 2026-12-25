// 被动意图的路径、日志归一与结果文案。
// 后台服务只管写；设置页只读同一份 JSON，避免两处各维护一套格式。

import { homeDir, readJsonFile } from './memory/paths.js';

/** 日志上限：足够回看最近几周，也不让单文件无限增长。 */
export const INTENT_LOG_LIMIT = 160;

const LOG_VERSION = 1;

export const INTENT_OUTCOMES = {
	pending: { label: '等待处理', cls: 'is-ask', icon: '⏳' },
	accepted: { label: '已处理', cls: 'is-ok', icon: '✅' },
	ignored: { label: '已忽略', cls: 'is-muted', icon: '🙈' },
	timeout: { label: '超时忽略', cls: 'is-muted', icon: '⌛' },
	busy: { label: 'Agent 忙未展示', cls: 'is-muted', icon: '🤖' },
	navigated: { label: '切换后收起', cls: 'is-nav', icon: '🚶' },
	interrupted: { label: '中断', cls: 'is-muted', icon: '⏹️' },
	superseded: { label: '被后续替换', cls: 'is-muted', icon: '↪️' },
};

export function intentConfigPath(app) {
	return `${homeDir(app)}/system/passive-intents.json`;
}

export function intentStatePath(app) {
	return `${homeDir(app)}/system/data/passive-intent-state.json`;
}

export function intentLogPath(app) {
	return `${homeDir(app)}/system/data/passive-intent-log.json`;
}

function text(value) {
	return String(value ?? '').trim();
}

function count(value) {
	return Math.max(0, Number(value) || 0);
}

function buttonOf(raw) {
	if (!raw || typeof raw !== 'object') return null;
	const label = text(raw.label);
	if (!label) return null;
	return { label, ignore: raw.ignore === true };
}

export function normalizeIntentOutcome(value) {
	const key = text(value);
	return INTENT_OUTCOMES[key] ? key : 'pending';
}

/** 损坏或旧格式的日志一律归一成可展示的空壳，不让设置页读挂。 */
export function normalizeIntentLog(raw) {
	const source = raw && typeof raw === 'object' ? raw : {};
	const entries = [];
	for (const item of Array.isArray(source.entries) ? source.entries : []) {
		if (!item || typeof item !== 'object') continue;
		const shownAt = text(item.shownAt ?? item.at);
		const message = text(item.message);
		if (!shownAt && !message) continue;
		entries.push({
			id: text(item.id) || `${shownAt}-${entries.length}`,
			key: text(item.key),
			ruleId: text(item.ruleId ?? item.rule),
			name: text(item.name) || text(item.ruleId ?? item.rule) || '规则',
			message,
			path: text(item.path),
			title: text(item.title),
			folder: text(item.folder),
			space: text(item.space),
			tags: Array.isArray(item.tags) ? item.tags.map(text).filter(Boolean) : [],
			wordCount: count(item.wordCount),
			selectionLength: count(item.selectionLength),
			source: text(item.source),
			countdownMs: count(item.countdownMs),
			buttons: (Array.isArray(item.buttons) ? item.buttons : []).map(buttonOf).filter(Boolean),
			shownAt,
			expiresAt: text(item.expiresAt),
			outcome: normalizeIntentOutcome(item.outcome),
			action: text(item.action),
			resolvedAt: text(item.resolvedAt),
		});
	}
	return {
		version: LOG_VERSION,
		updatedAt: text(source.updatedAt),
		entries: entries.slice(0, INTENT_LOG_LIMIT),
	};
}

export async function readIntentLog(app) {
	try {
		return normalizeIntentLog(await readJsonFile(app, intentLogPath(app)));
	} catch (err) {
		console.warn('[passive-intents] 读取意图日志失败', err);
		return normalizeIntentLog(null);
	}
}
