// 记忆语义重排：配置、触发条件、融合规则、影子/注入两种模式与 Ollama 客户端。
// 全部使用内存索引，不联网、不读真实记忆文件。

import { planMemoryPack } from '../../lib/memory-contract/pipeline.js';
import {
	buildSemanticQuery,
	cosine,
	fuseRanked,
	moduleCard,
	needsSemantic,
	resolveSemantic,
} from '../../lib/memory-contract/semantic.js';
import { createOllamaEmbedder } from '../../lib/memory-contract/embed-ollama.js';
import { check, section } from './_harness.mjs';

const index = {
	version: 1,
	store: 'claude',
	root: '.claude/memory',
	sourceHash: 'fnv1a:test',
	modules: [
		{
			id: 'rules/归档',
			path: '.claude/memory/rules/归档.md',
			title: '归档',
			summary: '移动与归档',
			headings: ['归档流程'],
			match: { keywords: ['归档'], triggers: ['归档'], paths: [], declaredPaths: [], tools: [], negative: [] },
			priority: 10,
			always: false,
			chars: 40,
			tokens: 30,
			hash: 'fnv1a:a',
			updated: '2026-11-03',
		},
		{
			id: 'rules/滚动',
			path: '.claude/memory/rules/滚动.md',
			title: '滚动',
			summary: '自动向下滚动',
			headings: ['流式渲染'],
			match: { keywords: ['滚动'], triggers: ['滚动'], paths: [], declaredPaths: [], tools: [], negative: [] },
			priority: 10,
			always: false,
			chars: 40,
			tokens: 30,
			hash: 'fnv1a:b',
			updated: '2026-11-03',
		},
	],
};

function fakeEmbed(overrides = {}) {
	return async ({ query, cards }) => ({
		query: [1, 0, 0],
		modules: new Map(
			(cards ?? []).map((card) => [card.id, overrides[card.id] ?? (card.id === 'rules/滚动' ? [0.99, 0.01, 0] : [0.2, 0.98, 0])]),
		),
	});
}

section('语义配置');

{
	const config = resolveSemantic();
	check('默认 shadow', config.mode === 'shadow', config.mode);
	check('默认启用', config.enabled === true);
	check('默认模型', config.model === 'bge-m3:latest', config.model);

	const clamped = resolveSemantic({
		mode: 'weird',
		timeoutMs: 10,
		alpha: 5,
		minSimilarity: -1,
		introduceSimilarity: 2,
		trigger: { topScoreBelow: 0, scoreGapBelow: -3, shortQueryChars: 0 },
	});
	check('未知模式回落 shadow', clamped.mode === 'shadow', clamped.mode);
	check('超时下限 200', clamped.timeoutMs === 200, clamped.timeoutMs);
	check('alpha 上限 1', clamped.alpha === 1, clamped.alpha);
	check('相似度下限 0', clamped.minSimilarity === 0, clamped.minSimilarity);
	check('引入阈值上限 1', clamped.introduceSimilarity === 1, clamped.introduceSimilarity);
	check('触发阈值收敛', clamped.trigger.topScoreBelow === 1 && clamped.trigger.scoreGapBelow === 0 && clamped.trigger.shortQueryChars === 1);

	check('enabled=false 生效', resolveSemantic({ enabled: false }).enabled === false);
}

section('语义查询文本');

{
	const long = '目前会话中根据用户输入自动嵌入规则的依据是什么';
	check('正常长度不带上下文', buildSemanticQuery(long, ['上一轮'], 12) === long);
	check('短追问拼接最近两轮', buildSemanticQuery('继续', ['第一轮', '第二轮', '第三轮'], 12) === '第二轮；第三轮；继续');
	check(
		'连续短追问保留更早的话题',
		buildSemanticQuery('感觉还是不太对', ['引入 DAG 约束工具执行顺序', '继续', '做吧'], 12) === '引入 DAG 约束工具执行顺序；感觉还是不太对',
	);
	check('没有历史时保留原句', buildSemanticQuery('做吧', [], 12) === '做吧');
	check('空提示返回空串', buildSemanticQuery('   ', ['上一轮']) === '');
}

section('语义触发条件');

