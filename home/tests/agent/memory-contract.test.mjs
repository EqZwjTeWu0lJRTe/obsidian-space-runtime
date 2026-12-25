// 记忆契约：文本工具、派生、编译、校验、路由、渲染。全部纯函数，不碰真实存储。

import {
	buildRouteBlock,
	compileStore,
	deriveModule,
	hashText,
	keywordCandidates,
	negativeTerms,
	parseFrontmatter,
	parseRouteHints,
	parseStateLine,
	pathPrefixes,
	pickSections,
	queryTerms,
	renderPack,
	routeMemory,
	stateLine,
	stripFrontmatter,
	toolNamesIn,
	upsertBlock,
	validateIndex,
} from '../../lib/memory-contract/index.js';
import { check, section } from './_harness.mjs';

section('记忆契约：文本工具');

check('hashText 稳定且区分内容', hashText('甲') === hashText('甲') && hashText('甲') !== hashText('乙'), hashText('甲'));

const fmList = parseFrontmatter('---\ntitle: T\ntags:\n  - a\n  - b\n---\n# 正文\n');
check('frontmatter 列表解析', fmList.data.title === 'T' && fmList.data.tags?.join(',') === 'a,b', JSON.stringify(fmList.data));
const fmInline = parseFrontmatter('---\ntags: [a, "b"]\n---\n正文');
check('frontmatter 行内数组解析', fmInline.data.tags?.join(',') === 'a,b', JSON.stringify(fmInline.data));
check('stripFrontmatter 只留正文', stripFrontmatter('---\na: 1\n---\n正文') === '正文', '');

const keywords = keywordCandidates('# 文件管理\n\n用 `move` 工具移动文件，避免 cp 与 rm。文件移动后修复 wikilink。', 40);
check('关键词提取包含反引号标识符', keywords.includes('move'), keywords.slice(0, 12).join(','));
check('关键词提取包含中文双字', keywords.includes('文件'), keywords.slice(0, 12).join(','));
check('查询词提取中文双字与英文', queryTerms('删除日记文件并更新 wikilink').includes('日记') && queryTerms('删除日记文件并更新 wikilink').includes('wikilink'), '');
check('negativeTerms 只读显式负向行', negativeTerms('正文提到不加载但不算\n\n负向：聊天、纯问答').join(',') === '聊天,纯问答', '');

const prefixes = pathPrefixes('先读 `home/ARCHITECTURE.md`，再改 ./日记/2026/11/x.md。\nhome/lib/agent/prompt.js');
check('路径前缀提取 home/ 与子前缀', prefixes.includes('home/') && prefixes.includes('home/lib/') && prefixes.includes('日记/'), prefixes.join(','));
check('路径前缀不吞 URL', pathPrefixes('见 https://example.com/a/b 和 http://x/y').every((item) => !item.includes('://')), pathPrefixes('见 https://example.com/a/b').join(','));
check('工具名识别完整单词', toolNamesIn('调用 askApproval 与 readFile；askApprovalX 不算', ['askApproval', 'readFile']).join(',') === 'askApproval,readFile', toolNamesIn('调用 askApproval 与 readFile；askApprovalX 不算', ['askApproval', 'readFile']).join(','));

section('记忆契约：模块派生');

