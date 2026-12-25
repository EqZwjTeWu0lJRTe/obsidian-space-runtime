// @ 菜单的元信息归一化 / 分类。
import { normalizeWidgetMeta, groupByCategory, DEFAULT_CATEGORY } from "../src/kernel/widget-meta";
import type { WidgetDefinition } from "../src/kernel/types";

let failed = 0;
let passed = 0;
function eq(name: string, actual: unknown, expected: unknown): void {
	if (JSON.stringify(actual) === JSON.stringify(expected)) passed++;
	else {
		failed++;
		console.error(`✗ ${name}: 期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`);
	}
}
const def = (over: Partial<WidgetDefinition> = {}): WidgetDefinition => ({ mount() {}, ...over });

eq("完整 meta", normalizeWidgetMeta(def({ id: "x", meta: { name: "番茄钟", category: "效率", previewType: "clock" } }), "x"), {
	name: "番茄钟",
	category: "效率",
	previewType: "clock",
});
eq("name 回退 def.name", normalizeWidgetMeta(def({ name: "计数器" }), "counter").name, "计数器");
eq("name 回退 id", normalizeWidgetMeta(def({}), "list").name, "list");
eq("分类默认", normalizeWidgetMeta(def({}), "x").category, DEFAULT_CATEGORY);
eq("空白分类回退默认", normalizeWidgetMeta(def({ meta: { category: "   " } }), "x").category, DEFAULT_CATEGORY);
eq("未知 preview 回退 text", normalizeWidgetMeta(def({ meta: { previewType: "bogus" as never } }), "x").previewType, "text");
eq("已知 preview 保留", normalizeWidgetMeta(def({ meta: { previewType: "table" } }), "x").previewType, "table");

const item = (name: string, category: string) => ({
	meta: { name, category, previewType: "text" as const },
});
const groups = groupByCategory([
	item("a", "数据"),
	item("b", DEFAULT_CATEGORY),
	item("c", "效率"),
	item("d", "数据"),
]);
eq("分类分组顺序（其他置底）", groups.map((g) => g.category), ["数据", "效率", DEFAULT_CATEGORY]);
eq("分组内容", groups[0]!.items.length, 2);

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
