---
date: 2026-10-27
updated: 2026-11-03
verified: 2026-11-03
tags:
  - architecture
  - mermaid
permalink: home/architecture/system-data
---

# 系统 · 设置中心 / 数据布局

> 索引：[[home/ARCHITECTURE]]。本文件只放 2 张图，按需读取。

## 图 14 · 系统空间与设置中心

```mermaid
flowchart TB
    A["home/system/space.json<br/>hidden 面板列表"] --> B["advanced-settings<br/>主设置面板"]
    B --> C["api.system.settingsComponents()"]
    C --> D["扫描 system/widgets/*.js<br/>meta.settings 声明"]
    D --> E["components/*.js 的 renderX(container, api)"]
    E --> E1["components/memory-monitor/ 模块<br/>memory · cognition · detail · helpers"]
    E1 --> E4["上下文分析页签<br/>任务选择 · 堆叠柱状图 · 步骤快照"]
    E4 -.->|"读取"| E5["lib/agent/context-profiler.js<br/>context-profile.jsonl"]
    E1 --> E2["按页签懒渲染<br/>只绘当前页；30s 刷新不重绘隐藏页"]
    E2 --> E3["liveRefresh:false + localStorage<br/>重挂后保留当前页签"]
    E --> F["表单修改<br/>→ api.system.settings.patch()"]
    F --> G["内核 settings 持久化<br/>→ 事件 → 全局重绘"]

    H["system-launcher（background）"] --> I["Ribbon 唯一「系统设置」按钮<br/>+ 悬浮列表"]
    I --> J["api.system.openPanel(id) / 命令"]
    J --> B

    K["system/widgets/*.js<br/>surfaces: command / modal"] --> L["独立设置弹窗<br/>复用同一 renderX"]
```

**模式**

- 设置项 = 「工厂函数 + 统一外壳」：
  - `components/*.js` 导出 `renderX(container, api)`；
  - `widgets/*.js` 薄外壳声明 `meta.settings` 与 `surfaces`；
  - `advanced-settings.js` 生成触边抽屉导航（悬停 / 点击把手展开，选 Tab 后收起）；
  - `system-launcher.js` 生成唯一 Ribbon 入口。
- 面板拆分：`components/memory-monitor.js` 只是入口，实际代码在 `components/memory-monitor/`：`memory.js`（记忆引擎：概览 / 用户轨 / Agent 轨 / 灵动岛 / 配置 / 上下文分析）、`cognition.js`（认知演化：认知线 / 架构线）、`detail.js`（共用记录详情）、`helpers.js`（格式化与行渲染）；`widgets/memory-monitor.js` 与 `widgets/cognition-monitor.js` 分别声明 `meta.settings`。Agent 轨顶部是后台作业列表（来自 `lib/agent/jobs.js`，运行中可取消），下面才是任务日志。上下文分析页签读 `lib/agent/context-profiler.js` 的 JSONL：按任务画四段堆叠柱状图，点柱查看该步快照与告警。
- 按需渲染：两个面板都只渲染当前页签；30 秒轮询与记忆事件刷新只重绘当前页，切页时用缓存快照重绘。
- 页签记忆：`advanced-settings` 设 `liveRefresh:false`，并把当前页签存 `localStorage`（`sr:sys-settings-tab`）；返回空间视图或数据变化重挂后仍停在原页。
- 系统组件不进「添加组件」、`@` 菜单、侧栏绑定、模板收录。

---

## 图 15 · 数据存储布局