{
	const base = { semantic: { mode: 'shadow' } };
	check('关闭时不触发', needsSemantic({ prompt: '归档', route: { selected: [] }, semantic: { mode: 'off' } }).needed === false);
	check('空路由触发', needsSemantic({ prompt: '归档', route: { selected: [], already: [] }, ...base }).reason === 'empty');
	check('已注入不触发', needsSemantic({ prompt: '归档', route: { selected: [], already: [{ id: 'x' }] }, ...base }).reason === 'already');
	check(
		'高分且差距大不触发',
		needsSemantic({ prompt: '把日记笔记归档到历史目录', route: { selected: [{ score: 30 }, { score: 18 }] }, ...base }).reason === 'confident',
	);
	check(
		'低分触发',
		needsSemantic({ prompt: '整理一下这个内容', route: { selected: [{ score: 5 }] }, ...base }).reason === 'low-top',
	);
	check(
		'前两名接近触发',
		needsSemantic({ prompt: '整理一下这个内容', route: { selected: [{ score: 25 }, { score: 23 }] }, ...base }).reason === 'close-gap',
	);
	check(
		'短追问触发',
		needsSemantic({ prompt: '继续', route: { selected: [{ score: 30 }] }, ...base }).reason === 'short-query',
	);
}

section('余弦与模块卡片');

{
	check('同向量为 1', Math.abs(cosine([1, 2], [1, 2]) - 1) < 1e-9);
	check('正交为 0', cosine([1, 0], [0, 1]) === 0);
	check('长度不一致为 0', cosine([1], [1, 2]) === 0);
	const card = moduleCard(index.modules[0]);
	check('卡片含标题与摘要', card.includes('归档') && card.includes('移动与归档'), card);
}

section('融合规则');

{
	const ranked = [{ id: 'rules/归档', title: '归档', path: 'a', hash: 'a', tokens: 30, priority: 10, score: 4, reason: 'keyword:归档' }];
	const scores = new Map([['rules/归档', 0.9], ['rules/滚动', 0.99]]);
	const fused = fuseRanked({ ranked, index, scores, semantic: { mode: 'inject' } });
	const byId = new Map(fused.ranked.map((item) => [item.id, item]));
	check('已有候选得到语义加分', byId.get('rules/归档').score > 4, String(byId.get('rules/归档').score));
	check('单一弱候选时允许引入', fused.introduced.includes('rules/滚动'), JSON.stringify(fused.introduced));
	check('引入分数受词面最高分约束', byId.get('rules/滚动').score <= 10, String(byId.get('rules/滚动').score));

	const blocked = fuseRanked({
		ranked,
		index,
		scores,
		semantic: { mode: 'inject' },
		blocked: new Set(['rules/滚动']),
	});
	check('负向模块不被引入', !blocked.introduced.includes('rules/滚动'), JSON.stringify(blocked.introduced));
}

section('记忆包：shadow 与 inject');

{
	const readText = async (rel) => `# ${rel}\n\n正文`;
	const shadow = await planMemoryPack({
		store: 'claude',
		mode: 'inject',
		query: '归档',
		index,
		readText,
		semantic: { mode: 'shadow' },
		embed: fakeEmbed(),
	});
	check('shadow 仍注入词面结果', shadow.selected.join(',') === 'rules/归档', shadow.selected.join(','));
	check('shadow 记录语义结果', shadow.semantic?.shadow?.join(',') === 'rules/滚动,rules/归档', JSON.stringify(shadow.semantic?.shadow));
	check('shadow 包内不含语义引入模块', !shadow.pack.text.includes('滚动.md'), shadow.pack.text.slice(0, 80));

	const inject = await planMemoryPack({
		store: 'claude',
		mode: 'inject',
		query: '归档',
		index,
		readText,
		semantic: { mode: 'inject' },
		embed: fakeEmbed(),
	});
	check('inject 采用融合结果', inject.selected.includes('rules/滚动') && inject.selected.includes('rules/归档'), inject.selected.join(','));
	check('inject 状态为 ok', inject.semantic?.status === 'ok', inject.semantic?.status);

	const noLexical = await planMemoryPack({
		store: 'claude',
		mode: 'inject',
		query: '真实测试一下',
		index,
		readText,
		semantic: { mode: 'inject' },
		embed: fakeEmbed(),
	});
	check('空词面时可只靠语义引入', noLexical.selected.includes('rules/滚动'), noLexical.selected.join(','));
}

