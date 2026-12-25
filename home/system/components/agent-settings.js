// Agent 设置页：Vault 内单一 Agent 的工具、技能与运行参数。
// 页面读数来自 lib/agent 的真实配置；参数只读，管理动作跳到 AI / 能力页。
// 详情弹窗（资料 / 工具 / 技能 / 运行）参考 Claudian 的分栏排版，内容按本仓库的 Agent 改写。

import { mcpSummary } from 'lib/agent/mcp.js';
import { listSkills } from 'lib/agent/skills.js';
import { listGeneratedTools } from 'lib/agent/generated-tools.js';
import { listSessions, sessionRoot } from 'lib/agent/sessions.js';
import { buildSystemPrompt } from 'lib/agent/prompt.js';
import { RESIDENT_TOOL_NAMES, TOOL_REGISTRY } from 'lib/agent/tool-registry.js';
import { CRITIC_TOOL_NAMES } from 'lib/agent/role-tools.js';
import { ARCHITECTURE_TRIGGER_DEFAULT } from 'lib/agent/evolve/architecture.js';
import { loadAgentConfig } from 'lib/agent/budget.js';
import { DEFAULT_CONFIG, loadConfig } from 'lib/memory/config.js';

const GLOBAL_TOOLS = TOOL_REGISTRY.filter((tool) => !tool.internal);
const INTERNAL_TOOLS = TOOL_REGISTRY.filter((tool) => tool.internal);
const RESIDENT = new Set(RESIDENT_TOOL_NAMES);

// 与 system/data/agent-config.json 的默认值保持同步；agent-island 只覆盖 maxSteps。
// effectiveBudget = min(200000 × (1 - 0.15), 64000) = 64000。
const RUNTIME = {
	maxSteps: 16,
	tokenBudget: 64000,
	keepRecentTokens: 15000,
	autoCompactRatio: 85,
	autoCompactKeepTokens: 15000,
	maxRetries: 2,
	idleTimeout: 180,
	totalTimeout: 900,
	lightMaxChars: 600,
};

function iconSlot(api, parent, name, cls = 'sr-ag-icon') {
	const slot = parent.createSpan({ cls });
	try {
		api.render?.icon?.(slot, name);
	} catch {
		/* 图标名不可用时留空 */
	}
	return slot;
}

function chip(parent, text, cls = '') {
	return parent.createSpan({ cls: `sr-ag-chip${cls ? ` ${cls}` : ''}`, text });
}

/** 审查冷却文案：0 表示不冷却；分钟换算成小时，保留一位小数。 */
function cooldownPhrase(minutes) {
	const value = Math.max(0, Number(minutes) || 0);
	if (!value) return '不设冷却，满足条件即重新审查';
	return `冷却 ${Math.round((value / 60) * 10) / 10} 小时内不重复`;
}

function block(parent, title, desc) {
	const box = parent.createDiv({ cls: 'sr-ag-block' });
	const head = box.createDiv({ cls: 'sr-ag-block-head' });
	const text = head.createDiv({ cls: 'sr-ag-block-text' });
	text.createDiv({ cls: 'sr-ag-block-title', text: title });
	if (desc) text.createDiv({ cls: 'sr-ag-block-desc', text: desc });
	return { box, head };
}

function actionButton(parent, label, onClick, primary = false) {
	const button = parent.createEl('button', {
		cls: `sr-btn sr-ag-action${primary ? ' is-primary' : ''}`,
		text: label,
		attr: { type: 'button' },
	});
	if (typeof onClick === 'function') {
		button.addEventListener('click', onClick);
	} else {
		button.title = '暂未接入';
	}
	return button;
}

function switchRow(parent, label, desc, checked) {
	const row = parent.createDiv({ cls: 'sr-ag-row' });
	const text = row.createDiv({ cls: 'sr-ag-row-text' });
	text.createDiv({ cls: 'sr-ag-row-name', text: label });
	if (desc) text.createDiv({ cls: 'sr-ag-row-desc', text: desc });
	const control = row.createDiv({ cls: 'sr-ag-row-control' });
	const wrapper = control.createEl('label', { cls: `sr-ag-switch is-readonly${checked ? ' is-on' : ''}` });
	const input = wrapper.createEl('input');
	input.type = 'checkbox';
	input.checked = Boolean(checked);
	input.disabled = true;
	wrapper.createSpan({ cls: 'sr-ag-switch-track' });
	wrapper.title = '只读：来自当前运行配置';
	return row;
}

