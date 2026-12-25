// 记忆引擎配置：默认值、读写、目录权重。
// 配置放在 home/system/memory/config.json，由「记忆引擎」设置页直接编辑。

import { configPath, readJsonFile, writeJsonFile } from './paths.js';

export const DEFAULT_CONFIG = {
	enabled: true,
	gatekeeper: {
		baseUrl: 'https://api.siliconflow.cn/v1',
		apiKey: '',
		model: 'Qwen/Qwen2.5-7B-Instruct',
		timeoutMs: 3000,
		judgeInstructions: true,
	},
	evolve: {
		model: 'Qwen/Qwen2.5-72B-Instruct',
		maxAnchorChars: 8000,
		maxEventChars: 3000,
		temperature: 0.3,
	},
	weights: {
		领域: 1,
		医学: 1,
		项目: 0.9,
		任务: 0.6,
		inbox: 0.5,
		日记: 0.1,
		归档: 0.2,
		资源: 0.3,
		home: 0,
	},
	defaultWeight: 0.5,
	writing: {
		minAdded: 300,
		majorDeletionRatio: 0.8,
		idleMs: 15000,
		minFileSeconds: 20,
	},
	task: {
		enabled: true,
		preflight: true,
		postflight: true,
		planTimeoutMs: 5000,
		summaryTimeoutMs: 2500,
		model: '',
		maxContentChars: 4000,
	},
	cluster: {
		enabled: true,
		useModel: true,
		windowSize: 3,
		idleMs: 300000,
		maxNodes: 12,
		minNodesForModel: 2,
		timeoutMs: 2500,
		model: 'Qwen/Qwen2.5-7B-Instruct',
		baseUrl: '',
		apiKey: '',
		localGapMs: 300000,
		maxGapMs: 1800000,
		includeWidgetMoves: false,
	},
	// 自我进化引擎：由 task_end 的 magnitude / errors 触发，不经过独立门卫。
	cognition: {
		enabled: true,
		dryRun: true,
		triggerCount: 3,
		observationTasks: 3,
		autoRollback: true,
		maxReviewRounds: 2,
		sliceBudgetChars: 6000,
		promoteCount: 3,
		// 审查链（归类 / Actor / Critic）只用大模型，缺省即大模型，不继承门卫小模型。
		// baseUrl / apiKey 留空时回退到 gatekeeper 端点；配置后审查链可独立走另一家服务。
		model: 'Qwen/Qwen2.5-72B-Instruct',
		baseUrl: '',
		apiKey: '',
		temperature: 0.2,
		timeoutMs: 120000,
		maxOutputTokens: 8000,
		// dry-run / 审查失败后，同一标签在冷却期内不再重复跑整条审查链。
		reviewCooldownMinutes: 360,
		// 用户画像（Core）更新窗口：画像由跨任务的用户指令与轨迹归纳，默认攒够 20 个任务、
		// 距上次更新 14 天才允许改 Core；窗口未到期时 Core 只能因两条 Category 互斥而改动。
		profileMinTasks: 20,
		profileCooldownDays: 14,
	},
};

function numberOr(value, fallback, min, max) {
	const num = Number(value);
	if (!Number.isFinite(num)) return fallback;
	return Math.max(min, Math.min(max, num));
}

function merge(base, extra) {
	const out = { ...base, ...(extra && typeof extra === 'object' ? extra : {}) };
	for (const key of ['gatekeeper', 'evolve', 'writing', 'task', 'cluster', 'cognition']) {
		if (extra?.[key] && typeof extra[key] === 'object') {
			out[key] = { ...base[key], ...extra[key] };
		}
	}
	if (extra?.weights && typeof extra.weights === 'object') {
		out.weights = { ...base.weights, ...extra.weights };
	}
	return out;
}

