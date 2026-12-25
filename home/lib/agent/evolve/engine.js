// 自我进化引擎：task_end 自评 → 错误标签累计 → 事件分级 → 双审查 → 图谱写入。
// 全部跑在任务收尾之后，任何异常只写审计与日志，绝不影响主对话。

import { cap, flat, localDate, normalizeErrorEntries } from '../text.js';
import { ensureFolder } from '../vault-io.js';
import { loadConfig } from '../../memory/config.js';
import { appendEvolution, readTrack, recentUserContext } from '../../memory/facts.js';
import { emitMemory } from '../../memory/bus.js';
import { readJsonFile, writeJsonFile } from '../../memory/paths.js';
import { applyClassifications, classifyErrors, isCognitionTag, loadTaxonomy } from './taxonomy.js';
import {
	buildSlice,
	formatGraph,
	linkTarget,
	normalizeEvidence,
	normalizeNode,
	readGraph,
	writeNode,
	writeOverview,
} from './graph.js';
import {
	appendAudit,
	bumpVersion,
	isDistilled,
	markDistilled,
	readActiveAnchor,
	readDistilled,
	readErrorState,
	readVersion,
	recentAudit,
	withLock,
	writeActiveAnchor,
	writeErrorState,
	writeVersion,
} from './state.js';
import { reviewLoop } from './review.js';
import { historyDir } from './paths.js';
import {
	buildArchitectureContext,
	observeArchitecture,
	readArchitectureState,
	recentArchitectureRepairs,
} from './architecture.js';

const MAGNITUDES = new Set(['micro', 'minor', 'medium', 'major']);
const MAX_ERRORS = 8;
const PROFILE_SAMPLES = 8;
const LEVELS = ['core', 'category', 'basic'];
const LEVEL_ORDER = { core: 0, category: 1, basic: 2 };

export function normalizeMagnitude(value) {
	const text = String(value ?? '').trim().toLowerCase();
	if (MAGNITUDES.has(text)) return text;
	if (/^微/.test(text)) return 'micro';
	if (/^小/.test(text)) return 'minor';
	if (/^中/.test(text)) return 'medium';
	if (/^大/.test(text) || /架构/.test(text)) return 'major';
	return 'minor';
}

/** 任务记录里的错误统一成 {tag, detail}；保留显式 tag，旧记录按字符串兼容。 */
export function normalizeErrorList(record) {
	const fromErrors = normalizeErrorEntries(record?.errors, { max: MAX_ERRORS });
	if (fromErrors.length) return fromErrors;
	return normalizeErrorEntries(record?.errorTags, { max: MAX_ERRORS });
}

export function taskContext(record) {
	// 工具失败属于运行层问题，不交给认知审查；只保留成功调用作为任务脉络。
	const trace = Array.isArray(record?.trace)
		? record.trace.filter((item) => item?.ok !== false && item?.blocked !== true).slice(-12)
		: [];
	const lines = [
		`taskId：${record?.taskId ?? ''}`,
		`目标：${record?.goal ?? '（未命名）'}`,
		record?.plan ? `计划：${record.plan}` : '',
		`状态：${record?.status ?? 'unknown'}；量级：${record?.magnitude ?? 'minor'}`,
		record?.summary ? `摘要：${record.summary}` : '',
		record?.reflection ? `反思：${record.reflection}` : '',
		`工具：${Array.isArray(record?.toolsUsed) && record.toolsUsed.length ? record.toolsUsed.join('、') : '（无）'}`,
	];
	if (trace.length) {
		lines.push('轨迹：');
		for (const item of trace) {
			lines.push(`- ${item.ok === false ? '失败' : '成功'} ${item.tool ?? 'tool'}${item.target ? `(${item.target})` : ''}：${item.reason ?? ''}`);
		}
	}
	return cap(lines.filter(Boolean).join('\n'), 6000);
}

function allocId(version, level, used = new Set()) {
	const key = LEVELS.includes(level) ? level : 'basic';
	let next = Math.max(0, Number(version.counters?.[key]) || 0) + 1;
	let id = `${key}-${String(next).padStart(3, '0')}`;
	// 计数器丢失或用户手删节点后，计数器可能小于实际最大 id；扫一遍已用 id 再分配。
	while (used.has(id)) {
		next += 1;
		id = `${key}-${String(next).padStart(3, '0')}`;
	}
	version.counters = { ...(version.counters ?? {}), [key]: next };
	used.add(id);
	return id;
}

function unique(values) {
	return [...new Set(values.filter(Boolean))];
}

function deepClone(value) {
	try {
		return JSON.parse(JSON.stringify(value));
	} catch {
		return value;
	}
}

function markReviewed(state, tagIds, now, dryRun = false) {
	for (const id of tagIds) {
		const tag = state.tags?.[id];
		if (!tag) continue;
		tag.lastReviewAt = now;
		// 演练也烧审查额度，所以照常冷却；但用户关掉 dry-run 后不能被「演练期」
		// 留下的冷却挡住，否则第一次真实演化会白等一个冷却周期。
		tag.lastReviewDryRun = dryRun === true;
	}
}

/* ------------------------------------------------------------------ */
/* 审计可读性：把触发 / 起草 / 审查压成 UI 能直接讲的字段                */

const ACTION_LABELS = {
	add_basic: '新增 Basic 规则',
	update_basic: '修改 Basic 规则',
	remove_basic: '删除 Basic 规则',
	promote_category: '晋升 Category 规则',
	update_category: '修改 Category 规则',
	update_core: '改写 Core 认知',
};

/** 原始错误描述 → 标签的映射；认知层与运行层分开标注，UI 用它在「触发」区展示具体症状。 */
function auditSignals(items = [], excluded = []) {
	const out = [];
	const push = (tag, label, message, layer) => {
		const text = flat(String(message ?? ''), 200);
		if (!text) return;
		const id = String(tag ?? '').trim();
		if (out.some((item) => item.tag === id && item.message === text)) return;
		out.push({ tag: id, label: String(label ?? '').trim(), message: text, layer });
	};
	for (const item of Array.isArray(items) ? items : []) push(item?.tag, item?.label, item?.raw, 'cognition');
	for (const item of Array.isArray(excluded) ? excluded : []) push(item?.tag, item?.label, item?.raw, 'runtime');
	return out.slice(0, 8);
}

/** 管理者草案摘要：一句动作 + 可折叠详情，避免审计里只剩一段不可读的 JSON。 */
function auditDraft(proposal) {
	if (!proposal || typeof proposal !== 'object') return null;
	const nodes = Array.isArray(proposal.nodes) ? proposal.nodes : [];
	const action = String(proposal.action ?? '').trim();
	return {
		action,
		actionLabel: ACTION_LABELS[action] ?? action,
		summary: flat(String(proposal.summary ?? ''), 280),
		rationale: flat(String(proposal.rationale ?? ''), 800),
		nodes: nodes.slice(0, 8).map((node) => ({
			id: String(node?.id ?? '').trim(),
			level: String(node?.level ?? '').trim(),
			title: flat(String(node?.title ?? ''), 120),
			remove: node?.remove === true,
			body: flat(String(node?.body ?? ''), 400),
		})),
	};
}

/** 审查者给出的 unknown 归类建议贴回触发信号，审计与界面都能看到「原描述 → 归入哪个标签」。 */
function annotateUnknownSignals(signals, classification) {
	if (!Array.isArray(classification) || !classification.length) return signals;
	return signals.map((signal) => {
		if (signal.tag !== 'unknown') return signal;
		const message = String(signal.message ?? '');
		const hit = classification.find(
			(item) => item.detail === message || (message && (item.detail.startsWith(message) || message.startsWith(item.detail))),
		);
		return hit ? { ...signal, suggestedTag: hit.tag, suggestedLabel: hit.label ?? '' } : signal;
	});
}

