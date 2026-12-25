// loader 的纯函数与解析契约（Node 集成测试）。
import { resolvePath, moduleCandidates, sidebarWidgets } from "../src/kernel/loader";
import { sanitizeWidgetId } from "../src/kernel/new-widget";
import { parseWidgetConfig } from "../src/kernel/codeblock";

let failed = 0;
let passed = 0;
function eq(name: string, actual: unknown, expected: unknown): void {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (ok) passed++;
	else {
		failed++;
		console.error(`✗ ${name}\n    期望 ${JSON.stringify(expected)}\n    实际 ${JSON.stringify(actual)}`);
	}
}
function ok(name: string, cond: boolean, detail?: unknown): void {
	if (cond) passed++;
	else {
		failed++;
		console.error(`✗ ${name}${detail === undefined ? "" : ` → ${JSON.stringify(detail)}`}`);
	}
}

// ---- resolvePath：相对 / 绝对 / ./ / ../ / // / 越界 ----
eq("相对路径", resolvePath("home", "./lib/x.js"), "home/lib/x.js");
eq("父级回溯", resolvePath("home/spaces/a", "../b/c"), "home/spaces/b/c");
eq("绝对路径去掉前导斜杠", resolvePath("", "/lib/x"), "lib/x");
eq("多级回溯", resolvePath("a/b", "../../c"), "c");
eq("重复斜杠折叠", resolvePath("a", "b//c"), "a/b/c");
eq("回溯越界不报错", resolvePath("a", "../../../x"), "x");
eq("单点被忽略", resolvePath("a", "b/./c"), "a/b/c");

// ---- moduleCandidates：扩展名 / index 候选 ----
eq("无扩展名补 .js 与 index.js", moduleCandidates("home/lib/x"), ["home/lib/x", "home/lib/x.js", "home/lib/x/index.js"]);
eq(".mjs 只试自身", moduleCandidates("a.mjs"), ["a.mjs"]);
eq(".cjs 只试自身", moduleCandidates("a.cjs"), ["a.cjs"]);
eq(".JS 大小写不敏感", moduleCandidates("a/B.JS"), ["a/B.JS"]);
eq("目录式 index", moduleCandidates("a/b"), ["a/b", "a/b.js", "a/b/index.js"]);

// ---- sidebarWidgets：数组优先、单值兜底、空 ----
eq("数组优先", sidebarWidgets({ sidebar: { widgets: ["a", "b"] } }), ["a", "b"]);
eq("单 widget 兜底", sidebarWidgets({ sidebar: { widget: "x" } }), ["x"]);
eq("空数组时用单值", sidebarWidgets({ sidebar: { widgets: [], widget: "y" } }), ["y"]);
eq("无侧栏配置", sidebarWidgets({}), []);

// ---- sanitizeWidgetId ----
eq("去空白换连字符", sanitizeWidgetId("  my widget  "), "my-widget");
eq("去非法文件名字符", sanitizeWidgetId('a/b\\c:d*e?f"g<h>i|j'), "abcdefghij");
eq("去首尾连字符", sanitizeWidgetId("--hello--"), "hello");
eq("连续空白合并", sanitizeWidgetId("a   b"), "a-b");
eq("中文保留", sanitizeWidgetId("地方V"), "地方V");

// ---- parseWidgetConfig ----
eq("id + space", parseWidgetConfig("id: my-widget\nspace: home"), { id: "my-widget", space: "home" });
eq("去引号", parseWidgetConfig('id: "x"\nspace: \'home\''), { id: "x", space: "home" });
eq("跳过注释行", parseWidgetConfig("# note\nid: a"), { id: "a" });
eq("忽略未知键", parseWidgetConfig("foo: bar\nid: a"), { id: "a" });
eq("空输入", parseWidgetConfig(""), {});

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
