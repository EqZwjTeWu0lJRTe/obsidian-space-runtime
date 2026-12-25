// 认知演化设置页 / 面板：认知线、架构线。
// 从记忆引擎拆出，只负责演化图谱与运行层问题；卡片和详情弹窗与记忆引擎共用 detail.js。

import { hint } from '../ui.js';
import { getMemorySnapshot } from 'lib/memory/engine.js';
import { cognitionModel, getEvolutionSnapshot, isCognitionTag, refreshOverview } from 'lib/agent/evolve.js';
import { architectureRepairPath, architectureStatePath, auditPath, versionPath } from 'lib/agent/evolve/paths.js';
import { CATEGORY_LABELS as ARCHITECTURE_CATEGORY_LABELS, REPAIR_LABELS as ARCHITECTURE_REPAIR_LABELS } from 'lib/agent/evolve/architecture.js';
import { onMemoryEvent } from 'lib/memory/bus.js';
import { evolutionPath, gatekeeperPath } from 'lib/memory/paths.js';
import { createRecordViews } from './detail.js';
import { formatAt, renderEvolutionRow, renderGatekeeperRow } from './helpers.js';

const TAB_KEY = 'sr:cognition-monitor-tab';
const TABS = [
	['cognition', '认知线'],
	['architecture', '架构线'],
];

