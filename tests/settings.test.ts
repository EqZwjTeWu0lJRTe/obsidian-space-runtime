// 设置归一化 / 迁移（纯逻辑）。
import { normalizeSettings, DEFAULT_SETTINGS, SETTINGS_VERSION } from "../src/kernel/settings";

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

// 空 / 非法输入都回落到默认且带上当前版本
const fromUndefined = normalizeSettings(undefined);
eq("undefined → version", fromUndefined.version, SETTINGS_VERSION);
eq("undefined → homePath", fromUndefined.homePath, DEFAULT_SETTINGS.homePath);
for (const bad of [null, 42, "x", [], { version: "NaN" }]) {
	let threw = false;
	let out: ReturnType<typeof normalizeSettings> | null = null;
	try {
		out = normalizeSettings(bad);
	} catch {
		threw = true;
	}
	ok(`非法输入不抛错：${JSON.stringify(bad)}`, !threw && out?.version === SETTINGS_VERSION);
}

// 旧数据（无 version）→ 自动升到当前版本
eq("旧数据 version 补全", normalizeSettings({ homePath: "notes" }).version, SETTINGS_VERSION);
eq("旧数据保留字段", normalizeSettings({ homePath: "notes" }).homePath, "notes");

// 空字符串回落默认
eq("空 homePath → 默认", normalizeSettings({ homePath: "   " }).homePath, DEFAULT_SETTINGS.homePath);
eq("空 defaultSpace → 默认", normalizeSettings({ defaultSpace: "" }).defaultSpace, DEFAULT_SETTINGS.defaultSpace);
eq("空 lastSpace → 默认", normalizeSettings({ lastSpace: "" }).lastSpace, DEFAULT_SETTINGS.lastSpace);

// 数值 clamp / 兜底
eq("gridGap 上限", normalizeSettings({ gridGap: 999 }).gridGap, 48);
eq("gridGap 下限", normalizeSettings({ gridGap: -5 }).gridGap, 0);
eq("gridGap 非数 → 默认", normalizeSettings({ gridGap: "x" }).gridGap, DEFAULT_SETTINGS.gridGap);
eq("toolbarDelay clamp", normalizeSettings({ toolbarDelay: 99999 }).toolbarDelay, 2000);
eq("canvasPadding clamp", normalizeSettings({ canvasPadding: -1 }).canvasPadding, 0);

// 布尔强转
eq("openMainOnStart 真值", normalizeSettings({ openMainOnStart: 1 as unknown as boolean }).openMainOnStart, true);
eq("自动收录默认开", normalizeSettings({}).autoCollectTemplates, true);
eq("自动收录可关", normalizeSettings({ autoCollectTemplates: false }).autoCollectTemplates, false);
eq("旧数据（v1）自动收录默认开", normalizeSettings({ version: 1 }).autoCollectTemplates, true);
eq("launchers 默认空", normalizeSettings({}).launchers, {});
eq("模板抽屉默认右侧", normalizeSettings({}).templateDrawerPosition, "right");
eq("模板抽屉可选左上", normalizeSettings({ templateDrawerPosition: "left-top" }).templateDrawerPosition, "left-top");
eq("模板抽屉旧字段迁移", normalizeSettings({ templateDrawerSide: "left" }).templateDrawerPosition, "left");
eq("模板抽屉非法回退右侧", normalizeSettings({ templateDrawerPosition: "bad" }).templateDrawerPosition, "right");
eq("Agent Base URL 默认", normalizeSettings({}).agentBaseUrl, "https://api.deepseek.com/v1");
eq("Agent 模型默认", normalizeSettings({}).agentModel, "deepseek-chat");
eq("Agent 密钥默认空", normalizeSettings({}).agentApiKey, "");
eq("Agent 空 Base URL 回退", normalizeSettings({ agentBaseUrl: "  " }).agentBaseUrl, "https://api.deepseek.com/v1");
eq("Agent 旧数据迁移补默认", normalizeSettings({ version: 5 }).agentModel, "deepseek-chat");
eq("launchers 保留合法项", normalizeSettings({ launchers: { "home/x": { mode: "tab", hotkey: "Mod+Alt+M" } } }).launchers, {
	"home/x": { mode: "tab", hotkey: "Mod+Alt+M" },
});
eq("launchers 非法 mode 回退 modal", normalizeSettings({ launchers: { "home/x": { mode: "bad", hotkey: "x" } } }).launchers, {
	"home/x": { mode: "modal", hotkey: "x" },
});
eq("launchers 丢弃非法项", normalizeSettings({ launchers: { bad: { mode: "modal" }, "home/y": "x" } }).launchers, {});

// 只产出已知键（丢弃未知键）
const keys = Object.keys(normalizeSettings({ bogus: 1, version: 1 })).sort();
eq("结果键固定", keys, Object.keys(DEFAULT_SETTINGS).sort());

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