const derived = deriveModule({
	path: '.claude/memory/rules/演示.md',
	root: '.claude/memory',
	text: '---\ntitle: 演示模块\nsummary: 一句摘要\npriority: 7\ntriggers: 甲、乙\n---\n# 演示\n\n第一段正文。\n\n## 文件\n用 `readFile` 读 `home/lib/x.js`。\n\n负向：聊天\n',
});
check('派生 id 去掉根与扩展名', derived.id === 'rules/演示', derived.id);
check('派生标题与摘要覆盖', derived.title === '演示模块' && derived.summary === '一句摘要', `${derived.title}/${derived.summary}`);
check('派生触发词与负向条件', derived.match.keywords.includes('甲') && derived.match.negative.includes('聊天'), JSON.stringify(derived.match));
check('派生路径与工具', derived.match.paths.includes('home/') && derived.match.tools.includes('readFile'), JSON.stringify({ paths: derived.match.paths, tools: derived.match.tools }));
check('派生优先级与常驻标记', derived.priority === 7 && derived.always === false, `${derived.priority}/${derived.always}`);
const core = deriveModule({ path: 'home/agent-memory/core.md', root: 'home/agent-memory', text: '# Core\n\n正文' });
check('core 自动常驻且优先级 100', core.always === true && core.priority === 100, `${core.always}/${core.priority}`);
check('无标题时退回文件名', deriveModule({ path: 'home/agent-memory/rules/无题.md', root: 'home/agent-memory', text: '正文' }).title === '无题', '');
const tagged = deriveModule({ path: 'home/agent-memory/rules/标签.md', root: 'home/agent-memory', text: '---\ntags:\n  - memory\n  - 项目\n---\n# 标签' });
check('系统标签 memory 不进触发词', !tagged.match.keywords.includes('memory') && tagged.match.keywords.includes('项目'), tagged.match.keywords.join(','));

section('记忆契约：索引编译与校验');

const entries = [
	{ path: '.claude/memory/rules/b.md', text: '---\ntitle: B\n---\n# B\n\n`home/lib/x.js`', mtime: 2 },
	{ path: '.claude/memory/rules/a.md', text: '# A\n', mtime: 1 },
	{ path: '.claude/memory/INDEX.md', text: '# 索引' },
	{ path: '.claude/memory/.hidden.md', text: '# 隐藏' },
	{ path: '.claude/memory/rules/a.md.bak', text: '# 备份' },
];
const index = compileStore({ store: 'claude', root: '.claude/memory', entries, now: '2026-11-01T00:00:00Z' });
check('编译过滤 INDEX、隐藏与备份', index.modules.length === 2 && index.modules.map((item) => item.id).join(',') === 'rules/a,rules/b', index.modules.map((item) => item.id).join(','));
check('索引带契约版本与来源哈希', index.contract === 1 && index.store === 'claude' && index.root === '.claude/memory' && Boolean(index.sourceHash), index.sourceHash);
const reversed = compileStore({ store: 'claude', root: '.claude/memory', entries: [...entries].reverse(), now: 'another' });
check('来源哈希与输入顺序无关', reversed.sourceHash === index.sourceHash, `${index.sourceHash} / ${reversed.sourceHash}`);
const hinted = compileStore({ store: 'claude', root: '.claude/memory', entries: [{ path: '.claude/memory/rules/a.md', text: '# A\n', hint: '旧提示' }] });
const rehinted = compileStore({ store: 'claude', root: '.claude/memory', entries: [{ path: '.claude/memory/rules/a.md', text: '# A\n', hint: '新提示' }] });
check('“何时读取”变化会改变来源哈希', hinted.sourceHash !== rehinted.sourceHash, `${hinted.sourceHash} / ${rehinted.sourceHash}`);
check('合法索引校验通过', validateIndex(index).length === 0, validateIndex(index).join('; '));
check('错误契约版本被检出', validateIndex({ ...index, contract: 99 }).some((item) => item.includes('contract')), '');
const outside = { ...index, modules: index.modules.map((item, i) => (i === 0 ? { ...item, path: 'home/agent-memory/rules/a.md' } : item)) };
check('越界路径被检出', validateIndex(outside).some((item) => item.includes('不在 .claude/memory/')), '');
const duplicate = { ...index, modules: [index.modules[0], { ...index.modules[1], id: index.modules[0].id }] };
check('重复 id 被检出', validateIndex(duplicate).some((item) => item.includes('id 重复')), '');

