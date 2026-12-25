// MCP 工具级策略：allow/deny 过滤、调用拦截、通配符、内置服务器覆盖与清空回退。
// 策略只影响工具注册与调用，不改变连接签名，所以换策略不需要重连。

import {
	callMcpTool,
	listMcpServers,
	loadMcpConfig,
	resetMcpState,
	setMcpToolPolicy,
	syncMcpTools,
} from '../../lib/agent/mcp.js';
import { makeApp } from './_fake.mjs';
import { check, section } from './_harness.mjs';

resetMcpState();

function makeRuntime() {
	const registered = new Map();
	return {
		registered,
		registerTool(def) {
			registered.set(def.name, def);
			return () => registered.delete(def.name);
		},
		tools: () => [...registered.keys()],
	};
}

function fakeServer(toolNames) {
	const calls = [];
	const fetch = async (url, options) => {
		const message = JSON.parse(options.body);
		calls.push(message);
		let result;
		if (message.method === 'initialize') {
			result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'demo' } };
		} else if (message.method === 'tools/list') {
			result = {
				tools: toolNames.map((name) => ({
					name,
					description: `${name} 工具`,
					inputSchema: { type: 'object', properties: {} },
				})),
			};
		} else if (message.method === 'tools/call') {
			result = { content: [{ type: 'text', text: `out:${message.params.name}` }] };
		} else {
			result = {};
		}
		const body = message.id === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
		return { status: 200, text: async () => body, headers: { entries: () => new Map().entries() } };
	};
	return { win: { fetch }, calls };
}

const app = makeApp();
const adapter = app.vault.adapter;
adapter.files.set('.mcp.json', JSON.stringify({ mcpServers: {} }));
adapter.files.set(
	'home/system/data/agent-mcp.json',
	JSON.stringify({
		mcpServers: { demo: { transport: 'http', url: 'https://demo.example/mcp', enabled: true } },
	}),
);

const { win } = fakeServer(['echo', 'add', 'secret']);
const runtime = makeRuntime();

/* ------------------------------------------------------------------ */
section('MCP 策略：默认全部允许');

let synced = await syncMcpTools(app, runtime, { win });
check(
	'无策略时注册全部工具',
	runtime.registered.size === 3 && synced.toolCount === 3,
	[...runtime.registered.keys()].join(','),
);

/* ------------------------------------------------------------------ */
section('MCP 策略：allow 列表');

await setMcpToolPolicy(app, 'demo', { allowTools: 'echo, add', denyTools: '' });
synced = await syncMcpTools(app, runtime, { win });
check('allow 之外的旧工具被注销', !runtime.registered.has('mcp_demo_secret'), [...runtime.registered.keys()].join(','));
check(
	'allow 内的工具保留',
	runtime.registered.has('mcp_demo_echo') && runtime.registered.has('mcp_demo_add'),
	[...runtime.registered.keys()].join(','),
);
check('同步计数按过滤后统计', synced.toolCount === 2, String(synced.toolCount));

/* ------------------------------------------------------------------ */
section('MCP 策略：deny 优先');

await setMcpToolPolicy(app, 'demo', { allowTools: 'echo, add', denyTools: 'add' });
await syncMcpTools(app, runtime, { win });
check(
	'deny 覆盖 allow',
	runtime.registered.has('mcp_demo_echo') && !runtime.registered.has('mcp_demo_add'),
	[...runtime.registered.keys()].join(','),
);

let blocked = '';
try {
	await callMcpTool(app, 'demo', 'add', {}, { win });
} catch (err) {
	blocked = String(err?.message ?? err);
}
check('被禁用工具拒绝直接调用', blocked.includes('工具策略') && blocked.includes('demo/add'), blocked);

const echoed = await callMcpTool(app, 'demo', 'echo', {}, { win });
check('允许的工具正常调用', echoed === 'out:echo', echoed);

const rows = await listMcpServers(app, { connect: true, win });
check(
	'设置页返回过滤数量',
	rows[0]?.toolCount === 1 && rows[0]?.filteredCount === 2,
	JSON.stringify({ tools: rows[0]?.toolCount, filtered: rows[0]?.filteredCount }),
);
check(
	'设置页回显策略',
	rows[0]?.allowTools.join(',') === 'echo,add' && rows[0]?.denyTools.join(',') === 'add',
	JSON.stringify({ allow: rows[0]?.allowTools, deny: rows[0]?.denyTools }),
);

/* ------------------------------------------------------------------ */
section('MCP 策略：通配符');

await setMcpToolPolicy(app, 'demo', { allowTools: '', denyTools: '*' });
synced = await syncMcpTools(app, runtime, { win });
check(
	'deny * 屏蔽全部工具',
	synced.servers[0]?.status === 'ready' && runtime.registered.size === 0,
	[...runtime.registered.keys()].join(','),
);

/* ------------------------------------------------------------------ */
section('MCP 策略：清空回退');

await setMcpToolPolicy(app, 'demo', { allowTools: '', denyTools: '' });
const cleared = await loadMcpConfig(app);
check(
	'清空后配置不再保留策略字段',
	cleared.servers.demo.allowTools.length === 0 && cleared.servers.demo.denyTools.length === 0,
	JSON.stringify({ allow: cleared.servers.demo.allowTools, deny: cleared.servers.demo.denyTools }),
);
check('清空策略不破坏传输配置', cleared.servers.demo.transport === 'http' && cleared.servers.demo.url === 'https://demo.example/mcp', cleared.servers.demo.url);
synced = await syncMcpTools(app, runtime, { win });
check('清空后恢复全部工具', synced.toolCount === 3, String(synced.toolCount));

/* ------------------------------------------------------------------ */
section('MCP 策略：内置服务器覆盖');

adapter.files.set('.mcp.json', JSON.stringify({ mcpServers: { legacy: { url: 'https://legacy.example/mcp' } } }));
adapter.files.set('home/system/data/agent-mcp.json', JSON.stringify({ mcpServers: {} }));

await setMcpToolPolicy(app, 'legacy', { denyTools: 'secret' });
const builtinConfig = await loadMcpConfig(app);
check(
	'内置服务器保留来源并应用策略',
	builtinConfig.servers.legacy.source === 'builtin'
		&& builtinConfig.servers.legacy.enabled
		&& builtinConfig.servers.legacy.denyTools.join(',') === 'secret',
	JSON.stringify({ source: builtinConfig.servers.legacy.source, deny: builtinConfig.servers.legacy.denyTools }),
);

await setMcpToolPolicy(app, 'legacy', {});
const restored = await loadMcpConfig(app);
check(
	'清空覆盖后回退内置配置',
	restored.servers.legacy.denyTools.length === 0 && restored.servers.legacy.source === 'builtin',
	JSON.stringify({ source: restored.servers.legacy.source, deny: restored.servers.legacy.denyTools }),
);

resetMcpState();
