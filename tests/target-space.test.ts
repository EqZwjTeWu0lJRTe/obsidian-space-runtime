// system 空间目标解析（纯逻辑）。
import { isSystemSpace, resolveTargetSpace, selectableSpaces } from "../src/kernel/target-space";

let failed = 0;
let passed = 0;
function eq(name: string, actual: unknown, expected: unknown): void {
	if (JSON.stringify(actual) === JSON.stringify(expected)) passed++;
	else {
		failed++;
		console.error(`✗ ${name}（期望 ${JSON.stringify(expected)}）→ ${JSON.stringify(actual)}`);
	}
}

eq("识别 system", isSystemSpace("system"), true);
eq("普通空间不误判", isSystemSpace("home"), false);
eq("过滤 system 并排序", selectableSpaces(["work", "system", "home"]), ["home", "work"]);
eq("system → defaultSpace", resolveTargetSpace("system", "weekly"), "weekly");
eq("system + default 空 → home", resolveTargetSpace("system", ""), "home");
eq("system + default 也是 system → home", resolveTargetSpace("system", "system"), "home");
eq("普通空间原样", resolveTargetSpace("work", "home"), "work");

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