/** 审查者复核：保留通过与否、轮次和打回意见，旧字段（ok / error / round）不变。 */
function auditReview(reviewed) {
	if (!reviewed) return null;
	const verdict = reviewed.verdict ?? {};
	const toList = (value) =>
		(Array.isArray(value) ? value : []).slice(0, 4).map((text) => flat(String(text ?? ''), 160)).filter(Boolean);
	const reviewer = reviewed.reviewer;
	return {
		ok: Boolean(reviewed.ok),
		error: flat(String(reviewed.error ?? ''), 280),
		round: Number(reviewed.round) || 0,
		issues: toList(verdict.issues),
		suggestions: toList(verdict.suggestions),
		...(reviewer
			? {
					reviewer: {
						mode: flat(String(reviewer.mode ?? ''), 16),
						steps: Number(reviewer.steps) || 0,
						tools: (Array.isArray(reviewer.tools) ? reviewer.tools : []).map((name) => String(name)).slice(0, 4),
						model: flat(String(reviewer.model ?? ''), 80),
						transport: flat(String(reviewer.transport ?? ''), 16),
						fallback: flat(String(reviewer.fallback ?? ''), 32),
					},
				}
			: {}),
	};
}

/* ------------------------------------------------------------------ */
/* 触发与状态机                                                        */

function updateTagStates(state, items, taskId, now) {
	const updated = [];
	for (const item of items) {
		const id = String(item.tag ?? '').trim();
		if (!id) continue;
		const before = state.tags[id];
		const wasFixed = before?.status === 'fixed';
		const count = wasFixed ? 1 : Math.max(0, Number(before?.count) || 0) + 1;
		state.tags[id] = {
			status: 'active',
			count,
			label: flat(String(item.label ?? before?.label ?? id), 60),
			firstAt: before?.firstAt || now,
			lastAt: now,
			lastTaskId: String(taskId ?? ''),
			evolutionCount: Math.max(0, Number(before?.evolutionCount) || 0),
			...(before?.fixedAt ? { fixedAt: before.fixedAt } : {}),
			...(wasFixed ? { regressedAt: now } : {}),
			...(before?.fixedVersion ? { fixedVersion: before.fixedVersion } : {}),
			// 审查冷却时间必须跨任务保留，否则每次 updateTagStates 都把冷却清空。
			...(before?.lastReviewAt ? { lastReviewAt: before.lastReviewAt } : {}),
			...(before?.lastReviewDryRun === true ? { lastReviewDryRun: true } : {}),
		};
		updated.push(state.tags[id]);
	}
	return updated;
}

function decideTrigger(magnitude, tags, state, triggerCount, recurrence, options = {}) {
	if (magnitude === 'micro') return { trigger: false, reason: 'micro：只记录不演化' };
	if (recurrence.length) return { trigger: true, reason: '已修复错误再次发生（回归测试通道）' };
	const cooldownMs = Math.max(0, Number(options.cooldownMs) || 0);
	const now = Number(options.now) || Date.now();
	const isCooling = (id) => {
		const tag = state.tags?.[id];
		// 演练留下的冷却不阻挡真实演化：用户关闭 dry-run 后应立即拿到一次完整审查。
		if (tag?.lastReviewDryRun === true && options.dryRun !== true) return false;
		const last = Date.parse(tag?.lastReviewAt ?? '') || 0;
		return cooldownMs > 0 && last > 0 && now - last < cooldownMs;
	};
	if (magnitude === 'medium' || magnitude === 'major') {
		const relevant = tags.map((tag) => tag.tag || tag.id).filter((id) => id && id !== 'unknown');
		if (relevant.length && relevant.every(isCooling)) {
			return { trigger: false, reason: '审查冷却中：同一批标签刚审查过，暂不重复演化' };
		}
		return { trigger: true, reason: `事件量级 ${magnitude}` };
	}
	// unknown 是兜底标签，永远修不掉；计入阈值会让每个 minor 任务都白跑一次审查。
	const relevant = tags.map((tag) => tag.tag || tag.id).filter((id) => id && id !== 'unknown');
	if (relevant.length === 0) {
		return { trigger: false, reason: '没有认知层错误（工具/环境问题不纳入演化）' };
	}
	let cooling = false;
	for (const id of relevant) {
		const count = Number(state.tags[id]?.count) || 0;
		if (count < triggerCount) continue;
		if (isCooling(id)) {
			cooling = true;
			continue;
		}
		return { trigger: true, reason: `标签 ${id} 累计 ${count} 次` };
	}
	return { trigger: false, reason: cooling ? '标签已达阈值，但仍在审查冷却期' : `未达到触发阈值（${triggerCount} 次）` };
}

/* ------------------------------------------------------------------ */
/* 用户画像窗口（Core）                                                 */

/**
 * 老状态没有画像计数时，用历史 task_end 数量补一次：
 * 画像看的是长期积累，不能因为加字段就从 0 重新攒 20 个任务。
 */
async function seedProfileCounter(app, state) {
	if (state.profile.lastAt || state.profile.tasksSince > 0) return false;
	let count = 0;
	try {
		const rows = await readTrack(app, 'agent', 1200000);
		count = rows.filter((row) => row?.type === 'task_end').length;
	} catch (err) {
		console.warn('[evolve] 统计历史任务失败', err);
	}
	if (!count) return false;
	state.profile.tasksSince = count;
	return true;
}

/** 画像窗口：任务数与天数都达标才允许改 Core；单次任务不足以立画像。 */
function profileWindow(state, config) {
	const minTasks = Math.max(1, Number(config?.cognition?.profileMinTasks) || 20);
	const gapDays = Math.max(0, Number(config?.cognition?.profileCooldownDays ?? 14));
	const tasksSince = Math.max(0, Number(state?.profile?.tasksSince) || 0);
	const lastAt = Date.parse(String(state?.profile?.lastAt ?? '')) || 0;
	const daysSince = lastAt ? (Date.now() - lastAt) / 86400000 : Infinity;
	return {
		allowed: tasksSince >= minTasks && daysSince >= gapDays,
		tasksSince,
		daysSince: Number.isFinite(daysSince) ? Math.floor(daysSince) : null,
		minTasks,
		gapDays,
	};
}

/** 语言证据：取最近的高权重用户指令，避免画像只反映最后一次说话。 */
async function profileSamples(app, record) {
	const out = [];
	const current = flat(String(record?.userText ?? ''), 160);
	if (current) out.push(current);
	try {
		const rows = await recentUserContext(app, 40, 0.4);
		for (const row of rows) {
			if (row?.type !== 'instruction') continue;
			const text = flat(String(row?.text ?? ''), 160);
			if (!text || out.includes(text)) continue;
			out.push(text);
			if (out.length >= PROFILE_SAMPLES) break;
		}
	} catch (err) {
		console.warn('[evolve] 读取用户指令样本失败', err);
	}
	return out;
}

/** 跨任务证据：画像节点必须能引用窗口内的真实 taskId，不允许把单次任务写成画像。 */
async function profileTasks(app, record) {
	const out = [];
	const push = (row) => {
		const id = String(row?.taskId ?? '').trim();
		if (!id || out.some((item) => item.id === id)) return;
		out.push({ id, goal: flat(String(row?.goal ?? ''), 80), summary: flat(String(row?.summary ?? ''), 80) });
	};
	push(record);
	try {
		const rows = await readTrack(app, 'agent', 1200000);
		for (let index = rows.length - 1; index >= 0 && out.length < PROFILE_SAMPLES; index -= 1) {
			if (rows[index]?.type === 'task_end') push(rows[index]);
		}
	} catch (err) {
		console.warn('[evolve] 读取历史任务失败', err);
	}
	return out;
}

async function buildProfileContext(app, state, config, record) {
	const window = profileWindow(state, config);
	return { ...window, samples: await profileSamples(app, record), tasks: await profileTasks(app, record) };
}

/* ------------------------------------------------------------------ */
/* 观察期回滚                                                          */

