// 仓库工具（每日笔记 / 路径）纯逻辑。用 fake vault，不启动 Obsidian。
import { TFile, TFolder } from "obsidian";
import {
	toIsoDate,
	getDailyNoteSettings,
	dailyNoteBasename,
	findDailyNote,
	getOrCreateDailyNote,
} from "../src/kernel/vault-utils";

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

// Node 环境无 moment：dailyNoteBasename 应回落到 ISO
(globalThis as unknown as { window: Record<string, unknown> }).window.moment = undefined;

function mkFile(path: string): TFile {
	const f = new TFile();
	f.path = path;
	const name = path.split("/").pop() ?? path;
	f.basename = name.replace(/\.[^.]+$/, "");
	f.extension = name.includes(".") ? name.split(".").pop()! : "";
	return f;
}

function makeApp(folder: string, opts: { template?: string; preset?: string[] } = {}): { app: unknown; files: Map<string, TFile>; created: string[] } {
	const files = new Map<string, TFile>();
	for (const p of opts.preset ?? []) files.set(p, mkFile(p));
	const created: string[] = [];
	const vault = {
		getAbstractFileByPath: (p: string) => files.get(p) ?? null,
		getMarkdownFiles: () => [...files.values()].filter((f) => f.extension === "md"),
		createFolder: async (): Promise<void> => undefined,
		create: async (p: string, _c: string): Promise<TFile> => {
			const f = mkFile(p);
			files.set(p, f);
			created.push(p);
			return f;
		},
		cachedRead: async (): Promise<string> => "TEMPLATE",
	};
	const app = {
		vault,
		internalPlugins: {
			getPluginById: (id: string) =>
				id === "daily-notes" ? { instance: { options: { folder, format: "YYYY-MM-DD", template: opts.template ?? "" } } } : undefined,
		},
	};
	return { app, files, created };
}

// ---- toIsoDate ----
eq("toIsoDate", toIsoDate(new Date(2026, 9, 1)), "2026-10-01");
eq("toIsoDate 补零", toIsoDate(new Date(2026, 0, 5)), "2026-01-05");

// ---- 设置读取 ----
const { app } = makeApp("日记");
eq("daily folder", getDailyNoteSettings(app as never).folder, "日记");
eq("daily format", getDailyNoteSettings(app as never).format, "YYYY-MM-DD");
ok("无 moment 时 basename=ISO", dailyNoteBasename(app as never, "2026-10-01") === "2026-10-01");

// ---- find ----
eq("不存在时 find(null)", findDailyNote(app as never, "2026-10-01"), null);

// ---- 兜底扫描：日记被移到别处也能找到 ----
const scanned = makeApp("日记", { preset: ["别处/2026-10-01.md"] });
eq("按 basename 兜底扫描", findDailyNote(scanned.app as never, "2026-10-01"), "别处/2026-10-01.md");

// ---- getOrCreate ----
const fresh = makeApp("日记");
const p1 = await getOrCreateDailyNote(fresh.app as never, "2026-10-01");
eq("创建路径", p1, "日记/2026-10-01.md");
ok("确实调用了 create", fresh.created.includes("日记/2026-10-01.md"), fresh.created);
eq("创建后再 find", findDailyNote(fresh.app as never, "2026-10-01"), "日记/2026-10-01.md");
const p2 = await getOrCreateDailyNote(fresh.app as never, "2026-10-01");
eq("已存在则复用", p2, "日记/2026-10-01.md");
eq("不会重复创建", fresh.created.length, 1);

// 接受 Date 入参
const byDate = await getOrCreateDailyNote(fresh.app as never, new Date(2026, 9, 1));
eq("Date 入参归一", byDate, "日记/2026-10-01.md");

// 顶层（无 folder）设置
const root = makeApp("");
const pr = await getOrCreateDailyNote(root.app as never, "2026-10-02");
eq("无目录时用根路径", pr, "2026-10-02.md");

// 占位：确保 TFolder 可用（类型桩）
ok("TFolder 可用", typeof TFolder === "function");

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
