---
date: 2026-10-27
updated: 2026-11-03
tags:
  - architecture
  - mermaid
permalink: home/ARCHITECTURE
---

# ARCHITECTURE — 架构与流程图索引

> 这是**薄索引**：只放协作规范、图索引、快速定位。具体图在 `home/architecture/` 的 5 个主题文件里。
> 契约仍以 `[[home/KERNEL.md]]` 为准，流程细节以 `[[home/WIDGET_GUIDE.md]]` / `[[home/WIDGET_WORKFLOW.md]]` 为准。
> 目标：**先看图定位模块，再只读图中标注的 1–2 个文件。**

## 0. 协作规范（必须遵守）

### 0.1 先查图，后看码

接到开发 / 修改 / 排查任务时，默认：

1. 先读下方的「图索引」，选中最接近的 1–2 张图；
2. 打开对应主题文件，解析图里的模块名、文件路径、上下游箭头；
3. 再进入代码。**不要先全库搜索。**

**快速通道**（省掉绕路，不违背本规范）：任务已给出明确文件、明确报错行号，或直接来自编辑器选区 / 当前打开的文件时，直接读那个文件即可；只有当模块边界、上下游、影响范围不清楚，或改动会跨模块时，才先查图。

### 0.2 精准检索

通过图确认类名 / 文件路径后：

- 从图中标注的 **1–2 个文件**开始，不要一上来铺开搜索；
- 允许顺着**直接 import** 继续读（例如改 `agent-island` 时读它 import 的 `lib/agent/index.js`），但每多读一个文件都要能说明「图上哪条边指向它」；
- **禁止全库遍历**（全库 `grep`、逐目录 `ls`、批量读文件）；
- 需要更多上下文时，回到本索引换一张图，而不是扩大搜索范围。

这是一条**软约束**：如果读了两三个文件后仍定位不到，先说明卡在哪、需要看什么，再扩大范围，而不是默默翻遍整个仓库。

本文件与 `home/architecture/*.md` 只是图，不计入「1–2 个代码文件」。

### 0.3 图码同步

只有**结构变化**才必须改图：

- 模块边界（新增 / 合并 / 删除模块、目录）；
- 调用方向（谁调用谁、事件流向）；
- 文件路径、关键导出名、入口名。

只改实现细节（函数内部逻辑、样式、文案、参数默认值）时**不必改图**，改完后把 `verified` 更新到复核当天即可。

需要偏离图时：

1. **先报告**：说明要改哪张图、哪条边 / 哪个模块；
2. **先改图**：更新 `home/architecture/` 对应主题文件里的 Mermaid 与 `manifest.json`；
3. **等确认**：得到用户同意后再改代码。

图未覆盖的新模块，也按同一流程处理：先补图，再写代码。**不允许静默偏离。**

### 0.4 图的可信度

主题文件的 frontmatter 里，`verified` 是这张图**最后一次对着代码核对**的日期：

- 30 天内（`manifest.json` 的 `maxAgeDays`）→ 可以直接按图定位；
- 超过 30 天，或图中引用的文件自 `verified` 后被改过 → **先核对代码再相信图**；若发现图已过期，先修图或明确告知用户，不要拿旧图当事实；
- 核对过代码、确认图仍准确后，把该文件的 `verified` 与 `updated` 改成当天，并同步 `manifest.json` 中对应图的 `verified`（检查脚本会比对两者）。

### 0.5 图的读法

| 图类型 | 回答的问题 |
|---|---|
| 架构图（`flowchart` + subgraph） | 系统由哪些层 / 模块组成，谁依赖谁 |
| 流程图（`flowchart`） | 一次操作按什么顺序流转、在哪个分支分叉 |
| 时序图（`sequenceDiagram`） | 跨层调用在一次请求里如何往返 |

---

## 主题文件

| 文件 | 内容 | 图 |
|---|---|---|
| `[[home/architecture/runtime]]` | 总览、启动、热重载 | 1–3 |
| `[[home/architecture/render]]` | 模块解析、挂载、导航、扩展面 | 4–7 |
| `[[home/architecture/agent]]` | Agent 分层、单轮时序、工具与切面、控制面、断点续传与长任务、MCP 与技能、安全自举与架构演化、计划 DAG | 8–10、16–18、20–22 |
| `[[home/architecture/memory]]` | 记忆组成、记忆时序、被动意图 | 11–13 |
| `[[home/architecture/system-data]]` | 系统设置中心、数据布局 | 14–15 |