async function restoreSnapshot(app, snapshot) {
	const manifest = await readJsonFile(app, `${snapshot.dir}/manifest.json`, null);
	if (!manifest) throw new Error(`找不到快照清单：${snapshot.dir}`);
	for (const file of Array.isArray(manifest.files) ? manifest.files : []) {
		if (!file?.path || typeof file.text !== 'string') continue;
		await app.vault.adapter.write(file.path, file.text);
	}
	for (const path of Array.isArray(manifest.created) ? manifest.created : []) {
		try {
			await app.vault.adapter.remove(path);
		} catch {
			/* 已不存在 */
		}
	}
	return manifest;
}

async function rollbackObservation(api, state, config, recurrence, options = {}) {
	const app = api.app;
	const version = options.version ?? (await readVersion(app));
	const targetVersion = String(options.targetVersion ?? version.version);
	// 只回滚「本次演化」对应的快照；已经迭代到更新版本时，回滚旧快照会误删后来的规则。
	const snapshot = (version.snapshots ?? []).find((item) => item.version === targetVersion);
	if (!snapshot) {
		await appendAudit(app, {
			type: 'rollback-error',
			taskId: options.taskId ?? '',
			error: `找不到 v${targetVersion} 的快照，跳过自动回滚`,
		});
		return null;
	}
	let manifest = null;
	try {
		manifest = await restoreSnapshot(app, snapshot);
	} catch (err) {
		console.warn('[evolve] 回滚失败', err);
		await appendAudit(app, { type: 'rollback-error', taskId: options.taskId ?? '', error: String(err?.message ?? err) });
		return null;
	}
	const at = new Date().toISOString();
	const savedVersion = manifest?.state?.version;
	let restoredVersion;
	if (savedVersion && typeof savedVersion === 'object') {
		// 快照里保存了演化前的完整状态：version / counters / latest 一起回退，避免计数与节点错位。
		restoredVersion = {
			...savedVersion,
			version: String(savedVersion.version || snapshot.fromVersion || version.version),
			snapshots: (savedVersion.snapshots ?? []).filter((item) => item?.version !== snapshot.version),
			updatedAt: at,
		};
	} else {
		// 旧快照没有状态副本：退回旧行为，至少修正版本号与快照列表。
		restoredVersion = {
			...version,
			version: snapshot.fromVersion || version.version,
			snapshots: (version.snapshots ?? []).filter((item) => item !== snapshot),
			updatedAt: at,
		};
	}
	await writeVersion(app, restoredVersion);
	const graph = await readGraph(app);
	const savedAnchor = manifest?.state?.anchor;
	if (savedAnchor && typeof savedAnchor === 'object') {
		await writeActiveAnchor(app, {
			...savedAnchor,
			version: restoredVersion.version,
			semanticVersion: restoredVersion.version,
			updatedAt: at,
		});
	} else {
		const core = graph.find((node) => node.level === 'core');
		const previousAnchor = (await readActiveAnchor(app)) ?? {};
		await writeActiveAnchor(app, {
			path: core?.path || previousAnchor.path || '',
			level: 'cognition',
			version: restoredVersion.version,
			semanticVersion: restoredVersion.version,
			core: restoredVersion.latest?.core ?? [],
			categories: restoredVersion.latest?.category ?? [],
		});
	}
	state.blacklist = [
		...(state.blacklist ?? []),
		{ version: snapshot.version, at, reason: `观察期错误复发：${recurrence.map((item) => item.tag).join('、')}` },
	].slice(-30);
	state.observation = { sinceVersion: '', tasks: 0, errorTags: [] };
	await writeErrorState(app, state);
	await writeOverview(app, graph, { version: restoredVersion.version, updated: at });
	await appendAudit(app, {
		type: 'rollback',
		taskId: options.taskId ?? '',
		version: snapshot.version,
		restoredTo: restoredVersion.version,
		tags: recurrence.map((item) => item.tag),
		files: (manifest?.files ?? []).length,
		signals: Array.isArray(options.signals) ? options.signals : [],
		outcome: 'rolled-back',
	});
	emitMemory({ type: 'evolve-rollback', version: snapshot.version, restoredTo: restoredVersion.version });
	return { version: snapshot.version, restoredTo: restoredVersion.version };
}

/* ------------------------------------------------------------------ */
/* 草案校验与写入                                                      */

