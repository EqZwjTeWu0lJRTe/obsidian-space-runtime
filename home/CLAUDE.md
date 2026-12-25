# CLAUDE.md — 给 Claude / OpenCode 的项目说明

> 本文件是精简入口。**完整交接清单见 `AGENTS.md`**；
> **架构与流程图索引 `ARCHITECTURE.md`（薄索引）+ `architecture/` 主题文件（开工先查图）**；
> 机器可读契约 `widget-api.d.ts`；权威契约 `KERNEL.md`；指南 `WIDGET_GUIDE.md`；
> 流程与验收 `WIDGET_WORKFLOW.md`；**UI 审美基线 `UI_AESTHETIC.md`（新组件的视觉判断以此为准）**。

## 协作规范（强制）

1. **先查图，后看码**：开发 / 修改 / 排查任务，先读 `ARCHITECTURE.md` 的图索引，选中 1–2 张图，解析模块与上下游，再进入代码。
   *快速通道*：已有明确文件 / 报错行号 / 编辑器选区时直接读该文件；模块边界或影响范围不清楚时才先查图。
2. **精准检索**：从图中标注的 1–2 个文件开始，可顺着直接 import 继续读（每个文件要能说清对应图上的哪条边）；**禁止全库遍历**。需要更多上下文时换图；读了两三个文件仍定位不到，先说明卡点再扩大范围。
3. **图码同步**：只有结构变化（模块边界、调用方向、文件路径、关键导出）必须改图；只改实现细节时核对图仍准确，把 `verified` 更新到当天。必须偏离现有图时，先报告、更新 `home/architecture/` 的 Mermaid 与 `manifest.json`、经确认后再改代码；图未覆盖时先补图。
4. **图的可信度**：主题文件 `verified` 超过 30 天，或引用文件在 `verified` 后改过，先核对代码再相信图。
5. **自动检查**：改完跑 `node home/tests/architecture/check.mjs`（`--strict` 让 WARN 也算失败），FAIL 清零。机制见 `ARCHITECTURE.md` 的「工程化检查」。

## 定位

这是 **Obsidian 空间运行时**（插件 id `space-runtime`）的用户空间 `home/`。
你不是在写插件，而是在**写 widget 脚本**。内核稳定，**不要改内核**。

> 铁律：每次想改内核之前，先问：这个需求能不能在 `home/` 层解决？能，就别碰内核。

## 你要写的东西

| 任务 | 位置 |
|---|---|
| 新 widget | `home/spaces/<空间>/widgets/<id>.js`（纯 JS，ES module） |
| 新空间 | `home/spaces/<id>/`（`space.json` + `widgets/`） |
| 新状态 | `home/states/<id>.json` |
| 共享工具 | `home/lib/*.js`（可 `import`） |
| 全局样式 | `home/styles.css` |

## 契约（速记）

```js
export default {
  id: 'my-widget',
  mount(el, api) { /* el: 容器；api 见 widget-api.d.ts */ },
  unmount() {},
};
```

用 `api.events` / `api.effect` / `api.css` / `api.settings` / `api.navigate` / `api.state` /
`api.states` / `api.import` / `api.register.*` / `api.host` / `api.bus` / `api.render` / `api.requestSize`。
**不要**：Node（`require`/`fs`）、直接 `app.workspace.on`、lookbehind 正则、`eval`、`require('obsidian')`。
**也别**：写魔数尺寸（用 `api.host`）、直接用主题变量（用 `--sr-*`）、用 `document` 自定义事件（用 `api.bus`）、
直接写 `space.json`（用 `api.requestSize`）。整页应用用 `chrome:false`。

## 验证

```bash
obsidian dev:errors                                   # 运行时错误
obsidian dev:dom selector=".sr-host-main .sr-widget" attr=data-sr-widget-id
obsidian dev:screenshot path=.screenshots/latest.png
obsidian eval code="app.plugins.plugins['space-runtime'].currentState()"
node home/tests/architecture/check.mjs                       # 图与代码一致性（FAIL 退出 1）
```
命令面板「**检查 widget（静态）**」= `space-runtime:widget-doctor`。
改 `home/**` 自动热重载；只有改内核才 `npm run build` + `obsidian plugin:reload id=space-runtime`。

## 示例

见 `WIDGET_GUIDE.md` 的「从 0 到 1」与 `AGENTS.md` 的黄金示例。
