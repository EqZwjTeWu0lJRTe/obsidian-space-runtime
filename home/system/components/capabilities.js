// 能力设置：MCP 服务器与技能。
// MCP 服务器来自 .mcp.json（只读）与 home/system/data/agent-mcp.json（本页写入）；
// 技能来自 .claude/skills，启停状态写入 home/system/data/agent-skills.json。

import {
	deleteMcpServer,
	disconnectMcp,
	listMcpServers,
	setMcpEnabled,
	setMcpToolPolicy,
	upsertMcpServer,
} from 'lib/agent/mcp.js';
import { listSkills, setSkillEnabled } from 'lib/agent/skills.js';

const STATUS_LABEL = {
	ready: '已连接',
	error: '连接失败',
	disabled: '已停用',
	idle: '未检测',
};

function badge(parent, text, cls = '') {
	const el = parent.createSpan({ cls: `sr-cap-badge${cls ? ` ${cls}` : ''}`, text });
	return el;
}

function statusBadge(parent, status) {
	const cls = status === 'ready' ? ' is-ready' : status === 'error' ? ' is-error' : '';
	return badge(parent, STATUS_LABEL[status] ?? status, cls);
}

function sourceLabel(source) {
	return source === 'builtin' ? '.mcp.json' : '本地配置';
}

function transportLabel(transport) {
	if (transport === 'stdio') return 'stdio · 桌面端';
	if (transport === 'http') return 'HTTP';
	return '未配置';
}

function commandLine(server) {
	if (server.transport === 'http') return server.url || '缺少 URL';
	const args = Array.isArray(server.args) && server.args.length ? ` ${server.args.join(' ')}` : '';
	return `${server.command || '缺少 command'}${args}`;
}

function chip(parent, text, cls = '') {
	return parent.createSpan({ cls: `sr-cap-chip${cls ? ` ${cls}` : ''}`, text });
}