function validateProposal(graph, proposal, context = {}) {
	const errors = [];
	const warnings = [];
	const nodes = Array.isArray(proposal?.nodes) ? proposal.nodes : [];
	if (nodes.length === 0) return { ok: true, errors: [], warnings, nodes: [] };
	const existing = new Map(graph.map((node) => [node.id, node]));
	const proposals = new Map();
	for (const raw of nodes) {
		const id = String(raw?.id ?? '').trim();
		if (!id) continue;
		if (proposals.has(id)) errors.push(`草案重复 id：${id}`);
		proposals.set(id, raw);
	}
	const removeIds = new Set(
		nodes.filter((raw) => raw?.remove === true).map((raw) => String(raw?.id ?? '').trim()).filter(Boolean),
	);
	const promoteCount = Math.max(2, Number(context.promoteCount) || 3);
	const levelOf = (id) => existing.get(id)?.level ?? proposals.get(id)?.level ?? '';
	for (const raw of nodes) {
		if (raw?.remove === true) {
			const id = String(raw?.id ?? '').trim();
			const current = id ? existing.get(id) : null;
			if (!current) errors.push(`删除目标不存在：${id || '空'}`);
			else if (current.level !== 'basic') errors.push(`只允许删除 Basic 规则：${id}`);
			continue;
		}
		const level = String(raw?.level ?? '').trim();
		if (!LEVELS.includes(level)) {
			errors.push(`未知层级：${level || '空'}`);
			continue;
		}
		const id = String(raw?.id ?? '').trim();
		if (!id && (level === 'core' || level === 'category')) errors.push(`新 ${level} 必须提供稳定的短 id`);
		if (id && removeIds.has(id)) errors.push(`同一 id 不能既删除又更新：${id}`);
		const current = id ? existing.get(id) : null;
		if (current && current.level !== level) errors.push(`不能改变节点层级：${id}（${current.level} → ${level}）`);
		const title = flat(String(raw?.title ?? current?.title ?? ''), 80);
		if (!title) errors.push(`${id || '新节点'}缺少标题`);
		const body = String(raw?.body ?? current?.body ?? '').trim();
		if (!body) errors.push(`${id || title}缺少正文`);
		// 规则正文只放可执行动作；taskId、本次经过属于证据，必须留在 evidence。
		if (body && (/task-[0-9a-z]{6,}/i.test(body) || /(本次|本轮)任务/.test(body))) {
			errors.push(`${id || title}的正文混入任务证据；具体经过写入 evidence，正文只保留可执行规则`);
		}
		// 底层认知重构必须有跨任务证据；单次任务 / 单条经验只能写 Basic。
		if (level === 'category' || level === 'core') {
			const tasks = new Set();
			if (context.taskId) tasks.add(String(context.taskId));
			const addEvidence = (node) => {
				for (const item of Array.isArray(node?.evidence) ? node.evidence : []) {
					const task = String(item?.task ?? '').trim();
					if (task) tasks.add(task);
				}
			};
			addEvidence(current);
			addEvidence(raw);
			if (level === 'category') {
				for (const basicId of Array.isArray(raw?.basicIds) ? raw.basicIds : []) {
					const key = String(basicId ?? '').trim();
					addEvidence(existing.get(key) ?? proposals.get(key));
				}
				for (const [pid, item] of proposals) {
					if (item?.level === 'basic' && String(item?.parent ?? '').trim() === id) addEvidence(item);
				}
				for (const node of graph) {
					if (node.level === 'basic' && node.parent === id) addEvidence(node);
				}
			}
			if (level === 'core') {
				for (const conflict of Array.isArray(proposal?.conflicts) ? proposal.conflicts : []) {
					addEvidence(existing.get(String(conflict?.a ?? '')));
					addEvidence(existing.get(String(conflict?.b ?? '')));
				}
			}
			const need = Math.max(3, Number(context.evidenceMin) || 3);
			if (tasks.size < need) {
				errors.push(
					`${level === 'core' ? '改写 Core' : '晋升 / 重写 Category'} 需要至少 ${need} 个真实任务的轨迹作为 evidence（当前 ${tasks.size}）；证据不足请改写 Basic`,
				);
			}
		}
		const parent = String(raw?.parent ?? '').trim();
		if (level === 'basic' && parent) {
			const parentLevel = levelOf(parent);
			if (removeIds.has(parent)) errors.push(`Basic 的父节点在同一草案中被删除：${parent}`);
			else if (!parentLevel) errors.push(`Basic 的父 Category 不存在：${parent}`);
			else if (parentLevel !== 'category') errors.push(`Basic 的父节点必须是 Category：${parent}`);
		}
		if (level === 'category' && parent) {
			const parentLevel = levelOf(parent);
			if (!parentLevel) errors.push(`Category 的父 Core 不存在：${parent}`);
			else if (parentLevel !== 'core') errors.push(`Category 的父节点必须是 Core：${parent}`);
		}
		if (level === 'category') {
			const basics = new Set(graph.filter((node) => node.level === 'basic' && node.parent === id).map((node) => node.id));
			for (const basicId of Array.isArray(raw?.basicIds) ? raw.basicIds : []) {
				const key = String(basicId ?? '').trim();
				if (!key) continue;
				if (!existing.has(key) && !proposals.has(key)) errors.push(`Category 引用的 Basic 不存在：${key}`);
				else if (levelOf(key) !== 'basic') errors.push(`Category 只能引用 Basic：${key}`);
				else basics.add(key);
			}
			for (const [pid, item] of proposals) {
				if (item?.remove !== true && item?.level === 'basic' && String(item?.parent ?? '').trim() === id) basics.add(pid);
			}
			if (basics.size < promoteCount) {
				errors.push(`Category 至少需要 ${promoteCount} 条 Basic 支撑（当前 ${basics.size}）`);
			}
		}
		if (level === 'core') {
			const conflicts = Array.isArray(proposal?.conflicts) ? proposal.conflicts : [];
			const valid = conflicts.filter((item) => existing.get(String(item?.a ?? ''))?.level === 'category' && existing.get(String(item?.b ?? ''))?.level === 'category');
			// 两条通道：规则互斥，或用户画像窗口到期（画像本身不来自冲突）。
			if (valid.length === 0) {
				if (context.profileAllowed !== true) {
					errors.push('修改 Core 需两条互斥 Category，或等用户画像窗口到期');
				} else {
					const allowed = new Set([...(context.profileTasks ?? []), String(context.taskId ?? '')].filter(Boolean));
					const cited = new Set(
						[...(current?.evidence ?? []), ...(Array.isArray(raw?.evidence) ? raw.evidence : [])]
							.map((item) => String(item?.task ?? '').trim())
							.filter(Boolean),
					);
					const hits = [...cited].filter((id) => allowed.has(id)).length;
					const need = Math.min(3, allowed.size);
					if (need > 0 && hits < need) errors.push(`画像更新需要至少 ${need} 个真实任务的证据（当前 ${hits}）`);
				}
			}
		}
		for (const related of Array.isArray(raw?.related) ? raw.related : []) {
			const relId = String(related?.id ?? '').trim();
			if (relId && removeIds.has(relId)) {
				errors.push(`横向关联指向即将删除的节点：${relId}`);
				continue;
			}
			if (relId && !existing.has(relId) && !proposals.has(relId)) {
				warnings.push(`忽略悬空横向关联：${relId}`);
				continue;
			}
			if (!String(related?.evidence ?? '').trim()) errors.push(`横向关联 ${relId || '?'} 缺少 evidence`);
		}
	}
	return { ok: errors.length === 0, errors, warnings, nodes };
}

/** 写入前抓取旧文件内容；同一路径只抓一次，避免覆盖后备份到新版本。 */
async function captureText(app, node, bucket) {
	if (!node?.path) return;
	if (bucket.some((item) => item.path === node.path)) return;
	try {
		const text = await app.vault.adapter.read(node.path);
		bucket.push({ path: node.path, text });
	} catch {
		/* 新节点没有旧文件 */
	}
}

const SNAPSHOT_KEEP = 20;

async function createSnapshot(api, files, meta) {
	const app = api.app;
	const stamp = `${meta.version}-${Date.now().toString(36)}`;
	const dir = historyDir(app, stamp);
	await ensureFolder(app, `${dir}/files`);
	for (const file of files) {
		const name = file.path.slice(file.path.lastIndexOf('/') + 1);
		await app.vault.adapter.write(`${dir}/files/${name}`, file.text).catch(() => undefined);
	}
	const manifest = {
		version: meta.version,
		fromVersion: meta.fromVersion,
		at: new Date().toISOString(),
		tags: meta.tags,
		magnitude: meta.magnitude,
		files,
		created: Array.isArray(meta.created) ? meta.created : [],
		...(meta.state ? { state: meta.state } : {}),
	};
	await writeJsonFile(app, `${dir}/manifest.json`, manifest);
	return { version: meta.version, fromVersion: meta.fromVersion, dir, at: manifest.at, manifest };
}

/** 只保留最近 SNAPSHOT_KEEP 份快照目录，避免 history/ 无限膨胀。 */
async function pruneSnapshotDirs(app, dropped) {
	for (const item of Array.isArray(dropped) ? dropped : []) {
		if (!item?.dir) continue;
		try {
			await app.vault.adapter.rmdir(item.dir, true);
		} catch {
			/* 已不存在 */
		}
	}
}

/** 写入失败时按备份恢复文件与状态；宁可放弃这次演化，也不留下半张图谱。 */
async function restoreFailedApply(app, context) {
	const { backups, created, preVersion, preState, preAnchor, state, snapshot } = context;
	for (const file of backups) {
		try {
			await app.vault.adapter.write(file.path, file.text);
		} catch {
			/* 继续恢复其余文件 */
		}
	}
	for (const path of created) {
		try {
			await app.vault.adapter.remove(path);
		} catch {
			/* 已不存在 */
		}
	}
	Object.assign(state, preState);
	try {
		await writeVersion(app, preVersion);
	} catch {
		/* 版本文件恢复失败时保留现场给审计 */
	}
	try {
		if (preAnchor && typeof preAnchor === 'object') {
			await writeActiveAnchor(app, preAnchor);
		} else {
			const core = (await readGraph(app)).find((node) => node.level === 'core');
			await writeActiveAnchor(app, {
				path: core?.path || '',
				level: 'cognition',
				version: preVersion.version,
				semanticVersion: preVersion.version,
				core: preVersion.latest?.core ?? [],
				categories: preVersion.latest?.category ?? [],
			});
		}
	} catch {
		/* 锚点不是关键路径 */
	}
	try {
		await writeErrorState(app, preState);
	} catch {
		/* 状态机恢复失败时保留现场给审计 */
	}
	try {
		await writeOverview(app, await readGraph(app), { version: preVersion.version, updated: new Date().toISOString() });
	} catch {
		/* 总览可以下次刷新重建 */
	}
	if (snapshot?.dir) {
		try {
			await app.vault.adapter.rmdir(snapshot.dir, true);
		} catch {
			/* 保留现场 */
		}
	}
}

