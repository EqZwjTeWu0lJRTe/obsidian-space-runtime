// 自我进化引擎入口：任务收尾触发、手动触发、认知切片与状态快照。
// 具体实现拆在 evolve/ 目录：state 管版本与锁，graph 管双链节点与切片，
// review 管管理者/审查者双层审查，engine 串起触发、回滚与写入。

export {
	buildCognitionSlice,
	forceEvolution,
	getEvolutionSnapshot,
	handleTaskEnd,
	normalizeErrorList,
	normalizeMagnitude,
	refreshOverview,
} from './evolve/engine.js';

export {
	buildOverviewText,
	buildSlice,
	formatGraph,
	LEVEL_TAG,
	linkTarget,
	normalizeNode,
	readGraph,
	serializeNode,
	writeNode,
	writeOverview,
} from './evolve/graph.js';
export {
	classifyErrors,
	DEFAULT_TAXONOMY,
	isCognitionTag,
	loadTaxonomy,
	matchErrorTag,
	saveTaxonomy,
} from './evolve/taxonomy.js';
export { bumpVersion, parseVersion, formatVersion } from './evolve/state.js';
export { cognitionModel, DEFAULT_COGNITION_MODEL, reviewLoop } from './evolve/review.js';
