// 自我进化引擎冒烟测试：事件分级、标签、图谱、双层审查、写入、回滚、锁。
// 模型调用全部由 stubChat 注入，测试不联网、不碰真实 Vault。

import { saveConfig } from '../../lib/memory/config.js';
import { appendFact } from '../../lib/memory/facts.js';
import {
	buildCognitionSlice,
	buildOverviewText,
	bumpVersion,
	classifyErrors,
	cognitionModel,
	DEFAULT_COGNITION_MODEL,
	forceEvolution,
	handleTaskEnd,
	isCognitionTag,
	linkTarget,
	loadTaxonomy,
	matchErrorTag,
	normalizeErrorList,
	normalizeMagnitude,
	normalizeNode,
	readGraph,
	refreshOverview,
	serializeNode,
	writeNode,
} from '../../lib/agent/evolve.js';
import { taskContext } from '../../lib/agent/evolve/engine.js';
import {
	drainLocks,
	readActiveAnchor,
	readDistilled,
	readErrorState,
	readVersion,
	withLock,
	writeActiveAnchor,
	writeErrorState,
} from '../../lib/agent/evolve/state.js';
import { auditPath, overviewPath } from '../../lib/agent/evolve/paths.js';
import { onMemoryEvent } from '../../lib/memory/bus.js';
import { createTaskLifecycle } from '../../lib/agent/lifecycle.js';
import { parameters as taskEndParameters } from '../../lib/agent-tools/task-end.js';
import { check, section } from './_harness.mjs';
import { FakeAdapter, makeApp } from './_fake.mjs';

function stubChat(handlers = {}) {
	return async (api, config, options = {}) => {
		const system = String(options.system ?? '');
		if (system.includes('认知管理者')) {
			return { parsed: handlers.actor ? handlers.actor(options) : { nodes: [], summary: '', action: 'add_basic' }, transport: 'stub' };
		}
		if (system.includes('认知审查者')) {
			return { parsed: handlers.critic ? handlers.critic(options) : { pass: true, issues: [], suggestions: [] }, transport: 'stub' };
		}
		if (system.includes('错误标签归类器')) {
			return { parsed: handlers.classify ? handlers.classify(options) : { items: [] }, transport: 'stub' };
		}
		throw new Error(`未预期的模型调用：${system.slice(0, 40)}`);
	};
}

function basicProposal(taskId, title, body, extra = {}) {
	return {
		summary: `新增 ${title}`,
		action: 'add_basic',
		nodes: [
			{
				id: '',
				level: 'basic',
				title,
				body,
				parent: '',
				tags: ['编辑'],
				related: [],
				evidence: [{ task: taskId, note: '本轮轨迹' }],
			},
		],
		conflicts: [],
		rationale: '测试草案',
		...extra,
	};
}

async function setup(cognition = {}, adapterOverride) {
	const adapter = makeApp(adapterOverride);
	const api = { app: adapter };
	await saveConfig(adapter, { cognition: { enabled: true, dryRun: true, ...cognition } });
	return api;
}

function readFile(app, path) {
	return app.vault.adapter.read(path);
}

section('事件分级');
check('四种量级原样保留', ['micro', 'minor', 'medium', 'major'].every((item) => normalizeMagnitude(item) === item));
check('中文量级映射', normalizeMagnitude('中等') === 'medium' && normalizeMagnitude('大改') === 'major' && normalizeMagnitude('微调') === 'micro');
check('未知量级回退 minor', normalizeMagnitude('whatever') === 'minor' && normalizeMagnitude('') === 'minor');

section('错误列表');
const errors = normalizeErrorList({
	errors: [
		{ tag: 'edit.anchor_mismatch', detail: '锚点 匹配失败' },
		{ tag: 'edit.anchor_mismatch', detail: '锚点 匹配失败' },
		{ tag: 'tool.timeout', detail: '读文件超时' },
		{ tag: 'unknown', detail: '完全无法归类的描述' },
	],
});
check(
	'保留 tag 与 detail 并去重',
	errors.length === 3 && errors[0].tag === 'edit.anchor_mismatch' && errors[0].detail === '锚点 匹配失败',
	JSON.stringify(errors),
);
check('旧字符串记录转成 detail', normalizeErrorList({ errors: ['编辑锚点不匹配'] })[0]?.detail === '编辑锚点不匹配');
check('只有 errorTags 时按标签读取', normalizeErrorList({ errorTags: ['tool.timeout'] })[0]?.tag === 'tool.timeout');
check('忽略「无」', normalizeErrorList({ errors: ['无', 'none', '[]'] }).length === 0);

section('版本号');
check('minor 只加 patch', bumpVersion('1.2.3', 'minor') === '1.2.4');
check('medium 进 minor 并清 patch', bumpVersion('1.2.3', 'medium') === '1.3.0');
check('major 进 major 并清零', bumpVersion('1.2.3', 'major') === '2.0.0');
check('micro 不变', bumpVersion('1.2.3', 'micro') === '1.2.3');

section('审查模型只用大模型');
check('缺省解析到大模型', cognitionModel({ cognition: { model: '' } }) === DEFAULT_COGNITION_MODEL);
check('不继承演化 / 门卫模型', cognitionModel({ cognition: { model: '' }, evolve: { model: 'mid' }, gatekeeper: { model: 'small' } }) === DEFAULT_COGNITION_MODEL);
check('显式认知模型优先', cognitionModel({ cognition: { model: 'custom-large' } }) === 'custom-large');
{
	const adapter = makeApp();
	const api = { app: adapter };
	await saveConfig(adapter, { cognition: { enabled: true, dryRun: true, model: '' }, evolve: { model: 'mid' }, gatekeeper: { baseUrl: '', apiKey: '', model: 'small' } });
	const seen = [];
	const chatImpl = stubChat({
		classify: (options) => {
			seen.push(`classify:${options.model}`);
			return { items: [] };
		},
		actor: (options) => {
			seen.push(`actor:${options.model}`);
			return basicProposal('task-m1', '审查模型', '审查链统一用大模型。');
		},
		critic: (options) => {
			seen.push(`critic:${options.model}`);
			return {
				pass: true,
				issues: [],
				suggestions: [],
				classify: [{ detail: '完全无法归类的描述', tag: 'logic.incomplete', label: '步骤遗漏或结论不完整' }],
			};
		},
	});
	await handleTaskEnd(api, { taskId: 'task-m1', goal: '模型检查', status: 'failed', magnitude: 'medium', errors: ['完全无法归类的描述'] }, { chatImpl });
	check('归类 / Actor / Critic 全部走大模型', seen.length === 3 && seen.every((item) => item.endsWith(DEFAULT_COGNITION_MODEL)), seen.join(','));
}

