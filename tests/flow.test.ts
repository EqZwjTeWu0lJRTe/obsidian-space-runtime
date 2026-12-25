// 流式布局纯函数（Node，无需 Obsidian）。
import {
	clampHeightPx,
	clampSpan,
	flowDefaultSpan,
	flowFromGrid,
	flowHeight,
	flowMinHeight,
	moveInOrder,
	normalizeFlow,
	setFlowItem,
} from "../src/kernel/flow";

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
	if (ok) passed++;
	else {
		failed++;
		console.error(`✗ ${name}${detail === undefined ? "" : ` → ${JSON.stringify(detail)}`}`);
	}
}
function eq(name: string, actual: unknown, expected: unknown): void {
	check(`${name}（期望 ${JSON.stringify(expected)}）`, JSON.stringify(actual) === JSON.stringify(expected), actual);
}

const visible = ["a", "b", "c"];

// ---- 默认跨度 / clamp ----
eq("12 列默认半宽", flowDefaultSpan(12), 6);
eq("6 列默认半宽", flowDefaultSpan(6), 3);
eq("跨度下限", clampSpan(0, 12), 1);
eq("跨度上限", clampSpan(99, 12), 12);
eq("非数字回落默认", clampSpan(Number.NaN, 12), 6);

// ---- normalizeFlow ----
const norm = normalizeFlow(
	{ order: ["b", "x", "b"], meta: { b: { colSpan: 3, rowSpan: 2, height: "fixed" } } },
	visible,
	{ cols: 12 },
);
eq("去重并过滤不可见项", norm.order, ["b", "a", "c"]);
eq("补齐缺失项默认半宽", norm.meta.a, { colSpan: 6 });
eq("保留合法 rowSpan/height", norm.meta.b, { colSpan: 3, rowSpan: 2, height: "fixed" });
eq("过滤非法 rowSpan", normalizeFlow({ order: ["a"], meta: { a: { rowSpan: 1 } } }, ["a"], { cols: 12 }).meta.a, {
	colSpan: 6,
});

// ---- flowFromGrid：先 y 后 x ----
const fromGrid = flowFromGrid(
	{ a: { x: 6, y: 0, w: 6, h: 3 }, b: { x: 0, y: 0, w: 4, h: 3 }, c: { x: 0, y: 4, w: 12, h: 2 } },
	["a", "b", "c"],
	{ cols: 12 },
);
eq("按 y/x 生成顺序", fromGrid.order, ["b", "a", "c"]);
eq("w → colSpan", fromGrid.meta.c, { colSpan: 12 });

// ---- moveInOrder ----
eq("前移", moveInOrder(["a", "b", "c"], "c", 0), ["c", "a", "b"]);
eq("后移", moveInOrder(["a", "b", "c"], "a", 2), ["b", "c", "a"]);
eq("越界 clamp", moveInOrder(["a", "b"], "a", 99), ["b", "a"]);

// ---- setFlowItem ----
const base = normalizeFlow(undefined, visible, { cols: 12 });
const wider = setFlowItem(base, "a", { colSpan: 99 }, 12);
eq("setFlowItem clamp 跨度", wider.meta.a, { colSpan: 12 });
eq("setFlowItem 不改顺序", wider.order, base.order);
const fixed = setFlowItem(base, "a", { rowSpan: 4, height: "fixed" }, 12);
eq("rowSpan 生成最小高度", flowMinHeight(fixed.meta.a), "216px");
eq("auto 高度无最小高度", flowMinHeight(base.meta.a), "");

// ---- 手动高度 heightPx ----
eq("高度下限", clampHeightPx(10), 160);
eq("高度上限", clampHeightPx(99999), 4000);
eq("非数字高度返回 undefined", clampHeightPx(Number.NaN), undefined);

const tall = normalizeFlow({ order: ["a"], meta: { a: { colSpan: 6, heightPx: 500 } } }, ["a"], { cols: 12 });
eq("保留 heightPx", tall.meta.a, { colSpan: 6, heightPx: 500 });
eq("有 heightPx 时不写最小高度", flowMinHeight(tall.meta.a), "");
eq("flowHeight 输出固定像素", flowHeight(tall.meta.a), "500px");
eq("setFlowItem clamp 高度", setFlowItem(base, "a", { heightPx: 9999 }, 12).meta.a.heightPx, 4000);
eq("setFlowItem 清理非法高度", setFlowItem(base, "a", { heightPx: Number.NaN }, 12).meta.a.heightPx, undefined);

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