---

## 图索引

| # | 类型 | 主题 | 主要文件 |
|---|---|---|---|
| 1 | 架构图 | [[home/architecture/runtime#图 1 · 总体分层\|总体分层：宿主 → 内核 → home → 数据]] | `src/main.ts`、`src/kernel/loader.ts`、`home/` |
| 2 | 流程图 | [[home/architecture/runtime#图 2 · 启动与布局就绪\|插件启动与布局就绪]] | `src/main.ts`、`src/kernel/scaffold.ts` |
| 3 | 流程图 | [[home/architecture/runtime#图 3 · 热重载分派\|热重载路径分派]] | `src/main.ts`（`handleFileChange` / `scheduleDashboardRefresh`） |
| 4 | 流程图 | [[home/architecture/render#图 4 · 模块解析（SpaceLoader）\|模块解析：源码 → import 重写 → Blob URL]] | `src/kernel/loader.ts`（`SpaceLoader`） |
| 5 | 流程图 | [[home/architecture/render#图 5 · Widget 挂载与刷新\|Widget 挂载、重绘与销毁]] | `src/kernel/loader.ts`（`WidgetHost`）、`view.ts`、`sidebar.ts`、`codeblock.ts` |
| 6 | 流程图 | [[home/architecture/render#图 6 · 空间导航与视图同步\|空间导航与视图同步]] | `src/kernel/navigate.ts`、`view.ts`、`sidebar.ts`、`states.ts` |
| 7 | 架构图 | [[home/architecture/render#图 7 · 扩展面：命令 / Ribbon / 弹窗 / 悬浮 / 后台\|扩展面：命令 / Ribbon / 弹窗 / 悬浮 / 后台]] | `surfaces.ts`、`launcher.ts`、`background.ts` |
| 8 | 架构图 | [[home/architecture/agent#图 8 · Vault Agent 分层\|Vault Agent 分层]] | `home/system/widgets/agent-*.js`、`home/lib/agent/`、`src/kernel/agent.ts` |
| 9 | 时序图 | [[home/architecture/agent#图 9 · Agent 单轮时序\|Agent 单轮对话]] | `home/lib/agent/index.js`、`hooks.js`、`lifecycle.js`、`agent.ts` |
| 10 | 架构图 | [[home/architecture/agent#图 10 · Agent 工具与切面\|Agent 工具与 5 个切面]] | `home/lib/agent/tool-registry.js`、`hooks.js`、`lifecycle.js`、`progressive-tools.js`、`roles.js`、`role-tools.js`、`agent-tools/` |
| 11 | 架构图 | [[home/architecture/memory#图 11 · 记忆引擎组成\|记忆引擎组成：事实 / 聚类 / 双链认知]] | `home/lib/memory/`、`home/lib/agent/evolve/` |
| 12 | 时序图 | [[home/architecture/memory#图 12 · 记忆一次请求内的时序\|task_end → 演化 → 认知切片注入]] | `home/lib/memory/`、`home/lib/agent/evolve/`、`lifecycle.js` |
| 13 | 流程图 | [[home/architecture/memory#图 13 · 被动意图与上下文触发\|被动意图与上下文触发]] | `passive-intents.js`、`context-trigger.js`、`lib/intents.js`、`lib/context-rules.js` |
| 14 | 架构图 | [[home/architecture/system-data#图 14 · 系统空间与设置中心\|系统空间与设置中心]] | `home/system/`（含 `components/memory-monitor/` 拆分）、`src/kernel/api.ts`、`settings.ts` |
| 15 | 架构图 | [[home/architecture/system-data#图 15 · 数据存储布局\|数据存储布局]] | `home/lib/memory/paths.js`、`home/lib/agent/sessions.js` |
| 16 | 流程图 | [[home/architecture/agent#图 16 · 工具控制面（断言 / 快照 / 置信度）\|工具控制面：预期断言、不可逆快照、置信度]] | `home/lib/agent/control-plane.js`、`hooks.js`、`lifecycle.js`、`agent-island.js` |
| 17 | 流程图 | [[home/architecture/agent#图 17 · 断点续传与长任务分治\|断点续传：存档、启动恢复、长任务分治]] | `home/lib/agent/checkpoint.js`、`hooks.js`、`lifecycle.js`、`index.js`、`agent-island.js` |
| 18 | 流程图 | [[home/architecture/agent#图 18 · MCP 与技能接入\|MCP 与技能：配置合并、连接、隐藏工具、启停界面]] | `home/lib/agent/mcp.js`、`skills.js`、`agent-tools/use-skill.js`、`system/components/capabilities.js` |
| 19 | 流程图 | [[home/architecture/memory#图 19 · 认知演化引擎（触发 → 审查 → 写入）\|认知演化：自评触发、双层审查、双链图谱]] | `home/lib/agent/evolve/`、`roles.js`、`role-tools.js`、`lifecycle.js`、`memory/tasks.js`、`agent-tools/task-end.js` |
| 20 | 架构图 | [[home/architecture/agent#图 20 · 安全自举与架构演化\|安全自举：生成工具安装 / 健康回滚、架构修复待办]] | `home/lib/agent-tools/create-agent-tool.js`、`home/lib/agent/generated-tools.js`、`home/lib/agent/evolve/architecture.js` |
| 21 | 架构图 | [[home/architecture/agent#图 21 · 会话树与分支\|会话树与分支：事件溯源、叶切换、模型命名]] | `home/lib/agent/sessions.js`、`titling.js`、`index.js`、`checkpoint.js`、`agent-island.js`、`agent-task.js` |
| 22 | 流程图 | [[home/architecture/agent#图 22 · 计划 DAG 与执行闸门\|计划 DAG：规范化、拓扑与环检测、写闸门、跳过、断点恢复]] | `home/lib/agent/plan-graph.js`、`lifecycle.js`、`checkpoint.js`、`agent-tools/plan-*.js`、`agent-island.js` |

---

## 快速定位表（按任务）

| 任务 | 先看 | 再读 |
|---|---|---|
| 改某个 widget 的 UI / 交互 | [[home/architecture/render#图 5 · Widget 挂载与刷新\|图 5]] | 该 widget 文件 + 它 import 的 1 个 lib |
| 新增 widget / 空间 | [[home/architecture/render#图 4 · 模块解析（SpaceLoader）\|图 4]]、[[home/architecture/render#图 5 · Widget 挂载与刷新\|图 5]] | `WIDGET_GUIDE.md` + 目标空间 `space.json` |
| 命令 / Ribbon / 弹窗不出现 | [[home/architecture/render#图 7 · 扩展面：命令 / Ribbon / 弹窗 / 悬浮 / 后台\|图 7]] | `surfaces.ts` + 该 widget 的 `surfaces` 声明 |
| 组件改了不刷新 | [[home/architecture/runtime#图 3 · 热重载分派\|图 3]] | `main.ts` 的 `handleFileChange` / `refreshLiveViews` |
| 后台服务起不来 | [[home/architecture/render#图 7 · 扩展面：命令 / Ribbon / 弹窗 / 悬浮 / 后台\|图 7]] | `background.ts` + `home/system/services.json` |
| Agent 不回复 / 卡住 | [[home/architecture/agent#图 9 · Agent 单轮时序\|图 9]] | `lib/agent/index.js` + `retry.js` |
| 工具执行出错 | [[home/architecture/agent#图 10 · Agent 工具与切面\|图 10]] | `lib/agent-tools/<工具>.js` + `vault-io.js` |
| 首轮工具太多 / 工具按需载入 | [[home/architecture/agent#图 10 · Agent 工具与切面\|图 10]] | `lib/agent/progressive-tools.js` + `agent-tools/load-tools.js` |
| 虚拟终端 / 沙盒拦截 | [[home/architecture/agent#图 10 · Agent 工具与切面\|图 10]] | `lib/agent/vault-shell.js` + `lib/agent/sandbox.js` |
| 子 Agent / 隔离取证 | [[home/architecture/agent#图 10 · Agent 工具与切面\|图 10]] | `lib/agent-tools/spawn-subagent.js` + `lib/agent/events.js` |
| 后台作业 / 跨轮子 Agent | [[home/architecture/agent#图 10 · Agent 工具与切面\|图 10]] | `lib/agent/jobs.js` + `lib/agent-tools/job-status.js` + `spawn-subagent.js` |
| 上下文膨胀 / token 四段剖析 | [[home/architecture/agent#图 9 · Agent 单轮时序\|图 9]]、[[home/architecture/system-data#图 14 · 系统空间与设置中心\|图 14]] | `lib/agent/context-profiler.js` + `system/components/memory-monitor/memory.js` |
| 线程 ID / 跨会话任务串联 | [[home/architecture/agent#图 9 · Agent 单轮时序\|图 9]] | `lib/memory/tasks.js`（`beginTask` / `writeTaskStart`）+ `lib/agent/lifecycle.js` |
| 副角色运行 / 审查者工具 | [[home/architecture/agent#图 10 · Agent 工具与切面\|图 10]]、[[home/architecture/memory#图 19 · 认知演化引擎（触发 → 审查 → 写入）\|图 19]] | `lib/agent/roles.js` + `lib/agent/role-tools.js` + `evolve/review.js` |
| 创建新工具 / 工具安装后不生效 | [[home/architecture/agent#图 20 · 安全自举与架构演化\|图 20]] | `lib/agent-tools/create-agent-tool.js` + `lib/agent/generated-tools.js` |
| 生成工具反复失败 / 被自动回滚 | [[home/architecture/agent#图 20 · 安全自举与架构演化\|图 20]] | `lib/agent/generated-tools.js`（`noteGeneratedToolOutcome` / `quarantine`）+ `hooks.js` |
| 架构修复待办 / 工具环境问题不触发认知 | [[home/architecture/agent#图 20 · 安全自举与架构演化\|图 20]]、[[home/architecture/memory#图 19 · 认知演化引擎（触发 → 审查 → 写入）\|图 19]] | `lib/agent/evolve/architecture.js` + `evolve/engine.js` |
| 工具断言 / 自动快照 / 置信度 | [[home/architecture/agent#图 16 · 工具控制面（断言 / 快照 / 置信度）\|图 16]] | `lib/agent/control-plane.js` + `hooks.js` |
| 断点恢复 / 未完成任务提示 | [[home/architecture/agent#图 17 · 断点续传与长任务分治\|图 17]] | `lib/agent/checkpoint.js` + `index.js#resume` + `agent-island.js` |
| 会话分支 / 切换历史 / 标题不对 | [[home/architecture/agent#图 21 · 会话树与分支\|图 21]] | `lib/agent/sessions.js` + `titling.js` + `index.js` + `agent-task.js` |
| 长任务计划 / 上下文越跑越大 | [[home/architecture/agent#图 17 · 断点续传与长任务分治\|图 17]] | `lib/agent/checkpoint.js`（`ensurePlanFile` / `longPlanLedger`）+ `lifecycle.js` |
| 任务步骤顺序 / 计划 DAG / 写操作被拦 | [[home/architecture/agent#图 22 · 计划 DAG 与执行闸门\|图 22]] | `lib/agent/plan-graph.js` + `lifecycle.js`（`checkTool` / `planSelect` / `planDone` / `planSkip`）+ `agent-tools/plan-*.js` |
| MCP 连不上 / 工具没出现 | [[home/architecture/agent#图 18 · MCP 与技能接入\|图 18]] | `lib/agent/mcp.js` + `.mcp.json` / `system/data/agent-mcp.json` + 设置页「能力」 |
| 技能没生效 / 想停用技能 | [[home/architecture/agent#图 18 · MCP 与技能接入\|图 18]] | `lib/agent/skills.js` + `agent-tools/use-skill.js` + 设置页「能力」 |
| 备份文件在哪 / 想还原 | [[home/architecture/system-data#图 15 · 数据存储布局\|图 15]] | `home/system/data/agent-backups/` + `control-plane.js` |
| 记忆没有写入 / 锚点不对 | [[home/architecture/memory#图 11 · 记忆引擎组成\|图 11]]、[[home/architecture/memory#图 12 · 记忆一次请求内的时序\|图 12]] | `memory/engine.js` + `tracker.js` / `anchor.js` |
| 进化没触发 / 认知图谱不对 | [[home/architecture/memory#图 19 · 认知演化引擎（触发 → 审查 → 写入）\|图 19]] | `lib/agent/evolve/` + `memory/cognition/` 下的状态与审计 |
| 灵动岛弹提示 | [[home/architecture/memory#图 13 · 被动意图与上下文触发\|图 13]] | `passive-intents.js` + `lib/intents.js` |
| 设置项缺失 | [[home/architecture/system-data#图 14 · 系统空间与设置中心\|图 14]] | `advanced-settings.js` + `meta.settings` 所在文件 |
| 记忆引擎 / 认知演化面板 | [[home/architecture/system-data#图 14 · 系统空间与设置中心\|图 14]] | `system/components/memory-monitor/memory.js` + `cognition.js`（共用 `detail.js` / `helpers.js`） |
| 数据文件在哪 | [[home/architecture/system-data#图 15 · 数据存储布局\|图 15]] | `memory/paths.js` / `agent/sessions.js` |

---

## 工程化检查

图与代码的一致性不靠自觉，靠两个文件：

- `home/architecture/manifest.json`：图的机器清单。每张图登记 `id / file / heading / verified / refs / anchors`。`refs` 用 `home/` 或 `src/` 前缀（`src/` 指向内核源码，可用环境变量 `SPACE_RUNTIME_KERNEL_ROOT` 覆盖根路径），目录会展开为其中的 `.js` / `.ts` 文件；`anchors` 写必须仍存在于代码里的关键字符串（类名、导出函数等）。
- `home/tests/architecture/check.mjs`：校验脚本。

```bash
node home/tests/architecture/check.mjs          # 有 FAIL 时退出码 1
node home/tests/architecture/check.mjs --strict # WARN 也算失败
```

| 检查项 | FAIL / WARN 条件 |
|---|---|
| 索引 | `ARCHITECTURE.md` 里的链接目标文件或标题不存在 |
| 登记 | 主题文件的图标题、mermaid 块数量与 manifest 不符；有未登记或未链接的图 |
| 结构 | `verified` 缺失、文件与 manifest 不一致；mermaid 围栏未闭合 |
| 引用 | `refs` 指向的文件 / 目录不存在（FAIL）；目录为空（WARN） |
| 锚点 | `anchors` 里的字符串在引用文件中找不到（重命名、删除会立刻暴露） |
| 过期 | 引用文件 mtime 晚于该图 `verified`（WARN）；图龄超过 `maxAgeDays`（WARN） |

**改动后的流程**：

1. 改了模块边界 / 调用方向 / 文件路径 / 关键导出 → 同一轮内更新对应图，并补 `manifest.json` 的 `refs` / `anchors`；
2. 只改实现细节 → 核对图仍准确后，把 `verified` 更新到当天（表示「已重新看过」）；
3. 跑 `node home/tests/architecture/check.mjs`；FAIL 清零，WARN 逐条判断要不要复核；
4. 用户要求「全面复核」时，按主题文件逐个对照代码，改 `verified` 与 manifest，再跑一次检查。

检查是静态的，不会自动修复；它只负责把「图已过期」「锚点被改名」「新图没登记」变成可见的失败。

---

## 维护约定

1. 改动涉及**模块边界、调用方向、文件路径**时，同步更新 `home/architecture/` 对应主题文件里的图与 `manifest.json`；只改实现细节不必改图，但更新 `verified`。
2. 新增 widget / lib / 服务时，至少更新本索引的「图索引」与「快速定位表」；纳入某张图时同步 manifest 的 `refs` / `anchors`。
3. 图里的文件名必须可定位：写 Vault 相对路径或内核源码路径，不写模糊称呼。
4. 本文件与主题文件都是**活文档**；`updated` 字段随最后一次实质性改动更新，`verified` 只在对照代码核对后更新。
5. 新增 / 删除主题文件时，同步本索引的「主题文件」表、所有 wikilink 与 manifest。
