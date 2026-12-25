// 任务计划图：把 task_start 的计划规范化成轻量 DAG，并提供就绪 / 阻塞 / 拓扑排序等纯函数。
// 状态只在这里改；生命周期负责拦截与落盘，checkpoint 负责计划文件镜像。

import { flat } from './text.js';

export const PLAN_NODE_LIMIT = 8;
export const PLAN_TEXT_LIMIT = 160;
export const PLAN_VERSION = 2;

const ID_RE = /^[A-Za-z0-9._-]+$/;
const STATUSES = new Set(['pending', 'active', 'done', 'skipped']);
const DEP_SPLIT = /[,，;；\s]+/;

function sourceNodes(input) {
	if (Array.isArray(input)) return { list: input, objectMode: input.some((item) => item && typeof item === 'object') };
	if (input && typeof input === 'object') {
		if (Array.isArray(input.nodes)) {
			return { list: input.nodes, objectMode: input.nodes.some((item) => item && typeof item === 'object') };
		}
		if (Array.isArray(input.steps)) {
			return { list: input.steps, objectMode: input.steps.some((item) => item && typeof item === 'object') };
		}
	}
	const text = String(input ?? '').trim();
	return {
		list: text ? text.split(/[；;\n]/).map((item) => item.trim()).filter(Boolean) : [],
		objectMode: false,
	};
}

function textOf(value) {
	return flat(String(value ?? ''), PLAN_TEXT_LIMIT);
}

function cleanId(value, fallback) {
	const text = String(value ?? '').trim();
	if (text && ID_RE.test(text) && text.length <= 40) return text;
	return fallback;
}

function depList(value) {
	const raw = Array.isArray(value) ? value : String(value ?? '').split(DEP_SPLIT);
	const out = [];
	for (const item of raw) {
		const text = String(item ?? '').trim();
		if (text && !out.includes(text)) out.push(text);
	}
	return out;
}

function nodeOrder(nodes) {
	return nodes.map((node) => `${node.id} ${node.text}`).join(' → ');
}

/** Kahn 拓扑排序；有环时再找一条具体的环路径，方便回给模型。 */
export function topoOrder(nodes = []) {
	const list = Array.isArray(nodes) ? nodes : [];
	const byId = new Map(list.map((node) => [node.id, node]));
	const indegree = new Map();
	const children = new Map();
	for (const node of list) {
		indegree.set(node.id, 0);
		children.set(node.id, []);
	}
	for (const node of list) {
		for (const dep of node.dependsOn ?? []) {
			if (!byId.has(dep)) continue;
			indegree.set(node.id, (indegree.get(node.id) || 0) + 1);
			children.get(dep).push(node.id);
		}
	}
	const queue = list.filter((node) => (indegree.get(node.id) || 0) === 0).map((node) => node.id);
	const order = [];
	while (queue.length) {
		const id = queue.shift();
		order.push(id);
		for (const child of children.get(id) ?? []) {
			const next = (indegree.get(child) || 0) - 1;
			indegree.set(child, next);
			if (next === 0) queue.push(child);
		}
	}
	if (order.length === list.length) return { ok: true, order, cycle: [] };

	// 只检查剩下未入队的节点：从任一节点沿未满足的依赖回溯，找到重复点即为环。
	const remaining = new Set(list.map((node) => node.id).filter((id) => !order.includes(id)));
	const trail = [];
	const active = new Set();
	const findCycle = (id) => {
		if (active.has(id)) {
			const at = trail.indexOf(id);
			return trail.slice(at >= 0 ? at : 0).concat(id);
		}
		if (!remaining.has(id)) return null;
		active.add(id);
		trail.push(id);
		for (const dep of byId.get(id)?.dependsOn ?? []) {
			if (!remaining.has(dep)) continue;
			const cycle = findCycle(dep);
			if (cycle) return cycle;
		}
		active.delete(id);
		trail.pop();
		return null;
	};
	let cycle = [];
	for (const id of remaining) {
		cycle = findCycle(id);
		if (cycle) break;
	}
	return { ok: false, order, cycle };
}