section('标签库');
{
	const api = await setup();
	const taxonomy = await loadTaxonomy(api.app);
	check('默认标签已落盘', taxonomy.tags.length >= 13 && (await api.app.vault.adapter.exists('home/system/memory/cognition/error-taxonomy.json')));
	check('本地关键词命中', matchErrorTag('editFile 锚点 匹配失败', taxonomy)?.tag.id === 'edit.anchor_mismatch');
	check('unknown 不参与匹配', matchErrorTag('完全无法归类的描述', taxonomy) === null);
	const chatImpl = stubChat({
		classify: () => ({
			items: [
				{
					raw: '磁盘配额不足',
					tag: 'env.quota',
					label: '磁盘配额不足',
					isNew: true,
					newTag: { id: 'env.quota', label: '磁盘配额不足', keywords: ['配额', 'quota'] },
				},
			],
		}),
	});
	const rejected = await classifyErrors(api, {}, ['磁盘配额不足'], taxonomy, { chatImpl });
	check(
		'运行层新标签不进入演化',
		rejected.items.length === 0 && rejected.excluded[0]?.tag === 'unknown',
		JSON.stringify({ items: rejected.items, excluded: rejected.excluded }),
	);
	const savedAfterReject = await loadTaxonomy(api.app);
	check('运行层新标签不写回标签库', !savedAfterReject.tags.some((tag) => tag.id === 'env.quota'));

	const cognitionChat = stubChat({
		classify: () => ({
			items: [
				{
					raw: '结论过度推断',
					tag: 'logic.overclaim',
					label: '结论过度推断',
					isNew: true,
					newTag: { id: 'logic.overclaim', label: '结论过度推断', keywords: ['过度推断', '夸大'] },
				},
			],
		}),
	});
	const classified = await classifyErrors(api, {}, ['结论过度推断'], savedAfterReject, { chatImpl: cognitionChat });
	check(
		'认知层新标签进入演化',
		classified.items[0]?.tag === 'logic.overclaim',
		JSON.stringify({ items: classified.items, excluded: classified.excluded }),
	);
	const saved = await loadTaxonomy(api.app);
	check('认知层新标签写回标签库', saved.tags.some((tag) => tag.id === 'logic.overclaim' && tag.auto === true));
	check('新标签可被后续本地匹配', matchErrorTag('结论夸大', saved)?.tag.id === 'logic.overclaim');
	check('只有 logic / rule 属于认知层', isCognitionTag('logic.incomplete') && isCognitionTag('rule.violation') && !isCognitionTag('tool.timeout') && !isCognitionTag('env.platform') && !isCognitionTag('unknown'));

	const localChat = stubChat({
		classify: () => {
			throw new Error('运行层错误不应交给归类模型');
		},
	});
	const local = await classifyErrors(api, {}, ['编辑锚点不匹配', '超时'], saved, { chatImpl: localChat });
	check(
		'运行层错误本地筛掉，不调模型',
		local.items.length === 0 && local.excluded.map((item) => item.tag).sort().join(',') === 'edit.anchor_mismatch,tool.timeout',
		JSON.stringify(local.excluded),
	);
}

section('双链图谱');
{
	const api = await setup();
	const app = api.app;
	await writeNode(app, normalizeNode({ id: 'core-001', level: 'core', title: '总纲', body: '保持事实与证据。' }));
	await writeNode(app, normalizeNode({ id: 'category-001', level: 'category', title: '编辑工具', body: '编辑前确认锚点。' }));
	await writeNode(
		app,
		normalizeNode({
			id: 'basic-001',
			level: 'basic',
			title: '编辑前重读',
			body: '编辑前先读目标段落，确认锚点未被修改。',
			parent: 'category-001',
			tags: ['编辑', '锚点'],
			related: [{ id: 'category-001', evidence: '同一任务内发生' }],
			evidence: [{ task: 'task-g1', note: '锚点不匹配' }],
		}),
	);
	const serialized = serializeNode(normalizeNode({ id: 'basic-002', level: 'basic', title: 'x', body: 'y', tags: ['a'], related: [{ id: 'basic-001', evidence: 'e' }] }));
	check('frontmatter 用单行 JSON 保存数组', serialized.includes('"a"') && serialized.includes('"evidence":"e"'));
	check('层级标签自动补齐', serialized.includes('basic_rule') && !serialized.includes('## 关联'));
	const graph = await readGraph(app);
	check('三层节点均可读回', graph.length === 3 && graph.map((node) => node.level).join(',') === 'core,category,basic');
	const basic = graph.find((node) => node.id === 'basic-001');
	check('每层都有对应标签', graph.find((node) => node.level === 'core').tags.includes('core_cognition') && graph.find((node) => node.level === 'category').tags.includes('category_rule') && basic.tags.includes('basic_rule'));
	check('parent / related / evidence 往返一致', basic.parent === 'category-001' && basic.related[0]?.evidence === '同一任务内发生' && basic.evidence[0]?.task === 'task-g1');
	const slice = await buildCognitionSlice(api, { text: '编辑前重读 锚点', config: { cognition: { enabled: true, sliceBudgetChars: 2000 } } });
	check('切片包含 Core、Basic 与父 Category', slice.ids.includes('core-001') && slice.ids.includes('basic-001') && slice.ids.includes('category-001'), slice.ids.join(','));
	check('切片在预算内', slice.chars <= 2000, String(slice.chars));
}

section('双链与总览');
{
	const api = await setup();
	const app = api.app;
	const core = await writeNode(app, normalizeNode({ id: 'core-001', level: 'core', title: '总纲', body: '保持事实与证据。' }));
	const category = await writeNode(
		app,
		normalizeNode({ id: 'category-001', level: 'category', title: '编辑工具', body: '编辑前确认锚点。', parent: 'core-001' }),
		{ up: linkTarget(core) },
	);
	const extra = await writeNode(app, normalizeNode({ id: 'basic-002', level: 'basic', title: '写完复核', body: '写入后复核。' }));
	const basic = await writeNode(
		app,
		normalizeNode({
			id: 'basic-001',
			level: 'basic',
			title: '编辑前重读',
			body: '编辑前先读。',
			parent: 'category-001',
			related: [{ id: 'basic-002', evidence: '同场景' }],
		}),
		{ parent: linkTarget(category), related: [linkTarget(extra)] },
	);
	const raw = await readFile(app, basic.path);
	check('Basic 正文带 parent:: 双链', raw.includes(`parent:: [[${linkTarget(category)}]]`));
	check('Basic 正文带 related:: 双链', raw.includes(`related:: [[${linkTarget(extra)}]]`));
	check('Category 正文带 up:: 双链', (await readFile(app, category.path)).includes(`up:: [[${linkTarget(core)}]]`));
	const graph = await readGraph(app);
	check('解析时剥掉关联块', !graph.find((node) => node.id === 'basic-001').body.includes('## 关联'));
	const overview = buildOverviewText(graph, { version: '1.0.0' });
	check('总览按层级分组并链接节点', overview.includes('## 核心认知') && overview.includes('## 类规则') && overview.includes('## 基础规则') && overview.includes(`[[${linkTarget(category)}|`));
	await refreshOverview(api);
	const overviewText = await readFile(app, overviewPath(app));
	check('总览写入 cognition 根目录', overviewText.includes('认知图谱总览') && overviewText.includes(`[[${linkTarget(basic)}|`));
	check('总览不进入图谱', (await readGraph(app)).length === graph.length);
}