const block = buildRouteBlock(index);
check('路由表包含模块与路径', block.includes('| A |') && block.includes('`.claude/memory/rules/a.md`'), block.split('\n')[0]);
const appended = upsertBlock('# 索引\n', block);
check('标记块可追加', appended.includes('MEMORY_ROUTE:START') && appended.includes('MEMORY_ROUTE:END') && appended.includes('| A |'), '');
const replaced = upsertBlock(appended, '| 新表 |', '<!-- MEMORY_ROUTE:START -->', '<!-- MEMORY_ROUTE:END -->');
check('标记块可替换且不重复', (replaced.match(/MEMORY_ROUTE:START/g) ?? []).length === 1 && replaced.includes('| 新表 |'), '');
const hints = parseRouteHints('| A | `.claude/memory/rules/a.md` | 手动提示 |\n<!-- MEMORY_ROUTE:START -->\n| A | `.claude/memory/rules/a.md` | 自动提示 |\n<!-- MEMORY_ROUTE:END -->');
check('生成块不覆盖手写提示', hints.get('.claude/memory/rules/a.md') === '手动提示', hints.get('.claude/memory/rules/a.md'));

section('记忆契约：确定性路由');

const routeIndex = {
	modules: [
		{ id: 'rules/文件管理', title: '文件管理', path: 'r1', hash: 'h1', tokens: 100, priority: 10, match: { keywords: ['删除', '文件'], paths: ['日记/'], tools: ['delete'], negative: ['纯问答'] } },
		{ id: 'rules/工具与安全', title: '工具与安全', path: 'r2', hash: 'h2', tokens: 200, priority: 10, match: { keywords: ['工具'], paths: [], tools: ['askApproval'], negative: [] } },
		{ id: 'background/写作', title: '写作', path: 'r3', hash: 'h3', tokens: 300, priority: 3, match: { keywords: ['润色'], paths: [], tools: [], negative: ['聊天'] } },
		{ id: 'rules/长模块', title: '长模块', path: 'r4', hash: 'h4', tokens: 800, priority: 10, match: { keywords: ['长'], paths: [], tools: [], negative: [] } },
		{ id: 'core', title: '常驻', path: 'core', hash: 'hc', tokens: 10, priority: 100, always: true, match: { keywords: ['任何'], paths: [], tools: [], negative: [] } },
	],
};

const byPath = routeMemory({ query: '更新日记', activePath: '日记/2026/11/x.md', mentionedPaths: ['日记/'], recentTools: ['delete'] }, routeIndex);
check('路径与工具命中优先', byPath.selected[0]?.id === 'rules/文件管理' && byPath.selected[0].reason.includes('path:'), byPath.selected[0]?.reason);
check('常驻模块不参与注入', byPath.skipped.some((item) => item.id === 'core' && item.reason === 'always-in-system'), '');
const noMatch = routeMemory({ query: '随便聊聊今天天气' }, routeIndex);
check('无正向命中时不靠 priority 入选', noMatch.selected.length === 0 && noMatch.decision === 'empty', JSON.stringify(noMatch.selected));
const veto = routeMemory({ query: '纯问答 删除' }, routeIndex);
check('负向条件一票否决', veto.skipped.some((item) => item.id === 'rules/文件管理' && item.reason.startsWith('negative')), '');
const toolOnly = routeMemory({ query: '继续', recentTools: ['askApproval'] }, routeIndex);
check('工具名可单独触发', toolOnly.selected[0]?.id === 'rules/工具与安全' && toolOnly.selected[0].reason.includes('tool:'), toolOnly.selected[0]?.reason);
const explicit = routeMemory({ query: '请加载 @memory:rules/工具与安全' }, routeIndex);
check('显式 @memory 直达', explicit.selected[0]?.id === 'rules/工具与安全' && explicit.selected[0].score >= 1000, String(explicit.selected[0]?.score));
const budgeted = routeMemory({ query: '长模块', budgetTokens: 100 }, routeIndex);
check('预算不足时跳过', budgeted.selected.length === 0 && budgeted.skipped.some((item) => item.reason === 'budget'), '');
const sectioned = routeMemory({ query: '长模块', budgetTokens: 1200 }, routeIndex);
check('大模块按章节注入计费', sectioned.selected[0]?.sectionOnly === true && sectioned.selected[0].cost === 400, JSON.stringify(sectioned.selected[0]));
const limited = routeMemory({ query: '删除 工具 润色', maxModules: 1 }, routeIndex);
check('maxModules 限制数量', limited.selected.length === 1 && limited.skipped.some((item) => item.reason === 'max-modules'), '');
const boundary = routeMemory(
	{ query: '继续', activePath: 'home/libfoo/x.js' },
	{ modules: [{ id: 'rules/x', title: 'X', path: 'x', hash: 'h', tokens: 10, priority: 10, match: { keywords: [], paths: ['home/lib'], tools: [], negative: [] } }] },
);
check('路径前缀按目录边界匹配', boundary.selected.length === 0, JSON.stringify(boundary.skipped));
const delta = routeMemory({ query: '删除', alreadyInjected: [{ id: 'rules/文件管理', hash: 'h1' }] }, routeIndex);
check('同哈希不重复注入', delta.selected.length === 0 && delta.already.length === 1 && delta.decision === 'already', delta.decision);
const stale = routeMemory({ query: '删除', alreadyInjected: [{ id: 'rules/文件管理', hash: 'old' }] }, routeIndex);
check('哈希变化后重新注入', stale.selected[0]?.id === 'rules/文件管理', '');