export async function renderCognitionMonitor(container, api) {
	container.addClass('sr-mem-shell');
	const openFileButton = (parent, label, getPath) => {
		const button = parent.createEl('button', { cls: 'sr-btn is-ghost', text: label });
		button.addEventListener('click', () => {
			const path = typeof getPath === 'function' ? getPath() : getPath;
			if (path) void api.open(path);
		});
		return button;
	};

	let disposed = false;
	let snapshot;
	try {
		snapshot = await getMemorySnapshot(api);
	} catch (err) {
		hint(container, `记忆快照读取失败：${String(err?.message ?? err)}`);
		return;
	}
	const recordViews = createRecordViews(api);
	recordViews.setContext(snapshot);

	/* ---------------- 标签页 ---------------- */
	const tabBar = container.createDiv({ cls: 'sr-mem-tabs' });
	const tabButtons = new Map();
	const tabPanels = new Map();
	let activeTab = 'cognition';

	const activate = (id) => {
		if (!tabPanels.has(id)) return;
		activeTab = id;
		for (const [key, button] of tabButtons) button.classList.toggle('is-active', key === id);
		for (const [key, panel] of tabPanels) panel.classList.toggle('is-active', key === id);
		try {
			window.localStorage.setItem(TAB_KEY, id);
		} catch {
			/* 存储不可用时只影响认知当前页 */
		}
	};

	for (const [id, label] of TABS) {
		const button = tabBar.createEl('button', { cls: 'sr-mem-tab', text: label });
		button.type = 'button';
		button.addEventListener('click', () => {
			activate(id);
			renderActive();
			scheduleRefresh(0);
		});
		tabButtons.set(id, button);
		tabPanels.set(id, container.createDiv({ cls: 'sr-mem-panel' }));
	}

	const cognition = tabPanels.get('cognition');
	cognition.addClass('sr-cog-panel');

	// 顶部：当前激活认知。版本与运行状态是这张卡的主角，细节都收进小字。
	const cognitionHero = cognition.createDiv({ cls: 'sr-cog-hero' });
	const cognitionHeroHead = cognitionHero.createDiv({ cls: 'sr-cog-hero-head' });
	cognitionHeroHead.createSpan({ cls: 'sr-cog-hero-kicker', text: '🧠 当前激活认知' });
	const cognitionVersion = cognitionHeroHead.createSpan({ cls: 'sr-cog-version', text: 'v—' });
	const cognitionBadge = cognitionHeroHead.createSpan({ cls: 'sr-cog-badge is-dry', text: '试运行' });
	const cognitionObsLine = cognitionHero.createDiv({ cls: 'sr-cog-hero-line', text: '尚无认知状态。' });
	const cognitionStats = cognitionHero.createDiv({ cls: 'sr-cog-stats' });
	const cognitionStatRefs = {};
	for (const [level, label] of [
		['core', '核心认知'],
		['category', '类规则'],
		['basic', '基础规则'],
	]) {
		const stat = cognitionStats.createDiv({ cls: 'sr-cog-stat' });
		cognitionStatRefs[level] = {
			box: stat,
			value: stat.createDiv({ cls: 'sr-cog-stat-value', text: '0' }),
		};
		stat.createDiv({ cls: 'sr-cog-stat-label', text: label });
	}
	const cognitionMeta = cognitionHero.createDiv({ cls: 'sr-cog-hero-meta', text: '' });
	const cognitionActions = cognitionHero.createDiv({ cls: 'sr-cog-actions' });
	openFileButton(cognitionActions, '📄 查看核心锚点文件', () => snapshot.anchor.path);
	const graphButton = cognitionActions.createEl('button', {
		cls: 'sr-btn is-primary sr-cog-graph-btn',
		text: '🕸️ 在 Obsidian 图谱中查看认知网络',
	});
	const cognitionActionHint = hint(cognitionHero, '');

	// 演化范围：只列字段名，不回显任务内容；工具与环境问题只进任务记录与工具待办。
	const scopeBlock = cognition.createDiv({ cls: 'sr-cog-block sr-cog-scope' });
	scopeBlock.createEl('h3', { cls: 'sr-cog-block-title', text: '🧾 进入演化的字段' });
	scopeBlock.createDiv({
		cls: 'sr-cog-block-desc',
		text: '这里只展示字段名，不回显具体内容；不进入的两项都属于工具/运行层问题，只进任务记录与工具待办，分类与修复记录见「架构线」。',
	});
	const scopeRows = [
		['进入演化', 'is-in', ['任务编号', '目标与计划', '状态与量级', '任务摘要', '反思', '认知错误标签', '成功工具轨迹', '用户指令样本']],
		['不进入', 'is-out', ['工具与环境错误（含失败轨迹）', '工具与环境改进建议']],
	];
	for (const [label, tone, fields] of scopeRows) {
		const row = scopeBlock.createDiv({ cls: 'sr-cog-scope-row' });
		row.createSpan({ cls: 'sr-cog-scope-label', text: label });
		for (const field of fields) row.createSpan({ cls: `sr-cog-scope-chip ${tone}`, text: field });
	}

	// 错误类型表：这里只放认知层；工具 / 环境标签归「架构线」。
	const typeBlock = cognition.createDiv({ cls: 'sr-cog-block sr-cog-types' });
	const typeHead = typeBlock.createDiv({ cls: 'sr-cog-block-head' });
	typeHead.createEl('h3', { cls: 'sr-cog-block-title', text: '📚 错误类型表' });
	const typeCount = typeHead.createSpan({ cls: 'sr-cog-types-count', text: '' });
	typeBlock.createDiv({
		cls: 'sr-cog-block-desc',
		text: '先按关键词本地匹配，未命中的描述再交给审查模型归类；模型新增类型只接受 logic. / rule. 前缀。工具 / 环境等运行层标签见「架构线」。',
	});
	const typeBody = typeBlock.createDiv({ cls: 'sr-cog-types-body' });

	// 中部：症状诊断。
	const symptomBlock = cognition.createDiv({ cls: 'sr-cog-block' });
	symptomBlock.createEl('h3', { cls: 'sr-cog-block-title', text: '🩺 系统症状诊断' });
	symptomBlock.createDiv({
		cls: 'sr-cog-block-desc',
		text: '触发自我演化的错误标签。红色是仍在反复出现的症状，绿色是已被认知升级修复的症状。',
	});
	const symptomList = symptomBlock.createDiv({ cls: 'sr-cog-symptoms' });

	// 认知结构：三层节点的物理呈现。
	const structureBlock = cognition.createDiv({ cls: 'sr-cog-block' });
	const structureHead = structureBlock.createDiv({ cls: 'sr-cog-block-head' });
	structureHead.createEl('h3', { cls: 'sr-cog-block-title', text: '🧩 认知结构' });
	const structureActions = structureHead.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(structureActions, '版本文件', () => versionPath(api.app));
	openFileButton(structureActions, '审计日志', () => auditPath(api.app));
	structureBlock.createDiv({
		cls: 'sr-cog-block-desc',
		text: 'Core → Category → Basic 三层；点击节点可直接打开对应的 Markdown 笔记。',
	});
	const structureList = structureBlock.createDiv({ cls: 'sr-cog-levels' });

	// 底部：语义化进化时间轴。
	const timelineBlock = cognition.createDiv({ cls: 'sr-cog-block' });
	timelineBlock.createEl('h3', { cls: 'sr-cog-block-title', text: '⏱️ 认知进化时间轴' });
	timelineBlock.createDiv({
		cls: 'sr-cog-block-desc',
		text: '按时间倒序，每条记录展开「触发症状 → 管理者处置 → 审查复核 → 最终结果」。试运行只写审计；正式更新会同时生成版本快照与回滚点。',
	});
	const timelineList = timelineBlock.createDiv({ cls: 'sr-cog-timeline' });

	// 旧螺旋与门卫只作历史参考，默认折叠，避免和新时间轴抢版面。
	const evolutionSection = cognition.createEl('details', { cls: 'sr-cog-legacy' });
	evolutionSection.createEl('summary', { cls: 'sr-cog-legacy-summary', text: '旧螺旋演化记录' });
	evolutionSection.createDiv({
		cls: 'sr-cog-block-desc',
		text: '聚类旁路触发的大事件演化；新引擎的正式演化见上方时间轴。',
	});
	const evolutionActions = evolutionSection.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(evolutionActions, '打开演化日志', () => evolutionPath(api.app));
	const evolutionHint = hint(evolutionSection, '');
	const evolutionList = evolutionSection.createDiv({ cls: 'sr-mem-log sr-cog-legacy-log' });

	const decisionSection = cognition.createEl('details', { cls: 'sr-cog-legacy' });
	decisionSection.createEl('summary', { cls: 'sr-cog-legacy-summary', text: '门卫判定（旧）' });
	decisionSection.createDiv({
		cls: 'sr-cog-block-desc',
		text: '仅供聚类旁路的旧螺旋；新引擎由 task_end 自评触发，不再调用门卫。',
	});
	const decisionActions = decisionSection.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(decisionActions, '打开判定日志', () => gatekeeperPath(api.app));
	const decisionHint = hint(decisionSection, '');
	const decisionList = decisionSection.createDiv({ cls: 'sr-mem-log sr-cog-legacy-log' });
	/* ---------------- 架构线 ---------------- */
	const architecture = tabPanels.get('architecture');
	architecture.addClass('sr-cog-panel');

	const architectureHero = architecture.createDiv({ cls: 'sr-cog-hero' });
	const architectureHeroHead = architectureHero.createDiv({ cls: 'sr-cog-hero-head' });
	architectureHeroHead.createSpan({ cls: 'sr-cog-hero-kicker', text: '🛠️ 架构演化' });
	const architectureBadge = architectureHeroHead.createSpan({ cls: 'sr-cog-badge is-dry', text: '仅观察' });
	const architectureObsLine = architectureHero.createDiv({
		cls: 'sr-cog-hero-line',
		text: '尚无架构问题；任务收尾的 errors 与 evolution_feedback 会自动归类累计。',
	});
	const architectureMeta = architectureHero.createDiv({ cls: 'sr-cog-hero-meta', text: '' });
	const architectureActions = architectureHero.createDiv({ cls: 'sr-cog-actions' });
	openFileButton(architectureActions, '📄 打开架构状态', () => architectureStatePath(api.app));
	openFileButton(architectureActions, '🧾 打开修复记录', () => architectureRepairPath(api.app));

	const architectureBlock = architecture.createDiv({ cls: 'sr-cog-block sr-cog-architecture' });
	const architectureHead = architectureBlock.createDiv({ cls: 'sr-cog-block-head' });
	architectureHead.createEl('h3', { cls: 'sr-cog-block-title', text: '🔧 问题与修复' });
	const architectureCount = architectureHead.createSpan({ cls: 'sr-cog-arch-count', text: '' });
	architectureBlock.createDiv({
		cls: 'sr-cog-block-desc',
		text: '工具缺陷、缺少工具、环境限制等运行层问题独立计数；同一具体问题连续 3 次触发修复待办，由 Agent 创建或修正工具。修复记录只交给认知演化参考，不写认知节点。',
	});
	const architectureBody = architectureBlock.createDiv({ cls: 'sr-cog-arch-body' });

	// 运行层错误类型表：从认知线搬来，和工具 / 环境问题放在同一页。
	const archTypeBlock = architecture.createDiv({ cls: 'sr-cog-block sr-cog-types' });
	const archTypeHead = archTypeBlock.createDiv({ cls: 'sr-cog-block-head' });
	archTypeHead.createEl('h3', { cls: 'sr-cog-block-title', text: '📚 运行层错误类型' });
	const archTypeCount = archTypeHead.createSpan({ cls: 'sr-cog-types-count', text: '' });
	archTypeBlock.createDiv({
		cls: 'sr-cog-block-desc',
		text: '工具缺陷、缺少工具、环境限制等错误标签：不累计认知标签、不触发认知审查，只进审计与这里的修复待办。',
	});
	const archTypeBody = archTypeBlock.createDiv({ cls: 'sr-cog-types-body' });
	const LEVEL_META = {
		core: { icon: '🧠', label: '核心认知' },
		category: { icon: '📚', label: '类规则' },
		basic: { icon: '🧩', label: '基础规则' },
	};
	const AUDIT_META = {
		applied: { icon: '🟢', label: '正式进化成功', tone: 'is-applied' },
		'dry-run': { icon: '🟡', label: '试运行记录（Dry-Run）', tone: 'is-dry' },
		rejected: { icon: '⛔', label: '审查未通过', tone: 'is-error' },
		skip: { icon: '🔵', label: '未触发演化', tone: 'is-skip' },
		'no-change': { icon: '🧩', label: '审查通过，无需变更', tone: 'is-skip' },
		rollback: { icon: '↩️', label: '观察期回滚', tone: 'is-warn' },
		'rollback-candidate': { icon: '⚠️', label: '观察期复发', tone: 'is-warn' },
		'rollback-error': { icon: '⚠️', label: '回滚失败', tone: 'is-error' },
		'architecture-triggered': { icon: '🛠️', label: '触发架构修复', tone: 'is-warn' },
		error: { icon: '⚠️', label: '演化运行失败', tone: 'is-error' },
	};
	// 管理者草案动作 → 人话，时间轴卡片的「起草」行直接引用。
	const DRAFT_ACTION_LABELS = {
		add_basic: '新增 Basic 规则',
		update_basic: '修改 Basic 规则',
		remove_basic: '删除 Basic 规则',
		promote_category: '晋升 Category 规则',
		update_category: '修改 Category 规则',
		update_core: '改写 Core 认知',
	};
	const MAGNITUDE_LABEL = { minor: 'minor（小）', medium: 'medium（中）', major: 'major（大）' };

	const auditFooter = (parts) =>
		parts
			.map((part) => String(part ?? '').trim())
			.filter((part) => part && part !== '—')
			.join(' · ');

	// 错误类型表两页共用：认知层在「认知线」，运行层在「架构线」。
	const renderTypeGroup = (parent, label, tone, note, entries) => {
		if (!entries.length) return;
		const group = parent.createDiv({ cls: 'sr-cog-type-group' });
		const groupHead = group.createDiv({ cls: 'sr-cog-type-head' });
		groupHead.createSpan({ cls: `sr-cog-type-badge ${tone}`, text: label });
		groupHead.createSpan({ cls: 'sr-cog-type-note', text: note });
		const table = group.createEl('table', { cls: 'sr-cog-type-table' });
		const headerRow = table.createEl('tr');
		for (const title of ['类型', '标签 id', '处理动作']) headerRow.createEl('th', { text: title });
		for (const entry of entries) {
			const row = table.createEl('tr');
			const nameCell = row.createEl('td', { cls: 'sr-cog-type-name' });
			nameCell.createSpan({ text: entry.label || entry.id });
			if (entry.auto) nameCell.createSpan({ cls: 'sr-cog-type-auto', text: '自动' });
			row.createEl('td', { cls: 'sr-cog-type-id', text: entry.id });
			row.createEl('td', { cls: 'sr-cog-type-action', text: entry.action || '—' });
		}
	};
	const renderCognition = (evo) => {
		// 顶部快照：版本、运行状态、观察进度、三层结构。
		const counts = { core: 0, category: 0, basic: 0 };
		for (const node of evo?.nodes ?? []) {
			if (counts[node.level] != null) counts[node.level] += 1;
		}
		const dry = evo?.config?.dryRun !== false;
		cognitionVersion.setText(`v${evo?.version?.version ?? '—'}`);
		cognitionBadge.setText(dry ? '试运行 Dry-Run' : '正式写入');
		cognitionBadge.className = `sr-cog-badge ${dry ? 'is-dry' : 'is-live'}`;
		const observation = evo?.errorState?.observation ?? { tasks: 0, errorTags: [] };
		const observationTasks = Math.max(1, Number(evo?.config?.observationTasks) || 3);
		cognitionObsLine.setText(
			!evo
				? '尚无认知状态；首次 task_end 后生成。'
				: observation.errorTags?.length
					? `观察期 ${observation.tasks}/${observationTasks} 任务 · 监控 ${observation.errorTags.join('、')}`
					: '无观察期：下次正式演化后开始观察',
		);
		for (const [level, refs] of Object.entries(cognitionStatRefs)) {
			refs.value.setText(String(counts[level] ?? 0));
			refs.box.toggleClass('is-empty', !counts[level]);
		}
		cognitionMeta.setText(
			evo
				? `审查模型 ${cognitionModel({ cognition: evo.config })} · 自动回滚 ${evo.config?.autoRollback === false ? '关闭' : '开启'} · 最近更新 ${formatAt(evo.version?.updatedAt)}`
				: '',
		);

		// 错误类型表：只列认知层；运行层（工具 / 环境）在「架构线」单独展示。
		typeBody.empty();
		const taxonomyTags = (evo?.taxonomy?.tags ?? []).filter((entry) => entry?.id && entry.id !== 'unknown');
		const cognitionTypes = taxonomyTags.filter((entry) => isCognitionTag(entry.id));
		typeCount.setText(cognitionTypes.length ? `${cognitionTypes.length} 认知` : '');
		if (!cognitionTypes.length) {
			typeBody.createDiv({
				cls: 'sr-cog-empty',
				text: '暂无认知层错误类型；工具 / 环境等运行层标签见「架构线」。',
			});
		} else {
			renderTypeGroup(typeBody, '认知层', 'is-in', '参与自我认知演化', cognitionTypes);
		}

		// 症状诊断：active 在前、fixed 在后，颜色和文案都按人的阅读顺序组织。
		symptomList.empty();
		const tags = Object.entries(evo?.errorState?.tags ?? {}).map(([id, value]) => ({ id, ...value }));
		tags.sort(
			(a, b) =>
				Number(a.status === 'fixed') - Number(b.status === 'fixed') ||
				(Number(b.count) || 0) - (Number(a.count) || 0),
		);
		if (!tags.length) {
			symptomList.createDiv({ cls: 'sr-cog-empty', text: '暂无错误标签。' });
		}
		const taxonomyById = new Map((evo?.taxonomy?.tags ?? []).map((entry) => [entry.id, entry]));
		const triggerCount = Math.max(1, Number(evo?.config?.triggerCount) || 3);
		for (const tag of tags.slice(0, 12)) {
			const fixed = tag.status === 'fixed';
			const count = Number(tag.count) || 0;
			const card = symptomList.createDiv({ cls: `sr-cog-symptom ${fixed ? 'is-fixed' : 'is-active'}` });
			const head = card.createDiv({ cls: 'sr-cog-symptom-head' });
			head.createSpan({
				cls: 'sr-cog-symptom-flag',
				text: fixed ? '🟢' : count >= triggerCount ? '🔴' : '🟠',
			});
			head.createSpan({
				cls: 'sr-cog-symptom-title',
				text: fixed ? `已修复：${tag.label || tag.id}` : tag.label || tag.id,
			});
			head.createSpan({
				cls: 'sr-cog-symptom-count',
				text: fixed ? '已纳入认知' : `累计触发 ${count} 次`,
			});
			card.createSpan({ cls: 'sr-cog-symptom-id', text: tag.id });
			const action = taxonomyById.get(tag.id)?.action;
			const desc = fixed
				? `已于 ${formatAt(tag.fixedAt)} 完成认知升级${tag.fixedVersion ? `（v${tag.fixedVersion}）` : ''}。`
				: tag.id === 'unknown'
					? '未归类问题；下一次出现时由大模型重新归类。'
					: action
						? `${action}。${count < triggerCount ? `再出现 ${triggerCount - count} 次即进入演化审查。` : '已达到演化阈值。'}`
						: '继续观察；同类问题累计后进入演化审查。';
			card.createDiv({ cls: 'sr-cog-symptom-desc', text: desc });
			const foot = auditFooter([
				tag.firstAt ? `首次 ${formatAt(tag.firstAt)}` : '',
				tag.lastAt ? `最近 ${formatAt(tag.lastAt)}` : '',
			]);
			if (foot) card.createDiv({ cls: 'sr-cog-symptom-foot', text: foot });
		}
		const blacklist = evo?.errorState?.blacklist ?? [];
		if (blacklist.length) {
			symptomList.createDiv({
				cls: 'sr-cog-empty',
				text: `回滚黑名单：${blacklist.map((item) => `v${item.version}`).join('、')}`,
			});
		}

		// 认知结构：点击卡片打开对应笔记。
		structureList.empty();
		const nodes = Array.isArray(evo?.nodes) ? evo.nodes : [];
		if (!nodes.length) {
			structureList.createDiv({
				cls: 'sr-cog-empty',
				text: '暂无认知节点。完成一次正式演化后，Basic 规则会出现在这里。',
			});
		} else {
			const byId = new Map(nodes.map((node) => [node.id, node]));
			for (const level of ['core', 'category', 'basic']) {
				const group = nodes.filter((node) => node.level === level);
				if (!group.length) continue;
				const box = structureList.createDiv({ cls: `sr-cog-level is-${level}` });
				const head = box.createDiv({ cls: 'sr-cog-level-head' });
				head.createSpan({ text: `${LEVEL_META[level].icon} ${LEVEL_META[level].label}` });
				head.createSpan({ cls: 'sr-cog-level-count', text: String(group.length) });
				const cards = box.createDiv({ cls: 'sr-cog-nodes' });
				for (const node of group) {
					const card = cards.createDiv({ cls: 'sr-cog-node' });
					const nodeHead = card.createDiv({ cls: 'sr-cog-node-head' });
					nodeHead.createSpan({ cls: 'sr-cog-node-title', text: node.title || node.id });
					nodeHead.createSpan({ cls: 'sr-cog-node-id', text: node.id });
					if (node.body) card.createDiv({ cls: 'sr-cog-node-body', text: node.body });
					const metaParts = [];
					if (node.parent) metaParts.push(`上级：${byId.get(node.parent)?.title ?? node.parent}`);
					const related = (node.related ?? [])
						.map((item) => byId.get(item.id)?.title ?? item.id)
						.filter(Boolean);
					if (related.length) metaParts.push(`横向关联：${related.join('、')}`);
					if (node.updatedAt) metaParts.push(`更新于 ${formatAt(node.updatedAt)}`);
					if (metaParts.length) card.createDiv({ cls: 'sr-cog-node-meta', text: metaParts.join(' · ') });
					if (node.path) card.addEventListener('click', () => void api.open(node.path));
				}
			}
		}

		// 时间轴：每条记录是一条完整事件，按「触发 → 修改 → 审查 → 结果」讲清。
		timelineList.empty();
		const audit = Array.isArray(evo?.audit) ? evo.audit : [];
		if (!audit.length) {
			timelineList.createDiv({ cls: 'sr-cog-empty', text: '暂无演化记录。' });
			return;
		}
		// 旧记录没有 signals/draft 字段，这里按原始 proposal / tags 兜底，保证历史卡片仍可读。
		const signalsOf = (entry) => {
			const saved = Array.isArray(entry.signals) ? entry.signals.filter((item) => item && (item.message || item.tag)) : [];
			if (saved.length) {
				return saved.map((item) => ({
					tag: String(item.tag ?? ''),
					label: String(item.label ?? ''),
					message: String(item.message ?? ''),
					suggested: String(item.suggestedTag ?? ''),
					suggestedLabel: String(item.suggestedLabel ?? ''),
					runtime: item.layer === 'runtime' || (item.tag && !isCognitionTag(item.tag)),
				}));
			}
			if (entry.type === 'architecture-triggered' && Array.isArray(entry.repairs)) {
				return entry.repairs.map((repair) => ({
					tag: String(repair.target ?? repair.category ?? ''),
					label: String(repair.label ?? ''),
					message: repair.streak ? `连续 ${repair.streak} 次出现同类问题` : '',
					runtime: true,
				}));
			}
			return (Array.isArray(entry.tags) ? entry.tags : []).map((tag) => ({
				tag: String(tag ?? ''),
				label: '',
				message: '',
				runtime: !isCognitionTag(tag),
			}));
		};
		const draftOf = (entry) => {
			if (entry.draft && typeof entry.draft === 'object') return entry.draft;
			const proposal = entry.proposal;
			if (!proposal || typeof proposal !== 'object') return null;
			return {
				action: proposal.action ?? '',
				actionLabel: DRAFT_ACTION_LABELS[proposal.action] ?? proposal.action ?? '',
				summary: proposal.summary ?? '',
				rationale: proposal.rationale ?? '',
				nodes: Array.isArray(proposal.nodes) ? proposal.nodes : [],
			};
		};
		const reviewOf = (entry) => {
			const verdictIssues = Array.isArray(entry.verdict?.issues) ? entry.verdict.issues : [];
			const verdictSuggestions = Array.isArray(entry.verdict?.suggestions) ? entry.verdict.suggestions : [];
			// 旧记录的 review 只有 ok/error/round，打回意见在 verdict 里，合并后再展示。
			if (entry.review && typeof entry.review === 'object') {
				return {
					...entry.review,
					issues: Array.isArray(entry.review.issues) && entry.review.issues.length ? entry.review.issues : verdictIssues,
					suggestions:
						Array.isArray(entry.review.suggestions) && entry.review.suggestions.length
							? entry.review.suggestions
							: verdictSuggestions,
				};
			}
			if (entry.verdict && typeof entry.verdict === 'object') {
				return {
					ok: entry.verdict.pass === true,
					error: entry.error ?? '',
					round: 0,
					issues: verdictIssues,
					suggestions: verdictSuggestions,
				};
			}
			// 已经写入的旧记录默认经过了审查；详情缺失时不虚构轮次与意见。
			if (entry.type === 'applied') return { ok: true, round: 0, issues: [], suggestions: [] };
			return null;
		};
		const outcomeOf = (entry) => {
			switch (entry.type) {
				case 'applied':
					return {
						tone: 'is-live',
						text: `成功写入图谱${entry.version ? `（v${entry.version}）` : ''}${entry.removed?.length ? `，删除 ${entry.removed.length} 条` : ''}`,
					};
				case 'dry-run':
					return entry.valid === false
						? { tone: 'is-dry', text: `未写入：草案校验未通过（${entry.errors?.[0] ?? '校验失败'}）` }
						: { tone: 'is-dry', text: '未写入：试运行阶段拦截，草案未落盘' };
				case 'rejected': {
					const detail = String(entry.error ?? '').trim();
					const suffix = detail && detail !== '审查未通过' ? `（${detail}）` : '';
					return {
						tone: 'is-error',
						text: `未写入：审查打回${entry.review?.round ? `第 ${entry.review.round} 轮` : ''}${suffix}`,
					};
				}
				case 'no-change':
					return { tone: 'is-skip', text: `未写入：${entry.reason || '审查通过，但草案为空'}` };
				case 'skip':
					return { tone: 'is-skip', text: `暂缓：${entry.reason || '未达触发条件'}` };
				case 'rollback':
					return { tone: 'is-warn', text: `已回滚：v${entry.version ?? '—'} → v${entry.restoredTo ?? '—'}` };
				case 'rollback-candidate':
					return { tone: 'is-warn', text: `暂缓：${entry.reason || '观察期复发，等待自动回滚'}` };
				case 'architecture-triggered':
					return { tone: 'is-warn', text: `已登记：${entry.repairs?.length ?? 0} 项修复待办，下轮 Agent 处理` };
				default:
					return { tone: 'is-error', text: `异常：${entry.error || entry.reason || '演化运行失败'}` };
			}
		};
		const renderSection = (card, key, titleText) => {
			const box = card.createDiv({ cls: `sr-cog-event-section is-${key}` });
			box.createDiv({ cls: 'sr-cog-event-section-title', text: titleText });
			return box.createDiv({ cls: 'sr-cog-event-section-body' });
		};

		for (const entry of audit.slice(0, 16)) {
			const meta = AUDIT_META[entry.type] ?? {
				icon: '•',
				label: entry.type || '审计记录',
				tone: 'is-skip',
			};
			const item = timelineList.createDiv({ cls: `sr-cog-event ${meta.tone}` });
			item.createDiv({ cls: 'sr-cog-event-dot' });
			const card = item.createDiv({ cls: 'sr-cog-event-card' });

			// 1. 头部：状态 + 标题 + 版本 / 时间。
			const head = card.createDiv({ cls: 'sr-cog-event-head' });
			const heading = head.createDiv({ cls: 'sr-cog-event-heading' });
			heading.createSpan({ cls: 'sr-cog-event-title', text: `${meta.icon} ${meta.label}` });
			if (entry.version) {
				heading.createSpan({
					cls: 'sr-cog-event-version',
					text: entry.from ? `v${entry.from} → v${entry.version}` : `v${entry.version}`,
				});
			}
			head.createSpan({ cls: 'sr-cog-event-time', text: formatAt(entry.at) });

			// 归因行：量级、触发标签、任务，先交代这条记录从哪来。
			const signals = signalsOf(entry);
			const tagList = [...new Set(signals.map((signal) => signal.tag).filter(Boolean))];
			const attribution = auditFooter([
				entry.magnitude ? `事件量级 ${MAGNITUDE_LABEL[entry.magnitude] ?? entry.magnitude}` : '',
				tagList.length ? `触发错误 ${tagList.join('、')}` : '',
				entry.taskId ? `任务 ${String(entry.taskId).slice(0, 18)}` : '',
			]);
			if (attribution) card.createDiv({ cls: 'sr-cog-event-meta', text: attribution });

			// 2. 触发症状：原始错误描述落到哪个标签。
			const triggerBody = renderSection(card, 'trigger', '🔴 触发症状（错误记录）');
			// skip / 复发的 reason 已经在「最终结果」里出现；量级原因与头部归因重复，都不再复读。
			const showReason =
				entry.reason &&
				!['no-change', 'skip', 'rollback-candidate'].includes(entry.type) &&
				!/^事件量级/.test(String(entry.reason));
			if (showReason) {
				triggerBody.createDiv({ cls: 'sr-cog-event-line', text: `触发原因：${entry.reason}` });
			}
			if (signals.length) {
				for (const signal of signals.slice(0, 6)) {
					const row = triggerBody.createDiv({ cls: 'sr-cog-event-signal' });
					const chip = row.createDiv({ cls: 'sr-cog-event-signal-head' });
					chip.createSpan({
						cls: `sr-cog-event-signal-tag${signal.runtime ? ' is-runtime' : ''}`,
						text: signal.tag || '未归类',
					});
					if (signal.label && signal.label !== signal.tag) {
						chip.createSpan({ cls: 'sr-cog-event-signal-label', text: signal.label });
					}
					if (signal.suggested && signal.suggested !== signal.tag) {
						chip.createSpan({
							cls: 'sr-cog-event-signal-label',
							text: `归类 → ${signal.suggested}${signal.suggestedLabel ? ` ${signal.suggestedLabel}` : ''}`,
						});
					}
					if (signal.message) row.createDiv({ cls: 'sr-cog-event-signal-msg', text: signal.message });
				}
				if (signals.every((signal) => !signal.message)) {
					triggerBody.createDiv({ cls: 'sr-cog-event-muted', text: '旧记录仅保留标签，未保留原始错误描述。' });
				}
			} else {
				triggerBody.createDiv({ cls: 'sr-cog-event-muted', text: '本条记录未附带原始错误描述。' });
			}

			// 3. 管理者处置：一句话动作在前，完整依据与节点正文折叠。
			const draft = draftOf(entry);
			const draftNodes = Array.isArray(draft?.nodes) ? draft.nodes : [];
			if (draft && (draft.actionLabel || draft.summary || draftNodes.length)) {
				const draftBody = renderSection(card, 'draft', '🧠 管理者处置路径（Draft）');
				const titles = draftNodes
					.filter((node) => node && node.remove !== true)
					.map((node) => node.title || node.id)
					.filter(Boolean);
				const removed = draftNodes
					.filter((node) => node?.remove === true)
					.map((node) => node.id || node.title)
					.filter(Boolean);
				const headText = [
					`起草：${draft.actionLabel || '提出变更'}`,
					titles.length ? `—— ${titles.slice(0, 3).join('、')}${titles.length > 3 ? ` 等 ${titles.length} 条` : ''}` : '',
					removed.length ? `；删除 ${removed.slice(0, 3).join('、')}` : '',
				]
					.filter(Boolean)
					.join(' ');
				draftBody.createDiv({ cls: 'sr-cog-event-line is-strong', text: headText });
				if (draft.summary) draftBody.createDiv({ cls: 'sr-cog-event-line', text: draft.summary });
				const detailsLines = [];
				if (draft.rationale) detailsLines.push(`依据：${draft.rationale}`);
				for (const node of draftNodes) {
					const name = node?.title || node?.id || '节点';
					const level = LEVEL_META[node?.level]?.label ?? node?.level ?? '';
					const action = node?.remove ? '删除' : '写入';
					detailsLines.push(`${action} ${level}「${name}」${node?.body ? `：${node.body}` : ''}`);
				}
				if (detailsLines.length) {
					const details = draftBody.createEl('details', { cls: 'sr-cog-event-details' });
					details.createEl('summary', { text: '管理者处置详情' });
					const detailsBody = details.createDiv({ cls: 'sr-cog-event-details-body' });
					for (const line of detailsLines.slice(0, 10)) {
						detailsBody.createDiv({ cls: 'sr-cog-event-line', text: line });
					}
				}
			}

			// 4. 审查者复核：PASS / FAIL、轮次与打回理由。
			const review = reviewOf(entry);
			if (review) {
				const reviewBody = renderSection(card, 'review', '🧐 审查者复核（Review）');
				const pass = review.ok === true && !(entry.type === 'rejected' && Array.isArray(review.issues) && review.issues.length);
				reviewBody.parentElement?.classList.toggle('is-fail', !pass);
				const flag = reviewBody.createDiv({ cls: `sr-cog-event-verdict ${pass ? 'is-pass' : 'is-fail'}` });
				flag.createSpan({ cls: 'sr-cog-event-verdict-badge', text: pass ? '[PASS]' : '[FAIL]' });
				flag.createSpan({
					text: `${pass ? '审查通过' : '审查打回'}${review.round ? ` · 第 ${review.round} 轮` : ''}`,
				});
				const issues = Array.isArray(review.issues) ? review.issues.filter(Boolean) : [];
				if (!pass && issues.length) {
					for (const issue of issues.slice(0, 3)) {
						reviewBody.createDiv({ cls: 'sr-cog-event-line is-fail', text: `· ${issue}` });
					}
				}
				if (!pass && !issues.length && review.error) {
					reviewBody.createDiv({ cls: 'sr-cog-event-line is-fail', text: review.error });
				}
				if (entry.valid === false && Array.isArray(entry.errors) && entry.errors.length) {
					const validationText = entry.errors.slice(0, 2).join('；');
					// 校验错误与打回意见常常同源（例如模型不可用），同文不再重复。
					const duplicated = (!pass && review.error === validationText) || issues.some((issue) => issue === validationText);
					if (!duplicated) {
						reviewBody.createDiv({ cls: 'sr-cog-event-line is-fail', text: `结构校验未过：${validationText}` });
					}
				}
			}

			// 5. 最终结果：明确写没写入。
			const outcome = outcomeOf(entry);
			const foot = card.createDiv({ cls: `sr-cog-event-outcome ${outcome.tone}` });
			foot.createSpan({ cls: 'sr-cog-event-outcome-label', text: '最终结果' });
			foot.createSpan({ text: outcome.text });
		}
	};
	const renderArchitecture = (evo) => {
		// 运行层错误类型表：与认知线的「错误类型表」分开，只读非认知前缀。
		archTypeBody.empty();
		const runtimeTypes = (evo?.taxonomy?.tags ?? []).filter(
			(entry) => entry?.id && entry.id !== 'unknown' && !isCognitionTag(entry.id),
		);
		archTypeCount.setText(runtimeTypes.length ? `${runtimeTypes.length} 条` : '');
		if (!runtimeTypes.length) {
			archTypeBody.createDiv({
				cls: 'sr-cog-empty',
				text: '暂无运行层标签；工具 / 环境错误第一次任务收尾后生成。',
			});
		} else {
			renderTypeGroup(archTypeBody, '运行层', 'is-out', '只进审计与架构修复待办', runtimeTypes);
		}

		// 架构线：工具 / 环境问题独立成页，不与认知节点混排。
		const archIssues = Object.entries(evo?.architecture?.issues ?? {}).map(([key, issue]) => ({
			key,
			...issue,
		}));
		const archPending = archIssues
			.filter((issue) => issue.status === 'triggered')
			.sort((a, b) => String(b.lastAt ?? '').localeCompare(String(a.lastAt ?? '')));
		const archObserving = archIssues
			.filter((issue) => issue.status !== 'triggered' && issue.status !== 'repaired' && issue.status !== 'rolled-back')
			.sort((a, b) => (Number(b.streak) || 0) - (Number(a.streak) || 0));
		const archRepairs = Array.isArray(evo?.repairs) ? evo.repairs : [];

		architectureBadge.setText(archPending.length ? `${archPending.length} 待修复` : '仅观察');
		architectureBadge.className = `sr-cog-badge ${archPending.length ? 'is-live' : 'is-dry'}`;
		architectureObsLine.setText(
			!archIssues.length
				? '尚无架构问题；任务收尾的 errors 与 evolution_feedback 会自动归类累计。'
				: `观察中 ${archObserving.length} 项 · 已触发 ${archPending.length} 项 · 同一问题连续 ${Math.max(1, Number(evo?.config?.triggerCount) || 3)} 次触发修复`,
		);
		architectureMeta.setText(
			archRepairs.length
				? `最近修复 ${archRepairs.length} 条 · 状态与记录在 system/memory/architecture/`
				: '状态与记录在 system/memory/architecture/；修复记录只作认知审查背景。',
		);

		architectureBody.empty();
		architectureCount.setText(
			archIssues.length || archRepairs.length ? `${archPending.length} 待修复 · ${archRepairs.length} 记录` : '',
		);
		if (!archIssues.length && !archRepairs.length) {
			architectureBody.createDiv({
				cls: 'sr-cog-empty',
				text: '暂无工具 / 环境问题；任务收尾的 errors 与 evolution_feedback 会自动归类累计。',
			});
			return;
		}
		const archItem = (parent, issue, tone = '') => {
			const card = parent.createDiv({ cls: `sr-cog-arch-item${tone ? ` ${tone}` : ''}` });
			const head = card.createDiv({ cls: 'sr-cog-arch-item-head' });
			head.createSpan({
				cls: 'sr-cog-arch-cat',
				text: ARCHITECTURE_CATEGORY_LABELS[issue.category] ?? issue.category ?? '架构',
			});
			head.createSpan({ cls: 'sr-cog-arch-label', text: issue.label || issue.target || '—' });
			if ((Number(issue.streak) || 0) > 0) {
				head.createSpan({ cls: 'sr-cog-arch-streak', text: `连续 ${issue.streak} 次` });
			}
			return { card, head };
		};
		if (archPending.length) {
			const group = architectureBody.createDiv({ cls: 'sr-cog-arch-group' });
			group.createDiv({ cls: 'sr-cog-arch-head', text: '待修复（已注入下一轮系统提示）' });
			for (const issue of archPending.slice(0, 6)) {
				const { card } = archItem(group, issue, 'is-triggered');
				card.createSpan({ cls: 'sr-cog-arch-id', text: issue.key });
				const detail = auditFooter([issue.detail, issue.lastAt ? `最近 ${formatAt(issue.lastAt)}` : '']);
				if (detail) card.createDiv({ cls: 'sr-cog-arch-detail', text: detail });
			}
		}
		if (archObserving.length) {
			const group = architectureBody.createDiv({ cls: 'sr-cog-arch-group' });
			group.createDiv({ cls: 'sr-cog-arch-head', text: '观察中' });
			for (const issue of archObserving.slice(0, 8)) archItem(group, issue);
		}
		if (archRepairs.length) {
			const group = architectureBody.createDiv({ cls: 'sr-cog-arch-group' });
			group.createDiv({ cls: 'sr-cog-arch-head', text: '最近修复记录' });
			for (const item of archRepairs.slice(0, 10)) {
				const { card, head } = archItem(group, { ...item, streak: item.streak ?? 0 }, `is-${item.type ?? 'record'}`);
				head.createSpan({
					cls: 'sr-cog-arch-status',
					text: ARCHITECTURE_REPAIR_LABELS[item.type] ?? item.type ?? '',
				});
				head.createSpan({ cls: 'sr-cog-arch-time', text: formatAt(item.at) });
				const detail = auditFooter([
					item.toolName ? `工具 ${item.toolName}` : '',
					item.note ? String(item.note).slice(0, 120) : '',
				]);
				if (detail) card.createDiv({ cls: 'sr-cog-arch-detail', text: detail });
			}
		}
	};

	/* ---------------- 渲染与刷新 ---------------- */
	let lastEvolution = null;
	const renderLegacyLists = (data) => {
		recordViews.renderList(evolutionList, data.evolutions ?? [], '暂无演化记录。', renderEvolutionRow);
		recordViews.renderList(decisionList, data.gatekeeper ?? [], '暂无判定记录。', renderGatekeeperRow);
		evolutionHint.setText(`最近 ${(data.evolutions ?? []).length} 条 · ${evolutionPath(api.app)}`);
		decisionHint.setText(`最近 ${(data.gatekeeper ?? []).length} 条 · ${gatekeeperPath(api.app)}`);
	};

	const renderActive = () => {
		if (activeTab === 'cognition') {
			renderLegacyLists(snapshot);
			renderCognition(lastEvolution);
		} else {
			renderArchitecture(lastEvolution);
		}
	};

	let refreshSeq = 0;
	const refresh = async () => {
		if (disposed || !tabBar.isConnected) return;
		if (document.hidden) return;
		const seq = ++refreshSeq;
		try {
			const [data, evo] = await Promise.all([
				getMemorySnapshot(api),
				getEvolutionSnapshot(api).catch(() => null),
			]);
			// 刷新并发时只认最后一次；旧结果直接丢弃，避免面板来回跳。
			if (disposed || seq !== refreshSeq) return;
			snapshot = data;
			lastEvolution = evo ?? lastEvolution;
			recordViews.setContext(data);
			// 只重画当前页；另一页在切换时用最新缓存补画。
			renderActive();
		} catch (err) {
			if (disposed || seq !== refreshSeq) return;
			cognitionObsLine.setText(`读取失败：${String(err?.message ?? err)}`);
		}
	};

	// 一次演化会连续发 task / evolved / audit 多条事件：合并成一次刷新。
	let refreshTimer = 0;
	const scheduleRefresh = (delay = 400) => {
		if (disposed) return;
		if (refreshTimer) window.clearTimeout(refreshTimer);
		refreshTimer = window.setTimeout(() => {
			refreshTimer = 0;
			void refresh();
		}, Math.max(0, Number(delay) || 0));
	};

	const REFRESH_EVENTS = new Set([
		'started',
		'config',
		'evolved',
		'evolve-dry-run',
		'evolve-rejected',
		'evolve-skip',
		'evolve-rollback',
		'evolve-rollback-done',
		'evolve-error',
		'evolve-start',
		'architecture-triggered',
		'architecture-repaired',
		'architecture-rolled-back',
		'task',
	]);
	const off = onMemoryEvent((event) => {
		if (REFRESH_EVENTS.has(String(event?.type ?? ''))) scheduleRefresh();
	});
	const timer = window.setInterval(() => {
		if (disposed || !tabBar.isConnected) {
			window.clearInterval(timer);
			off();
			disposed = true;
			return;
		}
		void refresh();
	}, 30000);
	api.effect(() => {
		disposed = true;
		window.clearInterval(timer);
		if (refreshTimer) window.clearTimeout(refreshTimer);
		off();
	});

	let initialTab = 'cognition';
	try {
		const saved = window.localStorage.getItem(TAB_KEY);
		if (saved && tabPanels.has(saved)) initialTab = saved;
	} catch {
		/* 存储不可用 */
	}
	activate(initialTab);
	renderActive();
	void refresh();
}