function numberRow(parent, label, desc, value, min, max) {
	const row = parent.createDiv({ cls: 'sr-ag-row' });
	const text = row.createDiv({ cls: 'sr-ag-row-text' });
	text.createDiv({ cls: 'sr-ag-row-name', text: label });
	if (desc) text.createDiv({ cls: 'sr-ag-row-desc', text: desc });
	const control = row.createDiv({ cls: 'sr-ag-row-control' });
	const input = control.createEl('input', { cls: 'sr-input sr-ag-number' });
	input.type = 'number';
	input.min = String(min);
	input.max = String(max);
	input.value = String(value);
	input.disabled = true;
	input.title = '只读：来自当前运行配置';
	return row;
}

function fieldRow(parent, label, value, desc, addAction) {
	const row = parent.createDiv({ cls: 'sr-ag-field' });
	const main = row.createDiv({ cls: 'sr-ag-field-main' });
	main.createDiv({ cls: 'sr-ag-field-label', text: label });
	const valueEl = main.createDiv({ cls: 'sr-ag-field-value', text: value });
	if (desc) main.createDiv({ cls: 'sr-ag-field-desc', text: desc });
	const side = row.createDiv({ cls: 'sr-ag-field-side' });
	if (typeof addAction === 'function') addAction(side);
	return { row, valueEl };
}

function listRow(parent, { title, code, desc, tag, tagCls }) {
	const row = parent.createDiv({ cls: 'sr-ag-list-row' });
	const main = row.createDiv({ cls: 'sr-ag-list-main' });
	const line = main.createDiv({ cls: 'sr-ag-list-head' });
	line.createSpan({ cls: 'sr-ag-list-title', text: title });
	if (code) line.createSpan({ cls: 'sr-ag-list-code', text: code });
	if (desc) main.createDiv({ cls: 'sr-ag-list-desc', text: desc });
	if (tag) row.createSpan({ cls: `sr-ag-tag${tagCls ? ` ${tagCls}` : ''}`, text: tag });
	return row;
}

/** 协作角色卡：只读；模型 / 触发 / 产出 / 是否进主提示，工具用徽标与名称直接标出。 */
function roleCard(parent, { name, code, badges = [], fields = [], tools = [] }) {
	const card = parent.createDiv({ cls: 'sr-ag-role' });
	const head = card.createDiv({ cls: 'sr-ag-role-head' });
	head.createSpan({ cls: 'sr-ag-role-name', text: name });
	if (code) head.createSpan({ cls: 'sr-ag-role-code', text: code });
	const badgeWrap = head.createDiv({ cls: 'sr-ag-role-badges' });
	for (const badge of badges) {
		const tag = badgeWrap.createSpan({ cls: `sr-ag-tag${badge.cls ? ` ${badge.cls}` : ''}`, text: badge.text });
		if (badge.title) tag.title = badge.title;
	}
	const meta = card.createDiv({ cls: 'sr-ag-role-meta' });
	const values = {};
	for (const [key, label, text] of fields) {
		const row = meta.createDiv({ cls: 'sr-ag-role-field' });
		row.createSpan({ cls: 'sr-ag-role-label', text: label });
		values[key] = row.createSpan({ cls: 'sr-ag-role-value', text: text ?? '—' });
	}
	if (tools.length) {
		const chips = card.createDiv({ cls: 'sr-ag-role-tools' });
		for (const tool of tools) chips.createSpan({ cls: 'sr-ag-role-tool', text: tool });
	}
	return values;
}

/* ---------------- 详情弹窗 ---------------- */