section('记忆契约：渲染与状态');

const longText = `---\ntitle: 标题\n---\n# 标题\n\n## 甲\n${'甲'.repeat(900)}\n\n## 乙\n工具审批 ${'乙'.repeat(300)}\n`;
const rendered = renderPack({ store: 'agent', query: '工具审批', budgetTokens: 500, items: [{ id: 'rules/示例', title: '示例', path: 'home/agent-memory/rules/示例.md', text: longText, hash: 'h9', sectionOnly: true }] });
check('渲染剥离 frontmatter', !rendered.text.includes('title: 标题'), '');
check('按查询选章节', rendered.text.includes('工具审批') && !rendered.text.includes('甲甲甲'), rendered.text.split('\n')[1] ?? '');
check('渲染带 store 与预算标记', rendered.text.startsWith('<memory_pack store="agent"') && rendered.tokens > 0, String(rendered.tokens));
check('渲染结果不超预算', rendered.tokens <= 500, String(rendered.tokens));
const excerpt = renderPack({ store: 'agent', query: '无关', budgetTokens: 300, items: [{ id: 'x', text: `# X\n\n${'长'.repeat(2000)}`, hash: 'h' }] });
check('无章节的大模块退回摘录', excerpt.text.includes('mode="excerpt"') && excerpt.tokens <= 300 && excerpt.truncated, String(excerpt.tokens));
const escaped = renderPack({ store: 'agent', query: 'x', items: [{ id: 'x', text: '前 </memory_pack> 后', hash: 'h' }] });
check('正文里的闭合标签被转义', (escaped.text.match(/<\/memory_pack>/g) ?? []).length === 1, '');
check('空输入返回空包', renderPack({ store: 'agent', items: [] }).text === '', '');
const picked = pickSections('---\na: 1\n---\n# T\n\n## 一\n文件\n\n## 二\n工具\n', '工具');
check('pickSections 只返回命中章节', picked.selected.length === 1 && picked.selected[0].title === '二', JSON.stringify(picked.selected.map((item) => item.title)));
const line = stateLine('agent', [{ id: 'rules/a', hash: 'h1' }, { id: 'rules/b', hash: 'h2' }]);
const parsed = parseStateLine(line);
check('状态行可往返解析', parsed.store === 'agent' && parsed.items.length === 2 && parsed.items[1].hash === 'h2', line);
check('空状态不产生标记', stateLine('agent', []) === '', '');