```mermaid
flowchart TB
    subgraph H["home/"]
        SP["spaces/空间/<br/>space.json + widgets/"]
        SY["system/<br/>space.json · widgets · components"]
        TM["widget-templates/"]
        ST["states/*.json + base-state.json"]
        SS["styles.css"]
        LIB["lib/ · vendor/"]
        TS["tests/agent/"]
        SYD["system/data/"]
        SYM["system/memory/"]
        SYC["system/checkpoints/"]
    end

    SYD --> D1["agent-sessions/*.jsonl"]
    SYD --> D2["agent-last-session.json"]
    SYD --> D3["agent-cache/<br/>超长工具结果"]
    SYD --> D4["passive-intent-state.json<br/>passive-intent-log.json"]
    SYD --> D5["agent-backups/日期/<br/>写操作前快照"]
    SYD --> D6["agent-mcp.json<br/>MCP 用户覆盖 / disabled"]
    SYD --> D7["agent-skills.json<br/>技能 disabled 路径"]
    SYD --> D8["agent-tools.json<br/>生成工具清单 / 健康计数"]
    SYD --> D9["agent-tool-backups/<br/>生成工具覆盖前备份"]
    SYD --> D10["agent-jobs.json<br/>后台作业状态 / 结论"]
    SYM --> M1["config.json"]
    SYM --> M2["facts/*.jsonl"]
    SYM --> M3["active_anchor.json<br/>L1_cognition / L2_meta / L3_evolution"]
    SYM --> M4["cluster-state.json"]
    SYM --> M5["tool_backlog.jsonl<br/>工具需求池"]
    SYM --> M6["cognition/<br/>core · category · basic · audit<br/>version · error-taxonomy · error-state · distilled"]
    SYM --> M7["history/&lt;版本&gt;-&lt;时间&gt;/<br/>manifest.json + files/"]
    SYM --> M8["architecture/<br/>state.json · repairs-&lt;月&gt;.jsonl<br/>工具 / 环境问题连续计数与修复记录"]
    SYM --> M9["context-profile.jsonl<br/>每次请求四段 token · 增量 · 告警"]
    SYC --> C1["&lt;task_id&gt;.json<br/>断点存档"]
    SYC --> C2["&lt;task_id&gt;_plan.md<br/>长任务计划"]
```

**写入位置的选择**

| 内容 | 位置 | 原因 |
|---|---|---|
| 空间布局、组件源码 | `spaces/**` | 内核监听，热重载 |
| 全局样式、状态 | `styles.css`、`states/**` | 热重载分支 |
| 会话、缓存、意图状态、写前快照 | `system/data/**` | 不触发看板重绘；快照保留 14 天 |
| MCP 用户配置、技能启停 | `system/data/agent-mcp.json`、`agent-skills.json` | 与 `.mcp.json` / `.claude/skills` 源文件分离，界面改动不污染只读来源 |
| 生成工具清单、覆盖前备份 | `system/data/agent-tools.json`、`agent-tool-backups/**` | 工具本体在 `lib/agent-tools/`，清单与备份独立存放；连续失败回滚时按备份恢复 |
| 后台作业状态 | `system/data/agent-jobs.json` | 异步子 Agent 跨轮运行，必须独立于会话存活；重启读取时把未收尾的 `running` 标成 `interrupted` |
| 断点存档、长任务计划 | `system/checkpoints/**` | 独立于会话；任务收尾删 JSON、计划文件保留可回查 |
| 记忆事实、锚点 | `system/memory/**` | 同上，且便于单独备份 |
| 认知图谱与演化状态 | `system/memory/cognition/**` | 与事实日志分离；节点是普通 Markdown，便于阅读与手动修正 |
| 演化快照 | `system/memory/history/**` | 观察期回滚只恢复本次变更涉及的文件；清单含旧正文与新建路径 |
| 工具与环境反馈 | `system/memory/tool_backlog.jsonl` | 从 `task_end` 反思抽取，与 agent 事实记录分离，供人类定期查看；不参与认知演化 |
| 架构演化状态与修复记录 | `system/memory/architecture/**` | 工具 / 环境问题按「分类\|目标」连续计数，3 次触发修复待办；与认知状态机分离，修复记录只作认知审查背景 |
| 上下文剖析 | `system/memory/context-profile.jsonl` | 每步请求的四段 token 组成、增量、前缀指纹与告警；按任务追加，面板只读尾部，便于观察膨胀与 KV Cache 前缀是否被破坏 |
| 自动化测试 | `tests/agent/**` | 不参与运行时 |
