// 认知螺旋：重大事件 → 子 Agent 重构认知 → 落盘新版本 → 锚点后移。
// 子 Agent 用单次推理实现（内核没有 spawn_subagent；quick 不经过五个切面，
// 因此不会反过来触发门卫或工具事实记录）。

import { cap, localDate } from '../agent/text.js';
import { ensureAnchor, levelOf, readAnchorDoc, updateAnchor, writeAnchorDoc } from './anchor.js';
import { loadConfig } from './config.js';
import { appendEvolution, recentClusterContext, recentUserContext } from './facts.js';
import { judge } from './gatekeeper.js';
import { chat } from './llm.js';
import { emitMemory } from './bus.js';
import { memoryRoot } from './paths.js';

const EVOLVE_TIMEOUT = 90000;

const EVOLVE_SYSTEM = [
	'你是「认知重构专家」。你的唯一任务是把当前认知节点与新的重大事件合并，产出升级后的认知文档。',
	'',
	'写作要求：',
	'- 只输出 Markdown 正文，不要代码围栏、不要解释过程、不要复述提示词。',
	'- 开头是一级标题，紧接着写一段引用摘要：> 摘要：相较于上一版，本次修改了……（1–3 句，点明变化与依据）。',
	'- 保留仍然成立的结论；修正被事件推翻的部分；新结论必须有事实依据。',
	'- 结构固定：## 用户画像 / ## 协作方式 / ## Agent 自我修养 / ## 未决问题',
	'- 具体、可执行、冷静克制，避免空话；总长 600–1200 字。',
].join('\n');

const EVOLVE_SYSTEM_L3 = [
	EVOLVE_SYSTEM,
	'',
	'这一版是元认知层：把反复出现的模式抽象为稳定原则，明确指出仍未验证的假设，并标注哪些结论可能随新事实变化。',
].join('\n');

let evolving = false;
let queued = null;

function previewEvent(event) {
	return cap(String(event.text ?? '').trim(), 3000);
}

function formatRecent(rows) {
	if (!rows.length) return '（暂无）';
	return rows
		.map((row) => {
			const when = String(row.at ?? '').slice(0, 16).replace('T', ' ');
			const kind = row.type ?? 'fact';
			const where = row.path ? ` ${row.path}` : '';
			const tags = Array.isArray(row.tags) && row.tags.length
				? ` ${row.tags.map((tag) => `#${tag}`).join(' ')}`
				: '';
			const text = cap(String(row.text ?? row.summary ?? '').replace(/\s+/g, ' ').trim(), 240);
			return `- ${when} [${kind} w=${row.weight ?? '-'}${where}] ${text}${tags}`;
		})
		.join('\n');
}

function docSummary(text) {
	const matched = String(text ?? '').match(/^\s*>\s*摘要[：:]\s*(.+?)\s*$/m);
	return matched ? cap(matched[1], 240) : '';
}

function sanitizeDoc(text, version) {
	let value = String(text ?? '').trim();
	value = value.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/i, '').trim();
	if (!value) throw new Error('子 Agent 返回空文档');
	if (!/^#\s/m.test(value)) value = `# 认知模型 v${version}\n\n${value}`;
	return value;
}

async function evolve(api, config, event, options = {}) {
	const { anchor, text: anchorText } = await readAnchorDoc(api.app, config.evolve.maxAnchorChars);
	const version = Math.max(1, Number(anchor.version) || 1) + 1;
	const level = version % 3 === 0 ? 'L3_evolution' : 'L2_meta';
	let recent = await recentClusterContext(api.app, 12, 0.2).catch(() => []);
	if (!recent.length) recent = await recentUserContext(api.app, 12, 0.2).catch(() => []);
	const eventText = cap(previewEvent(event), config.evolve.maxEventChars);
	const path = `${memoryRoot(api.app)}/${level}/user_v${version}.md`;
	const started = Date.now();

	const result = await chat(api, config, {
		system: level === 'L3_evolution' ? EVOLVE_SYSTEM_L3 : EVOLVE_SYSTEM,
		text: [
			`当前认知节点（v${anchor.version}，${anchor.level}）：`,
			anchorText || '（空）',
			'',
			`触发事件（来源：${event.path || event.source || '手动'}，权重 ${event.weight ?? '-'}）：`,
			eventText || '（无）',
			'',
			'最近的高权重事实（从旧到新）：',
			formatRecent(recent),
			'',
			`请输出 v${version} 的完整认知文档。`,
		].join('\n'),
		model: config.evolve.model || config.gatekeeper.model,
		temperature: config.evolve.temperature,
		timeoutMs: EVOLVE_TIMEOUT,
	});

	const doc = sanitizeDoc(result.content, version);
	await writeAnchorDoc(api.app, path, `${doc}\n`);
	const nextAnchor = await updateAnchor(api.app, {
		path,
		level: levelOf(path, level),
		version,
	});
	const record = {
		type: 'evolution',
		traceId: String(event.traceId ?? ''),
		version,
		level,
		path,
		summary: docSummary(doc),
		from: anchor.path,
		source: event.source ?? 'auto',
		triggerPath: event.path ?? '',
		reason: options.reason ?? '',
		model: result.model,
		transport: result.transport,
		ms: Date.now() - started,
		date: localDate(),
	};
	await appendEvolution(api.app, record);
	emitMemory({ type: 'evolved', anchor: nextAnchor, record });
	return { ok: true, anchor: nextAnchor, record };
}

