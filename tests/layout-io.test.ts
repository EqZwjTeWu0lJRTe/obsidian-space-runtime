// 布局导入/导出（纯逻辑）。
import { buildLayoutExport, parseLayoutImport, LAYOUT_EXPORT_VERSION } from "../src/kernel/layout-io";

let failed = 0;
let passed = 0;
function ok(name: string, cond: boolean, detail?: unknown): void {
	if (cond) passed++;
	else {
		failed++;
		console.error(`✗ ${name}${detail === undefined ? "" : ` → ${JSON.stringify(detail)}`}`);
	}
}
function eq(name: string, actual: unknown, expected: unknown): void {
	ok(`${name}（期望 ${JSON.stringify(expected)}）`, JSON.stringify(actual) === JSON.stringify(expected), actual);
}
function throws(name: string, fn: () => void): void {
	let threw = false;
	try {
		fn();
	} catch {
		threw = true;
	}
	ok(name, threw);
}

// ---- 导出 ----
const meta = {
	layout: { a: { x: 0, y: 0, w: 6, h: 4 } },
	names: { a: "甲" },
	hidden: ["z"],
	sidebar: { widgets: ["s1"], active: 0 },
};
const exported = buildLayoutExport("home", meta as never);
eq("导出 version", exported.version, LAYOUT_EXPORT_VERSION);
eq("导出 space", exported.space, "home");
eq("导出 layout", exported.layout, meta.layout);
eq("导出 names", exported.names, meta.names);
eq("导出 hidden 拷贝", exported.hidden, ["z"]);
ok("导出 hidden 非同一引用", exported.hidden !== (meta.hidden as string[]));
const empty = buildLayoutExport("x", {} as never);
eq("空 meta layout", empty.layout, {});
eq("空 meta hidden", empty.hidden, []);
eq("空 meta sidebar", empty.sidebar, null);

// ---- 导入解析 ----
const good = parseLayoutImport(
	JSON.stringify({
		version: 1,
		layout: { a: { x: 1, y: 2, w: 3, h: 4 }, bad: { x: 0, y: 0, w: 0, h: 5 }, missing: { x: 1 } },
		names: { a: "甲", n: 5 },
		hidden: ["h1", 7],
		sidebar: { widget: "s" },
	}),
);
eq("导入 layout 保留合法项", good.layout, { a: { x: 1, y: 2, w: 3, h: 4 } });
eq("导入 names 过滤非字符串", good.names, { a: "甲" });
eq("导入 hidden 过滤非字符串", good.hidden, ["h1"]);
eq("导入 sidebar", good.sidebar, { widget: "s" });

// ---- v2：flow 模式导出/导入 ----
const flowMeta = {
	layoutMode: "flow" as const,
	flowLayout: {
		order: ["a", "b"],
		meta: { a: { colSpan: 8, rowSpan: 2, height: "fixed" as const }, b: { colSpan: 99 } },
	},
	names: {},
	hidden: [],
};
const flowExport = buildLayoutExport("f", flowMeta as never);
eq("导出 mode", flowExport.mode, "flow");
eq("导出 flow", flowExport.flow, {
	order: ["a", "b"],
	meta: { a: { colSpan: 8, rowSpan: 2, height: "fixed" }, b: { colSpan: 99 } },
});
const flowBack = parseLayoutImport(JSON.stringify(flowExport));
eq("导入 mode", flowBack.mode, "flow");
eq("导入 flow 并 clamp span", flowBack.flow, {
	order: ["a", "b"],
	meta: { a: { colSpan: 8, rowSpan: 2, height: "fixed" }, b: { colSpan: 12 } },
});
const gridWithFlow = parseLayoutImport(
	JSON.stringify({ version: 2, layout: { a: { x: 0, y: 0, w: 6, h: 3 } }, mode: "grid", flow: { order: ["a"] } }),
);
eq("grid 仍保留休眠 flow", gridWithFlow.flow, { order: ["a"], meta: {} });
const withHeight = parseLayoutImport(
	JSON.stringify({ flow: { order: ["a", "b"], meta: { a: { heightPx: 50 }, b: { heightPx: 9999 } } } }),
);
eq("导入 heightPx 下限 clamp", withHeight.flow?.meta.a, { heightPx: 160 });
eq("导入 heightPx 上限 clamp", withHeight.flow?.meta.b, { heightPx: 4000 });

const bare = parseLayoutImport(JSON.stringify({}));
eq("空对象 layout", bare.layout, {});
eq("空对象 hidden", bare.hidden, []);
ok("空对象无 sidebar", bare.sidebar === undefined);

throws("非法 JSON 抛错", () => parseLayoutImport("{not json"));
throws("顶层数组抛错", () => parseLayoutImport("[]"));
throws("layout 非对象抛错", () => parseLayoutImport(JSON.stringify({ layout: [] })));

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