export function readyIds(graph) {
	if (!graph?.nodes?.length) return [];
	return graph.nodes
		.filter((node) => node.status === 'pending' && depsDone(graph, node))
		.map((node) => node.id);
}

export function blockedIds(graph) {
	if (!graph?.nodes?.length) return [];
	return graph.nodes
		.filter((node) => node.status === 'pending' && !depsDone(graph, node))
		.map((node) => node.id);
}

function depsDone(graph, node) {
	const byId = new Map(graph.nodes.map((item) => [item.id, item]));
	return (node.dependsOn ?? []).every((dep) => {
		const target = byId.get(dep);
		return !target || target.status === 'done' || target.status === 'skipped';
	});
}

export function isPlanComplete(graph) {
	return Boolean(graph?.nodes?.length) && graph.nodes.every((node) => node.status === 'done' || node.status === 'skipped');
}

export function activeNode(graph) {
	if (!graph?.active) return null;
	return graph.nodes.find((node) => node.id === graph.active) ?? null;
}

function syncActive(graph) {
	const byId = new Map(graph.nodes.map((node) => [node.id, node]));
	for (const node of graph.nodes) {
		if (node.status === 'active' && node.id !== graph.active) node.status = 'pending';
	}
	const active = graph.active ? byId.get(graph.active) : null;
	if (!active || active.status === 'done' || active.status === 'skipped') graph.active = '';
	if (graph.active) byId.get(graph.active).status = 'active';
}

function activateSoleReady(graph) {
	if (graph.active) return;
	const ready = readyIds(graph);
	if (ready.length !== 1) return;
	graph.active = ready[0];
	const node = graph.nodes.find((item) => item.id === ready[0]);
	if (node) node.status = 'active';
}

/**
 * 规范化计划。字符串 / 字符串数组按线性链处理；对象数组按显式 dependsOn 建 DAG。
 * 返回值始终可用；成环或重复 id 时 ok=false 并给出 error。
 */
export function normalizePlan(input, options = {}) {
	const warnings = [];
	const { list, objectMode } = sourceNodes(input);
	const mode = options.mode === 'linear' ? 'linear' : options.mode === 'dag' || objectMode ? 'dag' : 'linear';
	const raw = list.slice(0, PLAN_NODE_LIMIT);
	if (list.length > PLAN_NODE_LIMIT) warnings.push(`计划超过 ${PLAN_NODE_LIMIT} 步，只保留前 ${PLAN_NODE_LIMIT} 步。`);

	const nodes = [];
	const used = new Set();
	raw.forEach((item, index) => {
		const object = item && typeof item === 'object' && !Array.isArray(item) ? item : null;
		const text = textOf(object?.text ?? object?.title ?? object?.step ?? item);
		if (!text) return;
		let id = cleanId(object?.id, `s${index + 1}`);
		if (used.has(id)) {
			const original = id;
			let suffix = 2;
			while (used.has(`${original}-${suffix}`)) suffix += 1;
			id = `${original}-${suffix}`;
			warnings.push(`步骤 id 重复（${original}），已改为 ${id}。`);
		}
		used.add(id);
		const status = object && STATUSES.has(String(object.status ?? '')) ? String(object.status) : 'pending';
		nodes.push({
			id,
			text,
			dependsOn: mode === 'linear' ? [] : depList(object?.dependsOn ?? object?.depends_on ?? object?.deps),
			status: status === 'active' ? 'pending' : status,
			...(object?.skipReason ? { skipReason: flat(String(object.skipReason), 120) } : {}),
		});
	});

	if (mode === 'linear') {
		nodes.forEach((node, index) => {
			node.dependsOn = index > 0 ? [nodes[index - 1].id] : [];
		});
	} else {
		const ids = new Set(nodes.map((node) => node.id));
		for (const node of nodes) {
			const deps = [];
			for (const dep of node.dependsOn) {
				if (!ids.has(dep)) {
					warnings.push(`步骤 ${node.id} 的前置 ${dep} 不存在，已忽略这条依赖。`);
					continue;
				}
				if (dep === node.id) {
					warnings.push(`步骤 ${node.id} 不能依赖自身，已忽略自环。`);
					continue;
				}
				deps.push(dep);
			}
			node.dependsOn = deps;
		}
	}

	const graph = {
		version: PLAN_VERSION,
		mode,
		nodes,
		active: '',
		degraded: mode === 'linear' && objectMode ? 'linear' : '',
		warnings,
		ok: true,
		error: '',
		cycle: [],
	};

	const topo = topoOrder(nodes);
	if (!topo.ok) {
		graph.ok = false;
		graph.cycle = topo.cycle;
		graph.error = `计划依赖成环：${topo.cycle.join(' → ')}。请改掉其中一条依赖后再登记。`;
		return graph;
	}

	const candidate = String(options.active ?? '').trim();
	if (candidate && nodes.some((node) => node.id === candidate && node.status === 'pending')) {
		graph.active = candidate;
	} else {
		for (const node of nodes) {
			if (node.status === 'active') {
				graph.active = node.id;
				break;
			}
		}
	}
	syncActive(graph);
	activateSoleReady(graph);
	return graph;
}