export function openAgentDetail(api, initialTab = 'profile') {
	const current = api.system.settings.get();
	const modelName = String(current.agentModel || '').trim() || '未配置';
	const baseUrl = String(current.agentBaseUrl || '').trim() || '未配置';

	api.system.showModal({
		title: 'Agent',
		width: 880,
		height: 720,
		render(el, modalApi) {
			let active = initialTab;
			let closed = false;
			if (typeof modalApi.effect === 'function') {
				modalApi.effect(() => {
					closed = true;
				});
			}

			const root = el.createDiv({ cls: 'sr-ag-detail' });
			const head = root.createDiv({ cls: 'sr-ag-detail-head' });
			iconSlot(api, head, 'bot', 'sr-ag-agent-icon sr-ag-detail-avatar');
			const headText = head.createDiv({ cls: 'sr-ag-detail-text' });
			headText.createDiv({ cls: 'sr-ag-detail-name', text: 'Vault Agent' });
			headText.createDiv({
				cls: 'sr-ag-detail-desc',
				text: '托管在灵动岛的单 Agent：登记任务、读写 Vault、按需载入工具，结束时收尾反思。',
			});
			head.createSpan({ cls: 'sr-ag-badge', text: '内置' });

			const TABS = [
				['profile', '资料'],
				['tools', '工具'],
				['skills', '技能'],
				['runtime', '运行'],
			];
			const nav = root.createDiv({ cls: 'sr-ag-tabs' });
			const body = root.createDiv({ cls: 'sr-ag-detail-body' });
			const foot = root.createDiv({ cls: 'sr-ag-detail-foot' });
			foot.createDiv({ cls: 'sr-ag-detail-hint', text: '只读预览：参数来自当前运行配置。' });
			const footActions = foot.createDiv({ cls: 'sr-ag-detail-actions' });
			actionButton(footActions, 'AI 设置', () => {
				modalApi.close();
				void api.system.openPanel('ai-settings');
			});
			actionButton(footActions, '能力设置', () => {
				modalApi.close();
				void api.system.openPanel('capabilities');
			});
			actionButton(footActions, '关闭', () => modalApi.close(), true);

			const buttons = new Map();
			const show = (id) => {
				active = id;
				body.empty();
				for (const [key, button] of buttons) button.toggleClass('is-active', key === id);
				void paint(id);
			};
			for (const [id, label] of TABS) {
				const button = nav.createEl('button', {
					cls: 'sr-ag-tab',
					text: label,
					attr: { type: 'button' },
				});
				button.addEventListener('click', () => show(id));
				buttons.set(id, button);
			}

			const paint = async (id) => {
				try {
					if (id === 'profile') await paintProfile();
					else if (id === 'tools') await paintTools();
					else if (id === 'skills') await paintSkills();
					else await paintRuntime();
				} catch (err) {
					if (!closed && active === id) {
						body.createDiv({ cls: 'sr-ag-empty', text: `读取失败：${err?.message ?? err}` });
					}
				}
			};

			const paintProfile = async () => {
				const fields = body.createDiv({ cls: 'sr-ag-fields' });
				fieldRow(fields, '名称', 'Vault Agent', '内置 Agent，名称固定。');
				fieldRow(fields, '模型', modelName, '由「AI」页设置；未配置时无法执行任务。', (side) => {
					actionButton(side, '更换', () => {
						modalApi.close();
						void api.system.openPanel('ai-settings');
					});
				});
				fieldRow(fields, '接口', baseUrl, 'OpenAI 兼容接口；密钥在插件设置里。');
				fieldRow(fields, '工作区', '整个 Vault（相对路径）', '所有工具都只接受 Vault 相对路径。');
				const session = fieldRow(
					fields,
					'会话存档',
					sessionRoot(api.app),
					'一行一个事件的 JSONL；压缩不会删除旧记录，可随时回查。',
				);
				void listSessions(api.app)
					.then((rows) => {
						if (!closed && active === 'profile') {
							session.valueEl.setText(`${sessionRoot(api.app)} · ${rows.length} 个会话`);
						}
					})
					.catch(() => undefined);

				const prompt = body.createDiv({ cls: 'sr-ag-prompt-box' });
				const promptHead = prompt.createDiv({ cls: 'sr-ag-prompt-head' });
				const promptText = promptHead.createDiv({ cls: 'sr-ag-prompt-text' });
				promptText.createDiv({ cls: 'sr-ag-field-label', text: '系统提示词' });
				promptText.createDiv({
					cls: 'sr-ag-field-desc',
					text: '角色、常驻工具、规则、项目上下文、认知锚点、技能与环境，由 prompt.js 组装。',
				});
				const preview = prompt.createEl('pre', { cls: 'sr-ag-prompt is-hidden' });
				let shown = false;
				actionButton(promptHead, '生成预览', async (event) => {
					const button = event.currentTarget;
					if (shown) {
						shown = false;
						preview.addClass('is-hidden');
						button.setText('生成预览');
						return;
					}
					button.disabled = true;
					button.setText('生成中…');
					try {
						const file = api.app.workspace?.getActiveFile?.();
						const path = file && typeof file.path === 'string' ? file.path : '';
						const cwd = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
						const text = await buildSystemPrompt({
							app: api.app,
							toolNames: RESIDENT_TOOL_NAMES,
							cwd,
						});
						if (closed || active !== 'profile') return;
						preview.setText(text);
						preview.removeClass('is-hidden');
						shown = true;
						button.setText('收起');
					} catch (err) {
						if (!closed && active === 'profile') {
							preview.setText(`生成失败：${err?.message ?? err}`);
							preview.removeClass('is-hidden');
							shown = true;
							button.setText('收起');
						}
					} finally {
						button.disabled = false;
					}
				});
			};

			const paintTools = async () => {
				body.createDiv({
					cls: 'sr-ag-detail-note',
					text: `${GLOBAL_TOOLS.length} 个可调用工具；首轮挂载 ${RESIDENT_TOOL_NAMES.length} 个常驻工具，其余经 load_tools 按需载入，首轮不占上下文。`,
				});
				const list = body.createDiv({ cls: 'sr-ag-list' });
				for (const tool of GLOBAL_TOOLS) {
					const resident = RESIDENT.has(tool.name);
					listRow(list, {
						title: tool.label,
						code: tool.name,
						desc: tool.hint,
						tag: resident ? '常驻' : '按需',
						tagCls: resident ? 'is-strong' : '',
					});
				}

				const internalHead = body.createDiv({ cls: 'sr-ag-subhead' });
				internalHead.createDiv({ cls: 'sr-ag-subhead-title', text: '内部工具' });
				internalHead.createDiv({
					cls: 'sr-ag-detail-note',
					text: '不直接出现在工具清单里，但每轮都挂载；用于登记任务、收尾与按需载入。',
				});
				const internalList = body.createDiv({ cls: 'sr-ag-list' });
				for (const tool of INTERNAL_TOOLS) {
					listRow(internalList, {
						title: tool.label,
						code: tool.name,
						desc: tool.hint,
						tag: '常驻',
						tagCls: 'is-strong',
					});
				}

				const subhead = body.createDiv({ cls: 'sr-ag-subhead' });
				subhead.createDiv({ cls: 'sr-ag-subhead-title', text: '自建工具' });
				const note = subhead.createDiv({
					cls: 'sr-ag-detail-note',
					text: '读取工具注册表…',
				});
				const generated = body.createDiv({ cls: 'sr-ag-list' });
				let rows = [];
				try {
					rows = await listGeneratedTools(api.app);
				} catch {
					rows = [];
				}
				if (closed || active !== 'tools') return;
				note.setText(
					rows.length === 0
						? '还没有自建工具。Agent 可通过 create_agent_tool 生成；连续 3 次失败会自动回滚。'
						: `${rows.length} 个自建工具；连续 3 次失败会自动回滚并恢复备份。`,
				);
				for (const row of rows) {
					listRow(generated, {
						title: row.name,
						code: row.file ? row.file.split('/').pop() : '',
						desc: row.lastError || `状态：${row.status || 'unknown'}`,
						tag: row.status === 'active' ? '可用' : '已回滚',
						tagCls: row.status === 'active' ? 'is-strong' : 'is-off',
					});
				}
			};

			const paintSkills = async () => {
				const note = body.createDiv({ cls: 'sr-ag-detail-note', text: '正在读取技能…' });
				const list = body.createDiv({ cls: 'sr-ag-list' });
				const rows = await listSkills(api.app, { includeDisabled: true });
				if (closed || active !== 'skills') return;
				const enabled = rows.filter((skill) => skill.enabled).length;
				note.setText(
					rows.length === 0
						? '还没有技能。在 .claude/skills 下新增 SKILL.md 即可。'
						: `${rows.length} 个技能，${enabled} 个启用；停用与启用可在「能力」页调整。`,
				);
				for (const skill of rows) {
					listRow(list, {
						title: skill.name,
						code: skill.path,
						desc: skill.description,
						tag: skill.enabled ? '' : '已停用',
						tagCls: 'is-off',
					});
				}
			};

			const paintRuntime = async () => {
				const config = await loadAgentConfig(api.app).catch(() => null);
				if (closed || active !== 'runtime') return;
				const budget = config?.budget;
				const tok = (value) => Math.max(0, Math.round(Number(value) || 0)).toLocaleString('en-US');
				body.createDiv({
					cls: 'sr-ag-detail-note',
					text: budget
						? `预算读自 ${config.path}${config.source === 'default' ? '（文件缺失，使用默认值）' : ''}；agent-island 只覆盖最大步数。`
						: '与 createVaultAgent 的当前配置一致；agent-island 只覆盖最大步数。',
				});
				if (config?.error) {
					body.createDiv({ cls: 'sr-ag-detail-note', text: config.error });
				}
				const grid = body.createDiv({ cls: 'sr-ag-kv' });
				const items = budget
					? [
							['最大步数 / 轮', String(RUNTIME.maxSteps)],
							['上下文窗口', `${tok(budget.contextWindowTokens)} tokens`],
							[
								'有效工作集',
								`${tok(budget.effectiveBudget)} tokens（min(窗口 × ${Math.round((1 - budget.bufferRatio) * 100)}%, ${tok(budget.maxWorkingTokens)})）`,
							],
							['预留缓冲', `${Math.round(budget.bufferRatio * 100)}%`],
							[
								'自动压缩触发',
								`${Math.round(budget.backgroundTrigger * 100)}% · 约 ${tok(budget.effectiveBudget * budget.backgroundTrigger)} tokens 起后台摘要`,
							],
							['强制压缩', `100% · ${tok(budget.effectiveBudget)} tokens；摘要未就绪时同步回退`],
							['手动压缩保留', `${tok(budget.keepRecentTokens)} tokens`],
							[
								'保留量上限',
								`${tok(budget.keepLimit)} tokens（有效工作集的 ${Math.round((budget.keepLimit / budget.effectiveBudget) * 100)}%）`,
							],
							['自动压缩保留', `${tok(Math.min(RUNTIME.autoCompactKeepTokens, budget.keepLimit))} tokens`],
							['重试', `${RUNTIME.maxRetries} 次 · 1.2s / 3s / 6s`],
							['空闲超时', `${RUNTIME.idleTimeout} 秒`],
							['总超时', `${Math.round(RUNTIME.totalTimeout / 60)} 分钟`],
							['轻问答跳过反思', `≤ ${RUNTIME.lightMaxChars} 字且无实质工具`],
							['断点保留', '7 天 · 最近 12 条消息'],
							['环境快照', '最近 3 条'],
							['会话续接', '启动时恢复上次会话'],
						]
					: [
							['最大步数 / 轮', String(RUNTIME.maxSteps)],
							['Token 预算 / 轮', RUNTIME.tokenBudget.toLocaleString('en-US')],
							['自动压缩阈值', `${RUNTIME.autoCompactRatio}% of Token 预算`],
							['手动压缩保留', `${RUNTIME.keepRecentTokens.toLocaleString('en-US')} tokens`],
							['自动压缩保留', `${RUNTIME.autoCompactKeepTokens.toLocaleString('en-US')} tokens`],
							['重试', `${RUNTIME.maxRetries} 次 · 1.2s / 3s / 6s`],
							['空闲超时', `${RUNTIME.idleTimeout} 秒`],
							['总超时', `${Math.round(RUNTIME.totalTimeout / 60)} 分钟`],
							['轻问答跳过反思', `≤ ${RUNTIME.lightMaxChars} 字且无实质工具`],
							['断点保留', '7 天 · 最近 12 条消息'],
							['环境快照', '最近 3 条'],
							['会话续接', '启动时恢复上次会话'],
						];
				for (const [label, value] of items) {
					const item = grid.createDiv({ cls: 'sr-ag-kv-item' });
					item.createDiv({ cls: 'sr-ag-kv-label', text: label });
					item.createDiv({ cls: 'sr-ag-kv-value', text: value });
				}
			};

			show(initialTab);
		},
	});
}

