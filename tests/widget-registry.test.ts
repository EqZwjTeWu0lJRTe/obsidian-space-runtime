// 运行期 widget 注册表（纯逻辑）。
import {
	registerWidget,
	getRegisteredWidget,
	listRegisteredWidgets,
	widgetProvider,
	onRegistryChange,
	clearRegistry,
} from "../src/kernel/widget-registry";
import type { WidgetDefinition } from "../src/kernel/types";

let failed = 0;
let passed = 0;
function ok(name: string, cond: boolean, detail?: unknown): void {
	if (cond) passed++;
	else {
		failed++;
		console.error(`✗ ${name}${detail === undefined ? "" : ` → ${JSON.stringify(detail)}`}`);
	}
}
const def = (id: string): WidgetDefinition => ({ id, mount() {} });

clearRegistry();

// 注册 / 读取 / provider
const offA = registerWidget(def("alpha"), "plugin-x");
ok("注册后可读取", getRegisteredWidget("alpha")?.def.id === "alpha");
ok("provider 记录正确", widgetProvider("alpha") === "plugin-x");
ok("listRegisteredWidgets 含新项", listRegisteredWidgets().some((w) => w.id === "alpha"));

// 变更订阅
const events: string[] = [];
const offListener = onRegistryChange((id, registered) => events.push(`${id}:${registered}`));
registerWidget(def("beta"));
offA();
offListener();
ok("注册/注销各触发一次", events.join(",") === "beta:true,alpha:false", events);

// 同 id 覆盖：旧 def 的注销函数不应误删新 def
const def1 = def("gamma");
const def2 = def("gamma");
const off1 = registerWidget(def1);
registerWidget(def2);
off1();
ok("覆盖后旧注销无效（仍是新 def）", getRegisteredWidget("gamma")?.def === def2);

// 幂等注销
const offTwice = registerWidget(def("delta"));
offTwice();
offTwice();
ok("重复注销不报错且已移除", getRegisteredWidget("delta") === undefined);

// 缺 id 抛错
let threw = false;
try {
	registerWidget({ mount() {} } as WidgetDefinition);
} catch {
	threw = true;
}
ok("缺 id 抛错", threw);

// clearRegistry
registerWidget(def("eps"));
clearRegistry();
ok("clearRegistry 清空", getRegisteredWidget("eps") === undefined && listRegisteredWidgets().length === 0);

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
