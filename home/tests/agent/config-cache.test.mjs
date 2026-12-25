// 扫描缓存：技能 frontmatter 与 MCP 配置按 mtime + size 命中，改动后只重读变更文件。
// 缓存存文本 / 拷贝，调用方改返回值不会污染下一轮。

import { listSkills } from '../../lib/agent/skills.js';
import { loadMcpConfig, mcpConfigPath, resetMcpState, setMcpEnabled, upsertMcpServer } from '../../lib/agent/mcp.js';
import { makeApp } from './_fake.mjs';
import { check, section } from './_harness.mjs';

resetMcpState();

const app = makeApp();
const adapter = app.vault.adapter;
const userConfigPath = mcpConfigPath(app);
const countReads = (path) => adapter.readLog.filter((item) => item === path).length;

/* ------------------------------------------------------------------ */
section('技能缓存：按 mtime 命中');

const alphaPath = '.claude/skills/alpha/SKILL.md';
const betaPath = '.claude/skills/beta/SKILL.md';
adapter.files.set(alphaPath, '---\nname: alpha\ndescription: 甲技能\n---\n\n正文一。\n');
adapter.files.set(betaPath, '---\nname: beta\ndescription: 乙技能\n---\n\n正文二。\n');

await listSkills(app, { includeDisabled: true });
check(
	'首次扫描读取每个技能',
	countReads(alphaPath) === 1 && countReads(betaPath) === 1,
	`alpha=${countReads(alphaPath)} beta=${countReads(betaPath)}`,
);

await listSkills(app, { includeDisabled: true });
check(
	'文件未变时不重复读',
	countReads(alphaPath) === 1 && countReads(betaPath) === 1,
	`alpha=${countReads(alphaPath)} beta=${countReads(betaPath)}`,
);

await adapter.write(alphaPath, '---\nname: alpha\ndescription: 甲技能（新）\n---\n\n正文一。\n');
const updated = await listSkills(app, { includeDisabled: true });
check(
	'只重读变更的技能',
	countReads(alphaPath) === 2 && countReads(betaPath) === 1,
	`alpha=${countReads(alphaPath)} beta=${countReads(betaPath)}`,
);
check(
	'描述更新生效',
	updated.find((item) => item.name === 'alpha')?.description === '甲技能（新）',
	updated.find((item) => item.name === 'alpha')?.description,
);

await adapter.remove(betaPath);
const pruned = await listSkills(app, { includeDisabled: true });
check('删除后从列表移除', !pruned.some((item) => item.name === 'beta'), pruned.map((item) => item.name).join(','));

adapter.files.set(betaPath, '---\nname: beta\ndescription: 乙技能 v2\n---\n\n正文二。\n');
const readded = await listSkills(app, { includeDisabled: true });
check(
	'重新加入后重新读取',
	readded.find((item) => item.name === 'beta')?.description === '乙技能 v2' && countReads(betaPath) === 2,
	`reads=${countReads(betaPath)}`,
);

/* ------------------------------------------------------------------ */
section('MCP 配置缓存：按 mtime 命中');

adapter.files.set('.mcp.json', JSON.stringify({ mcpServers: { builtin: { url: 'https://builtin.example/mcp' } } }));
adapter.write(userConfigPath, JSON.stringify({ mcpServers: {} }));

await loadMcpConfig(app);
check(
	'首次读取两份配置',
	countReads('.mcp.json') === 1 && countReads(userConfigPath) === 1,
	`builtin=${countReads('.mcp.json')} user=${countReads(userConfigPath)}`,
);

await loadMcpConfig(app);
check(
	'再次读取命中缓存',
	countReads('.mcp.json') === 1 && countReads(userConfigPath) === 1,
	`builtin=${countReads('.mcp.json')} user=${countReads(userConfigPath)}`,
);

const tampered = await loadMcpConfig(app);
tampered.servers.builtin.description = '被外部改坏';
const fresh = await loadMcpConfig(app);
check('修改返回值不污染缓存', fresh.servers.builtin.description === '', fresh.servers.builtin.description);

await upsertMcpServer(app, { name: 'demo', transport: 'http', url: 'https://demo.example/mcp', description: '演示' });
const afterUpsert = await loadMcpConfig(app);
check('写入后失效用户配置缓存', countReads(userConfigPath) === 2, String(countReads(userConfigPath)));
check('新增服务器可读', Boolean(afterUpsert.servers.demo), Object.keys(afterUpsert.servers).join(','));
check('内置配置仍走缓存', countReads('.mcp.json') === 1, String(countReads('.mcp.json')));

await setMcpEnabled(app, 'demo', false);
await loadMcpConfig(app);
check('启停写入后再次失效', countReads(userConfigPath) === 3, String(countReads(userConfigPath)));

await adapter.write(
	'.mcp.json',
	JSON.stringify({
		mcpServers: {
			builtin: { url: 'https://builtin.example/mcp' },
			extra: { command: 'node', args: ['x.js'] },
		},
	}),
);
const changed = await loadMcpConfig(app);
check(
	'内置配置改动后重读',
	countReads('.mcp.json') === 2 && Boolean(changed.servers.extra),
	`builtin=${countReads('.mcp.json')}`,
);

resetMcpState();