async function applyProposal(api, context) {
	const app = api.app;
	const { proposal, graph, version, state, magnitude, record, items, warnings, excluded, reviewed, signals, unknownClassify } = context;
	// 空草案不推进版本、不改标签状态；调用方应在此之前把它当作「无需变更」处理。
	if (!Array.isArray(proposal?.nodes) || proposal.nodes.length === 0) throw new Error('草案没有节点，拒绝写入');
	const now = new Date().toISOString();
	const oldVersion = version.version;
	// 演化前完整状态：写入失败时按它回退，回滚时也从快照里恢复。
	const preVersion = deepClone(version);
	const preState = deepClone(state);
	const preAnchor = deepClone(await readActiveAnchor(app));
	// Core（画像 / 顶层设定）改动必须走 major，避免顶层认知混在小版本里悄悄变化。
	const touchesCore = (proposal.nodes ?? []).some((raw) => raw?.remove !== true && String(raw?.level ?? '').trim() === 'core');
	const bumpMagnitude = touchesCore ? 'major' : magnitude;
	const newVersion = bumpVersion(oldVersion, bumpMagnitude);
	const tagIds = unique(items.map((item) => item.tag));
	const run = async () => {
		const working = new Map(graph.map((node) => [node.id, { ...node, evidence: [...(node.evidence ?? [])], related: [...(node.related ?? [])] }]));
		const touched = [];
		const created = [];
		const backups = [];
		const removed = [];
		const idMap = new Map();
		const planned = new Map();
		const ordered = [...(proposal.nodes ?? [])].sort((a, b) => (LEVEL_ORDER[a?.level] ?? 2) - (LEVEL_ORDER[b?.level] ?? 2));
		const removals = ordered.filter((raw) => raw?.remove === true);
		const writes = ordered.filter((raw) => raw?.remove !== true);
		const removalIds = new Set(removals.map((raw) => String(raw?.id ?? '').trim()).filter(Boolean));
		const basicTargets = unique(
			writes.flatMap((raw) => (Array.isArray(raw?.basicIds) ? raw.basicIds : [])).map((id) => String(id ?? '').trim()),
		);
		const linkFor = (id) => {
			const key = String(id ?? '').trim();
			if (!key) return '';
			const node = working.get(key) ?? planned.get(key);
			return node ? linkTarget(node) : '';
		};
		const linksFor = (node) => ({
			up: node.level === 'category' && node.parent && working.get(node.parent)?.level === 'core' ? linkFor(node.parent) : '',
			parent: node.level === 'basic' && node.parent ? linkFor(node.parent) : '',
			related: (node.related ?? []).map((item) => linkFor(item.id)).filter(Boolean),
		});
		// 先备份所有可能被改写的现有文件，保证快照与失败恢复都对应写入前状态。
		for (const raw of removals) await captureText(app, working.get(String(raw?.id ?? '').trim()), backups);
		for (const raw of writes) await captureText(app, working.get(String(raw?.id ?? '').trim()), backups);
		for (const id of basicTargets) await captureText(app, working.get(id), backups);
		if (removalIds.size) {
			for (const node of working.values()) {
				if ((node.related ?? []).some((item) => removalIds.has(String(item?.id ?? '').trim()))) {
					await captureText(app, node, backups);
				}
			}
		}
		let snapshot = null;
		try {
			// 快照先落盘，再动图谱文件；任何一步失败都能回到写入前。
			snapshot = await createSnapshot(api, backups, {
				version: newVersion,
				fromVersion: oldVersion,
				tags: tagIds,
				magnitude: bumpMagnitude,
				created: [],
				state: { version: preVersion, errorState: preState, anchor: preAnchor },
			});
			for (const raw of removals) {
				const id = String(raw?.id ?? '').trim();
				const existing = id ? working.get(id) : null;
				if (!existing) continue;
				try {
					await app.vault.adapter.remove(existing.path);
				} catch (err) {
					console.warn('[evolve] 删除认知节点失败', existing.path, err);
				}
				working.delete(id);
				removed.push({
					id,
					level: existing.level,
					title: existing.title,
					path: existing.path,
					reason: flat(String(raw?.note ?? raw?.reason ?? ''), 160),
				});
			}
			// 被删除节点的横向关联一并摘掉，避免留下指向空文件的死链。
			for (const node of [...working.values()]) {
				const next = (node.related ?? []).filter((item) => working.has(String(item?.id ?? '').trim()));
				if (next.length === (node.related ?? []).length) continue;
				const pruned = { ...node, related: next, updatedAt: now };
				const writtenNode = await writeNode(app, pruned, linksFor(pruned));
				working.set(node.id, writtenNode);
				touched.push(writtenNode);
			}
			// 先给所有新节点预分配 id，让 parent / related 能解析到最终落盘的 id。
			const usedIds = new Set(working.keys());
			const plan = [];
			for (const raw of writes) {
				const rawId = String(raw?.id ?? '').trim();
				const existing = rawId ? working.get(rawId) : null;
				if (existing) {
					idMap.set(rawId, existing.id);
					idMap.set(existing.id, existing.id);
					plan.push({ raw, existing, id: existing.id });
					continue;
				}
				const id = allocId(version, raw?.level, usedIds);
				if (rawId) idMap.set(rawId, id);
				idMap.set(id, id);
				planned.set(id, { id, level: raw?.level, title: raw?.title ?? '未命名节点' });
				plan.push({ raw, existing: null, id });
			}
			const plannedIds = new Set(plan.map((item) => item.id));
			for (const { raw, existing, id } of plan) {
				const level = raw?.level ?? existing?.level;
				const parentRaw = String(raw?.parent ?? existing?.parent ?? '').trim();
				const parent = idMap.get(parentRaw) ?? parentRaw;
				const evidence = normalizeEvidence([
					...(existing?.evidence ?? []),
					...(Array.isArray(raw?.evidence) ? raw.evidence : []),
					{ task: String(record?.taskId ?? ''), at: now, note: '本轮任务' },
				]);
				const related = [...(existing?.related ?? []), ...(Array.isArray(raw?.related) ? raw.related : [])]
					.map((item) => {
						const relId = String(item?.id ?? '').trim();
						return relId ? { ...item, id: idMap.get(relId) ?? relId } : item;
					})
					.filter((item) => {
						const relId = String(item?.id ?? '').trim();
						return relId && (working.has(relId) || plannedIds.has(relId));
					});
				const node = normalizeNode({
					id,
					level,
					title: raw?.title ?? existing?.title,
					body: String(raw?.body ?? existing?.body ?? '').trim(),
					parent,
					tags: unique([...(existing?.tags ?? []), ...(Array.isArray(raw?.tags) ? raw.tags : [])]),
					related,
					evidence,
					version: newVersion,
					createdAt: existing?.createdAt || now,
					updatedAt: now,
					path: existing?.path,
				});
				const written = await writeNode(app, node, linksFor(node));
				if (!existing) created.push(written.path);
				working.set(id, written);
				touched.push(written);
			}
			// basicIds 重挂在所有节点落盘后统一做，避免与 Basic 自身的写入互相覆盖。
			for (const { raw, id } of plan) {
				if (!Array.isArray(raw?.basicIds)) continue;
				for (const basicRaw of raw.basicIds) {
					const key = String(basicRaw ?? '').trim();
					const basic = working.get(idMap.get(key) ?? key);
					if (!basic || basic.level !== 'basic' || basic.parent === id) continue;
					const next = normalizeNode({ ...basic, parent: id, version: newVersion, updatedAt: now });
					const writtenBasic = await writeNode(app, next, linksFor(next));
					working.set(basic.id, writtenBasic);
					touched.push(writtenBasic);
				}
			}
			snapshot.manifest.created = created;
			await writeJsonFile(app, `${snapshot.dir}/manifest.json`, snapshot.manifest);
			// version.json 只存快照指针，绝不再把整份文件内容塞进快照列表。
			const snapshotRef = { version: snapshot.version, fromVersion: snapshot.fromVersion, dir: snapshot.dir, at: snapshot.at };
			version.version = newVersion;
			version.updatedAt = now;
			version.latest = {
				core: [...working.values()].filter((node) => node.level === 'core').map((node) => node.id),
				category: [...working.values()].filter((node) => node.level === 'category').map((node) => node.id),
				basic: [...working.values()].filter((node) => node.level === 'basic').map((node) => node.id).sort(),
			};
			const allSnapshots = [...(version.snapshots ?? []), snapshotRef];
			const dropped = allSnapshots.length > SNAPSHOT_KEEP ? allSnapshots.slice(0, allSnapshots.length - SNAPSHOT_KEEP) : [];
			version.snapshots = allSnapshots.slice(-SNAPSHOT_KEEP);
			await writeVersion(app, version);
			await pruneSnapshotDirs(app, dropped);
			await writeOverview(app, [...working.values()], { version: newVersion, updated: now });
			const core = [...working.values()].reverse().find((node) => node.level === 'core');
			await writeActiveAnchor(app, {
				path: core?.path || preAnchor?.path || '',
				level: 'cognition',
				version: newVersion,
				semanticVersion: newVersion,
				core: version.latest.core,
				categories: version.latest.category,
			});
			const evolvingTags = tagIds.filter((id) => id !== 'unknown');
			for (const id of evolvingTags) {
				const tag = state.tags[id];
				if (!tag) continue;
				state.tags[id] = {
					...tag,
					status: 'fixed',
					count: 0,
					fixedAt: now,
					fixedVersion: newVersion,
					evolutionCount: Math.max(0, Number(tag.evolutionCount) || 0) + 1,
				};
			}
			state.observation = { sinceVersion: newVersion, tasks: 0, errorTags: evolvingTags };
			// 更新了 Core 就重置画像窗口，下一次画像更新必须重新攒任务数。
			if (touched.some((node) => node.level === 'core')) state.profile = { lastAt: now, tasksSince: 0 };
			await writeErrorState(app, state);
			const recordEntry = {
				type: 'evolution',
				taskId: String(record?.taskId ?? ''),
				from: oldVersion,
				version: newVersion,
				magnitude: bumpMagnitude,
				tags: tagIds,
				action: String(proposal.action ?? ''),
				summary: flat(String(proposal.summary ?? ''), 280),
				nodes: touched.map((node) => ({ id: node.id, level: node.level, title: node.title, path: node.path })),
				created,
				removed,
				backup: snapshot.dir,
				date: localDate(),
			};
			await appendEvolution(app, recordEntry);
			await appendAudit(app, {
				type: 'applied',
				taskId: recordEntry.taskId,
				version: newVersion,
				from: oldVersion,
				magnitude: bumpMagnitude,
				tags: tagIds,
				excluded: Array.isArray(excluded) ? excluded : [],
				nodes: recordEntry.nodes,
				removed,
				summary: recordEntry.summary,
				warnings: Array.isArray(warnings) ? warnings : [],
				signals: Array.isArray(signals) ? signals : [],
				unknownClassify: Array.isArray(unknownClassify) && unknownClassify.length ? unknownClassify : undefined,
				draft: auditDraft(proposal),
				review: auditReview(reviewed),
				outcome: 'written',
				dryRun: false,
			});
			emitMemory({
				type: 'evolved',
				taskId: recordEntry.taskId,
				goal: flat(String(record?.goal ?? ''), 120),
				magnitude: bumpMagnitude,
				tags: tagIds,
				version: newVersion,
				from: oldVersion,
				action: recordEntry.action,
				summary: recordEntry.summary,
				nodes: recordEntry.nodes,
				signals: Array.isArray(signals) ? signals.slice(0, 6) : [],
				record: recordEntry,
				anchor: { version: newVersion },
			});
			return {
				ok: true,
				dryRun: false,
				version: newVersion,
				from: oldVersion,
				nodes: recordEntry.nodes,
				removed,
				excluded: Array.isArray(excluded) ? excluded : [],
				backup: snapshot.dir,
			};
		} catch (err) {
			await restoreFailedApply(app, { backups, created, preVersion, preState, preAnchor, state, snapshot });
			throw err;
		}
	};
	return withLock('evolve:apply', run);
}

