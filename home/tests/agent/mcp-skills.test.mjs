// MCP 与技能：配置合并、参数解析、HTTP 连接、隐藏工具注册、启停与读取。
// 全部走内存假 Vault 与假 fetch，不拉起真实进程。

import {
	callMcpTool,
	deleteMcpServer,
	disconnectMcp,
	listMcpServers,
	loadMcpConfig,
	mcpSummary,
	mcpToolDefinition,
	resetMcpState,
	setMcpEnabled,
	splitArgs,
	syncMcpTools,
	upsertMcpServer,
} from '../../lib/agent/mcp.js';
import { formatSkills, listSkills, readSkill, setSkillEnabled, skillConfigPath } from '../../lib/agent/skills.js';
import { name as skillToolName, run as runSkillTool } from '../../lib/agent-tools/use-skill.js';
import { makeApp } from './_fake.mjs';
import { check, section } from './_harness.mjs';

resetMcpState();

/* ------------------------------------------------------------------ */
section('MCP：参数解析与配置合并');

check('splitArgs 处理引号', splitArgs('a "b c" \'d e\'').join('|') === 'a|b c|d e', splitArgs('a "b c" \'d e\'').join('|'));
check('splitArgs 忽略多余空白', splitArgs('  one   two  ').join('|') === 'one|two', splitArgs('  one   two  ').join('|'));

const app = makeApp();
const adapter = app.vault.adapter;
adapter.files.set(
	'.mcp.json',
	JSON.stringify({
		mcpServers: {
			builtin: { command: '/usr/bin/python3', args: ['a.py'], description: '内置服务器' },
			legacy: { url: 'https://legacy.example/mcp' },
		},
	}),
);
adapter.files.set(
	'home/system/data/agent-mcp.json',
	JSON.stringify({ mcpServers: { builtin: { description: '用户覆盖' } }, disabled: ['legacy'] }),
);
const config = await loadMcpConfig(app);
check('读取内置 stdio 配置', config.servers.builtin?.transport === 'stdio' && config.servers.builtin.command === '/usr/bin/python3');
check('用户覆盖保留内置来源', config.servers.builtin?.source === 'builtin' && config.servers.builtin.description === '用户覆盖', config.servers.builtin?.description);
check('用户 disabled 生效', config.servers.legacy?.enabled === false && config.servers.legacy.transport === 'http');

const summary = await mcpSummary(app);
check('摘要不连接服务器', summary.total === 2 && summary.enabled === 1 && summary.stdio === 1 && summary.http === 0, JSON.stringify(summary));

/* ------------------------------------------------------------------ */
section('MCP：HTTP 连接与隐藏工具');

adapter.files.set('.mcp.json', JSON.stringify({ mcpServers: {} }));
adapter.files.set(
	'home/system/data/agent-mcp.json',
	JSON.stringify({
		mcpServers: { demo: { transport: 'http', url: 'https://demo.example/mcp', enabled: true } },
	}),
);

const calls = [];
let echoDescription = '回显文本';
const fakeFetch = async (url, options) => {
	const message = JSON.parse(options.body);
	calls.push(message);
	let result;
	if (message.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'demo' } };
	else if (message.method === 'tools/list') {
		result = {
			tools: [
				{
					name: 'echo',
					description: echoDescription,
					inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
				},
			],
		};
	} else if (message.method === 'tools/call') result = { content: [{ type: 'text', text: `echo:${message.params.arguments.text}` }] };
	else result = {};
	const body = message.id === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
	return { status: 200, text: async () => body, headers: { entries: () => new Map().entries() } };
};
const win = { fetch: fakeFetch };

const registered = new Map();
const runtime = {
	registerTool(def) {
		registered.set(def.name, def);
		return () => registered.delete(def.name);
	},
	tools: () => [...registered.keys()],
};
const synced = await syncMcpTools(app, runtime, { win });
check('同步连接 HTTP 服务器', synced.servers.length === 1 && synced.servers[0].status === 'ready', JSON.stringify(synced.servers));
check('工具名带 mcp 前缀', registered.has('mcp_demo_echo'), [...registered.keys()].join(','));
check('同步统计工具数', synced.toolCount === 1, String(synced.toolCount));