section('删除 Basic 规则');
{
	const api = await setup({ dryRun: false });
	const app = api.app;
	const rule2 = await writeNode(app, normalizeNode({ id: 'basic-002', level: 'basic', title: '错误规则', body: '这条规则是错的。' }));
	const rule1 = await writeNode(
		app,
		normalizeNode({ id: 'basic-001', level: 'basic', title: '旧规则', body: '保留的规则。', related: [{ id: 'basic-002', evidence: '同场景' }] }),
		{ related: [linkTarget(rule2)] },
	);
	const proposal = {
		summary: '删除重复规则',
		action: 'remove_basic',
		nodes: [{ id: 'basic-002', remove: true, evidence: [{ task: 'task-r1', note: '与 basic-001 重复' }] }],
		conflicts: [],
		rationale: '测试删除',
	};
	const result = await handleTaskEnd(
		api,
		{ taskId: 'task-r1', goal: '清理认知', status: 'success', magnitude: 'medium', errors: ['步骤遗漏'] },
		{ chatImpl: stubChat({ actor: () => proposal }) },
	);
	check('删除 Basic 成功', result.ok === true && result.removed?.[0]?.id === 'basic-002', JSON.stringify(result).slice(0, 160));
	const after = await readGraph(app);
	check('文件删除且他人关联被摘除', !(await app.vault.adapter.exists(rule2.path)) && after.length === 1 && after[0].id === 'basic-001' && after[0].related.length === 0);
	const version = await readVersion(app);
	check('latest 不再包含被删节点', !version.latest.basic.includes('basic-002') && version.latest.basic.includes('basic-001'));
	const overviewText = await readFile(app, overviewPath(app));
	check('总览同步移除', overviewText.includes('旧规则') && !overviewText.includes('错误规则'));
	check('返回删除记录', result.removed?.[0]?.path === rule2.path);
	check('保留节点的关联块同步更新', !(await readFile(app, rule1.path)).includes('related::'));
}
{
	const api = await setup();
	const app = api.app;
	await writeNode(app, normalizeNode({ id: 'category-001', level: 'category', title: '类规则', body: '正文。' }));
	const dry = await handleTaskEnd(
		api,
		{ taskId: 'task-r2', goal: '删类', status: 'failed', magnitude: 'medium', errors: ['步骤遗漏'] },
		{ chatImpl: stubChat({ actor: () => ({ summary: '删类', action: 'remove_category', nodes: [{ id: 'category-001', remove: true }], conflicts: [], rationale: 'x' }) }) },
	);
	check('只允许删除 Basic', dry.validation?.ok === false && (dry.validation?.errors ?? []).some((item) => /只允许删除 Basic/.test(item)), JSON.stringify(dry.validation).slice(0, 160));
}

section('切片层级与核心锚点');
{
	const api = await setup();
	const app = api.app;
	await writeActiveAnchor(app, { path: 'home/system/memory/L2_meta/user_v2.md', level: 'cognition', version: '1.0.0' });
	await app.vault.adapter.write('home/system/memory/L2_meta/user_v2.md', '# 用户画像\n\n偏好中文，事实优先。');
	const empty = await buildCognitionSlice(api, { text: '任意请求', config: { cognition: { enabled: true, sliceBudgetChars: 3000 } } });
	check('空图谱也注入核心锚点', empty.text.includes('用户画像') && empty.text.includes('## 核心认知'));
	await writeNode(app, normalizeNode({ id: 'basic-001', level: 'basic', title: '先读后写', body: '写入前先读。' }));
	const slice = await buildCognitionSlice(api, { text: '先读后写', config: { cognition: { enabled: true, sliceBudgetChars: 3000 } } });
	check('核心 → 类 → 基础 的层级顺序', slice.text.indexOf('## 核心认知') < slice.text.indexOf('## 基础规则') && slice.ids.includes('basic-001'));
	check('切片仍受预算约束', slice.chars <= 3000, String(slice.chars));

	// system 已经注入完整锚点时，切片不再复制一遍核心认知，避免同一份认知进两次上下文。
	const withoutAnchor = await buildCognitionSlice(api, {
		text: '先读后写',
		config: { cognition: { enabled: true, sliceBudgetChars: 3000 } },
		includeAnchor: false,
	});
	check('includeAnchor=false 时不含核心锚点', !withoutAnchor.text.includes('用户画像') && !withoutAnchor.text.includes('## 核心认知'), withoutAnchor.text.slice(0, 80));
	check('includeAnchor=false 仍保留规则节点', withoutAnchor.ids.includes('basic-001'), withoutAnchor.ids.join(','));
	check('includeAnchor=false 更短', withoutAnchor.chars < slice.chars, `${withoutAnchor.chars} / ${slice.chars}`);
}

section('触发与 dry-run');
{
	const api = await setup();
	const record = {
		taskId: 'task-d1',
		goal: '修改锚点',
		status: 'failed',
		magnitude: 'medium',
		errors: ['步骤遗漏', 'editFile 锚点 匹配失败'],
		summary: '改错位置',
		reflection: '没有重读。',
		trace: [{ tool: 'editFile', ok: false, reason: '锚点不匹配' }],
	};
	const chatImpl = stubChat({ actor: () => basicProposal('task-d1', '编辑前重读', '编辑前重读目标段落。') });
	const result = await handleTaskEnd(api, record, { chatImpl });
	check('medium 触发且默认 dry-run', result.ok === true && result.dryRun === true && result.validation?.ok === true, JSON.stringify(result).slice(0, 160));
	check('只把认知标签交给审查', result.tags?.join(',') === 'logic.incomplete', JSON.stringify(result.tags));
	check('运行标签记入 excluded', result.excluded?.includes('edit.anchor_mismatch'), JSON.stringify(result.excluded));
	check('dry-run 不写节点', (await readGraph(api.app)).length === 0);
	const auditText = await readFile(api.app, auditPath(api.app));
	check('审计记录 dry-run 与草案', auditText.includes('"dry-run"') && auditText.includes('编辑前重读'));
	const auditRow = JSON.parse(auditText.trim().split('\n').filter(Boolean).pop());
	check(
		'审计保存原始错误描述',
		Array.isArray(auditRow.signals) &&
			auditRow.signals.some((item) => item.message.includes('锚点') && item.layer === 'runtime') &&
			auditRow.signals.some((item) => item.tag === 'logic.incomplete' && item.layer === 'cognition'),
		JSON.stringify(auditRow.signals),
	);
	check(
		'审计保存管理者草案摘要',
		auditRow.draft?.action === 'add_basic' &&
			auditRow.draft?.actionLabel?.includes('Basic') &&
			auditRow.draft?.nodes?.some((node) => node.title.includes('重读')),
		JSON.stringify(auditRow.draft),
	);
	check(
		'审计保存审查轮次与最终结果',
		auditRow.review?.ok === true && auditRow.review?.round >= 1 && auditRow.outcome === 'dry-run',
		JSON.stringify(auditRow.review),
	);
	check('水位线已标记', (await readDistilled(api.app)).taskIds.includes('task-d1'));
	const again = await handleTaskEnd(api, record, { chatImpl });
	check('同一任务不会重复提炼', again.skipped === 'distilled');
}