export function sanitizeConfig(raw) {
	const merged = merge(DEFAULT_CONFIG, raw);
	merged.enabled = merged.enabled !== false;
	const g = merged.gatekeeper;
	merged.gatekeeper = {
		baseUrl: String(g.baseUrl ?? '').trim(),
		apiKey: String(g.apiKey ?? '').trim(),
		model: String(g.model ?? '').trim(),
		timeoutMs: numberOr(g.timeoutMs, 3000, 800, 15000),
		judgeInstructions: g.judgeInstructions !== false,
	};
	const e = merged.evolve;
	merged.evolve = {
		model: String(e.model ?? '').trim(),
		maxAnchorChars: numberOr(e.maxAnchorChars, 8000, 1000, 20000),
		maxEventChars: numberOr(e.maxEventChars, 3000, 500, 12000),
		temperature: numberOr(e.temperature, 0.3, 0, 1),
	};
	const w = {};
	for (const [prefix, value] of Object.entries(merged.weights ?? {})) {
		const key = String(prefix ?? '').trim().replace(/^\/+|\/+$/g, '');
		const num = Number(value);
		if (key && Number.isFinite(num)) w[key] = Math.max(0, Math.min(2, num));
	}
	merged.weights = w;
	merged.defaultWeight = numberOr(merged.defaultWeight, 0.5, 0, 2);
	const wr = merged.writing;
	merged.writing = {
		minAdded: numberOr(wr.minAdded, 300, 20, 20000),
		majorDeletionRatio: numberOr(wr.majorDeletionRatio, 0.8, 0.1, 1),
		idleMs: numberOr(wr.idleMs, 15000, 2000, 300000),
		minFileSeconds: numberOr(wr.minFileSeconds, 20, 2, 3600),
	};
	const task = merged.task;
	merged.task = {
		enabled: task.enabled !== false,
		preflight: task.preflight !== false,
		postflight: task.postflight !== false,
		planTimeoutMs: numberOr(task.planTimeoutMs, 5000, 500, 30000),
		summaryTimeoutMs: numberOr(task.summaryTimeoutMs, 2500, 500, 30000),
		model: String(task.model ?? '').trim(),
		maxContentChars: numberOr(task.maxContentChars, 4000, 500, 20000),
	};
	const cluster = merged.cluster;
	merged.cluster = {
		enabled: cluster.enabled !== false,
		useModel: cluster.useModel !== false,
		windowSize: numberOr(cluster.windowSize, 3, 1, 8),
		idleMs: numberOr(cluster.idleMs, 300000, 10000, 3600000),
		maxNodes: numberOr(cluster.maxNodes, 12, 2, 60),
		minNodesForModel: numberOr(cluster.minNodesForModel, 2, 1, 20),
		timeoutMs: numberOr(cluster.timeoutMs, 2500, 500, 15000),
		model: String(cluster.model ?? '').trim(),
		baseUrl: String(cluster.baseUrl ?? '').trim(),
		apiKey: String(cluster.apiKey ?? '').trim(),
		localGapMs: numberOr(cluster.localGapMs, 300000, 10000, 3600000),
		maxGapMs: numberOr(cluster.maxGapMs, 1800000, 60000, 86400000),
		includeWidgetMoves: cluster.includeWidgetMoves === true,
	};
	const cognition = merged.cognition;
	merged.cognition = {
		enabled: cognition.enabled !== false,
		dryRun: cognition.dryRun !== false,
		triggerCount: numberOr(cognition.triggerCount, 3, 1, 9),
		observationTasks: numberOr(cognition.observationTasks, 3, 1, 20),
		autoRollback: cognition.autoRollback !== false,
		maxReviewRounds: numberOr(cognition.maxReviewRounds, 2, 1, 2),
		sliceBudgetChars: numberOr(cognition.sliceBudgetChars, 6000, 1000, 16000),
		promoteCount: numberOr(cognition.promoteCount, 3, 2, 6),
		model: String(cognition.model ?? '').trim(),
		baseUrl: String(cognition.baseUrl ?? '').trim(),
		apiKey: String(cognition.apiKey ?? '').trim(),
		temperature: numberOr(cognition.temperature, 0.2, 0, 1),
		timeoutMs: numberOr(cognition.timeoutMs, 120000, 5000, 180000),
		maxOutputTokens: numberOr(cognition.maxOutputTokens, 8000, 500, 16000),
		reviewCooldownMinutes: numberOr(cognition.reviewCooldownMinutes, 360, 0, 10080),
		profileMinTasks: numberOr(cognition.profileMinTasks, 20, 1, 200),
		profileCooldownDays: numberOr(cognition.profileCooldownDays, 14, 0, 365),
	};
	return merged;
}

export async function loadConfig(app) {
	const raw = await readJsonFile(app, configPath(app), null);
	return sanitizeConfig(raw ?? {});
}

export async function saveConfig(app, raw) {
	const value = sanitizeConfig(raw);
	await writeJsonFile(app, configPath(app), value);
	return value;
}

/** 路径 → 权重：最长前缀优先；未命中走 defaultWeight。 */
export function weightOf(config, path) {
	const value = String(path ?? '').replace(/^\/+/, '');
	if (!value) return config.defaultWeight;
	let best = '';
	for (const prefix of Object.keys(config.weights ?? {})) {
		if (value === prefix || value.startsWith(`${prefix}/`)) {
			if (prefix.length > best.length) best = prefix;
		}
	}
	return best ? config.weights[best] : config.defaultWeight;
}