async function drain(api, config) {
	try {
		while (queued) {
			const event = queued;
			queued = null;
			try {
				await evolve(api, config, event, { reason: 'queued' });
			} catch (err) {
				const message = String(err?.message ?? err).slice(0, 300);
				console.warn('[memory] 认知演化失败', err);
				await appendEvolution(api.app, {
					type: 'evolution_error',
					traceId: String(event.traceId ?? ''),
					source: event.source ?? 'auto',
					error: message,
				});
				emitMemory({ type: 'evolve-error', error: message });
			}
		}
	} finally {
		evolving = false;
	}
}

/** 门卫 + 演化：重大事件触发，失败只记录不抛出。 */
export async function handleCandidate(api, config, event) {
	if (!config.enabled) return { isMajor: false, skipped: true };
	let verdict;
	if (event?.precomputed && typeof event.precomputed.isMajor === 'boolean') {
		// 事件簇已经用同一次模型调用给出 is_major，不再重复过门卫。
		verdict = { isMajor: event.precomputed.isMajor, record: event.precomputed.record ?? null };
	} else {
		try {
			verdict = await judge(api, config, event);
		} catch (err) {
			console.warn('[memory] 门卫失败', err);
			return { isMajor: false, error: String(err?.message ?? err) };
		}
	}
	if (verdict.record) emitMemory({ type: 'gatekeeper', record: verdict.record });
	if (!verdict.isMajor) return { isMajor: false, record: verdict.record };

	if (evolving) {
		queued = event;
		return { isMajor: true, queued: true, record: verdict.record };
	}
	evolving = true;
	try {
		const out = await evolve(api, config, event, { reason: 'auto' });
		return { isMajor: true, ...out, record: verdict.record };
	} catch (err) {
		const message = String(err?.message ?? err).slice(0, 300);
		console.warn('[memory] 认知演化失败', err);
		await appendEvolution(api.app, {
			type: 'evolution_error',
			traceId: String(event.traceId ?? ''),
			source: event.source ?? 'auto',
			error: message,
		});
		emitMemory({ type: 'evolve-error', error: message });
		return { isMajor: true, ok: false, error: message, record: verdict.record };
	} finally {
		void drain(api, config);
	}
}

/** 手动强制演化：不经过门卫，直接把最近事实交给子 Agent。 */
export async function forceEvolve(api, reason = 'manual') {
	const config = await loadConfig(api.app);
	await ensureAnchor(api.app);
	const rows = await recentUserContext(api.app, 20, 0).catch(() => []);
	const event = {
		source: 'manual',
		path: '',
		weight: 1,
		text: rows.length ? formatRecent(rows) : '用户手动触发了一次认知重构。',
	};
	if (evolving) {
		queued = event;
		return { ok: true, queued: true };
	}
	evolving = true;
	try {
		return await evolve(api, config, event, { reason });
	} catch (err) {
		const message = String(err?.message ?? err).slice(0, 300);
		await appendEvolution(api.app, {
			type: 'evolution_error',
			traceId: String(event.traceId ?? ''),
			source: 'manual',
			error: message,
		});
		emitMemory({ type: 'evolve-error', error: message });
		return { ok: false, error: message };
	} finally {
		void drain(api, config);
	}
}
