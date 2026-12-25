// 内核集成测试（Node，无需 Obsidian）。obsidian 由 tests/obsidian-stub.ts 顶替。
// 这些用例固化内核纯逻辑契约；改 src/kernel/** 后必须保持全绿。
import { blankComments } from "../src/kernel/js-scan";
import {
	SIDEBAR_POSITIONS,
	DEFAULT_SIDEBAR_POSITION,
	normalizeSidebarPosition,
	sidebarViewType,
	sidebarPositionFromViewType,
} from "../src/kernel/sidebar-positions";
import {
	setLayoutMetrics,
	autoLayout,
	overlaps,
	resolveCollisions,
	autoPack,
	nextSlot,
	clampRect,
} from "../src/kernel/layout";
import { SpaceNavigator } from "../src/kernel/navigate";
import type { KernelPlugin } from "../src/kernel/types";

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
	if (ok) {
		passed++;
	} else {
		failed++;
		console.error(`✗ ${name}${detail === undefined ? "" : ` → ${JSON.stringify(detail)}`}`);
	}
}

// ---- sidebar-positions：6 个位置、归一化、view type 往返 ----
check("侧栏位置共 6 个", SIDEBAR_POSITIONS.length === 6, SIDEBAR_POSITIONS);
check("非法位置回落到默认", normalizeSidebarPosition("bogus") === DEFAULT_SIDEBAR_POSITION);
check("合法位置原样", normalizeSidebarPosition("left-bottom") === "left-bottom");
for (const pos of SIDEBAR_POSITIONS) {
	const vt = sidebarViewType(pos);
	check(`view type 往返：${pos}`, sidebarPositionFromViewType(vt) === pos, vt);
}
check("非侧栏 view type 返回 null", sidebarPositionFromViewType("space-runtime-main") === null);

// ---- js-scan：长度必须严格 1:1 ----
const samples = [
	"const r=/([^\\/]+|\\/)\\/*$/;",
	"// 注释\nx=1;",
	'/* block */ const s="//not";',
	"`t ${x/*y*/}`",
	"{}/2; // import z from 'w'",
];
for (const s of samples) {
	check(`blankComments 长度 1:1：${JSON.stringify(s.slice(0, 20))}`, blankComments(s).length === s.length);
}
check("注释里的 import 被抹白", !blankComments("// import x from 'y'\n").includes("import x"));

// ---- layout：网格数学不产生重叠 / 不丢 key ----
setLayoutMetrics({ gap: 8, padding: 8 });
const ids = ["a", "b", "c", "d", "e"];
const layout = autoLayout("main", ids);
check("autoLayout 覆盖全部 id", ids.every((id) => id in layout), Object.keys(layout));
const rectA = layout["a"]!;
const rectB = layout["b"]!;
check("overlaps 对自身为真", overlaps(rectA, rectA));
check("overlaps 对不同摆放为假", !overlaps(rectA, rectB));
check("clampRect 尺寸为正", clampRect("main", { x: -5, y: -5, w: 0, h: 0 }).w > 0);
check("nextSlot 返回合法 rect", (() => {
	const slot = nextSlot("main", layout);
	return Number.isFinite(slot.x) && Number.isFinite(slot.y) && slot.w > 0 && slot.h > 0;
})());

// resolveCollisions：把某块移到与其它块重叠的位置后，结果无重叠
const packed = autoPack("main", {
	...layout,
	a: { x: 0, y: 0, w: 6, h: 4 },
	b: { x: 0, y: 0, w: 6, h: 4 },
});
const values = Object.values(packed);
let anyOverlap = false;
for (let i = 0; i < values.length; i++) {
	for (let j = i + 1; j < values.length; j++) {
		if (overlaps(values[i]!, values[j]!)) anyOverlap = true;
	}
}
check("autoPack 结果无重叠", !anyOverlap);
check("autoPack 保留全部 key", ids.every((id) => id in packed));
const resolved = resolveCollisions("main", { ...layout, b: { ...rectA } }, "b");
check("resolveCollisions 保留 key", ids.every((id) => id in resolved));

// ---- navigate：空间切换事件 ----
const fakePlugin = { settings: { lastSpace: "home" }, saveSettings: async (): Promise<void> => undefined } as unknown as KernelPlugin;
const nav = new SpaceNavigator(fakePlugin, "home");
const seen: string[] = [];
const off = nav.onChange((id) => seen.push(id));
await nav.navigate("work");
await nav.navigate("work");
await nav.navigate("home");
off();
check("navigator.current 正确", nav.current() === "home", nav.current());
check("同一空间不重复触发，切换触发", seen.join(",") === "work,home", seen);

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