section('图谱写入与观察期');
{
	const api = await setup({ dryRun: false });
	const app = api.app;
	await writeNode(app, normalizeNode({ id: 'basic-007', level: 'basic', title: '编辑规则', body: '旧正文' }));

	const updateProposal = {
		summary: '更新编辑规则',
		action: 'update_basic',
		nodes: [
			{
				id: 'basic-007',
				level: 'basic',
				title: '编辑规则',
				body: '新正文：编辑前必须重读。',
				evidence: [{ task: 'task-a1', note: '本轮任务' }],
			},
		],
		conflicts: [],
		rationale: '测试',
	};
	const record = {
		taskId: 'task-a1',
		goal: '编辑文件',
		status: 'failed',
		magnitude: 'medium',
		errors: ['步骤遗漏'],
		reflection: '重读再编辑。',
	};
	const applied = await handleTaskEnd(api, record, { chatImpl: stubChat({ actor: () => updateProposal }) });
	check('写入成功并升到 medium 版本', applied.ok === true && applied.version === '1.1.0', JSON.stringify(applied).slice(0, 160));
	const version = await readVersion(app);
	check('版本与 latest 同步', version.version === '1.1.0' && version.latest.basic.includes('basic-007'));
	const state = await readErrorState(app);
	check('标签转为 fixed 并进入观察期', state.tags['logic.incomplete'].status === 'fixed' && state.observation.sinceVersion === '1.1.0');
	const anchor = await readActiveAnchor(app);
	check('活跃锚点跟随版本', anchor.version === '1.1.0');
	const nodeText = await readFile(app, (await readGraph(app)).find((node) => node.id === 'basic-007').path);
	check('节点正文已更新', nodeText.includes('新正文'));

	const recurrence = {
		taskId: 'task-a2',
		goal: '再次编辑',
		status: 'failed',
		magnitude: 'minor',
		errors: ['步骤遗漏'],
	};
	const rolled = await handleTaskEnd(api, recurrence, { chatImpl: stubChat() });
	check('观察期复发自动回滚', rolled.rolledBack === true && rolled.restoredTo === '1.0.0', JSON.stringify(rolled).slice(0, 160));
	check('旧版本内容已恢复', (await readFile(app, (await readGraph(app)).find((node) => node.id === 'basic-007').path)).includes('旧正文'));
	const afterRollback = await readErrorState(app);
	check('版本加入黑名单并清空观察期', afterRollback.blacklist.length === 1 && afterRollback.observation.sinceVersion === '');
	check('回滚后锚点也回到旧版本', (await readActiveAnchor(app)).version === '1.0.0');
}

section('工具与环境错误不进入演化');
{
	const api = await setup();
	const result = await handleTaskEnd(api, {
		taskId: 'task-t1',
		goal: '微调',
		status: 'success',
		magnitude: 'micro',
		errors: ['编辑锚点不匹配'],
		evolutionFeedback: [{ type: 'tool_issue', tool: 'editFile', detail: '锚点容易失配' }],
		trace: [{ tool: 'editFile', ok: false, error: '锚点不匹配' }],
	});
	check('工具失败不抬高量级', result.magnitude === 'micro' && result.skipped === 'not-triggered', JSON.stringify(result).slice(0, 160));
	check('工具错误只进 excluded', result.tags?.length === 0 && result.excluded?.includes('edit.anchor_mismatch'), JSON.stringify(result).slice(0, 200));
	const state = await readErrorState(api.app);
	check('工具错误不累计标签状态', !state.tags['edit.anchor_mismatch'], JSON.stringify(state.tags));
	check('evolution_feedback 不产生演化标签', !state.tags['tool.issue'] && Object.keys(state.tags).length === 0, JSON.stringify(state.tags));

	const minor = await setup();
	const minorOut = await handleTaskEnd(minor, {
		taskId: 'task-t2',
		goal: '小步执行',
		status: 'success',
		magnitude: 'minor',
		errors: ['超时', '路径不存在'],
	});
	check('只有运行层错误时不触发审查', minorOut.skipped === 'not-triggered' && /工具\/环境/.test(minorOut.reason ?? ''), JSON.stringify(minorOut));
	check('审查上下文不含失败轨迹', !taskContext({ trace: [{ tool: 'editFile', ok: false, error: '锚点不匹配' }, { tool: 'readFile', ok: true, reason: '查看' }] }).includes('失败'));
}

section('micro 不调用归类模型');
{
	const api = await setup();
	let calls = 0;
	const chatImpl = async () => {
		calls += 1;
		throw new Error('不应调用模型');
	};
	const result = await handleTaskEnd(
		api,
		{ taskId: 'task-t2', goal: '问答', status: 'success', magnitude: 'micro', errors: ['完全无法归类的描述'] },
		{ chatImpl },
	);
	check('micro 跳过模型归类', calls === 0 && result.skipped === 'not-triggered', `${calls}|${JSON.stringify(result).slice(0, 120)}`);
}

section('unknown 不触发演化');
{
	const api = await setup({ triggerCount: 1 });
	const chatImpl = stubChat({ classify: () => ({ items: [] }) });
	const results = [];
	for (let i = 0; i < 3; i += 1) {
		results.push(
			await handleTaskEnd(
				api,
				{ taskId: `task-u${i}`, goal: '未知错误', status: 'success', magnitude: 'minor', errors: ['完全无法归类的描述'] },
				{ chatImpl },
			),
		);
	}
	check(
		'unknown 不累计也不触发',
		results.every((item) => item.skipped === 'not-triggered' && item.tags?.length === 0 && item.excluded?.includes('unknown')),
		JSON.stringify(results.map((item) => item.reason)),
	);
	const state = await readErrorState(api.app);
	check('unknown 不写标签状态', !state.tags.unknown, JSON.stringify(state.tags));
	const auditText = await readFile(api.app, auditPath(api.app));
	check('unknown 不进入审查', !auditText.includes('"dry-run"') && !auditText.includes('"applied"'));
}