/* ------------------------------------------------------------------ */
/* 收尾入口                                                            */

export async function handleTaskEnd(api, inputRecord, options = {}) {
	const app = api?.app;
	if (!app || !inputRecord) return { skipped: 'no-app' };
	const record = inputRecord;
	const taskId = String(record.taskId ?? '').trim();
	try {
		// 同一时刻只允许一条演化链：分类 → 判定 → 审查 → 写入，避免并发读到同一版本互相覆盖。
		return await withLock('evolve:run', async () => {
			const config = options.config ?? (await loadConfig(app));
			if (!taskId) return { skipped: 'no-task' };
			if (!options.force) {
				const distilled = await readDistilled(app);
				if (isDistilled(distilled, taskId)) return { skipped: 'distilled' };
			}
			const magnitude = options.force
				? normalizeMagnitude(options.magnitude ?? record.magnitude ?? 'medium')
				: normalizeMagnitude(record.magnitude);
			const cognitionEnabled = Boolean(config.enabled) && config.cognition?.enabled !== false;
			const triggerCount = Math.max(1, Number(config.cognition?.triggerCount) || 3);
			// 轨迹只进任务记录与工具待办；工具/环境失败不属于自我认知演化的证据。
			const rawErrors = normalizeErrorList(record).slice(0, MAX_ERRORS);
			let taxonomy = await loadTaxonomy(app);
			// micro 任务不调模型做归类；本地关键词命中仍然生效，避免零改动误判。
			// 认知演化关闭时也只做本地匹配，不为归类再花一次模型调用。
			const classified = await classifyErrors(api, config, rawErrors, taxonomy, {
				chatImpl: options.chatImpl,
				useModel: cognitionEnabled && options.useModel !== false && magnitude !== 'micro',
				model: options.model,
				timeoutMs: options.classifyTimeoutMs,
				baseUrl: config.cognition?.baseUrl,
				apiKey: config.cognition?.apiKey,
				maxTokens: config.cognition?.maxOutputTokens,
			});
			// 只让认知层标签进入演化；运行层错误留在 excluded，写进审计便于排查。
			const items = classified.items.filter((item) => isCognitionTag(item.tag));
			const excludedTags = unique(
				[...(classified.excluded ?? []), ...classified.items.filter((item) => !isCognitionTag(item.tag))].map((item) => item.tag),
			);
			const tagIds = unique(items.map((item) => item.tag));
			// 审计要讲清「哪条原始错误落到哪个标签」，而不只是一个标签 id。
			const signals = auditSignals(items, classified.excluded ?? []);
			// unknown 只作证据；触发演化后必须由审查者逐条给出归类建议，不能留在 unknown。
			const unknowns = [];
			const unknownSeen = new Set();
			for (const item of [...(classified.items ?? []), ...(classified.excluded ?? [])]) {
				if (String(item?.tag ?? '') !== 'unknown') continue;
				const detail = flat(String(item?.raw ?? ''), 200);
				if (!detail || unknownSeen.has(detail)) continue;
				unknownSeen.add(detail);
				unknowns.push({ detail });
			}
			const recurrenceSignals = (tags) => signals.filter((item) => tags.includes(item.tag));
			// 架构演化独立于认知开关：同一具体工具 / 环境问题连续出现 3 次触发修复待办；
			// 修复记录再作为背景交给认知审查，但始终不写认知节点。
			let architecture = { triggered: [], observed: [] };
			try {
				architecture = await observeArchitecture(app, {
					record,
					excluded: classified.excluded ?? [],
					triggerCount,
				});
			} catch (err) {
				console.warn('[evolve] 架构演化失败', err);
			}
			if (architecture.triggered?.length) {
				await appendAudit(app, {
					type: 'architecture-triggered',
					taskId,
					magnitude,
					repairs: architecture.triggered.map((issue) => ({
						repairId: issue.repairId,
						category: issue.category,
						target: issue.target,
						label: issue.label,
						streak: issue.streak,
					})),
					signals: architecture.triggered.slice(0, 8).map((issue) => ({
						tag: String(issue.target ?? issue.label ?? issue.category ?? ''),
						label: String(issue.label ?? issue.target ?? ''),
						message: flat(String(issue.detail ?? issue.label ?? issue.target ?? ''), 200) || `连续 ${issue.streak ?? 0} 次出现同类问题`,
						layer: 'runtime',
					})),
					outcome: 'repair-queued',
				}).catch(() => undefined);
				emitMemory({
					type: 'architecture-triggered',
					taskId,
					goal: flat(String(record?.goal ?? ''), 120),
					magnitude,
					repairs: architecture.triggered.map((issue) => ({
						key: issue.key,
						category: issue.category,
						target: issue.target,
						label: issue.label,
						streak: issue.streak,
						detail: flat(String(issue.detail ?? ''), 160),
					})),
				});
			}
			if (!cognitionEnabled) return { skipped: 'disabled', architecture, excluded: excludedTags };
			const dryRun = options.dryRun === true || config.cognition?.dryRun !== false;
			const observationTasks = Math.max(1, Number(config.cognition?.observationTasks) || 3);
			const cooldownMs = Math.max(0, Number(config.cognition?.reviewCooldownMinutes ?? 360) * 60000);
			const version = await readVersion(app);
			const state = await readErrorState(app);
			// 首次启用画像窗口时用历史任务补齐计数；补过就不再重复加当前任务。
			const profileSeeded = await seedProfileCounter(app, state);
			const now = new Date().toISOString();
			const observing = Boolean(state.observation.sinceVersion) && state.observation.tasks < observationTasks;
			// 已修复标签再次出现一律算复发，不再依赖观察窗口是否还没走完。
			const recurrence = items.filter((item) => {
				const tag = state.tags[item.tag];
				if (!tag) return false;
				if (tag.status === 'fixed') return true;
				return observing && state.observation.errorTags.includes(item.tag);
			});
			let rollback = null;
			if (recurrence.length) {
				const fixedTags = recurrence.filter((item) => state.tags[item.tag]?.status === 'fixed');
				const targets = unique(
					(fixedTags.length ? fixedTags : recurrence).map((item) =>
						String(state.tags[item.tag]?.fixedVersion || state.observation.sinceVersion || ''),
					),
				);
				// 只有目标快照就是当前版本时才自动回滚；版本已迭代时回滚旧快照会误删后来的规则。
				const targetVersion = targets.includes(version.version) ? version.version : '';
				if (targetVersion && config.cognition?.autoRollback !== false && !dryRun) {
					rollback = await rollbackObservation(api, state, config, recurrence, {
						taskId,
						version,
						targetVersion,
						signals: recurrenceSignals(unique(recurrence.map((item) => item.tag))),
					});
				} else if (!dryRun) {
					const recurrenceTags = unique(recurrence.map((item) => item.tag));
					await appendAudit(app, {
						type: 'rollback-candidate',
						taskId,
						tags: recurrenceTags,
						targetVersion: targetVersion || targets[targets.length - 1] || '',
						reason: targetVersion ? '自动回滚已关闭' : '版本已迭代，未自动回滚旧快照',
						signals: recurrenceSignals(recurrenceTags),
						outcome: 'deferred',
					});
				} else {
					const recurrenceTags = unique(recurrence.map((item) => item.tag));
					await appendAudit(app, {
						type: 'rollback-candidate',
						taskId,
						tags: recurrenceTags,
						targetVersion,
						dryRun: true,
						signals: recurrenceSignals(recurrenceTags),
						outcome: 'deferred',
					});
				}
			}
			// 手动触发 / 重放旧任务不算新任务，否则画像窗口会被测试与手动演化提前撑满。
			if (!profileSeeded && options.force !== true) state.profile.tasksSince = Math.max(0, Number(state.profile.tasksSince) || 0) + 1;
			updateTagStates(state, items, taskId, now);
			if (state.observation.sinceVersion) {
				if (recurrence.length) {
					state.observation = { sinceVersion: '', tasks: 0, errorTags: [] };
				} else {
					state.observation.tasks = Math.max(0, Number(state.observation.tasks) || 0) + 1;
					if (state.observation.tasks >= observationTasks) {
						state.observation = { sinceVersion: '', tasks: 0, errorTags: [] };
					}
				}
			}
			const decision = decideTrigger(magnitude, items, state, triggerCount, recurrence, {
				cooldownMs,
				now: Date.now(),
				dryRun,
			});
			await writeErrorState(app, state);
			if (rollback) {
				await markDistilled(app, taskId, { version: rollback.restoredTo });
				emitMemory({ type: 'evolve-rollback-done', taskId, restoredTo: rollback.restoredTo, tags: tagIds });
				return { ok: true, rolledBack: true, ...rollback, tags: tagIds, excluded: excludedTags };
			}
			if (!decision.trigger) {
				await appendAudit(app, {
					type: 'skip',
					taskId,
					magnitude,
					tags: tagIds,
					excluded: excludedTags,
					reason: decision.reason,
					signals,
					outcome: 'not-triggered',
				});
				await markDistilled(app, taskId, { version: version.version });
				emitMemory({
					type: 'evolve-skip',
					taskId,
					goal: flat(String(record?.goal ?? ''), 120),
					magnitude,
					tags: tagIds,
					reason: decision.reason,
					signals: signals.slice(0, 6),
					counts: Object.fromEntries(tagIds.map((id) => [id, Number(state.tags[id]?.count) || 0])),
				});
				return { ok: true, skipped: 'not-triggered', reason: decision.reason, magnitude, tags: tagIds, excluded: excludedTags };
			}
			// 审查链可能跑几分钟：先把触发前因发到灵动岛，避免用户只看到最后一条结果。
			emitMemory({
				type: 'evolve-start',
				taskId,
				goal: flat(String(record?.goal ?? ''), 120),
				magnitude,
				tags: tagIds,
				reason: decision.reason,
				signals: signals.slice(0, 6),
				counts: Object.fromEntries(tagIds.map((id) => [id, Number(state.tags[id]?.count) || 0])),
				dryRun,
			});
			const graph = await readGraph(app);
			// 画像窗口与用户指令样本一并交给审查链；窗口未到期时不允许改 Core。
			const profile = await buildProfileContext(app, state, config, record);
			const profileAudit = { allowed: profile.allowed, tasksSince: profile.tasksSince, daysSince: profile.daysSince };
			// 架构修复记录只作背景：让认知审查了解自己的工具 / 环境边界，但不据此写节点。
			const architectureText = await buildArchitectureContext(app, 6).catch(() => '');
			const context = {
				magnitude,
				tags: items,
				taskText: taskContext(record),
				graphText: formatGraph(graph),
				version: version.version,
				blacklist: state.blacklist,
				profile,
				taxonomy,
				unknowns,
				...(architectureText ? { architectureText } : {}),
			};
			const reviewed = await reviewLoop(api, config, context, {
				chatImpl: options.chatImpl,
				model: options.model,
				timeoutMs: Number(config.cognition?.timeoutMs) || 120000,
				// 审查者升级为只读子 Agent；测试桩（chatImpl）存在时自动退回单次推理。
				agent: true,
			});
			// unknown 归类建议独立于草案是否通过：先落标签库，再写审计，下一次本地匹配就能命中。
			let unknownClassify = [];
			if (Array.isArray(reviewed.classify) && reviewed.classify.length) {
				try {
					const applied = await applyClassifications(api, taxonomy, reviewed.classify);
					taxonomy = applied.taxonomy ?? taxonomy;
					unknownClassify = applied.classification ?? [];
				} catch (err) {
					console.warn('[evolve] 写回 unknown 归类失败', err);
					unknownClassify = reviewed.classify;
				}
			}
			const finalSignals = annotateUnknownSignals(signals, unknownClassify);
			const validation = reviewed.proposal
				? validateProposal(graph, reviewed.proposal, {
						promoteCount: config.cognition?.promoteCount,
						profileAllowed: profile.allowed,
						profileTasks: profile.tasks.map((item) => item.id),
						taskId: String(record?.taskId ?? ''),
					})
				: { ok: false, errors: [reviewed.error ?? '没有草案'], warnings: [], nodes: [] };
			const reviewedTags = tagIds.filter((id) => id !== 'unknown');
			if (dryRun) {
				// 冷却只针对「已经完整跑过一次审查链」的标签，dry-run 也算跑过；
				// 但会标记为演练冷却，关掉 dry-run 后不再挡真实演化。
				markReviewed(state, reviewedTags, now, true);
				await writeErrorState(app, state);
				await appendAudit(app, {
					type: 'dry-run',
					taskId,
					magnitude,
					tags: tagIds,
					excluded: excludedTags,
					reason: decision.reason,
					profile: profileAudit,
					signals: finalSignals,
					unknownClassify: unknownClassify.length ? unknownClassify : undefined,
					draft: auditDraft(reviewed.proposal),
					review: auditReview(reviewed),
					verdict: reviewed.verdict ?? null,
					valid: validation.ok,
					errors: validation.errors,
					warnings: validation.warnings,
					proposal: reviewed.proposal ?? null,
					outcome: 'dry-run',
				});
				await markDistilled(app, taskId, { version: version.version });
				emitMemory({
					type: 'evolve-dry-run',
					taskId,
					goal: flat(String(record?.goal ?? ''), 120),
					magnitude,
					tags: tagIds,
					version: version.version,
					reason: decision.reason,
					signals: finalSignals.slice(0, 6),
					draft: auditDraft(reviewed.proposal),
					valid: validation.ok,
					errors: validation.errors,
					warnings: validation.warnings,
					verdict: reviewed.verdict ?? null,
				});
				return { ok: true, dryRun: true, version: version.version, tags: tagIds, excluded: excludedTags, validation };
			}
			if (!reviewed.ok || !validation.ok) {
				const error = reviewed.error || validation.errors.join('；') || '审查未通过';
				// 被打回的草案在冷却期内不再原样重跑，避免同一标签反复烧审查额度。
				markReviewed(state, reviewedTags, now);
				await writeErrorState(app, state);
				await appendAudit(app, {
					type: 'rejected',
					taskId,
					magnitude,
					tags: tagIds,
					excluded: excludedTags,
					error,
					profile: profileAudit,
					signals: finalSignals,
					unknownClassify: unknownClassify.length ? unknownClassify : undefined,
					draft: auditDraft(reviewed.proposal),
					review: auditReview(reviewed),
					verdict: reviewed.verdict ?? null,
					errors: validation.errors,
					warnings: validation.warnings,
					proposal: reviewed.proposal ?? null,
					outcome: 'rejected',
				});
				await markDistilled(app, taskId, { version: version.version });
				emitMemory({
					type: 'evolve-rejected',
					taskId,
					goal: flat(String(record?.goal ?? ''), 120),
					magnitude,
					tags: tagIds,
					error,
					reason: decision.reason,
					signals: finalSignals.slice(0, 6),
					draft: auditDraft(reviewed.proposal),
					verdict: reviewed.verdict ?? null,
				});
				return { ok: false, error, tags: tagIds, excluded: excludedTags };
			}
			// 审查通过但草案为空：说明本轮无需改认知，不能凭空推进版本或把标签标成已修复。
			if (!Array.isArray(reviewed.proposal?.nodes) || reviewed.proposal.nodes.length === 0) {
				markReviewed(state, reviewedTags, now);
				await writeErrorState(app, state);
				await appendAudit(app, {
					type: 'no-change',
					taskId,
					magnitude,
					tags: tagIds,
					excluded: excludedTags,
					reason: flat(String(reviewed.proposal?.summary ?? ''), 200) || '审查通过，但草案为空',
					signals: finalSignals,
					unknownClassify: unknownClassify.length ? unknownClassify : undefined,
					draft: auditDraft(reviewed.proposal),
					review: auditReview(reviewed),
					outcome: 'no-change',
				});
				await markDistilled(app, taskId, { version: version.version });
				emitMemory({
					type: 'evolve-skip',
					taskId,
					goal: flat(String(record?.goal ?? ''), 120),
					magnitude,
					tags: tagIds,
					reason: '审查通过，但草案为空',
					signals: finalSignals.slice(0, 6),
					counts: Object.fromEntries(tagIds.map((id) => [id, Number(state.tags[id]?.count) || 0])),
				});
				return { ok: true, skipped: 'no-change', version: version.version, tags: tagIds, excluded: excludedTags };
			}
			const result = await applyProposal(api, {
				proposal: reviewed.proposal,
				graph,
				version,
				state,
				magnitude,
				record,
				items,
				excluded: excludedTags,
				warnings: validation.warnings,
				reviewed,
				signals: finalSignals,
				unknownClassify,
			});
			await markDistilled(app, taskId, { version: result.version });
			return result;
		});
	} catch (err) {
		const message = String(err?.message ?? err).slice(0, 400);
		console.warn('[evolve] 演化失败', err);
		await appendAudit(app, { type: 'error', taskId, error: message }).catch(() => undefined);
		emitMemory({ type: 'evolve-error', taskId, error: message });
		return { ok: false, error: message };
	}
}

