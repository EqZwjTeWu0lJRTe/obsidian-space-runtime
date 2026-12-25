import {
	AGENT_TOOL_LABEL,
	INTENT_ENTRY,
	LOCATION_ICON,
	NODE_TYPE_LABEL,
	ROLE_META,
	SOURCE_LABEL,
	TASK_STATUS,
	TRIGGER_KIND,
	appendDiff,
	clockSeconds,
	durationDetail,
	evolutionItemsOf,
	fillHighlighted,
	formatAt,
	fullAt,
	instructionText,
	isInternalText,
	parseDossier,
	planLinesOf,
	prettyJson,
	renderDossier,
	reflectionParts,
	sameText,
	shortText,
	timeOf,
	triggerEntryOf,
} from './helpers.js';
import { clusterPath, evolutionPath, factsPath, gatekeeperPath } from 'lib/memory/paths.js';
import { INTENT_OUTCOMES, intentLogPath } from 'lib/intents-log.js';

// 卡片列表与详情弹窗：用户轨 / Agent 轨 / 灵动岛 / 演化 / 门卫共用一套渲染。
export function createRecordViews(api) {
	let recordContext = { instructions: [], tasks: new Map(), gatekeepers: new Map(), evolutions: new Map() };

	const setContext = (data) => {
		const instructions = (data.logs?.user ?? []).filter(
			(row) => row?.type === 'instruction' && row.text && !isInternalText(row.text),
		);
		const tasks = new Map();
		for (const row of data.logs?.agent ?? []) {
			if (!row?.taskId) continue;
			const entry = tasks.get(row.taskId) ?? {};
			if (row.type === 'task_start') entry.start = row;
			else if (row.type === 'task_end') entry.end = row;
			tasks.set(row.taskId, entry);
		}
		const gatekeepers = new Map();
		for (const row of data.gatekeeper ?? []) {
			if (row?.traceId) gatekeepers.set(row.traceId, row);
		}
		const evolutions = new Map();
		for (const row of data.evolutions ?? []) {
			if (row?.traceId) evolutions.set(row.traceId, row);
		}
		recordContext = { instructions, tasks, gatekeepers, evolutions };
	};

	const expandedKeys = new Set();

	const addWeightDot = (parent, value) => {
		const weight = Number(value);
		if (!Number.isFinite(weight)) return null;
		const dot = parent.createSpan({ cls: `sr-mem-weight ${weight >= 0.7 ? 'is-high' : 'is-low'}` });
		dot.setAttribute('title', `权重 ${weight}`);
		dot.setAttribute('aria-label', `权重 ${weight}`);
		return dot;
	};

	const fillPills = (parent, view) => {
		const chips = [
			...(view.action ? [view.action] : []),
			...(Array.isArray(view.tags) ? view.tags : []),
		].filter((chip) => chip?.text);
		if (!chips.length) return;
		const pills = parent.createDiv({ cls: 'sr-mem-pills' });
		for (const chip of chips) {
			const isAction = chip === view.action;
			pills.createSpan({
				cls: isAction
					? `sr-mem-action ${chip.cls || 'is-muted'}`.trim()
					: `sr-mem-tag ${chip.cls || 'is-tag'}`.trim(),
				text: isAction || chip.raw ? chip.text : `#${chip.text}`,
			});
		}
	};

	// 事件簇节点只留了 160 字；用户轨的 instruction 事实有 500 字，按时间戳回捞。
	const findInstructionFact = (node) => {
		if (!node || node.type !== 'instruction') return null;
		const exact = recordContext.instructions.find((row) => String(row.at) === String(node.at ?? ''));
		if (exact) return exact;
		const time = new Date(node.at).getTime();
		if (!Number.isFinite(time)) return null;
		let best = null;
		let bestDelta = Infinity;
		for (const row of recordContext.instructions) {
			const delta = Math.abs(new Date(row.at).getTime() - time);
			if (delta <= 3000 && delta < bestDelta) {
				best = row;
				bestDelta = delta;
			}
		}
		return best;
	};

	const findInstructionNear = (value, windowMs = 5000) => {
		const time = new Date(value).getTime();
		if (!Number.isFinite(time)) return null;
		let best = null;
		let bestDelta = Infinity;
		for (const row of recordContext.instructions) {
			const delta = Math.abs(new Date(row.at).getTime() - time);
			if (delta <= windowMs && delta < bestDelta) {
				best = row;
				bestDelta = delta;
			}
		}
		return best;
	};

	const detailBlock = (body, title) => {
		const block = body.createDiv({ cls: 'sr-mem-detail-block' });
		block.createDiv({ cls: 'sr-mem-detail-title', text: title });
		return block;
	};

	const detailKV = (block, label, value) => {
		if (value == null || value === '') return;
		const text = String(value);
		const row = block.createDiv({ cls: 'sr-mem-detail-kv' });
		row.createDiv({ cls: 'sr-mem-detail-key', text: label });
		const box = row.createDiv({ cls: 'sr-mem-detail-value' });
		const parsed = parseDossier(text);
		if (parsed) renderDossier(box, parsed);
		else box.setText(text);
	};

	const detailLink = (block, label, path) => {
		if (!path) return;
		const row = block.createDiv({ cls: 'sr-mem-detail-kv' });
		row.createDiv({ cls: 'sr-mem-detail-key', text: label });
		const value = row.createDiv({ cls: 'sr-mem-detail-value' });
		const button = value.createEl('button', { cls: 'sr-mem-detail-link', text: path });
		button.type = 'button';
		button.addEventListener('click', () => void api.open(path));
	};

	const detailEnv = (block, environment, snapshots) => {
		const env = environment && typeof environment === 'object' ? environment : {};
		const labels = (Array.isArray(snapshots) ? snapshots : [])
			.map((item) => String(item?.label ?? '').trim())
			.filter(Boolean);
		detailKV(block, '空间', env.space);
		detailKV(block, '文件', env.file);
		if (env.cursor && Number(env.cursor.line)) {
			detailKV(block, '光标', `第 ${env.cursor.line} 行，第 ${env.cursor.ch || 0} 列`);
		}
		detailKV(block, '最近环境', labels.join('\n'));
	};

	const MAGNITUDE_LABEL = { micro: 'micro · 微', minor: 'minor · 小', medium: 'medium · 中', major: 'major · 大' };

	const tokenNumber = (value) => String(Math.round(Math.max(0, Number(value) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

	const usageText = (usage) => {
		if (!usage || typeof usage !== 'object') return '';
		const prompt = Number(usage.prompt) || 0;
		const completion = Number(usage.completion) || 0;
		const total = Number(usage.total) || prompt + completion;
		if (!prompt && !completion && !total) return '';
		return `${tokenNumber(total)}（输入 ${tokenNumber(prompt)} · 输出 ${tokenNumber(completion)}）`;
	};

	// 次要信息一律进 <details>：轨迹、环境、记录信息默认收起，正文只留需求、指标与结果。
	const detailFold = (parent, title) => {
		const box = parent.createEl('details', { cls: 'sr-mem-detail-fold' });
		box.createEl('summary', { cls: 'sr-mem-detail-fold-title', text: title });
		return box.createDiv({ cls: 'sr-mem-detail-fold-body' });
	};

	const detailMetrics = (parent, metrics) => {
		const list = (Array.isArray(metrics) ? metrics : []).filter(
			(metric) => metric && metric.value != null && String(metric.value).trim(),
		);
		if (!list.length) return;
		const box = parent.createDiv({ cls: 'sr-mem-detail-metrics' });
		for (const metric of list) {
			const cell = box.createDiv({ cls: `sr-mem-detail-metric${metric.accent ? ' is-accent' : ''}` });
			cell.createDiv({ cls: 'sr-mem-detail-metric-label', text: metric.label });
			cell.createDiv({ cls: 'sr-mem-detail-metric-value', text: String(metric.value) });
		}
	};

	const detailText = (parent, value, cls = 'sr-mem-detail-text') => {
		const text = String(value ?? '').trim();
		if (!text) return;
		const parsed = parseDossier(text);
		if (parsed) renderDossier(parent, parsed);
		else fillHighlighted(parent, text, cls);
	};

	const detailGoalText = (parent, value) => {
		const text = String(value ?? '').trim();
		if (!text) return;
		const block = parent.createDiv({ cls: 'sr-mem-detail-goal' });
		block.createDiv({ cls: 'sr-mem-detail-goal-label', text: '用户需求' });
		detailText(block, text, 'sr-mem-detail-goal-text');
	};

	const hasEnvironment = (environment, snapshots) => {
		const env = environment && typeof environment === 'object' ? environment : {};
		return Boolean(env.space || env.file || Number(env.cursor?.line) || (Array.isArray(snapshots) && snapshots.length));
	};

	const detailErrors = (block, errors) => {
		const list = (Array.isArray(errors) ? errors : []).filter((entry) => entry && (entry.tag || entry.detail));
		if (list.length) {
			const box = block.createDiv({ cls: 'sr-mem-detail-errors' });
			for (const entry of list) {
				const row = box.createDiv({ cls: 'sr-mem-detail-error' });
				if (entry.tag) row.createSpan({ cls: 'sr-mem-tag is-bad', text: entry.tag });
				row.createSpan({ cls: 'sr-mem-detail-error-text', text: entry.detail || '—' });
			}
			return;
		}
		const text = String(errors ?? '').trim();
		if (text) block.createDiv({ cls: 'sr-mem-detail-text', text });
	};

	// 「小标题：正文」拆成两行：标题加粗、正文稍淡，长段反思才有层次。
	const splitReflectionLead = (item) => {
		const match = String(item ?? '').match(/^([^：:]{2,24})[：:]\s*([\s\S]+)$/);
		if (!match) return { lead: '', body: String(item ?? '').trim() };
		const lead = match[1].trim();
		const body = match[2].trim();
		if (!body || /^(?:https?|\d+)$/i.test(lead)) return { lead: '', body: String(item ?? '').trim() };
		return { lead, body };
	};

	// 反思只按编号 / 顿号断开，不改写内容；每条「标题 + 正文」分开排版。
	const detailReflection = (parent, value) => {
		const { auto, intro, items } = reflectionParts(value);
		if (!items.length) return;
		const box = parent.createDiv({ cls: `sr-mem-detail-reflection${auto ? ' is-auto' : ''}` });
		if (intro) box.createDiv({ cls: 'sr-mem-detail-reflection-intro', text: intro });
		items.forEach((item, index) => {
			const row = box.createDiv({ cls: 'sr-mem-detail-reflection-row' });
			if (items.length > 1) {
				row.createDiv({ cls: 'sr-mem-detail-reflection-index', text: String(index + 1) });
			}
			const content = row.createDiv({ cls: 'sr-mem-detail-reflection-content' });
			const { lead, body: rest } = splitReflectionLead(item);
			if (lead) {
				content.classList.add('has-lead');
				content.createDiv({ cls: 'sr-mem-detail-reflection-lead', text: lead });
			}
			fillHighlighted(content, rest, 'sr-mem-detail-reflection-text');
		});
	};

	const detailFeedback = (parent, feedback) => {
		const items = evolutionItemsOf({ evolutionFeedback: feedback });
		if (!items.length) return;
		const box = parent.createDiv({ cls: 'sr-mem-detail-feedback' });
		for (const entry of items) {
			const row = box.createDiv({ cls: 'sr-mem-detail-feedback-row' });
			row.createSpan({ cls: 'sr-mem-tag is-muted', text: entry.label });
			const bodyBox = row.createDiv({ cls: 'sr-mem-detail-feedback-body' });
			const title = [entry.name, entry.purpose].filter(Boolean).join(' · ');
			if (title) bodyBox.createDiv({ cls: 'sr-mem-detail-feedback-title', text: title });
			if (entry.detail) bodyBox.createDiv({ cls: 'sr-mem-detail-feedback-detail', text: entry.detail });
		}
	};

	// 轨迹不再塞进「60px 标签 + 值」的键值行：意图往往两三十个字，挤在左列会竖排。
	// 每一步改成一条记录：工具与结果一行，意图整行铺开，目标路径与 diff 依次往下。
	const detailTrace = (block, trace) => {
		if (!Array.isArray(trace) || trace.length === 0) return;
		const list = block.createDiv({ cls: 'sr-mem-detail-trace' });
		for (const [index, row] of trace.slice(-20).entries()) {
			const line = list.createDiv({ cls: 'sr-mem-detail-trace-row' });
			line.createDiv({
				cls: 'sr-mem-detail-trace-index',
				text: String(index + 1).padStart(2, '0'),
			});
			const main = line.createDiv({ cls: 'sr-mem-detail-trace-main' });
			const head = main.createDiv({ cls: 'sr-mem-detail-trace-head' });
			head.createSpan({
				cls: 'sr-mem-detail-trace-tool',
				text: AGENT_TOOL_LABEL[row.tool] || String(row.tool ?? '工具'),
			});
			const ok = row.ok !== false;
			head.createSpan({
				cls: `sr-mem-detail-trace-status ${ok ? 'is-ok' : 'is-bad'}`.trim(),
				text: ok ? '✓ 成功' : '✕ 失败',
			});
			const ms = Number(row.ms);
			if (Number.isFinite(ms) && ms > 0) {
				head.createSpan({ cls: 'sr-mem-detail-trace-ms', text: durationDetail(ms) });
			}
			if (row.diff && (row.diff.added || row.diff.removed)) {
				head.createSpan({
					cls: 'sr-mem-detail-trace-diffstat',
					text: `+${row.diff.added ?? 0} / -${row.diff.removed ?? 0}`,
				});
			}
			main.createDiv({
				cls: 'sr-mem-detail-trace-reason',
				text: row.reason || '未注明意图',
			});
			if (row.target) {
				const target = main.createDiv({ cls: 'sr-mem-detail-trace-target', text: row.target });
				target.setAttribute('title', row.target);
			}
			if (row.diff?.snippet) appendDiff(main, row.diff);
		}
	};

	const appendTraceLinks = (body, traceId) => {
		if (!traceId) return;
		const gate = recordContext.gatekeepers.get(traceId);
		const evo = recordContext.evolutions.get(traceId);
		if (!gate && !evo) return;
		const block = detailBlock(body, '同一轮的后续记录');
		if (gate) {
			detailKV(block, '门卫', `${gate.is_major ? '重大' : '普通'} · ${gate.reason || gate.preview || '—'}`);
		}
		if (evo) {
			detailKV(block, '演化', `v${evo.version ?? '?'} · ${evo.summary || evo.level || '—'}`);
		}
	};

	const openRecordDetail = (view) => {
		const item = view.raw ?? {};
		const nodes = (Array.isArray(item.nodes) ? item.nodes : []).filter((node) => !isInternalText(node?.text));
		const instructionNode = nodes.find((node) => node?.type === 'instruction');
		const instructionFact = findInstructionFact(instructionNode);
		const traceId = item.traceId || instructionFact?.traceId || '';
		const role = ROLE_META[view.role] ? view.role : 'system';
		const roleMeta = ROLE_META[role];
		const titleOf = {
			cluster: '事件簇详情',
			agent: 'Agent 记录详情',
			intent: '被动意图详情',
			evolution: '演化记录详情',
			gatekeeper: '门卫判定详情',
		};
		let text = view.text || '';
		if (view.kind === 'cluster') text = instructionFact?.text || instructionText(item) || text;
		else if (view.kind === 'agent') {
			if (item.merged) text = String(item.summary ?? '').trim() || String(item.goal ?? '').trim() || '（无摘要）';
			else if (item.type === 'task_start') text = String(item.goal ?? '').trim() || '（未命名任务）';
			else if (item.type === 'task_end') text = String(item.summary ?? '').trim() || '（无摘要）';
		} else if (view.kind === 'intent') {
			text = String(item.message ?? '').trim() || '（无提示文案）';
		} else if (view.kind === 'evolution') {
			text = String(item.summary ?? '').trim() || `${item.level || '—'} 已更新`;
		} else if (view.kind === 'gatekeeper') {
			text = item.error || item.reason || item.preview || '';
		}
		const rawPath =
			view.kind === 'cluster'
				? clusterPath(api.app)
				: view.kind === 'intent'
					? intentLogPath(api.app)
					: view.kind === 'evolution'
						? evolutionPath(api.app)
						: view.kind === 'gatekeeper'
							? gatekeeperPath(api.app)
							: factsPath(api.app, 'agent');

		api.system.showModal({
			title: titleOf[view.kind] ?? '记录详情',
			width: 680,
			height: 620,
			render(body, modal) {
				body.addClass('sr-mem-detail');
				body.addClass(`is-${role}`);
				const head = body.createDiv({ cls: 'sr-mem-detail-head' });
				const side = head.createDiv({ cls: 'sr-mem-card-side' });
				const roleIcon = side.createSpan({ cls: 'sr-mem-role', text: roleMeta.icon });
				roleIcon.setAttribute('title', roleMeta.label);
				roleIcon.setAttribute('aria-label', roleMeta.label);
				addWeightDot(side, view.weight);
				side.createEl('time', {
					cls: 'sr-mem-detail-time',
					text: fullAt(item.endAt || item.at || item.shownAt),
				});
				fillPills(head, view);
				const mainText = text || '（无内容）';
				const agentTaskView =
					view.kind === 'agent' && Boolean(item.merged || item.type === 'task_start' || item.type === 'task_end');
				// 任务详情不先铺摘要：需求、指标与结果在下方按优先级排列，避免摘要占掉首屏。
				if (!agentTaskView) {
					const mainDossier = parseDossier(mainText);
					if (mainDossier) renderDossier(body, mainDossier);
					else if (role === 'user') fillHighlighted(body, mainText, 'sr-mem-detail-text');
					else body.createDiv({ cls: 'sr-mem-detail-text', text: mainText });
				}

				if (view.kind === 'cluster') {
					if (nodes.length) {
						const block = detailBlock(body, `行为节点 · ${nodes.length}`);
						for (const node of nodes) {
							const row = block.createDiv({ cls: 'sr-mem-detail-node' });
							const nodeSide = row.createDiv({ cls: 'sr-mem-detail-node-side' });
							addWeightDot(nodeSide, node.weight);
							nodeSide.createEl('time', {
								cls: 'sr-mem-detail-node-time',
								text: clockSeconds(node.at),
							});
							const nodeBody = row.createDiv({ cls: 'sr-mem-detail-node-body' });
							nodeBody.createSpan({
								cls: 'sr-mem-tag is-tag',
								text: NODE_TYPE_LABEL[node.type] || node.type || '事件',
							});
							let nodeText = String(node.text ?? '').trim();
							if (node.type === 'instruction') {
								const fact = findInstructionFact(node);
								if (fact?.text) nodeText = fact.text;
								// 节点没带正文时回落到簇级指令，不把「（无内容）」单独摆出来。
								if (!nodeText && text) nodeText = text;
							}
							// 文件类节点无正文，信息全在路径与停留时长里，不再补一句「（无内容）」；
							// 正文若只是路径的复读，也交给下面那行路径去显示。
							const shownText = nodeText;
							const pathEcho = Boolean(shownText && node.path && shownText === String(node.path).trim());
							const nodeDossier = shownText && !pathEcho ? parseDossier(shownText) : null;
							if (node.type === 'instruction' && shownText && !pathEcho && sameText(shownText, mainText)) {
								// 主文本已经是这条指令，节点区不再复读一遍。
								nodeBody.createDiv({ cls: 'sr-mem-detail-node-echo', text: '指令全文见上方' });
							} else if (nodeDossier) {
								renderDossier(nodeBody, nodeDossier);
							} else if (shownText && !pathEcho && node.type === 'instruction') {
								fillHighlighted(nodeBody, shownText, 'sr-mem-detail-node-text');
							} else if (shownText && !pathEcho) {
								nodeBody.createDiv({ cls: 'sr-mem-detail-node-text', text: shownText });
							}
							if (node.path) {
								nodeBody.createDiv({ cls: 'sr-mem-detail-node-path', text: node.path });
							}
							const dwell = durationDetail(node.dwellMs);
							if (dwell) {
								nodeBody.createDiv({ cls: 'sr-mem-detail-node-meta', text: `停留 ${dwell}` });
							}
						}
					}
					const paths = Array.isArray(item.paths) ? item.paths.filter(Boolean) : [];
					const spaces = Array.isArray(item.spaces) ? item.spaces.filter(Boolean) : [];
					if (paths.length || spaces.length) {
						const block = detailBlock(body, '涉及范围');
						detailKV(block, '空间', spaces.join('、'));
						detailKV(block, '文件', paths.join('\n'));
					}
					const info = detailBlock(body, '记录信息');
					detailKV(info, '开始', fullAt(item.startAt));
					detailKV(info, '结束', fullAt(item.endAt));
					detailKV(info, '用时', durationDetail(item.durationMs));
					detailKV(info, '权重', item.weight != null ? String(item.weight) : '');
					detailKV(info, '来源', item.source);
					if (item.reason && item.reason !== item.source) detailKV(info, '原因', item.reason);
					detailKV(info, '节点数', item.nodeCount != null ? String(item.nodeCount) : '');
					detailKV(info, '模型', item.model);
					detailKV(info, '通道', item.transport);
					detailKV(info, 'Trace', instructionFact?.traceId);
					detailKV(info, '簇 ID', item.clusterId);
					appendTraceLinks(body, traceId);
				} else if (view.kind === 'agent') {
					const pair = item.taskId ? recordContext.tasks.get(item.taskId) : null;
					const taskView = agentTaskView;
					if (taskView) {
						const start = item.merged ? item : item.type === 'task_start' ? item : pair?.start ?? null;
						const end = item.merged ? item : item.type === 'task_end' ? item : pair?.end ?? null;
						const goal = String(start?.goal || end?.goal || '').trim();
						const trace = Array.isArray(end?.trace) ? end.trace : Array.isArray(start?.trace) ? start.trace : [];
						const toolsUsed = Array.isArray(end?.toolsUsed) ? end.toolsUsed : [];
						const status = end ? TASK_STATUS[end.status]?.label ?? end.status : '进行中';
						const usage = usageText(end?.usage ?? start?.usage);

						// 第一屏：需求 → 关键指标。先回答「做了什么、花了多少、用了多久」。
						detailGoalText(body, goal || '（未登记目标）');
						detailMetrics(body, [
							{ label: '状态', value: status || '—', accent: true },
							{ label: '用时', value: end ? durationDetail(end.durationMs) || '—' : '—' },
							{ label: 'Token 花费', value: usage || '未记录' },
							{ label: '工具', value: toolsUsed.length ? `${toolsUsed.length} 种` : '—' },
							{ label: '轨迹', value: trace.length ? `${trace.length} 步` : '—' },
							{ label: '难度', value: start?.difficulty || '' },
							{ label: '量级', value: end?.magnitude ? MAGNITUDE_LABEL[end.magnitude] ?? end.magnitude : '' },
						]);

						// 第二屏：开局。计划逐条列出，环境与快照收进折叠区。
						if (start) {
							const plan = planLinesOf(start);
							const planText = String(start.plan ?? '').trim();
							const envOk = hasEnvironment(start.environment, start.snapshots);
							if (plan.length || planText || envOk) {
								const planBlock = detailBlock(body, '开局');
								if (plan.length) {
									const list = planBlock.createEl('ol', { cls: 'sr-mem-detail-plan' });
									for (const line of plan) list.createEl('li', { text: line });
								} else if (planText) {
									detailText(planBlock, planText);
								}
								if (envOk) {
									const envFold = detailFold(planBlock, '环境与快照');
									detailEnv(envFold, start.environment, start.snapshots);
								}
							}
						}

						// 第三屏：结果。摘要与反思直接渲染，错误逐条列出，改进建议折叠。
						if (end) {
							const resultBlock = detailBlock(body, '结果');
							const summary = String(end.summary ?? '').trim();
							if (summary) {
								resultBlock.createDiv({ cls: 'sr-mem-detail-section-label', text: '摘要' });
								detailText(resultBlock, summary);
							}
							const reflection = String(end.reflection ?? '').trim();
							if (reflection) {
								const parts = reflectionParts(reflection);
								const points = parts.items.length;
								const label = parts.auto ? '收尾说明' : points > 1 ? `反思 · ${points} 点` : '反思';
								resultBlock.createDiv({ cls: 'sr-mem-detail-section-label', text: label });
								detailReflection(resultBlock, reflection);
							}
							if (end.stopped && end.stopped !== 'done') {
								detailKV(resultBlock, '结束方式', end.stopped);
							}
							const errorList = (Array.isArray(end.errors) ? end.errors : []).filter(
								(entry) => entry && (entry.tag || entry.detail),
							);
							const errorFallback = String(end.errorText ?? '').trim();
							if (errorList.length || errorFallback) {
								resultBlock.createDiv({ cls: 'sr-mem-detail-section-label', text: '错误' });
								detailErrors(resultBlock, errorList.length ? errorList : errorFallback);
							}
							const feedback = Array.isArray(end.evolutionFeedback) ? end.evolutionFeedback : [];
							if (feedback.length) {
								detailFeedback(detailFold(resultBlock, `改进建议 · ${feedback.length} 条`), feedback);
							}

							if (trace.length) {
								const traceFold = detailFold(body, `执行轨迹 · ${trace.length} 步`);
								detailTrace(traceFold, trace);
							}
						}

						if (item.trigger) {
							const entry = triggerEntryOf(item.trigger);
							const fold = detailFold(body, '触发上下文');
							detailKV(fold, '方式', TRIGGER_KIND[item.trigger.kind] || item.trigger.kind);
							detailKV(fold, '入口', entry ? `${entry.icon} ${entry.label} — ${entry.desc}` : item.trigger.entry);
							detailKV(
								fold,
								'规则',
								[item.trigger.ruleName, item.trigger.ruleId ? `（${item.trigger.ruleId}）` : ''].join(''),
							);
							detailKV(fold, '按钮', item.trigger.action);
							detailKV(fold, '提示', item.trigger.message);
							detailLink(fold, '文件', item.trigger.path);
						}

						const info = detailFold(body, '记录信息');
						if (item.merged) {
							detailKV(info, '开局', fullAt(item.startedAt));
							detailKV(info, '收尾', fullAt(item.endedAt));
						} else {
							detailKV(info, '时间', fullAt(item.at));
						}
						detailKV(info, '会话', item.sessionId);
						detailKV(info, '线程', item.threadId);
						detailKV(info, '任务 ID', item.taskId);
						detailKV(info, 'Trace', item.traceId);
						detailKV(info, '来源', SOURCE_LABEL[item.source] || item.source);
						detailKV(info, '权重', item.weight != null ? String(item.weight) : '');
						const near = findInstructionNear(item.at || item.startedAt || item.endedAt);
						detailKV(info, '同时段指令', near?.text);
						appendTraceLinks(body, item.traceId);
					} else {
						const block = detailBlock(body, '工具调用');
						detailKV(block, '工具', item.tool);
						detailKV(block, '参数', item.args ? prettyJson(item.args) : '');
						if (!item.ok) detailKV(block, '错误', item.result);
						detailKV(block, '用时', durationDetail(item.durationMs));
						const task = item.taskId ? recordContext.tasks.get(item.taskId) : null;
						detailKV(block, '所属任务', task?.start?.goal || '');
					}
				} else if (view.kind === 'evolution') {
					const info = detailBlock(body, '演化信息');
					detailKV(info, '版本', item.version != null ? `v${item.version}` : '');
					detailKV(info, '层级', item.level);
					detailKV(info, '来源', item.source);
					detailKV(info, '原因', item.reason);
					detailKV(info, '通道', item.transport);
					detailKV(info, '用时', durationDetail(item.ms));
					detailKV(info, 'Trace', item.traceId);
					detailLink(info, '锚点', item.path);
					const gate = item.traceId ? recordContext.gatekeepers.get(item.traceId) : null;
					if (gate) {
						const block = detailBlock(body, '触发它的门卫判定');
						detailKV(block, '结论', gate.is_major ? '重大' : '普通');
						detailKV(block, '理由', gate.reason);
						detailKV(block, '权重', gate.weight != null ? String(gate.weight) : '');
					}
				} else if (view.kind === 'gatekeeper') {
					const info = detailBlock(body, '判定信息');
					detailKV(info, '结论', item.is_major ? '重大' : '普通');
					detailKV(info, '来源', item.source);
					detailKV(info, '权重', item.weight != null ? String(item.weight) : '');
					detailKV(info, '模型', item.model);
					detailKV(info, '用时', durationDetail(item.ms));
					detailLink(info, '文件', item.path);
					detailKV(info, 'Trace', item.traceId);
					detailKV(info, '错误', item.error);
					if (item.preview) {
						const preview = detailBlock(body, '判定预览');
						preview.createDiv({ cls: 'sr-mem-detail-text', text: item.preview });
					}
					const evo = item.traceId ? recordContext.evolutions.get(item.traceId) : null;
					if (evo) {
						const block = detailBlock(body, '后续演化');
						detailKV(block, '版本', `v${evo.version ?? '?'}`);
						detailKV(block, '摘要', evo.summary);
						detailLink(block, '锚点', evo.path);
					}
				} else if (view.kind === 'intent') {
					const outcome = INTENT_OUTCOMES[item.outcome] ?? INTENT_OUTCOMES.pending;
					const trigger = detailBlock(body, '触发上下文');
					detailKV(trigger, '规则', `${item.name}${item.ruleId ? `（${item.ruleId}）` : ''}`);
					const sourceEntry = INTENT_ENTRY[item.source] ?? null;
					detailKV(
						trigger,
						'入口',
						sourceEntry ? `${sourceEntry.icon} ${sourceEntry.label} — ${sourceEntry.desc}` : item.source,
					);
					detailLink(trigger, '文件', item.path);
					detailKV(trigger, '目录', item.folder);
					detailKV(trigger, '空间', item.space);
					detailKV(trigger, '标签', (item.tags ?? []).map((tag) => `#${tag}`).join(' '));
					detailKV(trigger, '文件字数', item.wordCount ? `${item.wordCount} 字` : '');
					detailKV(trigger, '选中字数', item.selectionLength ? `${item.selectionLength} 字` : '');
					const result = detailBlock(body, '推送结果');
					detailKV(result, '结果', `${outcome.icon} ${outcome.label}`);
					detailKV(result, '选择', item.action);
					detailKV(result, '推送于', fullAt(item.shownAt));
					detailKV(result, '倒计时', item.countdownMs ? `${Math.round(item.countdownMs / 1000)} 秒` : '');
					detailKV(result, '失效于', item.expiresAt ? fullAt(item.expiresAt) : '');
					detailKV(result, '处理于', item.resolvedAt ? fullAt(item.resolvedAt) : '');
					if (Array.isArray(item.buttons) && item.buttons.length) {
						const buttons = detailBlock(body, '候选按钮');
						for (const button of item.buttons) {
							detailKV(buttons, button.label, button.ignore ? '忽略并关闭' : '发送给主 Agent');
						}
					}
				}

				const rawBox = body.createEl('details', { cls: 'sr-mem-detail-raw' });
				rawBox.createEl('summary', { text: '原始记录' });
				rawBox.createEl('pre', { text: prettyJson(item) });

				const actions = body.createDiv({ cls: 'sr-mem-detail-actions' });
				const openLog = actions.createEl('button', { cls: 'sr-btn is-ghost', text: '打开原始日志' });
				openLog.type = 'button';
				openLog.addEventListener('click', () => {
					void api.open(rawPath);
					modal.close();
				});
				const close = actions.createEl('button', { cls: 'sr-btn', text: '关闭' });
				close.type = 'button';
				close.addEventListener('click', () => modal.close());
			},
		});
	};

	const renderList = (box, rows, emptyText, render) => {
		const scrollTop = box.scrollTop;
		box.empty();
		if (!rows.length) {
			box.createDiv({ cls: 'sr-sys-hint', text: emptyText });
			return;
		}
		for (const rowData of rows) {
			const view = render(rowData);
			const key = view.key || `${view.time}:${String(view.text ?? '').slice(0, 24)}`;
			const role = ROLE_META[view.role] ? view.role : 'system';
			const card = box.createDiv({ cls: `sr-mem-card is-${role}` });

			const open = () => openRecordDetail(view);
			card.setAttribute('tabindex', '0');
			card.setAttribute('role', 'button');
			card.setAttribute('aria-label', '查看完整上下文');
			card.addEventListener('click', (event) => {
				if (event.target.closest('.sr-mem-card-toggle')) return;
				const selection = window.getSelection?.();
				if (selection && !selection.isCollapsed && card.contains(selection.anchorNode)) return;
				open();
			});
			card.addEventListener('keydown', (event) => {
				if (event.key !== 'Enter' && event.key !== ' ') return;
				if (event.target.closest('.sr-mem-card-toggle')) return;
				event.preventDefault();
				open();
			});

			// 顶部元数据：头像 + 名字 + 时间 + 地点。
			const metaRow = card.createDiv({ cls: 'sr-mem-meta' });
			const roleMeta = ROLE_META[role];
			const roleIcon = metaRow.createSpan({ cls: 'sr-mem-role', text: roleMeta.icon });
			roleIcon.setAttribute('title', roleMeta.label);
			roleIcon.setAttribute('aria-label', roleMeta.label);
			metaRow.createSpan({ cls: 'sr-mem-name', text: roleMeta.name });
			addWeightDot(metaRow, view.weight);
			const time = metaRow.createEl('time', { cls: 'sr-mem-card-time', text: view.time || '' });
			if (view.title) time.setAttribute('title', view.title);
			if (view.location) {
				const location = metaRow.createDiv({ cls: 'sr-mem-location' });
				const kindIcon = LOCATION_ICON[view.locationKind];
				if (kindIcon) location.createSpan({ cls: 'sr-mem-location-icon', text: kindIcon });
				location.createSpan({ cls: 'sr-mem-location-text', text: view.location });
				location.setAttribute('title', view.locationTitle || view.location);
				location.setAttribute('aria-label', `位置：${view.locationTitle || view.location}`);
			}

			// 中部动作：彩色动词是这一行的视觉焦点，其他分类退成小标签。
			const actionBar = card.createDiv({ cls: 'sr-mem-action-bar' });
			if (view.action?.text) {
				actionBar.createSpan({
					cls: `sr-mem-action ${view.action.cls || 'is-muted'}`.trim(),
					text: view.action.text,
				});
			}
			for (const chip of Array.isArray(view.tags) ? view.tags : []) {
				if (!chip?.text) continue;
				actionBar.createSpan({
					cls: `sr-mem-tag ${chip.cls || 'is-tag'}`.trim(),
					text: chip.raw ? chip.text : `#${chip.text}`,
				});
			}
			if (view.meta) {
				const note = actionBar.createSpan({ cls: 'sr-mem-action-note', text: view.meta });
				note.setAttribute('title', view.meta);
			}

			if (Array.isArray(view.stats) && view.stats.length) {
				const stats = card.createDiv({ cls: 'sr-mem-card-stats' });
				for (const entry of view.stats) {
					if (!entry?.text) continue;
					const chip = stats.createSpan({
						cls: `sr-mem-card-stat${entry.tone === 'bad' ? ' is-bad' : ''}`.trim(),
						text: entry.text,
					});
					if (entry.title) chip.setAttribute('title', entry.title);
				}
			}

			// 底部正文：独立容器，顶部留 12px，字号和行高都放宽。
			const content = card.createDiv({ cls: 'sr-mem-card-body' });
			const text = String(view.text ?? '').trim() || '（空）';
			// 用户原话要能一眼认出标签、双链和代码；其余角色保持纯文本。
			const body =
				role === 'user'
					? fillHighlighted(content, text, 'sr-mem-card-text is-clamped')
					: content.createDiv({ cls: 'sr-mem-card-text is-clamped', text });
			if (view.sub) content.createDiv({ cls: 'sr-mem-card-sub', text: view.sub });
			if (view.note) content.createDiv({ cls: 'sr-mem-card-note', text: view.note });

			// line-clamp 下 scrollHeight 不会变，只能临时放开夹取量一次真实高度。
			// 卡片还在隐藏标签页里时量不到高度，退化成字数判断。
			const clampedHeight = body.clientHeight;
			let overflow;
			if (clampedHeight > 0) {
				body.classList.remove('is-clamped');
				const fullHeight = body.scrollHeight;
				body.classList.add('is-clamped');
				overflow = fullHeight > clampedHeight + 1;
			} else {
				overflow = text.length > 60 || text.includes('\n');
			}
			// 任务卡片只留两行目标与结果，完整内容进详情；展开按钮只留给用户原话。
			if (!overflow || view.kind === 'agent') {
				expandedKeys.delete(key);
			} else {
				const toggle = content.createEl('button', { cls: 'sr-mem-card-toggle', text: '展开全文 ▾' });
				toggle.type = 'button';
				const sync = () => {
					const open = expandedKeys.has(key);
					body.classList.toggle('is-clamped', !open);
					toggle.setText(open ? '收起 ▴' : '展开全文 ▾');
					toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
				};
				toggle.addEventListener('click', (event) => {
					event.stopPropagation();
					if (expandedKeys.has(key)) expandedKeys.delete(key);
					else expandedKeys.add(key);
					sync();
				});
				sync();
			}
		}
		box.scrollTop = scrollTop;
	};

	return { setContext, renderList, openRecordDetail };
}
