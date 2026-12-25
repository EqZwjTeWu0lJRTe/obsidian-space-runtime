// 记忆引擎设置页 / 面板：概览、用户轨、Agent 轨、灵动岛、配置。
// 双轨事实各自成页，方便直接翻日志；原始 JSONL 可一键打开。
// 认知线与架构线已拆到 `cognition.js`（设置里的「认知演化」），两边共用 detail.js 的卡片与详情弹窗。

import { section, row, hint, textInput, numberInput, toggle } from '../ui.js';
import { getMemorySnapshot } from 'lib/memory/engine.js';
import { saveConfig } from 'lib/memory/config.js';
import { forceEvolution } from 'lib/agent/evolve.js';
import { cancelJob, listJobs, loadJobs, subscribeJobs } from 'lib/agent/jobs.js';
import {
	loadContextProfile,
	listProfileTasks,
	subscribeContextProfiles,
} from 'lib/agent/context-profiler.js';
import { onMemoryEvent } from 'lib/memory/bus.js';
import { clusterPath, contextProfilePath, factsPath, jobsPath, readJsonFile } from 'lib/memory/paths.js';
import { intentConfigPath, intentLogPath, normalizeIntentLog } from 'lib/intents-log.js';
import { normalizeIntentConfig } from 'lib/intents.js';
import {
	INTENT_ENTRY,
	clone,
	conditionText,
	cooldownText,
	formatAt,
	humanDuration,
	isInternalCluster,
	mergeAgentTasks,
	passwordInput,
	parseWeights,
	renderAgentRow,
	renderClusterRow,
	renderIntentRow,
	timeOf,
	timeRangeOf,
	weightsToText,
} from './helpers.js';
import { createRecordViews } from './detail.js';

const TAB_KEY = 'sr:memory-monitor-tab';
const TABS = [
	['overview', '概览'],
	['user', '用户轨'],
	['agent', 'Agent 轨'],
	['intents', '灵动岛'],
	['context', '上下文分析'],
	['config', '配置'],
];

const CONTEXT_SEGMENTS = [
	['system', 'System / 规则'],
	['tools', '工具 Schema'],
	['history_convo', '历史对话'],
	['tool_results', '工具结果'],
];

const CONTEXT_WARNINGS = {
	'tool-results-spike': '⚠️ 工具结果未落盘',
	'prefix-system-change': '⚠️ 前缀破坏 · system 变化',
	'prefix-tools-change': '⚠️ 前缀破坏 · tools 变化',
};

const JOB_STATUS = {
	running: ['运行中', ''],
	done: ['完成', 'is-done'],
	failed: ['失败', 'is-bad'],
	cancelled: ['已取消', ''],
	timeout: ['超时', 'is-bad'],
	interrupted: ['已中断', 'is-bad'],
};