/** 从旧 planItems 建线性链；恢复旧断点时使用。 */
export function graphFromItems(items = [], options = {}) {
	return normalizePlan(Array.isArray(items) ? items : [], { ...options, mode: 'linear' });
}

export function selectStep(graph, stepId) {
	const id = String(stepId ?? '').trim();
	const node = graph?.nodes?.find((item) => item.id === id);
	if (!node) return { ok: false, message: `没有找到步骤 ${id || '（空）'}；可用步骤：${(graph?.nodes ?? []).map((item) => item.id).join('、')}` };
	if (node.status === 'done') return { ok: false, message: `步骤 ${id} 已完成，不需要再选择。` };
	if (node.status === 'skipped') return { ok: false, message: `步骤 ${id} 已跳过，不能再执行。` };
	if (!depsDone(graph, node)) {
		const waiting = (node.dependsOn ?? []).filter((dep) => {
			const target = graph.nodes.find((item) => item.id === dep);
			return target && target.status !== 'done' && target.status !== 'skipped';
		});
		return { ok: false, message: `步骤 ${id} 还有未完成的前置：${waiting.join('、') || '未知'}；先完成或跳过前置。` };
	}
	graph.active = id;
	syncActive(graph);
	return { ok: true, active: id, node };
}

export function markDone(graph, stepId) {
	const id = String(stepId ?? '').trim();
	const node = graph?.nodes?.find((item) => item.id === id);
	if (!node) return { ok: false, message: `没有找到步骤 ${id || '（空）'}。` };
	if (node.status === 'done') return { ok: true, already: true, node };
	if (node.status === 'skipped') return { ok: false, message: `步骤 ${id} 已跳过，不能标记完成。` };
	if (!depsDone(graph, node)) {
		const waiting = (node.dependsOn ?? []).filter((dep) => {
			const target = graph.nodes.find((item) => item.id === dep);
			return target && target.status !== 'done' && target.status !== 'skipped';
		});
		return { ok: false, message: `步骤 ${id} 的前置还没完成：${waiting.join('、') || '未知'}；不能跳过顺序。` };
	}
	node.status = 'done';
	if (graph.active === id) graph.active = '';
	syncActive(graph);
	activateSoleReady(graph);
	return { ok: true, node };
}

