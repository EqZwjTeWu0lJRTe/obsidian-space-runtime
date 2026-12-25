// 侧栏绑定条件匹配（纯函数）。
import { matchesSidebarBinding, type SidebarMatchContext } from "../src/kernel/sidebar-match";
import type { SidebarBinding, SidebarCondition } from "../src/kernel/types";

let failed = 0;
let passed = 0;
function ok(name: string, cond: boolean, detail?: unknown): void {
	if (cond) passed++;
	else {
		failed++;
		console.error(`✗ ${name}${detail === undefined ? "" : ` → ${JSON.stringify(detail)}`}`);
	}
}

const ctx = (over: Partial<SidebarMatchContext> = {}): SidebarMatchContext => ({
	activeSpace: "home",
	activeFile: "笔记/日记/2026-10-01.md",
	url: null,
	viewType: "markdown",
	...over,
});
const bind = (conditions: SidebarCondition[]): SidebarBinding => ({ id: "w", space: "home", conditions });
const hit = (conditions: SidebarCondition[], over: Partial<SidebarMatchContext> = {}): boolean =>
	matchesSidebarBinding(bind(conditions), ctx(over));

ok("空条件 = 总是命中", hit([]));
ok("always 命中", hit([{ type: "always" }]));

ok("space 命中", hit([{ type: "space", value: "home" }]));
ok("space 不命中", !hit([{ type: "space", value: "work" }]));
ok("space 空值不命中", !hit([{ type: "space", value: "" }]));

ok("file 全路径命中", hit([{ type: "file", value: "笔记/日记/2026-10-01.md" }]));
ok("file 省略 .md 命中", hit([{ type: "file", value: "笔记/日记/2026-10-01" }]));
ok("file 不命中", !hit([{ type: "file", value: "别处.md" }]));
ok("file 空值不命中", !hit([{ type: "file", value: "" }]));
ok("file 无激活文件不命中", !hit([{ type: "file", value: "x.md" }], { activeFile: null }));

ok("folder 前缀命中", hit([{ type: "folder", value: "笔记/日记" }]));
ok("folder 带尾斜杠命中", hit([{ type: "folder", value: "笔记/日记/" }]));
ok("folder 不命中", !hit([{ type: "folder", value: "笔记/其他" }]));
ok("folder 空值不命中", !hit([{ type: "folder", value: "" }]));

ok("webview 精确命中", hit([{ type: "webview", value: "https://a.com/p" }], { url: "https://a.com/p" }));
ok("webview 前缀命中", hit([{ type: "webview", value: "https://a.com" }], { url: "https://a.com/p" }));
ok("webview 空值 + viewType=webviewer 命中", hit([{ type: "webview", value: "" }], { viewType: "webviewer" }));
ok("webview 空值 + 有 url 命中", hit([{ type: "webview", value: "" }], { url: "https://x" }));
ok("webview 空值 + 无 url/非 webviewer 不命中", !hit([{ type: "webview", value: "" }], { url: null, viewType: "markdown" }));
ok("webview 有值但不匹配不命中", !hit([{ type: "webview", value: "https://b.com" }], { url: "https://a.com" }));

// OR 语义
ok("多条件 OR：第二条命中", hit([{ type: "space", value: "work" }, { type: "folder", value: "笔记" }]));
ok("多条件 OR：都不命中", !hit([{ type: "space", value: "work" }, { type: "file", value: "无.md" }]));

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