const def = registered.get('mcp_demo_echo');
check('schema 追加 reason 必填', def.parameters.required.includes('reason') && def.parameters.properties.reason.type === 'string');
check('保留原 schema 字段', def.parameters.properties.text?.type === 'string', JSON.stringify(def.parameters.properties));

const output = await def.run(app, { text: 'hello', reason: '测试' }, {});
check('调用返回文本结果', output === 'echo:hello', output);
const callMessage = calls.filter((item) => item.method === 'tools/call').pop();
check('reason 不转发给服务器', callMessage?.params?.arguments?.reason === undefined, JSON.stringify(callMessage?.params?.arguments));
check('reason 之外的参数照常转发', callMessage?.params?.arguments?.text === 'hello', JSON.stringify(callMessage?.params?.arguments));

const rows = await listMcpServers(app, { connect: true, win });
check('设置页读取已连接状态', rows[0]?.status === 'ready' && rows[0].toolCount === 1, JSON.stringify(rows[0]));

const direct = await callMcpTool(app, 'demo', 'echo', { text: 'again' }, { win });
check('callMcpTool 按原始工具名调用', direct === 'echo:again', direct);

const registered2 = new Map();
const runtime2 = {
	registerTool(tool) {
		registered2.set(tool.name, tool);
		return () => registered2.delete(tool.name);
	},
	tools: () => [...registered2.keys()],
};
await syncMcpTools(app, runtime2, { win });
check('换 runtime 后重新注册工具', registered2.has('mcp_demo_echo') && !registered.has('mcp_demo_echo'), [...registered2.keys()].join(','));

echoDescription = '回显文本 v2';
disconnectMcp('demo');
await syncMcpTools(app, runtime2, { win });
check('工具描述变化后重新注册', registered2.get('mcp_demo_echo')?.description.includes('v2'), registered2.get('mcp_demo_echo')?.description);

registered2.delete('mcp_demo_echo');
await syncMcpTools(app, runtime2, { win });
check('外部注销（宿主 scope）后重新注册', registered2.has('mcp_demo_echo'), [...registered2.keys()].join(','));

/* ------------------------------------------------------------------ */
section('MCP：启停、删除与工具定义');

await setMcpEnabled(app, 'demo', false);
const disabledRows = await listMcpServers(app, { connect: false });
check('停用后状态为 disabled', disabledRows[0]?.status === 'disabled' && disabledRows[0].enabled === false, JSON.stringify(disabledRows[0]));

await setMcpEnabled(app, 'demo', true);
const again = await listMcpServers(app, { connect: false });
check('重新启用', again[0]?.enabled === true, JSON.stringify(again[0]));

const madeUp = mcpToolDefinition({ name: 'x' }, {
	name: 'noSchema',
	mcpName: 'mcp_x_no_schema',
	description: '',
	inputSchema: null,
});
check('无 schema 时给出空对象参数', madeUp.parameters.type === 'object' && madeUp.parameters.required.includes('reason'));

await upsertMcpServer(app, { name: 'local tool', transport: 'stdio', command: 'python3', args: '"a.py" --flag', description: '本地' });
const afterUpsert = await loadMcpConfig(app);
check('新增服务器名称规整', Boolean(afterUpsert.servers['local-tool']), Object.keys(afterUpsert.servers).join(','));
check('参数支持引号', afterUpsert.servers['local-tool'].args.join('|') === 'a.py|--flag', afterUpsert.servers['local-tool'].args.join('|'));

await deleteMcpServer(app, 'local-tool');
const afterDelete = await loadMcpConfig(app);
check('删除写入 disabled', !afterDelete.servers['local-tool'] && afterDelete.disabled.has('local-tool'), [...afterDelete.disabled].join(','));

/* ------------------------------------------------------------------ */
section('技能：扫描、启停与全文读取');