section('unknown 必须被归类');
{
	const detail = '方案没有给出可验证的完成标准';
	const record = { taskId: 'task-uk1', goal: '起草方案', status: 'failed', magnitude: 'medium', errors: [{ tag: 'unknown', detail }] };
	const api = await setup({ dryRun: false, triggerCount: 1, reviewCooldownMinutes: 0 });
	const rejected = await handleTaskEnd(api, record, {
		chatImpl: stubChat({
			classify: () => ({ items: [] }),
			actor: () => basicProposal('task-uk1', '先定完成标准', '动手前先列出可验证的完成标准。'),
			critic: () => ({ pass: true, issues: [], suggestions: [] }),
		}),
	});
	check('unknown 未归类时审查打回', rejected.ok === false && /unknown 未归类/.test(rejected.error ?? ''), JSON.stringify(rejected).slice(0, 200));

	const api2 = await setup({ triggerCount: 1, reviewCooldownMinutes: 0 });
	const record2 = { taskId: 'task-uk2', goal: '起草方案', status: 'failed', magnitude: 'medium', errors: [{ tag: 'unknown', detail }] };
	const accepted = await handleTaskEnd(api2, record2, {
		chatImpl: stubChat({
			classify: () => ({ items: [] }),
			actor: () => basicProposal('task-uk2', '先定完成标准', '动手前先列出可验证的完成标准。'),
			critic: () => ({
				pass: true,
				issues: [],
				suggestions: [],
				classify: [
					{
						detail,
						tag: 'logic.verification',
						label: '完成标准缺失',
						isNew: true,
						newTag: { id: 'logic.verification', label: '完成标准缺失', keywords: ['完成标准', '可验证'] },
					},
				],
			}),
		}),
	});
	check('unknown 归类后审查通过', accepted.ok === true && accepted.dryRun === true, JSON.stringify(accepted).slice(0, 200));
	const taxonomy = await loadTaxonomy(api2.app);
	check(
		'归类新标签写回标签库',
		taxonomy.tags.some((tag) => tag.id === 'logic.verification' && tag.auto === true),
		JSON.stringify(taxonomy.tags.map((tag) => tag.id)),
	);
	const rows = (await readFile(api2.app, auditPath(api2.app))).trim().split('\n').filter(Boolean);
	const auditRow = JSON.parse(rows[rows.length - 1]);
	check(
		'审计保留归类建议与原描述',
		auditRow.unknownClassify?.[0]?.tag === 'logic.verification' &&
			auditRow.signals?.some((item) => item.tag === 'unknown' && item.message === detail && item.suggestedTag === 'logic.verification'),
		JSON.stringify({ classify: auditRow.unknownClassify, signals: auditRow.signals }),
	);
}

section('审查冷却');
{
	const api = await setup();
	let actorCalls = 0;
	const chatImpl = stubChat({
		actor: () => {
			actorCalls += 1;
			return basicProposal('task-c1', '冷却规则', '冷却期内不重复审查。');
		},
	});
	const record = (id) => ({ taskId: id, goal: '编辑', status: 'failed', magnitude: 'medium', errors: ['步骤遗漏'] });
	const first = await handleTaskEnd(api, record('task-c1'), { chatImpl });
	const second = await handleTaskEnd(api, record('task-c2'), { chatImpl });
	check('首次审查完整执行', first.ok === true && first.dryRun === true && actorCalls === 1, JSON.stringify(first).slice(0, 120));
	check(
		'冷却期内不再重复审查',
		second.skipped === 'not-triggered' && /冷却/.test(second.reason ?? '') && actorCalls === 1,
		JSON.stringify(second).slice(0, 160),
	);
	const state = await readErrorState(api.app);
	check('冷却时间跨任务保留', Boolean(state.tags['logic.incomplete']?.lastReviewAt));
}

section('演练冷却不挡真实演化');
{
	const api = await setup({ reviewCooldownMinutes: 360, triggerCount: 3 });
	let actorCalls = 0;
	const chatImpl = stubChat({
		actor: () => {
			actorCalls += 1;
			return basicProposal(`task-re${actorCalls}`, `演练与真实 ${actorCalls}`, '关闭 dry-run 后应立刻进入真实审查。');
		},
	});
	const record = (id) => ({ taskId: id, goal: '编辑', status: 'failed', magnitude: 'medium', errors: ['步骤遗漏'] });
	const dry = await handleTaskEnd(api, record('task-re1'), { chatImpl });
	check('先完成一次演练审查', dry.ok === true && dry.dryRun === true && actorCalls === 1, JSON.stringify(dry).slice(0, 160));
	await saveConfig(api.app, { cognition: { enabled: true, dryRun: false, triggerCount: 3, reviewCooldownMinutes: 360 } });
	const real = await handleTaskEnd(api, record('task-re2'), { chatImpl });
	check(
		'关闭演练后演练冷却不再拦截',
		real.ok === true && real.dryRun === false && actorCalls === 2,
		JSON.stringify(real).slice(0, 200),
	);
}

section('演化事件带前因后果');
{
	const api = await setup({ reviewCooldownMinutes: 0 });
	const events = [];
	const off = onMemoryEvent((event) => events.push(event));
	try {
		const out = await handleTaskEnd(
			api,
			{ taskId: 'task-event', goal: '事件卡片', status: 'failed', magnitude: 'medium', errors: ['步骤遗漏'] },
			{
				chatImpl: stubChat({
					actor: () => basicProposal('task-event', '事件可见性', '触发与结果都要能在灵动岛看到。'),
				}),
			},
		);
		check('演练结果先落审计', out.dryRun === true, JSON.stringify(out).slice(0, 120));
	} finally {
		off();
	}
	const start = events.find((event) => event.type === 'evolve-start');
	const dry = events.find((event) => event.type === 'evolve-dry-run');
	check(
		'evolve-start 带任务、目标、标签、原因与信号',
		start?.taskId === 'task-event' &&
			start?.goal === '事件卡片' &&
			start?.magnitude === 'medium' &&
			Array.isArray(start?.tags) &&
			/medium/.test(String(start?.reason ?? '')) &&
			Array.isArray(start?.signals) &&
			start.signals.length > 0,
		JSON.stringify(start),
	);
	check(
		'evolve-dry-run 带草案与原因',
		dry?.draft?.action === 'add_basic' &&
			Boolean(dry?.reason) &&
			Boolean(dry?.version) &&
			Array.isArray(dry?.signals),
		JSON.stringify(dry).slice(0, 300),
	);
}