export function markSkip(graph, stepId, reason = '') {
	const id = String(stepId ?? '').trim();
	const node = graph?.nodes?.find((item) => item.id === id);
	if (!node) return { ok: false, message: `没有找到步骤 ${id || '（空）'}。` };
	if (node.status === 'done') return { ok: false, message: `步骤 ${id} 已完成，不能改判为跳过。` };
	if (node.status === 'skipped') return { ok: true, already: true, node };
	node.status = 'skipped';
	node.skipReason = flat(String(reason ?? ''), 120);
	if (graph.active === id) graph.active = '';
	syncActive(graph);
	activateSoleReady(graph);
	return { ok: true, node };
}

/** 写操作闸门：返回空串表示放行。 */
export function writeGate(graph) {
	if (!graph?.nodes?.length || isPlanComplete(graph)) return '';
	if (graph.active) return '';
	const ready = readyIds(graph);
	if (ready.length === 1) {
		graph.active = ready[0];
		syncActive(graph);
		return '';
	}
	const labels = (ids) => ids.map((id) => {
		const node = graph.nodes.find((item) => item.id === id);
		return node ? `${id}（${node.text}）` : id;
	}).join('、');
	if (ready.length > 1) {
		return `当前有多个可执行步骤：${labels(ready)}。写操作前先用 plan_select 选择这一步要执行的步骤（step_id 填 id）。`;
	}
	const blocked = blockedIds(graph);
	if (blocked.length) {
		return `当前没有可执行步骤：${labels(blocked)} 都在等待前置。先用 plan_done 完成前置，或 plan_skip 说明跳过原因。`;
	}
	return '';
}

/** 把计划文件里的勾选进度合回图：按 id 对齐，保留 skipped 与 active。 */
export function applyProgress(graph, progressNodes = []) {
	if (!graph?.nodes?.length || !Array.isArray(progressNodes) || !progressNodes.length) return graph;
	const byId = new Map(progressNodes.map((node) => [node.id, node]));
	for (const node of graph.nodes) {
		const progress = byId.get(node.id);
		if (!progress || node.status === 'skipped') continue;
		if (progress.done) node.status = 'done';
		else if (node.status === 'done') node.status = 'pending';
	}
	if (graph.active && graph.nodes.find((node) => node.id === graph.active)?.status !== 'active') {
		graph.active = '';
	}
	syncActive(graph);
	activateSoleReady(graph);
	return graph;
}

export function toPlanItems(graph) {
	return (graph?.nodes ?? []).map((node) => node.text);
}

export function toPlanText(graph) {
	return toPlanItems(graph).join('；');
}

export function planNodeView(graph) {
	if (!graph?.nodes?.length) return [];
	const byId = new Map(graph.nodes.map((node) => [node.id, node]));
	return graph.nodes.map((node) => ({
		id: node.id,
		text: node.text,
		dependsOn: [...(node.dependsOn ?? [])],
		status: node.status,
		...(node.skipReason ? { skipReason: node.skipReason } : {}),
		label: node.status === 'done'
			? `✓ ${node.text}`
			: node.status === 'skipped'
				? `– ${node.text}`
				: node.status === 'active'
					? `▶ ${node.text}`
					: `○ ${node.text}`,
		deps: (node.dependsOn ?? []).map((dep) => {
			const target = byId.get(dep);
			return target ? `${dep} ${target.text}` : dep;
		}),
	}));
}

export function planProgressLine(graph) {
	if (!graph?.nodes?.length) return '';
	const total = graph.nodes.length;
	const done = graph.nodes.filter((node) => node.status === 'done').length;
	const skipped = graph.nodes.filter((node) => node.status === 'skipped').length;
	const active = graph.active ? graph.nodes.find((node) => node.id === graph.active) : null;
	const ready = readyIds(graph);
	return [
		`进度：${done}/${total} 完成${skipped ? `，${skipped} 跳过` : ''}`,
		active ? `当前：${active.id} ${active.text}` : '',
		ready.length ? `可执行：${ready.join('、')}` : '',
	].filter(Boolean).join('；');
}

export { nodeOrder };
