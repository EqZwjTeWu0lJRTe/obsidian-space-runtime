// api 的分区键契约（纯函数）。
import { widgetPartition } from "../src/kernel/api";
import type { MountContext } from "../src/kernel/types";

let failed = 0;
let passed = 0;
function eq(name: string, actual: unknown, expected: unknown): void {
	if (JSON.stringify(actual) === JSON.stringify(expected)) passed++;
	else {
		failed++;
		console.error(`✗ ${name}: 期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`);
	}
}

const main: MountContext = { kind: "main", spaceId: "home" };
const side: MountContext = { kind: "sidebar", spaceId: "home" };
const cb: MountContext = { kind: "codeblock", spaceId: "home", sourcePath: "笔记/a.md" };
const cbNoPath: MountContext = { kind: "codeblock", spaceId: "home" };

eq("主区分区键", widgetPartition(main, "w1"), "space:home#w1");
eq("侧栏分区键（与空间无关）", widgetPartition(side, "w1"), "sidebar:w1");
eq("笔记内嵌分区键（含 sourcePath）", widgetPartition(cb, "w1"), "codeblock:笔记/a.md#w1");
eq("笔记内嵌缺 sourcePath", widgetPartition(cbNoPath, "w1"), "codeblock:#w1");
eq("同名 widget 分区不同（main vs sidebar）", widgetPartition(main, "w1") !== widgetPartition(side, "w1"), true);

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