section('草案校验');
{
	const api = await setup({ reviewCooldownMinutes: 0 });
	const record = (id) => ({ taskId: id, goal: '校验', status: 'failed', magnitude: 'medium', errors: ['步骤遗漏'] });
	const dup = await handleTaskEnd(api, record('task-v1'), {
		chatImpl: stubChat({
			actor: () => ({
				summary: '重复 id',
				action: 'add_basic',
				nodes: [
					{ id: 'basic-dup', level: 'basic', title: '甲', body: '甲。' },
					{ id: 'basic-dup', level: 'basic', title: '乙', body: '乙。' },
				],
				conflicts: [],
				rationale: 'x',
			}),
		}),
	});
	check(
		'重复 id 被拒绝',
		dup.validation?.ok === false && dup.validation.errors.some((item) => /重复 id/.test(item)),
		JSON.stringify(dup.validation).slice(0, 160),
	);
	await writeNode(api.app, normalizeNode({ id: 'basic-001', level: 'basic', title: '已有规则', body: '正文。' }));
	const parent = await handleTaskEnd(api, record('task-v2'), {
		chatImpl: stubChat({
			actor: () => ({
				summary: '错误父级',
				action: 'add_basic',
				nodes: [{ id: 'basic-child', level: 'basic', title: '子规则', body: '正文。', parent: 'basic-001' }],
				conflicts: [],
				rationale: 'x',
			}),
		}),
	});
	check(
		'Basic 父节点必须是 Category',
		parent.validation?.ok === false && parent.validation.errors.some((item) => /父节点必须是 Category/.test(item)),
		JSON.stringify(parent.validation).slice(0, 160),
	);
}
{
	const api = await setup({ reviewCooldownMinutes: 0 });
	const app = api.app;
	const record = (id) => ({ taskId: id, goal: '层级校验', status: 'success', magnitude: 'medium', errors: ['步骤遗漏'] });
	const leak = await handleTaskEnd(api, record('task-v3'), {
		chatImpl: stubChat({
			actor: () => ({
				summary: '流水账',
				action: 'add_basic',
				nodes: [{ id: 'basic-leak', level: 'basic', title: '修复锚点', body: '在 task-abc12345 里 editFile 找不到原文。' }],
				conflicts: [],
				rationale: 'x',
			}),
		}),
	});
	check(
		'规则正文混入任务证据被拒绝',
		leak.validation?.ok === false && leak.validation.errors.some((item) => /正文混入任务证据/.test(item)),
		JSON.stringify(leak.validation).slice(0, 200),
	);
	for (const id of ['basic-101', 'basic-102', 'basic-103']) {
		await writeNode(app, normalizeNode({ id, level: 'basic', title: id, body: '规则。' }));
	}
	const weak = await handleTaskEnd(api, record('task-v4'), {
		chatImpl: stubChat({
			actor: () => ({
				summary: '晋类证据不足',
				action: 'promote_category',
				nodes: [
					{
						id: 'category-weak',
						level: 'category',
						title: '弱类别',
						body: '汇总规则。',
						basicIds: ['basic-101', 'basic-102', 'basic-103'],
						evidence: [{ task: 'task-v4', note: '本轮' }],
					},
				],
				conflicts: [],
				rationale: 'x',
			}),
		}),
	});
	check(
		'Category 晋升证据不足被拒绝',
		weak.validation?.ok === false && weak.validation.errors.some((item) => /至少 3 个真实任务/.test(item)),
		JSON.stringify(weak.validation).slice(0, 200),
	);
}

section('写入失败回滚');
{
	class FlakyAdapter extends FakeAdapter {
		constructor(match) {
			super();
			this.match = match;
			this.armed = false;
		}
		async write(path, text) {
			if (this.armed && this.match(path)) throw new Error('磁盘写入失败');
			return super.write(path, text);
		}
	}
	const adapter = new FlakyAdapter((path) => /basic-002-/.test(path));
	const api = await setup({ dryRun: false }, adapter);
	const app = api.app;
	await writeNode(app, normalizeNode({ id: 'basic-001', level: 'basic', title: '旧规则', body: '旧正文。' }));
	await writeNode(app, normalizeNode({ id: 'basic-002', level: 'basic', title: '待改规则', body: '待改正文。' }));
	adapter.armed = true;
	const proposal = {
		summary: '批量更新',
		action: 'update_basic',
		nodes: [
			{ id: 'basic-001', level: 'basic', title: '旧规则', body: '新正文一。' },
			{ id: 'basic-002', level: 'basic', title: '待改规则', body: '新正文二。' },
		],
		conflicts: [],
		rationale: 'x',
	};
	const result = await handleTaskEnd(
		api,
		{ taskId: 'task-f1', goal: '批量写入', status: 'failed', magnitude: 'medium', errors: ['步骤遗漏'] },
		{ chatImpl: stubChat({ actor: () => proposal }) },
	);
	check('写入失败返回错误', result.ok === false && /写入失败/.test(result.error ?? ''), JSON.stringify(result).slice(0, 160));
	const graph = await readGraph(app);
	check('已写入节点回到旧正文', graph.find((node) => node.id === 'basic-001')?.body === '旧正文。', graph.find((node) => node.id === 'basic-001')?.body);
	const version = await readVersion(app);
	check('版本未推进', version.version === '1.0.0' && version.latest.basic.length === 0, JSON.stringify({ version: version.version, latest: version.latest }));
	const history = await app.vault.adapter.list('home/system/memory/history');
	check('失败快照已清理', version.snapshots.length === 0 && (history.files ?? []).length === 0);
}

section('跨观察窗口复发与完整回滚');
{
	const api = await setup({ dryRun: false, observationTasks: 1 });
	const app = api.app;
	const proposal = basicProposal('task-w1', '遗漏检查', '对照计划逐项核对。');
	const applied = await handleTaskEnd(
		api,
		{ taskId: 'task-w1', goal: '遗漏', status: 'failed', magnitude: 'medium', errors: ['步骤遗漏'] },
		{ chatImpl: stubChat({ actor: () => proposal }) },
	);
	check('新增规则并升版', applied.ok === true && applied.version === '1.1.0', JSON.stringify(applied).slice(0, 140));
	const version = await readVersion(app);
	check('新节点占用计数器', version.counters.basic === 1 && version.latest.basic.includes('basic-001'), JSON.stringify(version.latest));
	const snapshotDir = version.snapshots[0]?.dir ?? '';
	const manifestText = snapshotDir ? await readFile(app, `${snapshotDir}/manifest.json`) : '';
	let manifest = null;
	try {
		manifest = JSON.parse(manifestText);
	} catch {
		manifest = null;
	}
	check(
		'快照保存演化前状态',
		manifest?.state?.version?.version === '1.0.0' && Boolean(manifest.state?.errorState) && 'anchor' in (manifest.state ?? {}),
		String(manifestText).slice(0, 160),
	);
	await handleTaskEnd(api, { taskId: 'task-w2', goal: '例行', status: 'success', magnitude: 'micro', errors: [] });
	const closed = await readErrorState(app);
	check(
		'观察期已结束',
		closed.observation.sinceVersion === '' && closed.tags['logic.incomplete']?.status === 'fixed',
		JSON.stringify(closed.observation),
	);
	const rolled = await handleTaskEnd(api, { taskId: 'task-w3', goal: '再次遗漏', status: 'failed', magnitude: 'minor', errors: ['步骤遗漏'] });
	check('观察期外复发仍触发回滚', rolled.rolledBack === true && rolled.restoredTo === '1.0.0', JSON.stringify(rolled).slice(0, 160));
	const afterVersion = await readVersion(app);
	check(
		'版本号 / latest / counters 一起回退',
		afterVersion.version === '1.0.0' && afterVersion.latest.basic.length === 0 && afterVersion.counters.basic === 0,
		JSON.stringify({ version: afterVersion.version, latest: afterVersion.latest, counters: afterVersion.counters }),
	);
	check('新增文件被回滚删除', (await readGraph(app)).length === 0);
	const afterState = await readErrorState(app);
	check('复发标签回到 active', afterState.tags['logic.incomplete']?.status === 'active' && afterState.blacklist.length === 1, JSON.stringify(afterState.tags['logic.incomplete']));
}