adapter.files.set(
	'.claude/skills/alpha/SKILL.md',
	'---\nname: alpha\ndescription: 甲技能\n---\n\n# Alpha\n\n步骤一。\n',
);
adapter.files.set('.claude/skills/beta.md', '---\nname: beta\ndescription: 乙技能\n---\n\n# Beta\n\n步骤二。\n');

const allSkills = await listSkills(app, { includeDisabled: true });
check('扫描目录与扁平文件', allSkills.length === 2 && allSkills.some((item) => item.name === 'alpha') && allSkills.some((item) => item.name === 'beta'), allSkills.map((item) => item.name).join(','));
check('默认只返回启用的技能', (await listSkills(app)).length === 2);

await setSkillEnabled(app, '.claude/skills/alpha/SKILL.md', false);
const enabledOnly = await listSkills(app);
check('停用后默认列表排除', enabledOnly.length === 1 && enabledOnly[0].name === 'beta', enabledOnly.map((item) => item.name).join(','));
const withDisabled = await listSkills(app, { includeDisabled: true });
check('includeDisabled 保留停用项', withDisabled.length === 2 && withDisabled.find((item) => item.name === 'alpha')?.enabled === false);
check('停用状态写入配置', adapter.files.get(skillConfigPath(app))?.includes('alpha'), skillConfigPath(app));

let blocked = '';
try {
	await readSkill(app, { name: 'alpha' });
} catch (err) {
	blocked = String(err?.message ?? err);
}
check('停用技能拒绝读取', blocked.includes('已停用'), blocked);

const allowedSkill = await readSkill(app, { name: 'beta' });
check('按名称读取全文', allowedSkill.name === 'beta' && allowedSkill.content.includes('步骤二'), allowedSkill.path);

const formatted = formatSkills(withDisabled);
check('提示词排除停用技能', formatted.includes('beta') && !formatted.includes('alpha'), formatted.split('\n').slice(0, 2).join(' '));
check(
	'技能索引每行一个、不留 XML 脚手架',
	formatted.includes('- beta：乙技能（.claude/skills/beta.md）') && !formatted.includes('<skill>'),
	formatted.split('\n').slice(-3).join(' | '),
);

await setSkillEnabled(app, 'alpha', true);
check('按名称重新启用', (await listSkills(app)).length === 2);

check('use_skill 工具名', skillToolName === 'use_skill');
const skillOutput = await runSkillTool(app, { name: 'alpha', reason: '测试' });
check('use_skill 返回技能正文', skillOutput.includes('技能：alpha') && skillOutput.includes('步骤一'), skillOutput.split('\n')[0]);

// 长技能先给纲要，再用 section 精确取小节；避免整份全文进上下文后又被落盘。
const longBody = '长'.repeat(5200);
adapter.files.set(
	'.claude/skills/gamma/SKILL.md',
	`---\nname: gamma\ndescription: 丙技能\n---\n\n# Gamma\n\n## 安装\n\n${longBody}\n\n## 命令\n\n命令原文 abc\n`,
);
const overview = await runSkillTool(app, { name: 'gamma', reason: '测试' });
check(
	'长技能先给章节纲要',
	overview.includes('[章节]') && overview.includes('## 安装') && overview.includes('## 命令'),
	overview.slice(0, 200),
);
check('长技能不把全文整段塞回', !overview.includes(longBody.slice(0, 2000)) && overview.length < 2500, String(overview.length));
const part = await runSkillTool(app, { name: 'gamma', reason: '测试', section: '命令' });
check(
	'section 精确取小节',
	part.includes('[小节：命令') && part.includes('命令原文 abc') && !part.includes('长'.repeat(100)),
	part.slice(0, 160),
);
const missingSection = await runSkillTool(app, { name: 'gamma', reason: '测试', section: '不存在' });
check('找不到小节时列出可用章节', missingSection.includes('未找到小节') && missingSection.includes('安装'), missingSection.slice(0, 160));

resetMcpState();