/** 手动触发：取最近一条任务记录，按 medium 处理（dry-run 仍只写审计）。 */
export async function forceEvolution(api, reason = 'manual', options = {}) {
	const app = api?.app;
	if (!app) return { ok: false, error: '缺少 app' };
	try {
		const [config, rows] = await Promise.all([loadConfig(app), readTrack(app, 'agent', 800000)]);
		const last = [...rows].reverse().find((row) => row?.type === 'task_end');
		const record = last ?? {
			taskId: `manual-${Date.now().toString(36)}`,
			goal: '手动触发认知演化',
			summary: String(reason),
			reflection: '用户手动触发。',
			status: 'success',
		};
		return await handleTaskEnd(api, { ...record, magnitude: last?.magnitude ?? 'medium' }, {
			...options,
			force: true,
			magnitude: 'medium',
			config,
		});
	} catch (err) {
		return { ok: false, error: String(err?.message ?? err) };
	}
}

export async function buildCognitionSlice(api, options = {}) {
	const app = api?.app;
	if (!app) return { text: '', ids: [], chars: 0 };
	try {
		const config = options.config ?? (await loadConfig(app));
		if (config.cognition?.enabled === false) return { text: '', ids: [], chars: 0 };
		return await buildSlice(app, {
			text: options.text ?? '',
			budgetChars: options.budgetChars ?? config.cognition?.sliceBudgetChars ?? 6000,
			maxBasics: options.maxBasics,
			// 切片默认带「核心认知」= 长期认知文档；system 已有锚点时由调用方关掉。
			includeAnchor: options.includeAnchor !== false,
		});
	} catch (err) {
		console.warn('[evolve] 切片失败', err);
		return { text: '', ids: [], chars: 0 };
	}
}