export async function renderMemoryMonitor(container, api) {
	// 让整个面板成为受限高度的纵向 flex，列表才能按可用高度伸缩。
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
		section(container, '记忆引擎', '读取失败');
		hint(container, String(err?.message ?? err));
		return;
	}
	// 读取后台作业；上次进程未收尾的 running 会在这里标成 interrupted。
	await loadJobs(api.app).catch(() => undefined);
	let draft = clone(snapshot.config);
	let intentLog = normalizeIntentLog(null);
	try {
		intentLog = normalizeIntentLog(await readJsonFile(api.app, intentLogPath(api.app)));
	} catch {
		/* 日志缺失或损坏时保持空列表 */
	}
	let intentConfig = normalizeIntentConfig({});
	try {
		const raw = await readJsonFile(api.app, intentConfigPath(api.app));
		if (raw) intentConfig = normalizeIntentConfig(raw);
	} catch {
		/* 规则缺失或损坏时保持空配置 */
	}

	let contextTasks = [];
	let contextTaskId = '';
	let contextRows = [];
	let contextSelectedStep = null;

	const recordViews = createRecordViews(api);
	recordViews.setContext(snapshot);

	/* ---------------- 标签页 ---------------- */
	const tabBar = container.createDiv({ cls: 'sr-mem-tabs' });
	const tabButtons = new Map();
	const tabPanels = new Map();
	let activeTab = 'overview';

	const activate = (id) => {
		if (!tabPanels.has(id)) return;
		activeTab = id;
		for (const [key, button] of tabButtons) button.classList.toggle('is-active', key === id);
		for (const [key, panel] of tabPanels) panel.classList.toggle('is-active', key === id);
		try {
			window.localStorage.setItem(TAB_KEY, id);
		} catch {
			/* 存储不可用时只影响记忆当前页 */
		}
		// 上下文剖析走 JSONL 尾部读取，只在切到该页时加载，不拖慢其它页签。
		if (id === 'context') void loadContextRows();
	};

	for (const [id, label] of TABS) {
		const button = tabBar.createEl('button', { cls: 'sr-mem-tab', text: label });
		button.type = 'button';
		button.addEventListener('click', () => {
			activate(id);
			// 按需渲染：切到哪页才画哪页，避免每次切页都重画全部列表。
			renderActive();
		});
		tabButtons.set(id, button);
		tabPanels.set(id, container.createDiv({ cls: 'sr-mem-panel' }));
	}

	/* ---------------- 概览 ---------------- */
	const status = section(
		tabPanels.get('overview'),
		'运行状态',
		'后台服务静默记录；配置改动即时生效。',
	);
	const statusLine = hint(status, '');
	const countsLine = hint(status, '');
	const anchorLine = hint(status, '');
	const actionBar = status.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(actionBar, '打开锚点文件', () => snapshot.anchor.path);
	const refreshButton = actionBar.createEl('button', { cls: 'sr-btn is-ghost', text: '刷新' });
	const forceButton = actionBar.createEl('button', { cls: 'sr-btn', text: '手动强制演化' });
	const forceHint = hint(status, '');

	/* ---------------- 用户轨 ---------------- */
	const userSection = section(
		tabPanels.get('user'),
		'用户行为簇',
		'连续写作、阅读、切换与整理已聚合成事件簇；这里只展示摘要与标签，原始节点不在面板展开。',
	);
	// 列表型区块占满面板剩余高度，卡片多时在列表内部滚动。
	userSection.addClass('sr-mem-fill');
	const userActions = userSection.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(userActions, '打开事件簇文件', () => clusterPath(api.app));
	const userHint = hint(userSection, '');
	const userList = userSection.createDiv({ cls: 'sr-mem-log' });

	/* ---------------- Agent 轨 ---------------- */
	const jobSection = section(
		tabPanels.get('agent'),
		'后台作业',
		'spawn_subagent 用 async=true 启动的只读子 Agent 会在这里出现；运行中的可取消，结束后保留结论摘要。',
	);
	const jobActions = jobSection.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(jobActions, '打开作业文件', () => jobsPath(api.app));
	const jobHint = hint(jobSection, '');
	const jobList = jobSection.createDiv({ cls: 'sr-mem-job-log' });

	const agentSection = section(
		tabPanels.get('agent'),
		'Agent 任务日志',
		'同一任务的开局与收尾合成一条：目标、计划、轨迹和反思都在这里；被动意图触发的任务还会注明规则与触发入口。原始 JSONL 仍按 task_start / task_end 分开存。',
	);
	agentSection.addClass('sr-mem-fill');
	const agentActions = agentSection.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(agentActions, '打开原始文件', () => factsPath(api.app, 'agent'));
	const agentHint = hint(agentSection, '');
	const agentList = agentSection.createDiv({ cls: 'sr-mem-log' });

	/* ---------------- 灵动岛 ---------------- */
	const ruleSection = section(
		tabPanels.get('intents'),
		'环境触发方式',
		'规则命中后由灵动岛推送。三种触发入口：打开文件、切换标签、选中文字；规则内全部条件满足才触发，按配置顺序先到先得。',
	);
	const ruleActions = ruleSection.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(ruleActions, '编辑规则', () => intentConfigPath(api.app));
	const ruleTriggerList = ruleSection.createDiv({ cls: 'sr-mem-trigger-list' });
	const ruleHint = hint(ruleSection, '');
	const ruleList = ruleSection.createDiv({ cls: 'sr-mem-rules' });

	const intentSection = section(
		tabPanels.get('intents'),
		'触发记录',
		'最近推送按时间倒序；浮岛倒计时结束或点按钮后，结果写回这里。',
	);
	intentSection.addClass('sr-mem-fill');
	const intentActions = intentSection.createDiv({ cls: 'sr-sys-actions' });
	openFileButton(intentActions, '打开意图日志', () => intentLogPath(api.app));
	const intentHint = hint(intentSection, '');
	const intentList = intentSection.createDiv({ cls: 'sr-mem-log' });

	/* ---------------- 上下文分析 ---------------- */
	const contextSection = section(
		tabPanels.get('context'),
		'上下文分析',
		'每次模型请求前记录四段 token：System / 规则、工具 Schema、历史对话、工具结果。柱高按任务内最大总量归一，点柱子查看该步快照。',
	);
	contextSection.addClass('sr-mem-fill');
	contextSection.addClass('sr-mem-ctx');

	// 任务选择与文件入口共用一行，避免在图表上方再堆一层操作栏。
	const contextTaskRow = contextSection.createDiv({ cls: 'sr-sys-row sr-mem-ctx-toolbar' });
	const contextTaskLabel = contextTaskRow.createDiv({ cls: 'sr-sys-label' });
	contextTaskLabel.createDiv({ cls: 'sr-sys-name', text: '任务' });
	const contextTaskControl = contextTaskRow.createDiv({ cls: 'sr-sys-control sr-mem-ctx-control' });
	const contextTaskSelect = contextTaskControl.createEl('select', { cls: 'sr-input' });
	const contextOpenButton = openFileButton(contextTaskControl, '打开剖析文件', () => contextProfilePath(api.app));
	contextOpenButton.title = contextProfilePath(api.app);
	contextTaskSelect.addEventListener('change', () => {
		contextTaskId = contextTaskSelect.value;
		contextSelectedStep = null;
		void loadContextRows({ reloadTasks: false });
	});
	const contextHint = hint(contextSection, '');

	// 顶部四个数字：一眼看清当前水位、峰值、预算与固定开销。
	const contextKpis = contextSection.createDiv({ cls: 'sr-mem-ctx-kpis' });
	const makeKpi = (label) => {
		const cell = contextKpis.createDiv({ cls: 'sr-mem-ctx-kpi' });
		const value = cell.createDiv({ cls: 'sr-mem-ctx-kpi-value', text: '—' });
		cell.createDiv({ cls: 'sr-mem-ctx-kpi-label', text: label });
		const sub = cell.createDiv({ cls: 'sr-mem-ctx-kpi-sub', text: '' });
		return { value, sub };
	};
	const kpiLast = makeKpi('最新请求');
	const kpiPeak = makeKpi('峰值');
	const kpiBudget = makeKpi('预算');
	const kpiFixed = makeKpi('固定开销');

	const contextLegend = contextSection.createDiv({ cls: 'sr-mem-ctx-legend' });
	for (const [key, label] of CONTEXT_SEGMENTS) {
		const item = contextLegend.createDiv({ cls: 'sr-mem-ctx-legend-item' });
		item.createSpan({ cls: `sr-mem-ctx-swatch is-${key}` });
		item.createSpan({ text: label });
	}

	const contextChart = contextSection.createDiv({ cls: 'sr-mem-ctx-chart' });
	const contextAxis = contextChart.createDiv({ cls: 'sr-mem-ctx-axis' });
	const axisTop = contextAxis.createSpan({ cls: 'sr-mem-ctx-axis-tick' });
	const axisMid = contextAxis.createSpan({ cls: 'sr-mem-ctx-axis-tick' });
	contextAxis.createSpan({ cls: 'sr-mem-ctx-axis-tick is-base', text: '0' });
	const contextScroll = contextChart.createDiv({ cls: 'sr-mem-ctx-scroll' });
	const contextBars = contextScroll.createDiv({ cls: 'sr-mem-ctx-bars' });

	const contextSnapshot = contextSection.createDiv({ cls: 'sr-mem-ctx-snapshot' });
	hint(contextSnapshot, '尚未选择步骤。');

	/* ---------------- 配置 ---------------- */
	const cognitionCfg = section(
		tabPanels.get('config'),
		'自我进化（事件分级 + 双链图谱）',
		'由 task_end 的 magnitude / errors 触发，主 Agent 自评；不再经过独立门卫。dry-run 只写审计，不写图谱。',
	);
	toggle(cognitionCfg, '启用认知演化', '关闭后不再提炼任务轨迹，改为注入旧的锚点文档。', draft.cognition.enabled, (value) => {
		draft.cognition.enabled = value;
	});
	toggle(cognitionCfg, '试运行（dry-run）', '生成审查与审计报告，但不写入认知节点；演练同样占用审查冷却。', draft.cognition.dryRun, (value) => {
		draft.cognition.dryRun = value;
	});
	numberInput(cognitionCfg, '同一错误触发次数', '同一条认知标签累计达到该次数才演化；架构线共用它，同一工具/环境问题要连续达到该次数才触发修复。', draft.cognition.triggerCount, 1, 9, 1, (value) => {
		draft.cognition.triggerCount = value;
	});
	numberInput(
		cognitionCfg,
		'审查冷却（小时）',
		'同一标签审查过（含演练、驳回、无变化）后，多少小时内不再重复跑审查链；0 表示不冷却。',
		Math.round((Number(draft.cognition.reviewCooldownMinutes) || 0) / 60 * 10) / 10,
		0,
		168,
		0.5,
		(value) => {
			draft.cognition.reviewCooldownMinutes = Math.max(0, Math.round((Number(value) || 0) * 60));
		},
	);
	numberInput(cognitionCfg, '观察期任务数', '新版本写入后，连续这么多任务复发才回滚。', draft.cognition.observationTasks, 1, 20, 1, (value) => {
		draft.cognition.observationTasks = value;
	});
	toggle(cognitionCfg, '观察期自动回滚', '新版本在观察期复发时恢复到上一版并加入黑名单。', draft.cognition.autoRollback, (value) => {
		draft.cognition.autoRollback = value;
	});
	numberInput(cognitionCfg, '审查重写轮数', 'Critic 不通过时 Actor 最多重写几轮。', draft.cognition.maxReviewRounds, 1, 2, 1, (value) => {
		draft.cognition.maxReviewRounds = value;
	});
	numberInput(cognitionCfg, '切片预算（字符）', '每次请求注入的 Core / Category / Basic 总长度上限。', draft.cognition.sliceBudgetChars, 1000, 16000, 500, (value) => {
		draft.cognition.sliceBudgetChars = value;
	});
	numberInput(cognitionCfg, '晋升门槛', '多少条同类 Basic 可晋升为 Category。', draft.cognition.promoteCount, 2, 6, 1, (value) => {
		draft.cognition.promoteCount = value;
	});
	numberInput(cognitionCfg, '画像任务门槛', '攒够多少个任务，才允许更新用户画像（Core）；画像不随单次任务变化。', draft.cognition.profileMinTasks, 1, 200, 1, (value) => {
		draft.cognition.profileMinTasks = value;
	});
	numberInput(cognitionCfg, '画像冷却天数', '距上次画像更新至少多少天，才允许再次更新。', draft.cognition.profileCooldownDays, 0, 365, 1, (value) => {
		draft.cognition.profileCooldownDays = value;
	});
	textInput(cognitionCfg, '认知模型', '归类 / Actor / Critic 统一使用；留空用缺省大模型，不会回退门卫小模型。', draft.cognition.model, (value) => {
		draft.cognition.model = value;
	});
	numberInput(cognitionCfg, '温度', '审查与聚类模型的采样温度。', draft.cognition.temperature, 0, 1, 0.1, (value) => {
		draft.cognition.temperature = value;
	});
	numberInput(cognitionCfg, '模型超时（ms）', 'Actor / Critic 单次调用上限，默认 120 秒。', draft.cognition.timeoutMs, 5000, 180000, 5000, (value) => {
		draft.cognition.timeoutMs = value;
	});

	const cfg = section(
		tabPanels.get('config'),
		'旧版门卫与聚类模型',
		'门卫不再参与认知演化触发，只服务聚类旁路的旧螺旋；审查链只认上面的「认知模型」，不继承这里的模型。OpenAI 兼容端点，留空 API Key 时复用主 Agent 的密钥与端点。',
	);
	textInput(cfg, 'Base URL', '例如 https://api.siliconflow.cn/v1', draft.gatekeeper.baseUrl, (value) => {
		draft.gatekeeper.baseUrl = value;
	});
	passwordInput(cfg, 'API Key', '明文保存在 home/system/memory/config.json。', draft.gatekeeper.apiKey, (value) => {
		draft.gatekeeper.apiKey = value;
	});
	textInput(cfg, '门卫模型（旧）', '低成本小模型，超时不超过 3 秒；仅供聚类旁路。', draft.gatekeeper.model, (value) => {
		draft.gatekeeper.model = value;
	});
	numberInput(
		cfg,
		'门卫超时（ms）',
		'超时即判 false，不阻塞前台。',
		draft.gatekeeper.timeoutMs,
		800,
		15000,
		100,
		(value) => {
			draft.gatekeeper.timeoutMs = value;
		},
	);
	toggle(cfg, '分析用户指令（旧）', '仅影响旧螺旋；新引擎不读取该开关。', draft.gatekeeper.judgeInstructions, (value) => {
		draft.gatekeeper.judgeInstructions = value;
	});
	textInput(cfg, '演化模型（旧）', '仅旧螺旋使用；认知审查已不再继承它。', draft.evolve.model, (value) => {
		draft.evolve.model = value;
	});

	const taskCfg = section(
		tabPanels.get('config'),
		'任务状态机',
		'开局规划写 task_start，收尾评估写 task_end；启用后 Agent 轨不再逐条记录工具参数。',
	);
	toggle(taskCfg, '启用任务状态机', '关闭后只保留传统工具事实。', draft.task.enabled, (value) => {
		draft.task.enabled = value;
	});
	toggle(taskCfg, '开局规划', '小模型输出目标、三步计划与难度。', draft.task.preflight, (value) => {
		draft.task.preflight = value;
	});
	toggle(taskCfg, '收尾评估', '根据最终回复与工具错误判定 success / failed。', draft.task.postflight, (value) => {
		draft.task.postflight = value;
	});
	numberInput(taskCfg, '规划超时（ms）', '超时则退回原话首行。', draft.task.planTimeoutMs, 500, 30000, 500, (value) => {
		draft.task.planTimeoutMs = value;
	});
	numberInput(taskCfg, '收尾超时（ms）', '超时则用最终文本与工具错误降级。', draft.task.summaryTimeoutMs, 500, 30000, 500, (value) => {
		draft.task.summaryTimeoutMs = value;
	});
	textInput(taskCfg, '任务模型', '留空则复用主 Agent 的 quick。', draft.task.model, (value) => {
		draft.task.model = value;
	});
	numberInput(taskCfg, '收尾文本上限', '送给收尾评估的最终回复字符数。', draft.task.maxContentChars, 500, 20000, 500, (value) => {
		draft.task.maxContentChars = value;
	});

	const clusterCfg = section(
		tabPanels.get('config'),
		'事件聚类',
		'本地规则优先；只有模糊边界才问小模型。模型概括同时给出标签与是否重大。',
	);
	toggle(clusterCfg, '启用事件聚类', '关闭后用户轨停止生成事件簇。', draft.cluster.enabled, (value) => {
		draft.cluster.enabled = value;
	});
	toggle(clusterCfg, '模糊时调用模型', '关闭后一律按时间与路径本地判定。', draft.cluster.useModel, (value) => {
		draft.cluster.useModel = value;
	});
	toggle(clusterCfg, '记录小组件拖拽', '默认关闭，避免整理界面产生噪声簇。', draft.cluster.includeWidgetMoves, (value) => {
		draft.cluster.includeWidgetMoves = value;
	});
	numberInput(clusterCfg, '滑动窗口', '送给连续性判定的最近节点数。', draft.cluster.windowSize, 1, 8, 1, (value) => {
		draft.cluster.windowSize = value;
	});
	numberInput(clusterCfg, '单簇节点上限', '超过即收束，避免无限累积。', draft.cluster.maxNodes, 2, 60, 1, (value) => {
		draft.cluster.maxNodes = value;
	});
	numberInput(clusterCfg, '本地连续窗口（ms）', '同路径/同空间且在此间隔内直接合并。', draft.cluster.localGapMs, 10000, 3600000, 10000, (value) => {
		draft.cluster.localGapMs = value;
	});
	numberInput(clusterCfg, '最大间隔（ms）', '超过即强制断开。', draft.cluster.maxGapMs, 60000, 86400000, 60000, (value) => {
		draft.cluster.maxGapMs = value;
	});
	numberInput(clusterCfg, '聚类超时（ms）', '超时退回本地规则与本地摘要。', draft.cluster.timeoutMs, 500, 15000, 500, (value) => {
		draft.cluster.timeoutMs = value;
	});
	textInput(clusterCfg, '聚类模型', '留空复用门卫模型。', draft.cluster.model, (value) => {
		draft.cluster.model = value;
	});

	const weightsRow = row(cfg, '目录权重', '每行「前缀=权重」；未命中用默认权重。');
	const weightsArea = weightsRow.createEl('textarea', { cls: 'sr-input sr-sys-weights' });
	weightsArea.rows = 7;
	weightsArea.spellcheck = false;
	weightsArea.value = weightsToText(draft.weights);
	weightsArea.addEventListener('change', () => {
		draft.weights = parseWeights(weightsArea.value);
	});
	textInput(cfg, '默认权重', '没有目录规则命中时使用。', String(draft.defaultWeight), (value) => {
		draft.defaultWeight = Number(value) || 0.5;
	});

	const saveBar = cfg.createDiv({ cls: 'sr-sys-row' });
	const saveBox = saveBar.createDiv({ cls: 'sr-sys-control' });
	const saveButton = saveBox.createEl('button', { cls: 'sr-btn is-primary', text: '保存配置' });
	const saveHint = hint(cfg, '');
	saveButton.addEventListener('click', () => {
		void (async () => {
			saveButton.disabled = true;
			try {
				draft.weights = parseWeights(weightsArea.value);
				draft = await saveConfig(api.app, draft);
				saveHint.setText('已保存。认知演化与记忆引擎会立即使用新配置。');
				await refresh();
			} catch (err) {
				saveHint.setText(`保存失败：${String(err?.message ?? err)}`);
			} finally {
				saveButton.disabled = false;
			}
		})();
	});

	/* ---------------- 渲染 ---------------- */
	const renderTriggerIntro = () => {
		ruleTriggerList.empty();
		for (const key of ['file-open', 'leaf-change', 'selection']) {
			const entry = INTENT_ENTRY[key];
			if (!entry) continue;
			const row = ruleTriggerList.createDiv({ cls: 'sr-mem-trigger-row' });
			row.createSpan({ cls: 'sr-mem-trigger-icon', text: entry.icon });
			const body = row.createDiv({ cls: 'sr-mem-trigger-body' });
			body.createSpan({ cls: 'sr-mem-trigger-name', text: entry.label });
			body.createSpan({ cls: 'sr-mem-trigger-desc', text: entry.desc });
		}
	};

	const renderRuleList = (config) => {
		ruleList.empty();
		const rules = Array.isArray(config.rules) ? config.rules : [];
		if (!rules.length) {
			ruleList.createDiv({ cls: 'sr-sys-hint', text: '没有启用的规则。' });
			return;
		}
		for (const rule of rules) {
			const card = ruleList.createDiv({ cls: 'sr-mem-rule' });
			const head = card.createDiv({ cls: 'sr-mem-rule-head' });
			head.createSpan({ cls: 'sr-mem-rule-name', text: rule.name });
			head.createSpan({ cls: 'sr-mem-rule-chip', text: rule.id });
			head.createSpan({ cls: 'sr-mem-rule-chip', text: `冷却 ${cooldownText(rule.cooldownMs)}` });
			card.createDiv({
				cls: 'sr-mem-rule-cond',
				text: `条件：${rule.conditions.map(conditionText).join(' 且 ')}`,
			});
			if (rule.message) card.createDiv({ cls: 'sr-mem-rule-meta', text: `提示：${rule.message}` });
			const buttons = rule.buttons.map((button) => button.label).filter(Boolean);
			if (buttons.length) card.createDiv({ cls: 'sr-mem-rule-meta', text: `按钮：${buttons.join(' · ')}` });
		}
	};

	const renderOverview = (data) => {
		const startedAt = data.startedAt ? formatAt(new Date(data.startedAt).toISOString()) : '—';
		statusLine.setText(`${data.running ? '运行中' : '未运行'} · 启动于 ${startedAt}`);
		if (data.lastError) statusLine.setText(`${statusLine.textContent} · 最近错误：${data.lastError}`);
		countsLine.setText(
			`今日事实：Agent ${data.counts.agent} 条 / 用户 ${data.counts.user} 条 · 最近记录 ${formatAt(data.counts.lastAt)}`,
		);
		anchorLine.setText(`当前锚点：${data.anchor.level} · v${data.anchor.version} · ${data.anchor.path}`);
	};

	const renderUser = (data) => {
		const clusterRows = (data.clusters ?? []).filter((row) => !isInternalCluster(row));
		recordViews.renderList(userList, clusterRows, '暂无事件簇。', renderClusterRow);
		userHint.setText(`最近 ${clusterRows.length} 簇 · ${clusterPath(api.app)}`);
	};

	const previewJob = (job) => {
		const text = String(job.result || job.error || '').replace(/\s+/g, ' ').trim();
		if (!text) return '';
		return text.length > 220 ? `${text.slice(0, 220)}…` : text;
	};

	const renderJobs = () => {
		if (disposed) return;
		jobList.empty();
		const jobs = listJobs({ limit: 8 });
		if (!jobs.length) {
			jobList.createDiv({ cls: 'sr-sys-hint', text: '暂无后台作业。' });
			jobHint.setText(`async spawn_subagent 启动的作业会出现在这里 · ${jobsPath(api.app)}`);
			return;
		}
		for (const job of jobs) {
			const card = jobList.createDiv({ cls: 'sr-mem-job' });
			const head = card.createDiv({ cls: 'sr-mem-job-head' });
			const [label, tone] = JOB_STATUS[job.status] ?? [job.status, ''];
			head.createSpan({ cls: `sr-mem-job-status ${tone}`.trim(), text: label });
			head.createSpan({ cls: 'sr-mem-job-name', text: job.label || job.goal || job.id });
			const meta = card.createDiv({ cls: 'sr-mem-job-meta' });
			const startedAt = job.startedAt || job.createdAt;
			const startedIso = new Date(startedAt || Date.now()).toISOString();
			const endedIso = job.endedAt ? new Date(job.endedAt).toISOString() : '';
			meta.createSpan({ text: endedIso ? timeRangeOf(startedIso, endedIso) : timeOf(startedIso) });
			const duration = humanDuration(
				job.durationMs || (job.status === 'running' ? Date.now() - (startedAt || Date.now()) : 0),
			);
			if (duration) meta.createSpan({ text: duration });
			if (job.threadId && job.threadId !== job.sessionId) {
				meta.createSpan({ cls: 'sr-mem-job-id', text: `线程 ${job.threadId}` });
			}
			meta.createSpan({ cls: 'sr-mem-job-id', text: job.id });
			if (job.status === 'running') {
				const button = card.createEl('button', { cls: 'sr-btn is-ghost sr-mem-job-cancel', text: '取消' });
				button.type = 'button';
				button.addEventListener('click', (event) => {
					event.stopPropagation();
					button.disabled = true;
					void cancelJob(api.app, job.id).finally(() => renderJobs());
				});
			}
			const preview = previewJob(job);
			if (preview) {
				const text = card.createDiv({ cls: 'sr-mem-job-result', text: preview });
				text.title = String(job.result || job.error || '');
			}
		}
		jobHint.setText(`最近 ${jobs.length} 个作业 · ${jobsPath(api.app)}`);
	};

	const renderAgent = (data) => {
		renderJobs();
		const agentRows = mergeAgentTasks(data.logs?.agent ?? []);
		recordViews.renderList(agentList, agentRows, '暂无 Agent 任务。', renderAgentRow);
		agentHint.setText(`最近 ${agentRows.length} 条任务 · ${factsPath(api.app, 'agent')}`);
	};

	const renderIntents = (log, config) => {
		recordViews.renderList(intentList, log.entries, '暂无被动意图记录。', renderIntentRow);
		renderRuleList(config);
		ruleHint.setText(
			`${config.enabled ? '已启用' : '已关闭'} · ${config.rules.length} 条规则 · 轮询 ${Math.round(config.pollMs / 1000)} 秒 · 倒计时 ${Math.round(config.countdownMs / 1000)} 秒`,
		);
		intentHint.setText(`最近 ${log.entries.length} 条 · ${intentLogPath(api.app)}`);
	};

	const tokenText = (value) => (Number(value) || 0).toLocaleString('zh-CN');
	const signedTokens = (value) => {
		const num = Number(value) || 0;
		return `${num > 0 ? '+' : ''}${num.toLocaleString('zh-CN')}`;
	};
	// 纵轴取整到 1 / 2 / 2.5 / 5 / 10 的整十倍数，柱顶不会被顶到边框。
	const axisMaxOf = (value) => {
		const num = Math.max(1, Number(value) || 1);
		const magnitude = 10 ** Math.floor(Math.log10(num));
		const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].find((item) => num <= item * magnitude) ?? 10;
		return step * magnitude;
	};

	const fillContextTaskSelect = () => {
		contextTaskSelect.empty();
		if (!contextTasks.length) {
			const option = contextTaskSelect.createEl('option', { text: '暂无任务' });
			option.value = '';
			option.selected = true;
			contextTaskSelect.disabled = true;
			return;
		}
		contextTaskSelect.disabled = false;
		for (const task of contextTasks) {
			const title = task.goal || task.taskId;
			const option = contextTaskSelect.createEl('option', {
				text: `${title} · ${task.calls} 步`,
			});
			option.value = task.taskId;
			if (task.taskId === contextTaskId) option.selected = true;
		}
		contextTaskSelect.value = contextTaskId;
	};

	const setKpisEmpty = () => {
		for (const kpi of [kpiLast, kpiPeak, kpiBudget, kpiFixed]) {
			kpi.value.setText('—');
			kpi.sub.setText('');
		}
	};

	const selectStep = (row) => {
		contextSelectedStep = row.step;
		renderContext();
		renderContextSnapshot();
	};

	const renderContext = () => {
		if (disposed) return;
		fillContextTaskSelect();
		const scrollLeft = contextScroll.scrollLeft;
		contextBars.empty();
		if (!contextRows.length) {
			contextKpis.classList.add('is-hidden');
			contextLegend.classList.add('is-hidden');
			setKpisEmpty();
			axisTop.setText('');
			axisMid.setText('');
			contextBars.createDiv({
				cls: 'sr-mem-ctx-empty',
				text: contextTasks.length ? '该任务还没有剖析记录。' : '暂无上下文剖析；发起一轮 Agent 任务后会自动记录。',
			});
			contextHint.setText('');
			return;
		}
		contextKpis.classList.remove('is-hidden');
		contextLegend.classList.remove('is-hidden');
		contextBars.classList.toggle('is-sparse', contextRows.length <= 8);

		const axisMax = axisMaxOf(Math.max(...contextRows.map((row) => Number(row.total_tokens) || 0), 1));
		axisTop.setText(tokenText(axisMax));
		axisMid.setText(tokenText(Math.round(axisMax / 2)));
		const grid = contextBars.createDiv({ cls: 'sr-mem-ctx-grid' });
		grid.createDiv({ cls: 'sr-mem-ctx-gridline is-top' });
		grid.createDiv({ cls: 'sr-mem-ctx-gridline is-mid' });

		// 步数多时只标首尾、选中项和固定间隔，避免刻度糊成一片。
		const labelEvery = Math.max(1, Math.ceil(contextRows.length / 8));
		contextRows.forEach((row, index) => {
			const total = Number(row.total_tokens) || 0;
			const warnings = Array.isArray(row.warnings) ? row.warnings : [];
			const col = contextBars.createDiv({ cls: 'sr-mem-ctx-col' });
			if (row.step === contextSelectedStep) col.classList.add('is-active');
			if (warnings.length) {
				col.classList.add('is-warn');
				col.createDiv({ cls: 'sr-mem-ctx-flag', text: '⚠' });
			}
			const stack = col.createDiv({ cls: 'sr-mem-ctx-stack' });
			stack.style.height = `${Math.max(2, (total / axisMax) * 100)}%`;
			const parts = [];
			for (const [key, label] of CONTEXT_SEGMENTS) {
				const tokens = Number(row.breakdown?.[key]) || 0;
				if (tokens <= 0 || total <= 0) continue;
				const seg = stack.createDiv({ cls: `sr-mem-ctx-seg is-${key}` });
				seg.style.height = `${(tokens / total) * 100}%`;
				seg.title = `${label} ${tokenText(tokens)}`;
				parts.push(`${label} ${tokenText(tokens)}`);
			}
			col.title = `第 ${row.step} 步 · ${tokenText(total)} tokens${parts.length ? `\n${parts.join(' · ')}` : ''}${warnings.length ? '\n有告警' : ''}`;
			const showLabel =
				index === 0 ||
				index === contextRows.length - 1 ||
				row.step === contextSelectedStep ||
				(index + 1) % labelEvery === 0;
			col.createDiv({
				cls: 'sr-mem-ctx-step',
				text: showLabel ? String(row.step ?? index + 1) : '',
			});
			col.tabIndex = 0;
			col.setAttribute('role', 'button');
			col.setAttribute('aria-label', `第 ${row.step} 步，${tokenText(total)} tokens`);
			col.addEventListener('click', () => selectStep(row));
			col.addEventListener('keydown', (event) => {
				if (event.key !== 'Enter' && event.key !== ' ') return;
				event.preventDefault();
				selectStep(row);
			});
		});

		const last = contextRows[contextRows.length - 1];
		const lastTotal = Number(last?.total_tokens) || 0;
		const peak = contextRows.reduce(
			(best, row) => ((Number(row.total_tokens) || 0) > (Number(best?.total_tokens) || 0) ? row : best),
			contextRows[0],
		);
		const budget = Number(last?.budget) || 0;
		const fixed = (Number(last?.breakdown?.system) || 0) + (Number(last?.breakdown?.tools) || 0);
		kpiLast.value.setText(tokenText(lastTotal));
		kpiLast.sub.setText(`第 ${last?.step ?? '—'} 步 · 共 ${contextRows.length} 次`);
		kpiPeak.value.setText(tokenText(peak?.total_tokens));
		kpiPeak.sub.setText(peak?.step != null ? `第 ${peak.step} 步` : '');
		kpiBudget.value.setText(budget ? tokenText(budget) : '—');
		kpiBudget.sub.setText(budget ? `最新占 ${Math.round((lastTotal / budget) * 100)}%` : '未记录');
		kpiFixed.value.setText(lastTotal ? `${Math.round((fixed / lastTotal) * 100)}%` : '—');
		kpiFixed.sub.setText(lastTotal ? `${tokenText(fixed)} tokens` : '');

		contextHint.setText('');
		contextScroll.scrollLeft = scrollLeft;
	};

	const flagsText = (flags) =>
		(Array.isArray(flags) ? flags : [])
			.map((flag) => (flag === 'cognition' ? '含认知切片' : flag === 'skills' ? '含技能索引' : flag))
			.join(' / ');

	// 每段下面的补充说明直接贴着该段，不再另起一套「诊断信息」。
	const segmentSub = (row, key) => {
		const detail = row.detail ?? {};
		if (key === 'system') {
			const chars = Number(detail.system_chars) || 0;
			return [chars ? `${tokenText(chars)} 字符` : '', flagsText(detail.system_flags)]
				.filter(Boolean)
				.join(' · ');
		}
		if (key === 'tools') {
			const count = Number(detail.tool_count) || 0;
			const names = Array.isArray(detail.tool_names) ? detail.tool_names : [];
			const head = count ? `${tokenText(count)} 个工具` : '';
			const tail = names.length
				? `${names.slice(0, 6).join(' · ')}${names.length > 6 ? ' …' : ''}`
				: '';
			return [head, tail].filter(Boolean).join(' · ');
		}
		if (key === 'history_convo') {
			const count = Number(detail.history_count) || 0;
			return count ? `${tokenText(count)} 条消息` : '无历史消息';
		}
		if (key === 'tool_results') {
			const count = Number(detail.tool_result_count) || 0;
			return count ? `${tokenText(count)} 条结果` : '无工具结果';
		}
		return '';
	};

	const renderContextSnapshot = () => {
		if (disposed) return;
		contextSnapshot.empty();
		const row = contextRows.find((item) => item.step === contextSelectedStep);
		if (!row) {
			hint(contextSnapshot, '点选上方柱子，查看这一步的四段占比、增量与工具结果。');
			return;
		}
		const total = Number(row.total_tokens) || 0;
		const head = contextSnapshot.createDiv({ cls: 'sr-mem-ctx-snap-head' });
		head.createSpan({ cls: 'sr-mem-ctx-snap-step', text: `第 ${row.step} 步` });
		const totalEl = head.createDiv({ cls: 'sr-mem-ctx-snap-total' });
		totalEl.createSpan({ cls: 'sr-mem-ctx-snap-value', text: tokenText(total) });
		totalEl.createSpan({ cls: 'sr-mem-ctx-snap-unit', text: 'tokens' });
		const meta = [];
		if (row.timestamp) meta.push(timeOf(row.timestamp));
		if (Number(row.budget)) meta.push(`占预算 ${Math.round((total / Number(row.budget)) * 100)}%`);
		if (meta.length) head.createSpan({ cls: 'sr-mem-ctx-snap-meta', text: meta.join(' · ') });

		if (Array.isArray(row.warnings) && row.warnings.length) {
			const warnLine = contextSnapshot.createDiv({ cls: 'sr-mem-ctx-warn-line' });
			for (const code of row.warnings) {
				warnLine.createSpan({ text: CONTEXT_WARNINGS[code] || code });
			}
		}

		const compose = contextSnapshot.createDiv({ cls: 'sr-mem-ctx-compose' });
		for (const [key, label] of CONTEXT_SEGMENTS) {
			const tokens = Number(row.breakdown?.[key]) || 0;
			if (tokens <= 0 || total <= 0) continue;
			const seg = compose.createDiv({ cls: `sr-mem-ctx-compose-seg is-${key}` });
			seg.style.width = `${(tokens / total) * 100}%`;
			seg.title = `${label} ${tokenText(tokens)} · ${Math.round((tokens / total) * 100)}%`;
		}

		const table = contextSnapshot.createDiv({ cls: 'sr-mem-ctx-table' });
		const headRow = table.createDiv({ cls: 'sr-mem-ctx-row is-head' });
		headRow.createSpan({ cls: 'sr-mem-ctx-row-label', text: '类别' });
		headRow.createSpan({ cls: 'sr-mem-ctx-row-sub', text: '构成' });
		headRow.createSpan({ cls: 'sr-mem-ctx-row-tokens', text: 'tokens' });
		headRow.createSpan({ cls: 'sr-mem-ctx-row-pct', text: '占比' });
		headRow.createSpan({ cls: 'sr-mem-ctx-row-delta', text: '增量' });
		for (const [key, label] of CONTEXT_SEGMENTS) {
			const tokens = Number(row.breakdown?.[key]) || 0;
			const delta = Number(row.delta?.[key]) || 0;
			const line = table.createDiv({ cls: 'sr-mem-ctx-row' });
			const name = line.createDiv({ cls: 'sr-mem-ctx-row-label' });
			name.createSpan({ cls: `sr-mem-ctx-swatch is-${key}` });
			name.createSpan({ text: label });
			const sub = segmentSub(row, key);
			const subEl = line.createSpan({ cls: 'sr-mem-ctx-row-sub', text: sub });
			subEl.title = sub;
			line.createSpan({ cls: 'sr-mem-ctx-row-tokens', text: tokenText(tokens) });
			line.createSpan({
				cls: 'sr-mem-ctx-row-pct',
				text: `${Math.round((tokens / Math.max(total, 1)) * 100)}%`,
			});
			const deltaEl = line.createSpan({
				cls: `sr-mem-ctx-row-delta${delta > 0 ? ' is-up' : ''}`,
				text: delta ? signedTokens(delta) : '',
			});
			if (delta) deltaEl.title = '相对上一步';
		}

		const systemParts = Array.isArray(row.detail?.system_parts) ? row.detail.system_parts : [];
		const toolParts = Array.isArray(row.detail?.tool_schema_parts) ? row.detail.tool_schema_parts : [];
		if (systemParts.length || toolParts.length) {
			const merged = [
				...systemParts.map((item) => ({ ...item, kind: 'system', label: item.label || 'system' })),
				...toolParts.map((item) => ({ ...item, kind: 'tools', label: `工具 ${item.name}` })),
			].sort((a, b) => (Number(b.tokens) || 0) - (Number(a.tokens) || 0));
			const fixedTotal = merged.reduce((sum, item) => sum + (Number(item.tokens) || 0), 0);
			const block = contextSnapshot.createEl('details', { cls: 'sr-mem-ctx-more' });
			const summary = block.createEl('summary', { cls: 'sr-mem-ctx-more-head' });
			summary.createSpan({ cls: 'sr-mem-ctx-more-title', text: '固定开销归因' });
			summary.createSpan({
				cls: 'sr-mem-ctx-more-meta',
				text: `${tokenText(fixedTotal)} tokens · 占本步 ${Math.round((fixedTotal / Math.max(total, 1)) * 100)}%`,
			});
			const list = block.createDiv({ cls: 'sr-mem-ctx-fixed' });
			const maxPart = Number(merged[0]?.tokens) || 1;
			for (const item of merged) {
				const tokens = Number(item.tokens) || 0;
				const line = list.createDiv({ cls: 'sr-mem-ctx-fixed-row' });
				const bar = line.createDiv({ cls: `sr-mem-ctx-fixed-bar is-${item.kind}` });
				bar.style.width = `${Math.max(1, (tokens / maxPart) * 100)}%`;
				const label = line.createDiv({ cls: 'sr-mem-ctx-fixed-label' });
				label.createSpan({ cls: `sr-mem-ctx-swatch is-${item.kind}` });
				label.createSpan({ text: item.label });
				line.createSpan({ cls: 'sr-mem-ctx-row-tokens', text: tokenText(tokens) });
				line.createSpan({
					cls: 'sr-mem-ctx-row-pct',
					text: `${Math.round((tokens / Math.max(total, 1)) * 100)}%`,
				});
			}
		}

		const items = Array.isArray(row.detail?.tool_results) ? row.detail.tool_results : [];
		if (items.length) {
			const block = contextSnapshot.createEl('details', { cls: 'sr-mem-ctx-more' });
			const summary = block.createEl('summary', { cls: 'sr-mem-ctx-more-head' });
			summary.createSpan({ cls: 'sr-mem-ctx-more-title', text: '工具结果明细' });
			summary.createSpan({
				cls: 'sr-mem-ctx-more-meta',
				text: `${items.length} 条 · 按 token 倒序`,
			});
			const list = block.createDiv({ cls: 'sr-mem-ctx-tools' });
			for (const item of items) {
				const line = list.createDiv({ cls: 'sr-mem-ctx-tool' });
				const main = line.createDiv({ cls: 'sr-mem-ctx-tool-main' });
				main.createSpan({ cls: 'sr-mem-ctx-tool-name', text: item.name || 'tool' });
				main.createSpan({
					cls: 'sr-mem-ctx-tool-meta',
					text: `${tokenText(item.tokens)} tokens · ${tokenText(item.chars)} 字符${item.path ? ` · ${item.path}` : ''}`,
				});
				if (item.preview) line.createDiv({ cls: 'sr-mem-ctx-tool-preview', text: item.preview });
			}
		}
	};

	let contextSeq = 0;
	const loadContextRows = async ({ reloadTasks = true } = {}) => {
		if (disposed) return;
		const seq = ++contextSeq;
		try {
			if (reloadTasks) contextTasks = await listProfileTasks(api.app);
			if (disposed || seq !== contextSeq) return;
			if (!contextTaskId || !contextTasks.some((task) => task.taskId === contextTaskId)) {
				contextTaskId = contextTasks[0]?.taskId || '';
			}
			const rows = contextTaskId ? await loadContextProfile(api.app, contextTaskId) : [];
			if (disposed || seq !== contextSeq) return;
			contextRows = rows;
			if (!rows.some((row) => row.step === contextSelectedStep)) {
				contextSelectedStep = rows.length ? rows[rows.length - 1].step : null;
			}
			if (activeTab === 'context') {
				renderContext();
				renderContextSnapshot();
			}
		} catch (err) {
			if (activeTab === 'context') contextHint.setText(`读取剖析失败：${String(err?.message ?? err)}`);
		}
	};

	const renderActive = () => {
		if (activeTab === 'overview') renderOverview(snapshot);
		else if (activeTab === 'user') renderUser(snapshot);
		else if (activeTab === 'agent') renderAgent(snapshot);
		else if (activeTab === 'intents') renderIntents(intentLog, intentConfig);
		else if (activeTab === 'context') {
			renderContext();
			renderContextSnapshot();
		}
	};

	let refreshSeq = 0;
	const refresh = async () => {
		if (disposed || !tabBar.isConnected) return;
		if (document.hidden) return;
		const seq = ++refreshSeq;
		try {
			const [data, rawLog, rawConfig] = await Promise.all([
				getMemorySnapshot(api),
				readJsonFile(api.app, intentLogPath(api.app)),
				readJsonFile(api.app, intentConfigPath(api.app)),
			]);
			// 刷新并发时只认最后一次；旧结果直接丢弃，避免面板来回跳。
			if (disposed || seq !== refreshSeq) return;
			snapshot = data;
			intentLog = normalizeIntentLog(rawLog);
			intentConfig = rawConfig ? normalizeIntentConfig(rawConfig) : normalizeIntentConfig({});
			recordViews.setContext(data);
			// 只重画当前页；其余页在切换时用最新缓存补画。
			renderActive();
			// 剖析文件不在记忆快照里，切到该页时单独读尾部。
			if (activeTab === 'context') void loadContextRows();
		} catch (err) {
			if (disposed || seq !== refreshSeq) return;
			statusLine.setText(`读取失败：${String(err?.message ?? err)}`);
		}
	};

	// 事件可能连续涌来（一次演化会发 task / evolved / audit 多条）：合并成一次刷新。
	let refreshTimer = 0;
	const scheduleRefresh = (delay = 400) => {
		if (disposed) return;
		if (refreshTimer) window.clearTimeout(refreshTimer);
		refreshTimer = window.setTimeout(() => {
			refreshTimer = 0;
			void refresh();
		}, Math.max(0, Number(delay) || 0));
	};

	refreshButton.addEventListener('click', () => void refresh());

	forceButton.addEventListener('click', () => {
		void (async () => {
			forceButton.disabled = true;
			forceHint.setText('演化中……最多 90 秒。');
			try {
				const out = await forceEvolution(api, 'manual');
				if (out.ok && out.dryRun) {
					forceHint.setText(`dry-run 审计完成（v${out.version}），未写入图谱。`);
				} else if (out.ok && out.rolledBack) {
					forceHint.setText(`观察期复发，已回滚到 v${out.restoredTo}。`);
				} else if (out.ok && out.version) {
					forceHint.setText(`已生成 v${out.version}，节点数 ${out.nodes?.length ?? 0}。`);
				} else if (out.ok && out.skipped) {
					forceHint.setText(`未触发：${out.reason ?? out.skipped}`);
				} else {
					forceHint.setText(`演化失败：${out.error ?? '未知错误'}`);
				}
			} catch (err) {
				forceHint.setText(`演化失败：${String(err?.message ?? err)}`);
			} finally {
				forceButton.disabled = false;
				await refresh();
			}
		})();
	});

	const REFRESH_EVENTS = new Set([
		'started',
		'config',
		'gatekeeper',
		'evolved',
		'evolve-dry-run',
		'evolve-rejected',
		'evolve-skip',
		'evolve-rollback',
		'evolve-rollback-done',
		'evolve-error',
		'architecture-triggered',
		'architecture-repaired',
		'architecture-rolled-back',
		'cluster',
		'task',
	]);
	const off = onMemoryEvent((event) => {
		if (REFRESH_EVENTS.has(String(event?.type ?? ''))) scheduleRefresh();
	});
	// 作业状态不写记忆事实，单独订阅；面板关闭或不在 Agent 轨时不重画。
	const offJobs = subscribeJobs(() => {
		if (disposed || activeTab !== 'agent' || !jobList.isConnected) return;
		renderJobs();
	});
	// 上下文剖析：新记录落盘后即时更新当前任务；不在该页时忽略，切页时再读文件。
	const offProfiles = subscribeContextProfiles((record) => {
		if (disposed || activeTab !== 'context' || !contextChart.isConnected) return;
		const taskId = String(record?.task_id ?? '');
		if (!taskId) return;
		const known = contextTasks.find((task) => task.taskId === taskId);
		if (known) {
			known.calls += 1;
			known.steps = Math.max(known.steps, Number(record.step) || 0);
			known.totalTokens = Number(record.total_tokens) || known.totalTokens;
			known.maxTokens = Math.max(known.maxTokens, Number(record.total_tokens) || 0);
			known.lastAt = record.timestamp || known.lastAt;
			if (!known.goal && record.goal) known.goal = record.goal;
		} else {
			contextTasks.unshift({
				taskId,
				sessionId: String(record.session_id ?? ''),
				goal: String(record.goal ?? ''),
				calls: 1,
				steps: Number(record.step) || 0,
				totalTokens: Number(record.total_tokens) || 0,
				maxTokens: Number(record.total_tokens) || 0,
				firstAt: String(record.timestamp ?? ''),
				lastAt: String(record.timestamp ?? ''),
			});
		}
		if (taskId !== contextTaskId) {
			renderContext();
			return;
		}
		contextRows.push(record);
		contextSelectedStep = record.step;
		renderContext();
		renderContextSnapshot();
	});
	// 高级设置里切换左侧导航只会清空内容，不触发 api.effect；
	// 容器被移除后轮询自己停下，避免每切一次就多一个定时器。
	const timer = window.setInterval(() => {
		if (disposed || !tabBar.isConnected) {
			window.clearInterval(timer);
			off();
			offJobs();
			offProfiles();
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
		offJobs();
		offProfiles();
	});

	let initialTab = 'overview';
	try {
		const saved = window.localStorage.getItem(TAB_KEY);
		if (saved && tabPanels.has(saved)) initialTab = saved;
	} catch {
		/* 存储不可用 */
	}
	// 先亮出标签页再渲染，首次打开时卡片才有真实宽度可量，不必等下一轮刷新。
	activate(initialTab);
	renderTriggerIntro();
	renderActive();
	void refresh();
}