section('版本迭代后不回滚旧快照');
{
	const api = await setup({ dryRun: false });
	const app = api.app;
	await handleTaskEnd(
		api,
		{ taskId: 'task-x1', goal: '甲', status: 'failed', magnitude: 'medium', errors: ['步骤遗漏'] },
		{ chatImpl: stubChat({ actor: () => basicProposal('task-x1', '规则甲', '甲。') }) },
	);
	await handleTaskEnd(
		api,
		{ taskId: 'task-x2', goal: '乙', status: 'failed', magnitude: 'medium', errors: ['违背基础规则'] },
		{ chatImpl: stubChat({ actor: () => basicProposal('task-x2', '规则乙', '乙。') }) },
	);
	const version = await readVersion(app);
	check('两次演化推进到 1.2.0', version.version === '1.2.0', version.version);
	const recur = await handleTaskEnd(
		api,
		{ taskId: 'task-x3', goal: '再次遗漏', status: 'failed', magnitude: 'minor', errors: ['步骤遗漏'] },
		{
			chatImpl: stubChat({
				actor: () => ({ summary: '无需变更', action: 'add_basic', nodes: [], conflicts: [], rationale: 'x' }),
			}),
		},
	);
	check('版本已迭代时不自动回滚', recur.rolledBack === undefined && recur.skipped === 'no-change', JSON.stringify(recur).slice(0, 160));
	check('空草案不推进版本', (await readVersion(app)).version === '1.2.0');
	const auditText = await readFile(app, auditPath(app));
	check('审计留下回滚候选', auditText.includes('"rollback-candidate"') && auditText.includes('版本已迭代'));
}

section('并发演化串行');
{
	const api = await setup({ dryRun: false });
	const app = api.app;
	const mkActor = (title) => () => basicProposal('parallel', title, `${title}正文。`);
	const record = (id, tag) => ({ taskId: id, goal: id, status: 'failed', magnitude: 'medium', errors: [tag] });
	const [a, b] = await Promise.all([
		handleTaskEnd(api, record('task-p1', '步骤遗漏'), { chatImpl: stubChat({ actor: mkActor('并行甲') }) }),
		handleTaskEnd(api, record('task-p2', '违背基础规则'), { chatImpl: stubChat({ actor: mkActor('并行乙') }) }),
	]);
	const version = await readVersion(app);
	const graph = await readGraph(app);
	check('并发写入不丢版本', [a.version, b.version].sort().join(',') === '1.1.0,1.2.0', `${a.version}|${b.version}`);
	check('两个节点都落盘', graph.length === 2 && version.counters.basic === 2, JSON.stringify(version.counters));
}

section('新节点横向关联');
{
	const api = await setup({ dryRun: false });
	const app = api.app;
	const proposal = {
		summary: '新增两条互相关联的规则',
		action: 'add_basic',
		nodes: [
			{
				id: 'basic-read-first',
				level: 'basic',
				title: '先读后写',
				body: '写入前先读目标文件。',
				related: [{ id: 'basic-verify-after', evidence: 'task-n1' }],
				evidence: [{ task: 'task-n1', note: '同一任务' }],
			},
			{
				id: 'basic-verify-after',
				level: 'basic',
				title: '写完复核',
				body: '写入后复核结果。',
				related: [{ id: 'basic-read-first', evidence: 'task-n1' }],
				evidence: [{ task: 'task-n1', note: '同一任务' }],
			},
		],
		conflicts: [],
		rationale: '测试 id 映射',
	};
	const record = {
		taskId: 'task-n1',
		goal: '写入并复核',
		status: 'success',
		magnitude: 'medium',
		errors: ['步骤遗漏'],
	};
	const applied = await handleTaskEnd(api, record, { chatImpl: stubChat({ actor: () => proposal }) });
	const graph = await readGraph(app);
	const first = graph.find((node) => node.title === '先读后写');
	const second = graph.find((node) => node.title === '写完复核');
	check('新节点按顺序分配短 id', applied.ok === true && first?.id === 'basic-001' && second?.id === 'basic-002', `${first?.id}|${second?.id}`);
	check('related 指向落盘后的真实 id', first?.related[0]?.id === second?.id && second?.related[0]?.id === first?.id, JSON.stringify([first?.related, second?.related]));
	check('不保留草案占位 id', !graph.some((node) => node.related.some((item) => /read-first|verify-after/.test(String(item?.id ?? '')))));
}