export function renderCapabilities(container, api) {
	const root = container.createDiv({ cls: 'sr-cap-panel' });
	let disposed = false;
	let autoTried = false;
	let rows = [];
	let skills = [];

	if (typeof api.effect === 'function') {
		api.effect(() => {
			disposed = true;
		});
	}

	const head = root.createDiv({ cls: 'sr-cap-head' });
	const headText = head.createDiv({ cls: 'sr-cap-head-text' });
	headText.createDiv({ cls: 'sr-sys-section-title', text: '能力' });
	headText.createDiv({
		cls: 'sr-sys-section-desc',
		text: 'MCP 服务器把外部工具接进 Agent；技能提供可复用的任务说明。',
	});
	const refreshBtn = head.createEl('button', { cls: 'sr-btn is-ghost', text: '重新检测' });
	refreshBtn.addEventListener('click', () => void load(true));

	const summaryEl = root.createDiv({ cls: 'sr-cap-summary' });

	/* ---------------- MCP ---------------- */
	const mcpSection = root.createDiv({ cls: 'sr-sys-section' });
	mcpSection.createDiv({ cls: 'sr-sys-section-title', text: 'MCP 服务器' });
	mcpSection.createDiv({
		cls: 'sr-sys-section-desc',
		text: 'Vault 根 .mcp.json 会直接读取；本页新增或修改的服务器写入 home/system/data/agent-mcp.json。工具按需载入，不占首轮上下文；可按服务器限制允许或禁用的工具。',
	});
	const mcpList = mcpSection.createDiv({ cls: 'sr-sys-list' });
	const mcpHint = mcpSection.createDiv({ cls: 'sr-sys-hint', text: '' });

	const addBox = mcpSection.createEl('details', { cls: 'sr-cap-add' });
	addBox.createEl('summary', { text: '添加 MCP 服务器' });
	const form = addBox.createDiv({ cls: 'sr-cap-form' });
	const fieldIn = (formEl, label, el) => {
		const line = formEl.createDiv({ cls: 'sr-cap-field' });
		line.createDiv({ cls: 'sr-cap-field-label', text: label });
		line.append(el);
		return el;
	};
	const field = (label, el) => fieldIn(form, label, el);
	const nameInput = field('名称', form.createEl('input', { cls: 'sr-input', attr: { placeholder: '例如 state-workshop' } }));
	const transportSelect = field('传输', form.createEl('select', { cls: 'sr-input' }));
	for (const [value, label] of [['http', 'HTTP / SSE'], ['stdio', 'stdio（桌面端）']]) {
		const option = transportSelect.createEl('option', { text: label });
		option.value = value;
	}
	transportSelect.value = 'http';
	const urlInput = field('URL', form.createEl('input', { cls: 'sr-input', attr: { placeholder: 'https://…/mcp' } }));
	const commandInput = field('命令', form.createEl('input', { cls: 'sr-input', attr: { placeholder: 'python3' } }));
	const argsInput = field('参数', form.createEl('input', { cls: 'sr-input', attr: { placeholder: '用空格分隔，可加引号' } }));
	const descInput = field('说明', form.createEl('input', { cls: 'sr-input', attr: { placeholder: '可选' } }));
	const allowInput = field(
		'允许工具',
		form.createEl('input', { cls: 'sr-input', attr: { placeholder: '留空 = 全部；逗号或空格分隔' } }),
	);
	const denyInput = field(
		'禁用工具',
		form.createEl('input', { cls: 'sr-input', attr: { placeholder: '优先级高于允许；留空 = 不禁用' } }),
	);
	const formFoot = form.createDiv({ cls: 'sr-cap-form-foot' });
	const formError = formFoot.createDiv({ cls: 'sr-sys-hint', text: '' });
	const saveBtn = formFoot.createEl('button', { cls: 'sr-btn is-secondary', text: '保存并连接' });

	const syncForm = () => {
		const stdio = transportSelect.value === 'stdio';
		urlInput.closest('.sr-cap-field')?.toggleClass('is-hidden', stdio);
		commandInput.closest('.sr-cap-field')?.toggleClass('is-hidden', !stdio);
		argsInput.closest('.sr-cap-field')?.toggleClass('is-hidden', !stdio);
	};
	transportSelect.addEventListener('change', syncForm);
	syncForm();

	saveBtn.addEventListener('click', async () => {
		formError.setText('');
		try {
			await upsertMcpServer(api.app, {
				name: nameInput.value,
				transport: transportSelect.value,
				url: urlInput.value,
				command: commandInput.value,
				args: argsInput.value,
				description: descInput.value,
				allowTools: allowInput.value,
				denyTools: denyInput.value,
				enabled: true,
			});
			nameInput.value = '';
			urlInput.value = '';
			commandInput.value = '';
			argsInput.value = '';
			descInput.value = '';
			allowInput.value = '';
			denyInput.value = '';
			addBox.open = false;
			mcpHint.setText('已保存，正在连接…');
			await load(true);
		} catch (err) {
			formError.setText(err?.message ?? String(err));
		}
	});

	/* ---------------- 技能 ---------------- */
	const skillSection = root.createDiv({ cls: 'sr-sys-section' });
	skillSection.createDiv({ cls: 'sr-sys-section-title', text: '技能' });
	skillSection.createDiv({
		cls: 'sr-sys-section-desc',
		text: '来自 .claude/skills。系统提示只注入名称与描述；任务命中后由模型用 use_skill 或 readFile 读取全文。',
	});
	const skillList = skillSection.createDiv({ cls: 'sr-sys-list' });
	const skillHint = skillSection.createDiv({ cls: 'sr-sys-hint', text: '' });

	/* ---------------- 渲染 ---------------- */
	const renderSummary = () => {
		summaryEl.empty();
		const enabled = rows.filter((row) => row.enabled).length;
		const connected = rows.filter((row) => row.status === 'ready').length;
		const toolCount = rows.reduce((sum, row) => sum + (Number(row.toolCount) || 0), 0);
		const skillEnabled = skills.filter((skill) => skill.enabled).length;
		chip(summaryEl, `MCP ${rows.length} 个 · 启用 ${enabled} · 已连接 ${connected}`);
		if (toolCount) chip(summaryEl, `${toolCount} 个工具`, 'is-muted');
		chip(summaryEl, `技能 ${skills.length} 个 · 启用 ${skillEnabled}`);
	};

	const renderMcp = () => {
		mcpList.empty();
		if (rows.length === 0) {
			mcpList.createDiv({ cls: 'sr-empty', text: '还没有配置 MCP 服务器。可以在 .mcp.json 里声明，或用下方表单添加。' });
			mcpHint.setText('');
			return;
		}
		for (const row of rows) {
			const item = mcpList.createDiv({ cls: 'sr-sys-item' });
			if (!row.enabled) item.addClass('is-disabled');
			if (row.status === 'error') item.addClass('is-error');
			const main = item.createDiv({ cls: 'sr-sys-item-main' });
			const title = main.createDiv({ cls: 'sr-cap-title' });
			title.createSpan({ cls: 'sr-cap-name', text: row.name });
			statusBadge(title, row.status);
			badge(title, transportLabel(row.transport));
			badge(title, sourceLabel(row.source));
			if (row.description) main.createDiv({ cls: 'sr-sys-desc', text: row.description });
			main.createDiv({ cls: 'sr-cap-command', text: commandLine(row) });
			const meta = main.createDiv({ cls: 'sr-cap-meta' });
			if (row.status === 'ready') {
				const filtered = Number(row.filteredCount) || 0;
				meta.setText(
					`${row.toolCount} 个工具已注册为隐藏工具，模型可用 load_tools 按需载入。${filtered > 0 ? `另有 ${filtered} 个被工具策略过滤。` : ''}`,
				);
			} else if (row.status === 'disabled') meta.setText('已停用；不会连接，也不会注册工具。');
			else if (row.status === 'error') meta.setText(row.error || '连接失败。');
			else meta.setText('尚未检测。点击「检测」或「重新检测」。');
			if (row.tools.length > 0) {
				const details = main.createEl('details', { cls: 'sr-cap-tools' });
				details.createEl('summary', { text: `查看 ${row.tools.length} 个工具` });
				const list = details.createEl('ul');
				for (const tool of row.tools.slice(0, 60)) {
					const li = list.createEl('li');
					li.createSpan({ cls: 'sr-cap-tool-name', text: tool.name });
					li.createSpan({ cls: 'sr-cap-tool-desc', text: tool.description || tool.original });
				}
			}
			const policy = main.createEl('details', { cls: 'sr-cap-add sr-cap-policy' });
			policy.createEl('summary', { text: '工具策略' });
			const policyForm = policy.createDiv({ cls: 'sr-cap-form' });
			const policyAllow = fieldIn(
				policyForm,
				'允许工具',
				policyForm.createEl('input', { cls: 'sr-input', attr: { placeholder: '留空 = 全部；逗号或空格分隔' } }),
			);
			policyAllow.value = (row.allowTools ?? []).join(', ');
			const policyDeny = fieldIn(
				policyForm,
				'禁用工具',
				policyForm.createEl('input', { cls: 'sr-input', attr: { placeholder: '优先级高于允许；留空 = 不禁用' } }),
			);
			policyDeny.value = (row.denyTools ?? []).join(', ');
			const policyFoot = policyForm.createDiv({ cls: 'sr-cap-form-foot' });
			const policyHint = policyFoot.createDiv({
				cls: 'sr-sys-hint',
				text: '按工具名匹配，可用 * 表示全部；保存后立即生效，无需重连。',
			});
			const policySave = policyFoot.createEl('button', { cls: 'sr-btn is-secondary', text: '保存策略' });
			policySave.addEventListener('click', async () => {
				policySave.disabled = true;
				policyHint.setText('');
				try {
					await setMcpToolPolicy(api.app, row.name, {
						allowTools: policyAllow.value,
						denyTools: policyDeny.value,
					});
					await load(true);
				} catch (err) {
					policyHint.setText(err?.message ?? String(err));
					policySave.disabled = false;
				}
			});
			const actions = item.createDiv({ cls: 'sr-cap-actions' });
			const toggleLabel = actions.createEl('label', { cls: 'sr-cap-toggle' });
			const toggle = toggleLabel.createEl('input');
			toggle.type = 'checkbox';
			toggle.checked = row.enabled;
			toggle.addEventListener('change', async () => {
				await setMcpEnabled(api.app, row.name, toggle.checked);
				await load(true);
			});
			toggleLabel.createSpan({ text: '启用' });
			const test = actions.createEl('button', { cls: 'sr-btn is-ghost', text: '检测' });
			test.addEventListener('click', async () => {
				disconnectMcp(row.name);
				test.disabled = true;
				await load(true);
			});
			// 内置服务器来自只读的 .mcp.json，只能停用，不能删除。
			if (row.source !== 'builtin') {
				const remove = actions.createEl('button', { cls: 'sr-btn is-ghost', text: '移除' });
				remove.addEventListener('click', async () => {
					await deleteMcpServer(api.app, row.name);
					await load(true);
				});
			}
		}
		mcpHint.setText(
			rows.some((row) => row.status === 'error')
				? '连接失败的服务器不影响其它工具；修好配置后点「检测」重试。stdio 服务器需要桌面端。'
				: 'stdio 服务器由桌面端拉起；移动端只能使用 HTTP 服务器。',
		);
	};

	const renderSkills = () => {
		skillList.empty();
		if (skills.length === 0) {
			skillList.createDiv({
				cls: 'sr-empty',
				text: '没有发现技能。可在 .claude/skills/<名称>/SKILL.md 新建。',
			});
			skillHint.setText('');
			return;
		}
		for (const skill of skills) {
			const item = skillList.createDiv({ cls: 'sr-sys-item' });
			if (!skill.enabled) item.addClass('is-disabled');
			const main = item.createDiv({ cls: 'sr-sys-item-main' });
			const title = main.createDiv({ cls: 'sr-cap-title' });
			title.createSpan({ cls: 'sr-cap-name', text: skill.name });
			badge(title, '技能');
			main.createDiv({ cls: 'sr-sys-desc', text: skill.description || '（没有描述）' });
			main.createDiv({ cls: 'sr-cap-command', text: skill.path });
			const actions = item.createDiv({ cls: 'sr-cap-actions' });
			const open = actions.createEl('button', { cls: 'sr-btn is-ghost', text: '打开' });
			open.addEventListener('click', () => {
				try {
					void api.app.workspace.openLinkText(skill.path, '', true);
				} catch (err) {
					console.warn('[capabilities] 打开技能失败', err);
				}
			});
			const toggleLabel = actions.createEl('label', { cls: 'sr-cap-toggle' });
			const toggle = toggleLabel.createEl('input');
			toggle.type = 'checkbox';
			toggle.checked = skill.enabled;
			toggle.addEventListener('change', async () => {
				await setSkillEnabled(api.app, skill.path, toggle.checked);
				await load(false);
			});
			toggleLabel.createSpan({ text: '启用' });
		}
		skillHint.setText('停用的技能不会出现在系统提示里，也不能被 use_skill 读取。');
	};

	const renderAll = () => {
		renderSummary();
		renderMcp();
		renderSkills();
	};

	async function load(connect) {
		if (disposed) return;
		summaryEl.setText('正在读取…');
		try {
			const [serverRows, skillRows] = await Promise.all([
				listMcpServers(api.app, { connect }),
				listSkills(api.app, { includeDisabled: true }),
			]);
			if (disposed) return;
			rows = serverRows;
			skills = skillRows;
			renderAll();
			if (!connect && !autoTried && rows.some((row) => row.enabled)) {
				autoTried = true;
				void load(true);
			}
		} catch (err) {
			if (disposed) return;
			summaryEl.empty();
			summaryEl.createDiv({ cls: 'sr-sys-error', text: `读取能力失败：${err?.message ?? String(err)}` });
		}
	}

	void load(false);
}