/* ---------------- 设置页 ---------------- */

export function renderAgentSettings(container, api) {
	const root = container.createDiv({ cls: 'sr-ag-panel' });
	let disposed = false;
	if (typeof api.effect === 'function') {
		api.effect(() => {
			disposed = true;
		});
	}

	const current = api.system.settings.get();
	const modelName = String(current.agentModel || '').trim() || '未配置模型';

	const head = root.createDiv({ cls: 'sr-ag-head' });
	head.createDiv({ cls: 'sr-ag-title', text: 'Agent' });
	head.createDiv({
		cls: 'sr-ag-subtitle',
		text: 'Vault 内只有一个 Agent，由灵动岛托管。下面的工具、技能与运行参数都取自它的实际配置；管理动作会跳到对应设置页。',
	});

	/* ---------------- 全局能力 ---------------- */
	const globals = block(root, '全局能力', 'Agent 能调用的工具与说明。');
	const mcpLine = globals.box.createDiv({ cls: 'sr-ag-mcp' });
	const mcpText = mcpLine.createSpan({ cls: 'sr-ag-mcp-text', text: '正在读取 MCP 服务器…' });
	const mcpAction = mcpLine.createEl('button', { cls: 'sr-ag-link', text: '管理 MCP' });
	mcpAction.type = 'button';
	mcpAction.addEventListener('click', () => void api.system.openPanel('capabilities'));

	const grid = globals.box.createDiv({ cls: 'sr-ag-globals' });

	const toolCard = grid.createDiv({ cls: 'sr-ag-card' });
	const toolHead = toolCard.createDiv({ cls: 'sr-ag-card-head' });
	iconSlot(api, toolHead, 'wrench');
	toolHead.createDiv({ cls: 'sr-ag-card-title', text: '工具' });
	actionButton(toolHead, '查看工具', () => openAgentDetail(api, 'tools'));
	toolCard.createDiv({
		cls: 'sr-ag-metric',
		text: `${GLOBAL_TOOLS.length} 个可调用工具 · 首轮挂载 ${RESIDENT_TOOL_NAMES.length} 个常驻`,
	});
	const toolChips = toolCard.createDiv({ cls: 'sr-ag-chips' });
	for (const tool of GLOBAL_TOOLS) chip(toolChips, tool.label);

	const skillCard = grid.createDiv({ cls: 'sr-ag-card' });
	const skillHead = skillCard.createDiv({ cls: 'sr-ag-card-head' });
	iconSlot(api, skillHead, 'book-open');
	skillHead.createDiv({ cls: 'sr-ag-card-title', text: '技能' });
	actionButton(skillHead, '管理技能', () => void api.system.openPanel('capabilities'));
	const skillMetric = skillCard.createDiv({ cls: 'sr-ag-metric', text: '正在读取技能…' });
	const skillChips = skillCard.createDiv({ cls: 'sr-ag-chips' });

	const genCard = grid.createDiv({ cls: 'sr-ag-card' });
	const genHead = genCard.createDiv({ cls: 'sr-ag-card-head' });
	iconSlot(api, genHead, 'hammer');
	genHead.createDiv({ cls: 'sr-ag-card-title', text: '自建工具' });
	actionButton(genHead, '查看工具', () => openAgentDetail(api, 'tools'));
	const genMetric = genCard.createDiv({ cls: 'sr-ag-metric', text: '正在读取工具注册表…' });
	const genChips = genCard.createDiv({ cls: 'sr-ag-chips' });

	/* ---------------- Agent ---------------- */
	const agents = block(root, 'Agent', '点击卡片查看资料、工具、技能与运行参数。');
	const agentsGrid = agents.box.createDiv({ cls: 'sr-ag-agents' });

	const agentCard = agentsGrid.createEl('button', {
		cls: 'sr-ag-agent-card',
		attr: { type: 'button' },
	});
	agentCard.title = '查看 Agent 详情';
	agentCard.addEventListener('click', () => openAgentDetail(api, 'profile'));
	const agentHead = agentCard.createDiv({ cls: 'sr-ag-agent-head' });
	iconSlot(api, agentHead, 'bot', 'sr-ag-agent-icon');
	const agentText = agentHead.createDiv({ cls: 'sr-ag-agent-text' });
	agentText.createDiv({ cls: 'sr-ag-agent-name', text: 'Vault Agent' });
	agentText.createDiv({
		cls: 'sr-ag-agent-desc',
		text: '登记任务、读写 Vault、按需载入工具，结束时收尾反思。',
	});
	const foot = agentCard.createDiv({ cls: 'sr-ag-agent-foot' });
	foot.createSpan({ text: modelName });
	foot.createSpan({ cls: 'sr-ag-dot', text: '·' });
	foot.createSpan({ text: `${RESIDENT_TOOL_NAMES.length} 常驻工具` });
	foot.createSpan({ cls: 'sr-ag-dot', text: '·' });
	const footSkills = foot.createSpan({ text: '… 技能' });

	/* ---------------- 协作角色 ---------------- */
	const roles = block(
		root,
		'协作角色',
		'认知审查与架构演化的副角色：各有独立系统提示词与运行方式，提示词都不注入主 Agent；管理者采纳的规则与架构修复待办会以结构化块进入。',
	);
	const roleGrid = roles.box.createDiv({ cls: 'sr-ag-roles' });

	const actor = roleCard(roleGrid, {
		name: '管理者',
		code: 'runActor',
		badges: [
			{ text: '单次推理', cls: 'is-off' },
			{ text: '无工具', cls: 'is-off' },
		],
		fields: [
			['model', '模型', DEFAULT_CONFIG.cognition.model],
			[
				'trigger',
				'触发',
				`任务收尾：medium / major、同一认知标签累计 ${DEFAULT_CONFIG.cognition.triggerCount} 次，或已修复错误回归；micro 不触发。`,
			],
			['output', '产出', '认知变更草案 JSON（summary / action / nodes）；dry-run 时只写审计。'],
			['prompt', '主提示', '否；采纳的规则经图谱整理后以 cognition_slice 注入。'],
		],
	});

	const critic = roleCard(roleGrid, {
		name: '审查者',
		code: 'runCritic',
		badges: [
			{ text: '只读子 Agent', cls: 'is-strong' },
			{
				text: `只读工具 ×${CRITIC_TOOL_NAMES.length}`,
				cls: 'is-strong',
				title: `可用工具：${CRITIC_TOOL_NAMES.join('、')}`,
			},
		],
		fields: [
			['model', '模型', `${modelName} · 子 Agent`],
			[
				'trigger',
				'触发',
				`每轮管理者草案之后，最多 ${DEFAULT_CONFIG.cognition.maxReviewRounds} 轮；同一标签${cooldownPhrase(
					DEFAULT_CONFIG.cognition.reviewCooldownMinutes,
				)}。`,
			],
			['output', '产出', '审查结论 JSON（pass / issues / suggestions / classify），同时写审计。'],
			['prompt', '主提示', '否；意见只回给管理者，不放行就不落地。'],
		],
		tools: CRITIC_TOOL_NAMES,
	});

	roleCard(roleGrid, {
		name: '架构演化',
		code: 'observeArchitecture',
		badges: [
			{ text: '确定性计数', cls: 'is-off' },
			{ text: '无工具', cls: 'is-off' },
		],
		fields: [
			['model', '模型', '不调用模型'],
			['trigger', '触发', `同一「分类｜目标」连续 ${ARCHITECTURE_TRIGGER_DEFAULT} 次；认知关闭时照常累计。`],
			['output', '产出', '修复待办 + repair_id，由主 Agent 用 create_agent_tool 处理。'],
			['prompt', '主提示', '否；待办以 architecture_repairs 注入主 Agent 运行开始。'],
		],
	});

	/* ---------------- 运行策略 ---------------- */
	const ability = block(root, '运行策略', '由当前运行时固定启用；本页只读。');
	switchRow(
		ability.box,
		'任务生命周期',
		'执行任务前必须 task_start 登记目标与计划；结束前拦截并要求 task_end 收尾。',
		true,
	);
	switchRow(
		ability.box,
		'收尾反思',
		'主循环结束后再跑一轮，只允许 task_end，记录摘要、报错与反思。',
		true,
	);
	switchRow(ability.box, '断点续传', '崩溃或热重载后保留断点，启动时提示恢复；存档保留 7 天。', true);
	switchRow(
		ability.box,
		'渐进式工具加载',
		`首轮只挂 ${RESIDENT_TOOL_NAMES.length} 个常驻工具，其余经 load_tools 注入，保护前缀缓存。`,
		true,
	);
	switchRow(
		ability.box,
		'自建工具',
		'create_agent_tool 把纯 JS 注册为新工具；连续 3 次失败自动回滚并恢复备份。',
		true,
	);
	switchRow(ability.box, '环境快照', '任务开始时记录空间、文件与光标，供执行卷宗使用。', true);

	/* ---------------- 上下文与运行 ---------------- */
	const compaction = block(root, '上下文与运行', '参数来自 createVaultAgent 的当前配置；修改暂不保存。');
	switchRow(
		compaction.box,
		'自动压缩',
		'达到 85% 时后台生成摘要，100% 时应用；摘要未就绪或前缀已变则同步回退，绝不卡住请求。',
		true,
	);
	numberRow(
		compaction.box,
		'自动压缩阈值 (% of 预算)',
		`按对话消息预算计算（有效工作集 ${RUNTIME.tokenBudget.toLocaleString('en-US')} × ${RUNTIME.autoCompactRatio}%）。`,
		RUNTIME.autoCompactRatio,
		1,
		99,
	);
	numberRow(
		compaction.box,
		'手动压缩保留 (tokens)',
		'调用压缩工具时保留的最近上下文；不得超过有效工作集的 40%。',
		RUNTIME.keepRecentTokens,
		1000,
		25600,
	);
	numberRow(compaction.box, '最大步数 / 轮', '单轮模型循环的上限。', RUNTIME.maxSteps, 1, 32);
	numberRow(compaction.box, '重试次数', '仅在尚未执行实质工具时重试。', RUNTIME.maxRetries, 0, 3);
	numberRow(
		compaction.box,
		'空闲超时 (秒)',
		'模型长时间无输出时中止本轮。',
		RUNTIME.idleTimeout,
		30,
		600,
	);
	numberRow(compaction.box, '总超时 (秒)', '单轮执行的总时长上限。', RUNTIME.totalTimeout, 60, 3600);

	root.createDiv({
		cls: 'sr-ag-preview',
		text: '只读预览：参数与接入状态取自当前运行配置；模型在「AI」页更换，MCP 与技能在「能力」页管理。',
	});

	void (async () => {
		try {
			const summary = await mcpSummary(api.app);
			if (disposed) return;
			const transports = [summary.stdio ? `stdio ${summary.stdio}` : '', summary.http ? `HTTP ${summary.http}` : '']
				.filter(Boolean)
				.join(' · ');
			mcpText.setText(
				`MCP ${summary.total} 个服务器（启用 ${summary.enabled} 个）${transports ? ` · ${transports}` : ''}`,
			);
		} catch {
			if (!disposed) mcpText.setText('MCP 服务器读取失败');
		}
	})();

	void (async () => {
		try {
			const rows = await listSkills(api.app, { includeDisabled: true });
			if (disposed) return;
			const enabled = rows.filter((skill) => skill.enabled).length;
			skillMetric.setText(`${rows.length} 个技能（已启用 ${enabled} 个）`);
			skillChips.empty();
			if (rows.length === 0) {
				skillChips.createSpan({ cls: 'sr-ag-empty', text: '还没有技能。' });
			} else {
				for (const skill of rows) chip(skillChips, skill.name);
			}
			footSkills.setText(`${enabled} 技能`);
		} catch {
			if (!disposed) skillMetric.setText('读取技能失败');
		}
	})();

	void (async () => {
		try {
			const rows = await listGeneratedTools(api.app);
			if (disposed) return;
			genMetric.setText(
				rows.length === 0 ? '还没有自建工具' : `${rows.length} 个自建工具（可用 ${rows.filter((row) => row.status === 'active').length} 个）`,
			);
			genChips.empty();
			if (rows.length === 0) {
				genChips.createSpan({
					cls: 'sr-ag-empty',
					text: 'Agent 可通过 create_agent_tool 生成；连续 3 次失败自动回滚。',
				});
			} else {
				for (const row of rows) chip(genChips, row.name);
			}
		} catch {
			if (!disposed) genMetric.setText('读取工具注册表失败');
		}
	})();

	void (async () => {
		try {
			const config = await loadConfig(api.app);
			if (disposed) return;
			const cognition = config.cognition ?? DEFAULT_CONFIG.cognition;
			const cognitionModel = String(cognition.model || '').trim() || '未配置（缺省 72B）';
			actor.model.setText(cognitionModel);
			actor.trigger.setText(
				`任务收尾：medium / major、同一认知标签累计 ${cognition.triggerCount} 次，或已修复错误回归；micro 不触发。`,
			);
			const separate = Boolean(String(cognition.baseUrl || '').trim() && String(cognition.apiKey || '').trim());
			critic.model.setText(
				separate
					? `${modelName} · 配置独立认知端点，改为 ${cognitionModel} 单次推理`
					: `${modelName} · 子 Agent`,
			);
			critic.trigger.setText(
				`每轮管理者草案之后，最多 ${cognition.maxReviewRounds} 轮；同一标签${cooldownPhrase(
					cognition.reviewCooldownMinutes,
				)}。`,
			);
		} catch {
			/* 读取失败时保留缺省值 */
		}
	})();
}