export async function getEvolutionSnapshot(api) {
	const app = api?.app;
	if (!app) throw new Error('缺少 app');
	const [config, version, errorState, taxonomy, graph, audit, anchor, architecture, repairs] = await Promise.all([
		loadConfig(app),
		readVersion(app),
		readErrorState(app),
		loadTaxonomy(app),
		readGraph(app),
		recentAudit(app, 40),
		readActiveAnchor(app),
		readArchitectureState(app),
		recentArchitectureRepairs(app, 12),
	]);
	return {
		config: config.cognition,
		version,
		errorState,
		taxonomy,
		architecture,
		repairs,
		nodes: graph.map((node) => ({
			id: node.id,
			level: node.level,
			title: node.title,
			parent: node.parent,
			path: node.path,
			tags: node.tags,
			related: node.related,
			body: flat(String(node.body ?? ''), 160),
			version: node.version,
			updatedAt: node.updatedAt,
			evidence: node.evidence,
		})),
		audit,
		anchor,
	};
}

/** 重新生成认知总览笔记；UI 的「看图谱」按钮与首次演化都会用到。 */
export async function refreshOverview(api) {
	const app = api?.app;
	if (!app) return '';
	const [graph, version] = await Promise.all([readGraph(app), readVersion(app)]);
	return writeOverview(app, graph, { version: version.version, updated: new Date().toISOString() });
}