section('记忆包：短追问沿用最近两轮');

{
	const follow = await planMemoryPack({
		store: 'claude',
		mode: 'inject',
		query: '继续',
		index,
		readText: async () => '正文',
		semantic: { mode: 'off' },
		recentPrompts: ['把笔记滚动到最新位置'],
	});
	check('短追问可借用最近一轮命中模块', follow.selected.includes('rules/滚动'), follow.selected.join(','));
	check('记录最近上下文已应用', follow.recent?.applied === true, JSON.stringify(follow.recent));

	const already = await planMemoryPack({
		store: 'claude',
		mode: 'inject',
		query: '继续',
		index,
		readText: async () => '正文',
		semantic: { mode: 'off' },
		recentPrompts: ['把笔记滚动到最新位置'],
		alreadyInjected: new Map([['rules/滚动', 'fnv1a:b']]),
	});
	check('最近上下文命中已注入模块时不重复注入', already.selected.length === 0, already.selected.join(','));
	check('最近上下文命中已注入模块时决策为 already', already.decision === 'already', already.decision);
	check('仍记录最近上下文已应用', already.recent?.applied === true, JSON.stringify(already.recent));

	const noRecent = await planMemoryPack({
		store: 'claude',
		mode: 'inject',
		query: '继续',
		index,
		readText: async () => '正文',
		semantic: { mode: 'off' },
	});
	check('没有最近上下文时保持空', noRecent.selected.length === 0, noRecent.selected.join(','));
}

section('记忆包：降级');

{
	const broken = await planMemoryPack({
		store: 'claude',
		mode: 'inject',
		query: '归档',
		index,
		readText: async () => '正文',
		semantic: { mode: 'inject' },
		embed: async () => {
			throw new Error('timeout');
		},
	});
	check('嵌入失败退回词面结果', broken.selected.join(',') === 'rules/归档', broken.selected.join(','));
	check('嵌入失败记录 error', broken.semantic?.status === 'error' && broken.semantic?.reason === 'embed-error', JSON.stringify(broken.semantic));

	const unavailable = await planMemoryPack({
		store: 'claude',
		mode: 'inject',
		query: '归档',
		index,
		readText: async () => '正文',
		semantic: { mode: 'inject' },
	});
	check('未提供 embed 时退回词面', unavailable.selected.join(',') === 'rules/归档', unavailable.selected.join(','));
	check('未提供 embed 记录 unavailable', unavailable.semantic?.status === 'unavailable', unavailable.semantic?.status);
}

section('Ollama 客户端');

{
	let captured = null;
	const fetchImpl = async (url, options) => {
		captured = { url, options };
		return { ok: true, status: 200, json: async () => ({ embeddings: [[1, 0], [0, 1]] }) };
	};
	const embed = createOllamaEmbedder({
		endpoint: 'http://127.0.0.1:11434/',
		model: 'bge-m3:latest',
		timeoutMs: 500,
		fetchImpl,
	});
	const vectors = await embed(['甲', '乙']);
	check('请求地址正确', captured.url === 'http://127.0.0.1:11434/api/embed', captured.url);
	check('请求包含模型与批量输入', captured.options.body.includes('bge-m3:latest') && captured.options.body.includes('甲'), captured.options.body);
	check('返回批量向量', vectors.length === 2 && vectors[1][1] === 1, JSON.stringify(vectors));

	const badShape = createOllamaEmbedder({ fetchImpl: async () => ({ ok: true, json: async () => ({ embeddings: [[1]] }) }) });
	let shapeError = '';
	try {
		await badShape(['甲', '乙']);
	} catch (error) {
		shapeError = String(error.message);
	}
	check('数量不匹配抛错', shapeError.includes('数量不匹配'), shapeError);

	const badStatus = createOllamaEmbedder({ fetchImpl: async () => ({ ok: false, status: 503 }) });
	let statusError = '';
	try {
		await badStatus(['甲']);
	} catch (error) {
		statusError = String(error.message);
	}
	check('非 2xx 抛错', statusError.includes('503'), statusError);
}