section('手动触发');
{
	const api = await setup();
	const chatImpl = stubChat({ actor: () => basicProposal('manual', '手动规则', '手动触发的草案。') });
	const result = await forceEvolution(api, '测试手动演化', { chatImpl });
	check('手动触发走 dry-run', result.ok === true && result.dryRun === true, JSON.stringify(result).slice(0, 160));
	const auditText = await readFile(api.app, auditPath(api.app));
	check('审计留痕为 manual 任务', /"taskId":"manual-/.test(auditText));
}

section('task_end 接口与收尾');
{
	const required = taskEndParameters.required ?? [];
	check('schema 必填 magnitude 与 errors', required.includes('magnitude') && required.includes('errors'), required.join(','));
	check(
		'errors 为 {tag, detail} 对象数组',
		taskEndParameters.properties.errors?.type === 'array' &&
			taskEndParameters.properties.errors.items?.type === 'object' &&
			taskEndParameters.properties.errors.items?.required?.join(',') === 'tag,detail',
		JSON.stringify(taskEndParameters.properties.errors),
	);
	check('magnitude 限定四档', taskEndParameters.properties.magnitude?.enum?.join(',') === 'micro,minor,medium,major');

	const api = await setup();
	const task = {
		taskId: 'task-l1',
		goal: '测试收尾',
		plan: '',
		planItems: [],
		difficulty: '未知',
		environment: { space: '', file: '' },
		snapshots: [],
		started: true,
		ended: false,
	};
	const events = [];
	const lifecycle = createTaskLifecycle(api, task, { emit: (event) => events.push(event) }, {});
	let missingMagnitude = '';
	try {
		await lifecycle.finish({ summary: 'x', reflection: 'y', errors: [], evolution_feedback: [] });
	} catch (err) {
		missingMagnitude = String(err?.message ?? err);
	}
	check('缺少 magnitude 被拒绝', /magnitude/.test(missingMagnitude), missingMagnitude);
	let badErrors = '';
	try {
		await lifecycle.finish({ magnitude: 'micro', summary: 'x', reflection: 'y', errors: '无', evolution_feedback: [] });
	} catch (err) {
		badErrors = String(err?.message ?? err);
	}
	check('errors 不是数组被拒绝', /errors/.test(badErrors), badErrors);
	let stringTag = '';
	try {
		await lifecycle.finish({ magnitude: 'micro', summary: 'x', reflection: 'y', errors: ['tool.timeout'], evolution_feedback: [] });
	} catch (err) {
		stringTag = String(err?.message ?? err);
	}
	check('字符串标签被拒绝', /对象数组/.test(stringTag), stringTag);
	let vagueUnknown = '';
	try {
		await lifecycle.finish({
			magnitude: 'micro',
			summary: 'x',
			reflection: 'y',
			errors: [{ tag: 'unknown', detail: '无' }],
			evolution_feedback: [],
		});
	} catch (err) {
		vagueUnknown = String(err?.message ?? err);
	}
	check('unknown 必须写清具体症状', /unknown/.test(vagueUnknown) && /至少 6/.test(vagueUnknown), vagueUnknown);
	const done = await lifecycle.finish({ magnitude: 'micro', summary: '轻量任务', reflection: '无需改进。', errors: [], evolution_feedback: [] });
	const endEvent = events.find((event) => event.type === 'task-end');
	check('合法收尾写入 micro', done.ok === true && endEvent?.record?.magnitude === 'micro');
	check('记录保留空 errorTags', Array.isArray(endEvent?.record?.errorTags) && endEvent.record.errorTags.length === 0);

	const task2 = {
		taskId: 'task-l2',
		goal: '带错误的收尾',
		plan: '',
		planItems: [],
		difficulty: '未知',
		environment: { space: '', file: '' },
		snapshots: [],
		started: true,
		ended: false,
	};
	const events2 = [];
	const lifecycle2 = createTaskLifecycle(api, task2, { emit: (event) => events2.push(event) }, {});
	const done2 = await lifecycle2.finish({
		magnitude: 'minor',
		summary: '读取超时',
		reflection: '没有拆小输入。',
		errors: [{ tag: 'tool.timeout', detail: '读取 2MB 文件时超时，没有拆分输入' }],
		evolution_feedback: [],
	});
	const end2 = events2.find((event) => event.type === 'task-end')?.record;
	check(
		'错误对象原样写入记录',
		done2.ok === true && end2?.errors?.[0]?.tag === 'tool.timeout' && end2?.errorTags?.[0] === 'tool.timeout',
		JSON.stringify(end2?.errors),
	);
	check('错误展示文本由 tag + detail 生成', /读取 2MB 文件时超时/.test(end2?.errorText ?? ''), end2?.errorText);
}

section('用户画像窗口');
{
	const api = await setup({ dryRun: false, triggerCount: 1, reviewCooldownMinutes: 0, profileMinTasks: 99, profileCooldownDays: 0 });
	const app = api.app;
	await writeNode(app, normalizeNode({ id: 'category-001', level: 'category', title: '规则类', body: '规则。' }));
	const coreProposal = {
		summary: '立画像',
		action: 'add_core',
		nodes: [{ id: 'core-001', level: 'core', title: '用户画像', body: '偏好先看结论。', evidence: [{ task: 'task-prof1', note: '测试' }] }],
		conflicts: [],
		rationale: '画像',
	};
	const rejected = await handleTaskEnd(
		api,
		{ taskId: 'task-prof1', goal: '整理笔记', status: 'success', magnitude: 'medium', errors: ['步骤遗漏'] },
		{ chatImpl: stubChat({ actor: () => coreProposal }) },
	);
	check('窗口未到期拒绝 Core 草案', rejected.ok === false && /画像窗口|互斥/.test(rejected.error), JSON.stringify(rejected).slice(0, 160));
	check('拒绝后图谱与版本不变', (await readGraph(app)).length === 1 && (await readVersion(app)).version === '1.0.0');
	const state = await readErrorState(app);
	check('画像窗口累计任务数', state.profile.tasksSince >= 1, JSON.stringify(state.profile));
}
{
	const api = await setup({ dryRun: false, triggerCount: 1, reviewCooldownMinutes: 0, profileMinTasks: 2, profileCooldownDays: 0 });
	const app = api.app;
	await writeNode(app, normalizeNode({ id: 'category-001', level: 'category', title: '规则类', body: '规则。' }));
	for (const id of ['task-p1', 'task-p2', 'task-p3']) {
		await appendFact(app, 'agent', { type: 'task_end', taskId: id, goal: id, status: 'success' });
	}
	await writeErrorState(app, {
		version: 1,
		tags: {},
		observation: { sinceVersion: '', tasks: 0, errorTags: [] },
		blacklist: [],
		profile: { lastAt: '2026-10-01T00:00:00.000Z', tasksSince: 2 },
	});
	const proposal = {
		summary: '更新画像',
		action: 'add_core',
		nodes: [
			{
				id: 'core-001',
				level: 'core',
				title: '用户画像',
				body: '偏好简短结论，先给判断再给依据。',
				evidence: [
					{ task: 'task-p1', note: '多条指令归纳' },
					{ task: 'task-p2', note: '多条指令归纳' },
					{ task: 'task-p3', note: '多条指令归纳' },
				],
			},
		],
		conflicts: [],
		rationale: '画像窗口已到期',
	};
	const applied = await handleTaskEnd(
		api,
		{ taskId: 'task-prof2', goal: '整理笔记', status: 'success', magnitude: 'medium', errors: ['步骤遗漏'] },
		{ chatImpl: stubChat({ actor: () => proposal }) },
	);
	check('窗口到期允许写 Core', applied.ok === true && applied.version === '2.0.0', JSON.stringify(applied).slice(0, 200));
	const graph = await readGraph(app);
	check('画像节点已落盘', graph.some((node) => node.level === 'core' && node.title === '用户画像'));
	const state = await readErrorState(app);
	check('画像更新后窗口归零', state.profile.tasksSince === 0 && Boolean(state.profile.lastAt), JSON.stringify(state.profile));
}
{
	const api = await setup({ dryRun: false, triggerCount: 1, reviewCooldownMinutes: 0, profileMinTasks: 2, profileCooldownDays: 0 });
	const app = api.app;
	await writeNode(app, normalizeNode({ id: 'category-001', level: 'category', title: '规则类', body: '规则。' }));
	for (const id of ['task-e1', 'task-e2', 'task-e3']) {
		await appendFact(app, 'agent', { type: 'task_end', taskId: id, goal: id, status: 'success' });
	}
	await writeErrorState(app, {
		version: 1,
		tags: {},
		observation: { sinceVersion: '', tasks: 0, errorTags: [] },
		blacklist: [],
		profile: { lastAt: '2026-10-01T00:00:00.000Z', tasksSince: 2 },
	});
	const proposal = {
		summary: '单任务画像',
		action: 'add_core',
		nodes: [{ id: 'core-001', level: 'core', title: '用户画像', body: '偏好简短。', evidence: [{ task: 'task-e1', note: '单次任务' }] }],
		conflicts: [],
		rationale: '画像',
	};
	const rejected = await handleTaskEnd(
		api,
		{ taskId: 'task-e1', goal: '单次任务', status: 'success', magnitude: 'medium', errors: ['步骤遗漏'] },
		{ chatImpl: stubChat({ actor: () => proposal }) },
	);
	check('画像证据不足被拒', rejected.ok === false && /至少 3 个真实任务/.test(rejected.error), JSON.stringify(rejected).slice(0, 200));
}

section('并发锁');
{
	const order = [];
	const first = withLock('smoke', async () => {
		order.push('a-start');
		await new Promise((resolve) => setTimeout(resolve, 30));
		order.push('a-end');
	});
	const second = withLock('smoke', async () => {
		order.push('b');
	});
	await Promise.all([first, second]);
	await drainLocks();
	check('同名锁串行执行', order.join(',') === 'a-start,a-end,b', order.join(','));
}
