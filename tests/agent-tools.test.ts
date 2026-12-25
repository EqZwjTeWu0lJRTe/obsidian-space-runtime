// Agent 自定义工具发现 / 校验（纯逻辑 + 假 adapter）。
import { discoverAgentTools, normalizeAgentTool } from "../src/kernel/agent-tools";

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

const valid = normalizeAgentTool({
	default: {
		name: "word-count",
		description: " 统计字数 ",
		run: async () => 42,
	},
});
eq("默认导出的工具名", valid?.name, "word-count");
eq("描述去空格", valid?.description, "统计字数");
ok("run 可调用", typeof valid?.run === "function");
eq("run 返回值", await valid?.run({} as never, {}), 42);

const named = normalizeAgentTool({ name: "namedTool", run: () => "ok" });
eq("命名导出工具名", named?.name, "namedTool");

for (const bad of [
	null,
	42,
	{ name: "", run: () => 1 },
	{ name: "bad name", run: () => 1 },
	{ name: "noRun" },
	{ default: { name: "x", run: "no" } },
]) {
	eq(`非法工具返回 null：${JSON.stringify(bad)}`, normalizeAgentTool(bad as never), null);
}
eq("无来源时不打印", normalizeAgentTool({ name: "x", run: () => 1 })?.name, "x");

const files = [
	"home/lib/agent-tools/b.js",
	"home/lib/agent-tools/a.js",
	"home/lib/agent-tools/broken.js",
	"home/lib/agent-tools/dup.js",
	"home/lib/agent-tools/note.txt",
];
const mods: Record<string, unknown> = {
	"lib/agent-tools/a.js": { default: { name: "alpha", run: () => 1 } },
	"lib/agent-tools/b.js": { name: "beta", run: () => 2 },
	"lib/agent-tools/dup.js": { default: { name: "alpha", run: () => 3 } },
};
const app = {
	vault: { adapter: { list: async (dir: string) => (dir.startsWith("home/") ? { files, folders: [] } : { files: [], folders: [] }) } },
} as unknown as Parameters<typeof discoverAgentTools>[0];
const loader = {
	importModule: async (spec: string) => {
		if (spec === "lib/agent-tools/broken.js") throw new Error("boom");
		if (!(spec in mods)) throw new Error(`missing ${spec}`);
		return mods[spec];
	},
} as unknown as Parameters<typeof discoverAgentTools>[2];

const discovered = await discoverAgentTools(app, "home/", loader);
eq("发现工具按名称排序", discovered.map((tool) => tool.name), ["alpha", "beta"]);
eq("alpha 保留首个定义", await discovered[0]?.run({} as never, {}), 1);

const missing = await discoverAgentTools(app, "elsewhere", loader);
eq("目录不存在时返回空", missing, []);

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
