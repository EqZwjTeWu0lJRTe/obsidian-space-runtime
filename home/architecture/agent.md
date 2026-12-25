---
date: 2026-10-27
updated: 2026-11-03
verified: 2026-11-03
tags:
  - architecture
  - mermaid
permalink: home/architecture/agent
---

# Agent · 分层 / 单轮时序 / 工具与切面

> 索引：[[home/ARCHITECTURE]]。本文件只放 9 张图，按需读取。

## 图 8 · Vault Agent 分层

```mermaid
flowchart TB
    subgraph UI["界面层"]
        I1["agent-island<br/>background：灵动岛"]
        I2["agent-task<br/>卡片 / 对话面板"]
        I3["ai-studio · ai-settings<br/>command / modal"]
        I4["services · memory-monitor · cognition-monitor<br/>系统面板"]
        I5["capabilities<br/>MCP / 技能设置"]
    end

    subgraph HARNESS["home/lib/agent（有状态外壳）"]
        A1["index.js<br/>createVaultAgent"]
        A2["sessions · titling · prompt · skills · mcp<br/>retry · env<br/>消息树 / 分支 / 模型命名"]
        A3["hooks · memory-pack · lifecycle · progressive-tools<br/>checkpoint · control-plane · generated-tools · tool-surgery<br/>切面 / 记忆投喂 / 卷宗 / 工具注入 / 断点续传 / 自举安装与回滚 / 工具代码写前快照"]
        A13["plan-graph.js<br/>计划 DAG：规范化 / 拓扑与环检测<br/>就绪 · 阻塞 · 写闸门 / 跳过"]
        A4["tool-registry · vault-io<br/>工具清单 / 安全读写"]
        A8["jobs.js<br/>后台作业登记 / 落盘<br/>spawn async · job_status<br/>重载把 running 标成 interrupted"]
        A11["memory-pack.js<br/>读 agent-memory 索引 / 用户回合路由<br/>shadow 只写日志 · inject 才追加<br/>always 模块交给系统提示"]
        A12["handoff.js<br/>上一任务 task_end → &lt;previous_task&gt;<br/>旧会话保留 · 新会话首条消息注入一次"]
        A9["context-profiler.js<br/>请求前四段 token 剖面<br/>system / tools / 对话 / 工具结果<br/>增量 · 前缀指纹 · 告警 · JSONL"]
        A7["budget · compaction · context<br/>有效工作集 / 前缀指纹<br/>三层压缩：本地淘汰 · 300 字提纯 · 滑窗<br/>85% 预压缩 · 100% 同步回退<br/>压缩后 system 选择性修复"]
        A5["evolve.js + evolve/<br/>taxonomy · state · review · graph · architecture<br/>自评触发 / 双链认知 / 架构修复待办"]
        A6["roles · role-tools<br/>管理者 quick · 审查者只读子 Agent<br/>任务卷宗 / 节点检索专用工具"]
    end

    subgraph CORE["内核 agent.ts（无状态循环）"]
        C1["createAgentRuntime<br/>run / quick / runTool"]
        C2["Provider（OpenAI 兼容）"]
        C3["registerTool / registerSkillGroup<br/>registerHook"]
    end

    subgraph TOOLS["工具来源"]
        T1["lib/agent.js 内置 4 个<br/>含 run_vault_shell"]
        T2["lib/agent-tools/*.js<br/>自动发现"]
        T3["MCP 服务器<br/>HTTP / stdio<br/>mcp_* 隐藏工具"]
    end

    subgraph MEM["记忆引擎"]
        M1["lib/memory/engine.js<br/>facts · tracker · cluster"]
        M2["旧的 gatekeeper · spiral · anchor<br/>cognition 关闭时回退"]
    end

    subgraph CONTRACT["记忆契约（Claude / Agent 共用）"]
        A10["lib/memory-contract/<br/>policy · text · derive · compile · router · semantic · render<br/>元数据派生 / 双库索引 / 确定性路由 + 语义重排 / 尾部注入"]
    end

    UI --> HARNESS
    I2 -->|"会话列表（按 updatedAt 分组）/ 对话回放 / task:open"| A2
    HARNESS -->|"api.agent"| CORE
    HARNESS -->|"syncMcpTools"| T3
    T3 -.->|"registerTool"| C3
    CORE --> C2
    CORE --> C3
    CORE -->|"runTool"| TOOLS
    HARNESS --> MEM
    HARNESS -->|"task_end → handleTaskEnd"| A5
    A5 -->|"reviewLoop"| A6
    A6 -->|"runtime.run · subagent"| C1
    A8 -->|"runtime.run · async 子 Agent"| C1
    I4 -->|"后台作业面板 / 取消"| A8
    A3 -->|"profileRequest"| A9
    A3 -->|"normalizePlan · writeGate · markDone"| A13
    A3 -->|"onRequest 用户回合"| A11
    A1 -->|"newTask → buildHandoff"| A12
    A12 -->|"&lt;previous_task&gt; 注入首条用户消息"| C1
    A11 -->|"planMemoryPack → routeMemory / renderPack"| A10
    A11 -->|"memory_pack / 状态行 追加到 messages"| C1
    I4 -->|"上下文分析页签 · 读取剖面"| A9
    MEM -->|"registerHook / 注入 cognition_slice"| C3
```

**分工**

| 层 | 负责 | 不负责 |
|---|---|---|
| 内核 `agent.ts` | 标准循环、Provider、工具/切面注册 | 压缩、落盘、提示词策略 |
| `lib/agent` | 会话、系统提示、压缩、任务生命周期、重试、MCP 客户端、技能读取、自举工具安装与健康计数、工具手术日志与回滚、后台作业登记 | UI、Provider 传输 |
| `lib/agent/budget · compaction · context` | 有效工作集与保留量上限、切点与前缀指纹、后台预压缩、压缩后 system 选择性修复 | 工具执行、UI 绘制 |
| `lib/agent/evolve` | 自我进化：标签状态机、双审查、认知图谱、切片、版本与快照；架构演化：工具 / 环境问题连续计数与修复待办 | 主对话、工具执行 |
| `lib/agent/roles · role-tools` | 副角色运行器：管理者 / 审查者的统一调用口（`quick` 单次推理 / `agent` 只读子 Agent）；审查者专用只读工具 | 主对话、主 Agent 工具目录 |
| `lib/agent/context-profiler.js` | 每次请求前把 system / 工具 schema / 历史对话 / 工具结果拆成四段 token，记录步号、增量、前缀指纹与告警，追加 `system/memory/context-profile.jsonl` | 改请求、压缩、面板绘制 |
| `lib/agent/memory-pack.js` | 用户回合读 `agent-memory/context-index.json`，按配置走 off / shadow / inject：shadow 只写 `system/memory/memory-route.jsonl`，inject 才把 `<memory_pack>` 与状态行追加到本轮用户消息；常驻模块交给系统提示 | 派生索引、修改记忆文件、压缩 |
| `lib/agent/handoff.js` | 「新任务」读最近一次 `task_end`（没有卷宗时退回上一会话的最后问答），压成 ≤1000 字符的 `<previous_task>`；换新会话后只在第一条用户消息尾部注入一次，旧会话与 JSONL 原样保留 | 自动语义判断、修改旧会话 |
| `lib/memory-contract` | 共用纯函数：从 Markdown 派生触发词 / 路径 / 工具 / 负向条件，编译 `context-index.json`，按路径、工具、关键词与预算确定性路由；`semantic.js` 只在词面路由空 / 低分 / 前两名接近 / 短追问时做语义重排，`embed-ollama.js` 提供本地批量嵌入；`pipeline.js` 统一「路由 → 可选语义校准 → 读模块 → 渲染 → 增量状态」，渲染尾部 `<memory_pack>` | 存储内容、跨库读取 |
| `lib/memory` | 事实、聚类、切片注入；旧演化链仅在 cognition 关闭时回退 | UI |
| 界面层 | 展示、按钮、输入 | 直接改运行策略 |

---

## 图 9 · Agent 单轮时序

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant W as agent-island
    participant H as lib/agent/index.js
    participant L as hooks + lifecycle
    participant B as budget + compaction
    participant K as 内核 agent runtime
    participant P as Provider
    participant T as 工具
    participant S as 会话 JSONL
    participant C as checkpoint.js
    participant M as mcp.js
    participant J as jobs.js
    participant E as evolve
    participant F as context-profiler

    U->>W: 输入 / 点击「恢复」
    W->>H: prompt(text) / resume(checkpoint)
    H->>H: guard + 绑定 signal + ensure session
    H->>H: beginTask（threadId 默认 = 会话 ID）
    H->>S: 追加 user message（恢复时回放存档消息）
    H->>H: buildSystemPrompt<br/>规则 / 上下文 / 技能<br/>恢复时注入 &lt;resume&gt;
    H->>H: buildArchitecturePrompt<br/>架构修复待办 repair_id<br/>（首轮并入 system 末尾）
    H->>M: syncMcpTools（启用服务器）
    M->>K: registerTool(mcp_*)<br/>隐藏工具，load_tools 按需注入
    H->>K: run(messages, tools)
    loop 每一步
        K->>L: onRequest<br/>工具注入 / 去重 / 分级裁剪 / 插话<br/>长计划收窄为当前步骤 / 自举提示<br/>记忆包（inject 才追加尾部）
        L->>B: contextPass<br/>system 与工具 schema 单列
        alt 对话预算 ≥ 85%
            B->>B: startPrecompact<br/>单飞 · 记录前缀指纹
            B-->>W: precompact running → ready
        end
        alt 对话预算 ≥ 100%
            B->>B: 指纹匹配则应用摘要<br/>否则同步压缩回退
            B-->>L: 用压缩后的 messages 替换请求
        end
        L->>F: profileRequest<br/>四段 token · step / delta<br/>system · tools · 历史 · 工具结果
        F->>F: 追加 context-profile.jsonl<br/>工具结果单步 +5000 → 未落盘告警<br/>前缀指纹变化 → 前缀破坏告警
        K->>P: chat/completions（stream: true）
        P-->>K: SSE 增量 text / reasoning / tool_calls
        K->>L: onChunk<br/>正文与思考片段分开推送
        opt 计划推进
            K->>L: plan_select / plan_done / plan_skip<br/>更新 planGraph · 事件 · 计划文件镜像
        end
        K->>L: onToolCall<br/>任务状态检查 / 计划图写闸门<br/>task_end 完成校验 / 重复签名<br/>改 home/lib 先记工具手术日志
        K->>T: tool.run(app, args)
        T-->>K: 工具结果
        K->>L: onToolResult<br/>trace / 大结果落盘 / 记忆<br/>生成工具健康计数 / 手术备份回执
        L->>C: 成功则 saveCheckpoint<br/>checkpoints/&lt;task_id&gt;.json
    end
    K-->>H: 最终回复
    opt 后台作业（spawn_subagent async=true）
        K->>T: spawn_subagent(async=true)
        T->>J: createJob → 后台 runtime.run
        T-->>K: { jobId, status: running }
        J-->>W: job_status / 作业面板可查
    end
    H->>S: 持久化 delta
    H->>W: main-done / turn-end 事件
    alt 轻问答（无实质工具且回复 ≤ 600 字）
        H->>S: lightFinish 自动写入 task_end（magnitude=micro）
    else 任务轮次
        H->>K: 强制反思（只允许 task_end）
        K-->>H: 反思结果（magnitude / errors / reflection）
        H->>S: task_end 事实（magnitude / errors[{tag,detail}]）
    end
    H-)E: scheduleEvolution（异步，失败只记日志）
    H->>H: 有工具手术日志 → markSurgeryPending<br/>pending-verify · 暂留断点
    H->>C: 正常收尾 / 用户中止 → removeCheckpoint<br/>（有手术日志时由灵动岛导入校验后清理）
```

**关键机制**

- `runGuarded`：同一会话同时只跑一轮；`signal → run` 映射保证中止只影响当前任务。
- **单轮步数用完自动续跑**：内核主循环到 `maxSteps` 返回 `stopped: 'max-steps'`（通常没有最终正文）。`runTurn` 在主调用后继续调用 `runtime.run`，最多 `maxContinuations` 轮（默认 3，受 `totalTimeoutMs` 约束），每轮广播 `auto-continue`；仍到上限就补一条可见的 assistant 说明，提示用户回复「继续」。这样工具链不会停在半截、界面却像正常结束。主循环正常结束但 `content` 为空时，同样补一条 assistant 收尾（含工具调用次数），会话历史不会停在 tool 消息上。
- 流式：主循环传 `stream: true`；内核 provider 解析 SSE 的 `text / reasoning / tool_calls`，`onChunk` 把正文与思考片段分开推给灵动岛（`reasoning:true` 不进会话）。每个 chunk 刷新 `run.lastActivity`，长回复不会触发空闲超时。
- 渐进式工具：首轮只挂 `readFile / writeFile / task_start / task_end / load_tools`；`load_tools` 把名称写入 `run.progressive.pending`，下一次 `onRequest` 把对应 Schema 追加到 `tools` 末尾并清空 pending，常驻前缀整轮不变。已载入工具随本轮 `loaded` 集合持续追加；反思与子 Agent 跳过注入。
- **预算与工作集**（`budget.js` + `system/data/agent-config.json`）：有效预算 `effectiveBudget = min(contextWindowTokens × (1 - bufferRatio), maxWorkingTokens)`，默认 `min(200000 × 85%, 64000) = 64000`，模型窗口再大也不会把工作集推高。`keepRecentTokens` 由 `clampKeepRecent` 压在「有效预算 × 40%」以内，默认 15000；配置缺失 / 损坏退回默认值并带 `budgetError`，`agent.metrics` 与设置页都读同一份解析结果。显式传入 `tokenBudget` 的调用方（测试 / 子 Agent）锁定预算，不被配置文件覆盖。
- **请求级预算与后台预压缩**（`index.js#contextPass`）：每次 `onRequest` 把 system 与工具 schema 从估算里扣掉，只按「对话消息预算」算比例并广播 `context` 事件。达到 85% 时 `startPrecompact` 异步生成「核心记忆」：便宜模型只写目标 / 进度 / 易错点 / 关键路径，硬上限 300 字；同一时间只允许一个任务，规划阶段记录 `cutIndex + 前缀指纹`，完成时指纹必须仍匹配；前缀被用户新输入改写则丢弃。达到 100% 时优先复用本步已有压缩结果，其次应用指纹匹配的就绪摘要，否则立即同步提纯（便宜模型失败走机械回退）回退，绝不把请求卡死。提纯后仍超预算（含复用旧摘要的情况）由 `slideToBudget` 从最旧消息开始丢弃，保留 system、提纯摘要与最新消息，切点不落在 tool 结果上。每一步重复超预算时 `reuseCompaction` 用上次摘要替换同一前缀，避免每步都调模型。
- **记忆包**（`memory-pack.js` + `lib/memory-contract/pipeline.js`）：只在用户回合（最后一条消息是 `user`）运行，反思与子 Agent 跳过。读 `home/agent-memory/context-index.json`，用与 Claude 相同的纯函数路由：显式 `@memory:id` → 命中路径 → 最近工具 → frontmatter `triggers`（权重 4/5，必须命中其一才可入选） → 正文派生词（仅弱加分 1/2） → 弱目录名（仅 frontmatter 声明的 `paths`） → 优先级微调（≤3），负向条件直接否决，按「最高分 70% / 60% / 最低分」分级过滤。`off` 不读索引；`shadow` 只追加 `system/memory/memory-route.jsonl`（决策、候选、分数、token），不改请求；`inject` 才把 `<memory_pack store="agent">` 与 `<!-- memory-state -->` 追加到最后一条用户消息尾部，下一回合按状态行里的 `id@hash` 跳过未变模块。常驻模块（`always: true`）不进尾部，只在 `inject` 时由 `buildSystemPrompt` 载入 `<agent_memory>`。Claude 侧 hook 额外启用语义重排（默认 shadow）：短追问拼接最近两轮，本地 Ollama 批量嵌入模块卡片并按相似度校准；嵌入超时 / 不可用时静默退回路词。Agent 侧不传 `embed`，语义层直接标 `unavailable`，不联网。
- **新任务交接**（`handoff.js`）：界面「新任务」调用 `newTask()`，读**当前会话**最近一条 `task_end`（首次启动没有会话时才取全局最近；目标、结果、遗留问题、关键路径、未完成时的原计划），压成 ≤1000 字符的 `<previous_task>`，把来源标成 `source="task"`；该会话没有任务卷宗时退回它的最后一条用户指令与回复（`source="session"`），不会串到别的会话。随后换一个新会话，摘要写入 `system/data/agent-handoff.json`，在第一条用户消息尾部注入一次后删除；旧会话与 JSONL 原样保留，可随时回查。待用摘要按 `sessionId` 隔离，别的会话不会误取。
- **系统提示入口**（`prompt.js` + `lib/memory/anchor.js`）：项目上下文只加载 `agent_self.md`（`AGENTS.md` 属 opencode/pi、`.claude/CLAUDE.md` 属 Claude，均不加载），内置规则 12 条，其余细节放常驻记忆；技能索引每行 `- 名称：描述（路径）`，描述上限 200 字符，不带 XML 脚手架；记忆锚点先经 `behavioralAnchorText` 去掉「未决问题 / 待验证」等只服务记忆维护的章节，再判最小长度后注入。两端都转 `inject` 后固定 system 约 4.6k tokens，命中模块靠 `<memory_pack>` 按需补齐。
- **上下文剖析**（`context-profiler.js`）：`onRequest` 在 `contextPass` 之后、请求发出之前，按最终 `messages` / `tools` 拆出 system / tools / history_convo / tool_results 四段估算 token，记录任务内单调步号（跨自动续跑、断点恢复）、单步增量与 system / tools 前缀指纹，追加 `home/system/memory/context-profile.jsonl`。工具结果单步增长 ≥ 5000 token 标「工具结果未落盘」，前缀指纹变化标「前缀破坏」；反思与子 Agent 跳过。只观察，不改请求。
- **压缩后的 system 校验**（`context.js#rebuildContextAfterCompact`）：只检查 `messages[0]` 是否仍带 `<memory_anchor>` 与 `<skills>`；缺技能时仅把技能索引插回 `<environment>` 之前，不重写整段 system；缺记忆锚点只发 `context-repair` 告警。非标准 system（自建提示词 / 子 Agent）原样跳过。
- **三层压缩 / 分级裁剪**（`hooks.js` + `compaction.js`）：第一层在本地零成本完成——新工具结果超 8000 字符落盘换指针（`load_tools` / `verify_lib` / `run_vault_check` 的摘要常在 2–7K，阈值过低会变成「落盘 + 回读」嵌套链）；同参数调用只保留最新一次，旧的换成 `[与上次相同]`，内容不同时先把旧结果落盘再换 `[已被后续同参数调用取代]`；超过 8 步的历史结果即使未超预算也折成指针（写操作换成 Diff 摘要）；历史结果超 700 字符截断，写操作无论新旧都只留 `chars / lines / diff`；成功写入且已过保护期的 `writeFile / editFile / appendToNote` 旧参数，把大段 `content / oldText / newText` 换成带 120 字头 + 80 字尾预览的「已折叠」标记，path 等定位字段保留；同路径先读后写时，旧读取结果换成 `[已被后续写入取代]` 指针，避免模型拿旧正文推理。system 与工具 schema 不挤占对话额度；最近 2 步完全不动，最近 6 步内的读取保留头 320 + 尾 120，更早的结果折叠为 `[结果已折叠，原路径: …]`。只改 `role: tool` 消息内容与旧 assistant 消息的工具参数，绝不删除消息，保证与 `tool_calls` 成对。第二层由便宜模型提纯成 ≤300 字核心记忆；第三层 `slideToBudget` 滑窗丢弃最旧消息。原文仍在 `agent-sessions/*.jsonl`，模型可用 `search_session_history` 回查。
- **空闲 / 手动压缩**：空闲或手动触发时同样经过 `planCompaction + completeCompaction + rebuildContextAfterCompact`，≤300 字核心记忆写入会话，旧记录保留可回查；界面用 `displaySessionEntries` 把压缩前的对话保留在摘要之前，模型上下文仍只取摘要 + 尾部。提纯模型调用期间每 5 秒刷新 `run.lastActivity`，不会触发空闲超时；空闲判断优先用上一轮真实 `prompt_tokens`，缺失时退回字符估算，并扣除 system 与工具 schema 的固定开销。
- 任务生命周期：`task_start` → 执行卷宗 → `task_end`；`task_end` 必填 `magnitude` 与 `errors`（对象数组 `[{tag, detail}]`，无报错填 `[]`），`tag` 不合适时填 `unknown` 但 `detail` 必须写清具体症状；`lifecycle.finish` 拒绝字符串项与含糊的 unknown 描述，落盘为 `errors / errorTags / errorText`。`magnitude` 决定演化量级，`errors` 只有认知层标签（`logic.* / rule.*`）会驱动演化，工具/环境类标签只留在任务记录与审计的 `excluded`。开工前只允许 2 次只读探查（`readFile / listFiles / searchFiles / run_vault_shell / readCurrentNote / findBestMatch / use_skill`），之后 `checkTool` 拦截并要求登记，只读任务也不例外。未调用实质工具且回复不长的轻问答跳过反思、由 `lightFinish` 自动收尾（`micro`），反思阶段禁止其他写操作。
- **任务计划 DAG**：`task_start` 的 `plan / steps` 统一经 `lib/agent/plan-graph.js#normalizePlan` 变成计划图（详见 [[home/architecture/agent#图 22 · 计划 DAG 与执行闸门|图 22]]）。写操作只在该图恰好有一个 `active` 节点时放行；多个节点同时就绪要先 `plan_select`，零就绪要先 `plan_done / plan_skip` 前置。`task_end` 要求全部节点 `done / skipped`，失败、用户中止与反思回合不受该闸门影响。
- **线程 ID**：`beginTask` 默认把 `threadId` 设成当前 `sessionId`（没有会话时退回 `taskId`）；`task_start` 可选填 `thread`，跨会话延续同一件事时用上一轮会话/任务 ID。`threadId` 写进 `task_start / task_end` 事实与 `envelope.inner`，卷宗只在显式指定时显示；记忆面板详情「记录信息」展示线程，任务卡片只在「线程 ≠ 会话」时加一枚尾号 chip，避免每张卡都重复会话 ID。
- **后台作业**（`lib/agent/jobs.js` + `agent-tools/job-status.js`）：`globalThis[Symbol.for('space-runtime.agent.jobs')]` 单例持有作业表，落盘 `home/system/data/agent-jobs.json`（最多保留 50 个已结束作业，运行中的全留）。`spawn_subagent` 传 `async=true` 时只登记作业并启动后台 `runtime.run`，立即回 `jobId`；`job_status` 查状态/结论或 `cancel=true` 中止。总超时只对作业生效（默认 180 秒，30–600 秒），运行中作业在插件重载后无法恢复，`loadJobs` 统一标成 `interrupted`。运行时不提供逐工具进度回调，因此暂不做空闲 watchdog；`touchJob` 预留作后续心跳。记忆面板 Agent 轨顶部展示运行中与最近作业，可取消。
- MCP：每轮开跑前 `syncMcpTools` 连接已启用服务器，把工具注册为 `mcp_*` 隐藏工具；单个服务器失败只记录，不阻断本轮。技能只把名称 / 描述 / 路径注入系统提示，命中后用 `use_skill` 或 `readFile` 读全文。
- 断点续传：每个成功工具后写 `home/system/checkpoints/<task_id>.json`；正常收尾或用户中止删除，崩溃 / 插件卸载保留，启动时由灵动岛提示恢复。
- 工具与环境反馈：`task_end` 必填 `evolution_feedback`（无建议填 `[]`），随 agent 事实记录落盘；其中 `suggested_tool` 抽取到 `home/system/memory/tool_backlog.jsonl`，灵动岛反思卡片底部与记忆面板任务卡片折叠展示「💡 工具与环境改进建议」。这部分只进工具待办与任务记录，**不参与自我认知演化**。
- 自我进化：`lifecycle` 在 `task_end` 后异步调用 `evolve.js#handleTaskEnd`，`medium / major`、同一认知标签累计 3 次、观察期复发等条件触发双审查；工具失败、路径/权限/超时/平台限制等运行层错误会被筛掉，不累计认知标签、不触发认知审查。写入 `system/memory/cognition/` 的三层双链节点，并在后续 `onRequest` 由记忆引擎注入 `<cognition_slice>`。审查者经 `roles.js#runRole` 以只读子 Agent 运行（`subagent: true`，工具 `read_task_record / search_cognition_nodes`，最多 3 步），核对 evidence 与图谱后再出 JSON；测试桩或配置了独立认知端点时退回单次推理。记忆切面对 `subagent` 运行整体跳过，不注入切片、不记用户指令与工具事实。细节见 [[home/architecture/memory#图 19 · 认知演化引擎（触发 → 审查 → 写入）|图 19]]。
- 安全自举与架构演化：`create_agent_tool` 把纯 JS 函数体包装成生成工具（`AsyncFunction`，顶层可 `await`），写入 `home/lib/agent-tools/` 前做语法自测，成功后立即注册、强制存档并追加「已安装完成，请继续」提示；`overwrite=true` 或相同 `repair_id` 可覆盖同名生成工具，`remove=true` 可删除，内置 / 手写工具拒绝改动；生成工具连续 3 次失败由 `generated-tools` 自动回滚。安装与回滚在写 / 删 `home/lib/` 文件前登记插件 `recentWrites` 并手动失效模块缓存，否则文件监听会重挂 widget、中止正在运行的 Agent。工具手术（`tool-surgery.js`）在改 `home/lib/**/*.js` 或生成工具清单前，把修改前版本快照到 `system/data/agent-surgery/<task_id>.json` 与同名备份目录；成功收尾转 `pending-verify` 并暂留断点，灵动岛导入校验通过才 `closeSurgery`，失败 / 执行报错 / 用户中止立即 `rollbackSurgery`，错误与回滚清单经 `<auto_recovery>` 注入并自动 `resume` 原断点；界面重载留下的 `open` 日志在下次挂载补做。工具 / 环境问题在 `evolve/architecture` 独立按「分类|目标」连续计数，3 次触发修复待办（`repair_id`）注入下一轮系统提示，修复记录只作为认知审查背景。细节见 [[home/architecture/agent#图 20 · 安全自举与架构演化|图 20]]。

---

## 图 10 · Agent 工具与切面

```mermaid
flowchart LR
    subgraph SRC["工具来源"]
        A1["lib/agent.js DEFS<br/>readCurrentNote · appendToNote<br/>findBestMatch · run_vault_shell"]
        A2["lib/agent-tools/*.js<br/>readFile · listFiles · searchFiles<br/>writeFile · editFile · trashFile · move<br/>task_start · task_end · plan_select · plan_done · plan_skip · load_tools<br/>use_skill · askApproval · spawn_subagent<br/>job_status（后台作业）<br/>search_session_history（原文回查）<br/>create_agent_tool（生成工具）<br/>codemode（沙盒脚本）<br/>verify_lib（导入校验）<br/>run_vault_check（受限检查）"]
        A3["lib/agent/mcp.js<br/>mcp_&lt;server&gt;_&lt;tool&gt;<br/>HTTP / stdio · syncMcpTools"]
        A4["lib/agent/role-tools.js<br/>read_task_record · search_cognition_nodes<br/>副角色只读 · 主目录不可见"]
        A5["lib/agent/jobs.js<br/>作业表单例 · JSON 落盘<br/>create / finish / cancel<br/>重载 → interrupted"]
    end

    A1 --> R["AgentRuntime.toolRegistry"]
    A2 --> R
    A3 -->|"registerTool"| R
    A4 -->|"registerRoleTools"| R
    R --> P["progressive-tools<br/>常驻白名单 · 隐藏目录<br/>pending → 追加 tools 末尾"]
    R --> V["vault-io 路径保护<br/>.obsidian / .trash / 规则 / ../ / 绝对路径"]

    subgraph HOOK["5 个切面"]
        H1["onRequest<br/>工具注入 · 去重 · 裁剪 · 插话<br/>请求定稿后调用 context-profiler"]
        H2["onChunk<br/>流式输出"]
        H3["onToolCall<br/>沙盒检查 · 任务检查 · 计划图写闸门<br/>task_end 完成校验 · 重复签名<br/>工具代码先记手术日志"]
        H4["onToolResult<br/>trace · 大结果落盘<br/>断点存档 · 计划勾选<br/>生成工具健康计数 · 手术备份回执"]
        H5["onCompactNeeded<br/>压缩信号"]
    end

    SUR["lib/agent/tool-surgery.js<br/>home/lib/**/*.js + 生成工具清单<br/>agent-surgery/&lt;task_id&gt;.json<br/>写前快照 · 成功转待校验 · 异常回滚"]
    CF["lib/agent/context-profiler.js<br/>四段 token · 增量 · 前缀指纹<br/>JSONL 追加 · 订阅广播"]
    F["system/memory/<br/>context-profile.jsonl"]

    A2 -->|"load_tools"| P
    P -->|"注入已载入 Schema"| H1
    S["sandbox.inspectToolCall<br/>.. / 绝对路径 / 注入 → block"] --> H3
    H1 --> R
    H1 -->|"profileRequest"| CF
    CF --> F
    H3 --> R
    H4 --> V
    H3 -->|"beginToolSurgery"| SUR
    SUR -.->|"快照 / 待校验目标"| H4

    P -.->|"isRoleTool 过滤"| X["副角色工具不进 load_tools 清单"]

    A2 -->|"spawn_subagent 同步"| SUB["runtime.run<br/>只读子循环 · subagent: true<br/>spawn 6 步 / 500 字<br/>审查者 3 步 / JSON"]
    A2 -->|"spawn_subagent async"| A5
    A5 -->|"后台 runtime.run"| SUB
    A2 -->|"job_status"| A5
    ROLE["lib/agent/roles.js<br/>runRole(quick / agent)<br/>管理者 · 审查者"] -->|"runtime.run"| SUB
    A4 -->|"只读工具白名单"| SUB
    SUB --> R
```

**生产级工具**

- `run_vault_shell`（内置）：`grep [选项] "关键词" [目录或文件]`、`tree [目录] [深度 1–5]`、`move 源 目标`。grep 支持 `-E` 正则、`-l` 只列文件、`-c` 计数、`-a` 完整命中清单（`-n/-r/-i/-F` 为默认行为）；`-l / -c` 走逐文件计数模式，不共享行命中配额，不会因前面的文件命中过多而静默漏掉后面的文件；默认模式是字面量，遇到 `^` / `$` 锚点零命中时**不自动重试**，而是明确提示改用 `grep -E`，避免把「字面量没找到」误判成「内容不存在」；`-a` 提示写清它只改展示方式、不改变字面量匹配。纯 JS 沙盒，不调用系统 shell；拒绝 `..`、绝对路径与引号外的 shell 元字符（`grep -E "(a|b)"` 这类正则分组可用）；输出上限 6000 字符。
- `spawn_subagent`（外部工具）：把目标与文件清单交给隔离上下文的只读子 Agent，白名单 `readFile / listFiles / searchFiles / run_vault_shell`，最多 6 步；同步模式只回传 500 字以内结论，`async=true` 时登记后台作业并立即返回 `jobId`，子 Agent 不能再次派遣。
- `job_status`（外部工具，`home/lib/agent-tools/job-status.js`）：查询 `spawn_subagent` 的异步作业；不带 `job_id` 列出最近作业，带 id 返回状态、耗时与结论，`cancel=true` 中止运行中的作业。作业表与落盘逻辑在 `lib/agent/jobs.js`，重启后未收尾的 `running` 统一标为 `interrupted`。
- `read_task_record` / `search_cognition_nodes`（副角色只读，`home/lib/agent/role-tools.js`）：只在 `subagent: true` 的运行里可用，其余情况直接拒绝。前者按 taskId 合并 `task_start / task_end`，返回目标、摘要、`errors[{tag, detail}]`、反思与工具；后者按关键词检索认知节点及 evidence 任务 id。`registerRoleTools` 在 `registerAgent` 中注册，`progressive-tools` 的 `isRoleTool` 把它们挡在主 Agent 的可载入目录之外。
- `load_tools`（外部工具）：不带 `tool_name` 返回隐藏工具清单；带名称时写入 `run.progressive.pending`，下一轮 `onRequest` 把该工具 Schema 追加到 `tools` 末尾。直调隐藏工具时 `onToolCall` 也会补登记。
- `trashFile`（外部工具，`home/lib/agent-tools/trash-file.js`）：删除链路走 Obsidian 回收站（`fileManager.trashFile`，缺失时退回 `vault.trash`），不再依赖 `run_vault_shell move` 写 `.trash`（会被受保护目录拦下）；拒绝受保护路径与不存在的文件，已计入沙盒写工具与 `planSnapshot`（删除前自动快照原文件）。返回 `{ path, trashed, mode, trashPath, preservedPath }`：本地回收站给出 `.trash/<原路径>`，系统回收站 `trashPath` 为 `null`，不再让模型猜文件去了哪里。
- `move`（外部工具，`home/lib/agent-tools/move.js`）：移动或重命名单个文件，走 `app.fileManager.renameFile`，存在 `[[wikilink]]` 引用时按用户设置同步更新；拒绝受保护路径、文件夹源、已存在目标与同路径移动。`to` 以 `/` 结尾或指向已有文件夹时按「目标目录/原文件名」处理；代码块与 frontmatter 里的纯文本路径不会被改写。与 `run_vault_shell move` 并存，结构化参数优先，shell 留给命令行式操作。
- `search_session_history`（外部工具，`home/lib/agent-tools/search-session-history.js`）：在 `home/system/data/agent-sessions/*.jsonl` 里检索压缩前的原始消息，历史会话优先、当前会话命中排在最后并标注「当前会话」，避免自指消息占满额度；只认 `type: message` 事件，最多返回 10 条、每条摘录 200 字，并附 `文件路径:行号`，需要全文时再 `readFile`。不单独存 `folds/`，避免与 JSONL 重复。
- `create_agent_tool`（外部工具）：把 `js_code` 校验后包装成标准模块（`AsyncFunction`，顶层可 `await`；`api.readText` 等返回 Promise，忘记 await 会直接提示），写入 `home/lib/agent-tools/<name>.js`、备份旧版本、登记 `system/data/agent-tools.json`，并立即 `runtime.registerTool` 生效；随后 `saveCheckpoint` 并把「已安装完成，请继续」写入 `run.pendingNotes`。覆盖用 `overwrite=true` 或匹配的 `repair_id`，删除用 `remove=true`；内置 / 手写工具拒绝改动。细节见 [[home/architecture/agent#图 20 · 安全自举与架构演化|图 20]]。
- `codemode`（外部工具，`home/lib/agent/codemode.js` + `home/lib/agent-tools/codemode.js`）：把脚本装进 `<iframe sandbox="allow-scripts">` 的 `data:` 文档（Obsidian 里 `srcdoc` 与 `blob:` 都不执行脚本，`allow-same-origin` 又不安全），CSP 禁网络、子框架与外部资源；bootstrap 再删掉 `Worker / fetch / XMLHttpRequest / WebSocket / localStorage` 等全局，只暴露 `tools / text / console`；`tools` 是白名单 Proxy：`tools.available` 返回完整清单，白名单外的工具名返回 `undefined`（不是「调用时才报错」的桩），因此 `typeof tools.writeFile === 'function'` 能正确反映能力边界；`text(value)` 写入输出后返回字符串，可继续 `.split / .slice` 或 `return text(x)`（不会重复输出）。脚本里的 `tools.<name>()` 经 postMessage 回到宿主，宿主按只读白名单（`readFile / listFiles / searchFiles / readCurrentNote / findBestMatch / use_skill`；`run_vault_shell` 因 `move` 会写文件而排除）再走 `inspectToolCall` 与 `lifecycle.checkTool`，最后调用 `runtime.runTool`。脚本里的 `tools.readFile` 返回原始正文（不带行号与文件头，默认上限 20000 字符），可直接解析；白名单拒绝时提示「只读沙盒不开放」，不再误报成工具不存在。**`runTool` 不经 `onToolCall/onToolResult` 切面**，备份、审批、卷宗与健康计数不会自动发生，因此不开放写工具、MCP 与自身。默认 30s / 10000 输出字符 / 60 次调用，源码上限 30000 字符；硬上限 120s / 30000 / 100。
- `verify_lib`（外部工具，`home/lib/agent-tools/verify-lib.js`）：把改动过的 `home/lib/*.js` 交给插件 `loader.importModule` 重新求值，只检查语法与依赖能否加载，成功模块只回 `exports` / `exportTotal` 数量（不列全量导出名，避免 2–3KB 清单占上下文），失败模块保留错误原因；先 `invalidateAll` 清缓存。当前实例仍持有旧模块，同轮工具行为不能证明改动生效，结论只能写「导入通过，待下一轮验证」。
- `run_vault_check`（外部工具，`home/lib/agent-tools/run-vault-check.js`）：在 Vault 根目录用 `node` 跑固定入口——`home/tests/agent/run.mjs`（可带 1–6 个文件名过滤词）与 `home/tests/architecture/check.mjs`（可 `--strict`）；不接受任意命令，`execFile` 超时 10–300 秒、输出保留头尾 6000 字符；移动端或拿不到根目录时直接报错。
- `use_skill`（外部工具）：按 `name` 或 `path` 读取技能全文；停用的技能默认拒绝，错误信息会列出可用技能名。技能超过 5000 字符时先返回章节纲要与 900 字开头节选（`section` 可精确取某个小标题下的内容），避免整份全文进上下文后又被落盘；`section` 支持中文小节名对英文标题的概念匹配（如「命令示例」→ `Command Examples`），未命中时列出可用小节。
- MCP 工具（`lib/agent/mcp.js`）：名称规整为 `mcp_<server>_<tool>`，保留服务器 `inputSchema` 并追加必填 `reason`（只给模型看，转发前删除）；结果按 text / image / resource 汇总，`isError` 转为 `{ error }`。
- `readFile`（内置）：首次读大文件只回头 90 / 尾 30 行（约 1,900 字符，远低于 8,000 落盘阈值），文件头带大小与本地修改时间，Markdown 附章节索引；超长单行不会静默截半行，而是标「本行已截断，原 N 字符；用 offset=N&limit=1&maxChars=… 读取整行」。`offset/limit/maxChars` 走 `formatReadResult`；显式读取正文默认 **1,500 字符**，`maxChars` 是**正文字符预算**（不含文件头与续读提示），可放大到 400,000，需要整段时显式传。
- `appendToNote`（内置）：新建 `.md` 时自动补 `date / updated / tags: [] / permalink`（文件管理规则）；已有文件、非 Markdown 或正文已自带 frontmatter 时不再追加；已有文件末尾缺换行时先补一个空行，避免与正文粘连。返回 `{ path, chars, added, created, diff }`：`chars` 只算本次 `text`，`added` 含自动补的 frontmatter 与分隔空行。
- `writeFile`（外部工具）：返回 `{ path, chars, lines, diff, warnings? }`；`.md` 内容缺少 YAML frontmatter 时在 `warnings` 中提示（新建与覆盖分开措辞），但**不擅自改写**调用方内容。
- `listFiles` / `searchFiles`（外部工具）：`listFolder` 先用 `adapter.stat` 区分「目录不存在 / 不是文件夹 / 真为空」，避免不存在的路径与空目录返回同一个空结果；`listFiles` 的截断提示给真实单次上限 1000，而不是复述本次 `limit`；因 `limit` 截断时提示「调大 limit 或缩小目录」，不再让用户继续缩小已经生效的 limit。`limit` / `depth` 超出上限时以独立的 `[警告]` 行回执实际使用的上限，不和普通统计混在一行；列表视图只隐藏 `.obsidian / .trash / .git / .dashboard-backup` 与 `home/system/data/agent-backups`，「规则」及 `.claude / .pivi` 等业务点目录正常列出。`searchFiles` 的每文件省略行直接写明「每文件最多列 N 处」；超长命中行以 `…` 结尾，并在末尾统计被截断行数、提示用 `readFile` 按行号读整行；`namesOnly=true` 只列命中文件与各文件命中数，默认扫到 500 条并在截断时提示「文件计数可能偏少」。
- `sandbox.inspectToolCall`：挂在 `onToolCall` 最前面，统一检查路径参数（`path / files / target …`）与高风险文本（`command / goal / prompt`）；`codemode` 的 `source` 是脚本正文，不按路径校验（否则 `// 注释` 会被误判为绝对路径）。检查器自身异常按阻止处理（fail closed）。

**渐进式工具（`home/lib/agent/progressive-tools.js`）**

- 常驻层（8 个）：`readFile / writeFile / task_start / task_end / plan_select / plan_done / plan_skip / load_tools`；首轮 system prompt 与 tools 前缀在整个任务生命周期内不变。
- 隐藏层：其余工具的 Schema 只在注册目录里；`registerAgent` 包装 `runtime.registerTool` 捕获内置 DEFS 与 `agent-tools/*.js` 自动发现的定义，不依赖内核 `getTools`。副角色工具由 `isRoleTool` 单独过滤，不出现在清单、也不接受直调补登记。
- 注入：`onRequest` 消费 pending → 追加到 `request.tools` 末尾 → 清空 pending；已载入工具按载入顺序保留到本轮结束。反思回合与子 Agent 不注入。
- 适用范围：每轮独立，载入状态不跨用户轮次；跨轮仍需要时重新 `load_tools`。

**新增工具的做法**

1. 在 `home/lib/agent-tools/` 新建 `.js`，导出 `{ name, description, parameters, run }`；
2. 无需改内核；下次 `prepareAgentRuntime` 自动发现；
3. 工具里必须带 `reason` 参数，路径统一走 `vault-io.js` 的归一与保护；
4. 不标 `resident` 的工具自动进入隐藏层，默认不占首轮 tools；需要常驻时在 `tool-registry.js` 加 `resident: true`。

---

## 图 16 · 工具控制面（断言 / 快照 / 置信度）

```mermaid
flowchart LR
    A["工具参数<br/>expectedOutput · confidence · reversible"] --> B["onToolCall"]
    B --> C["control-plane.readControl<br/>非法值降级为 null"]
    C --> D{"写操作命中<br/>快照规则？"}
    D -->|"是"| E["planSnapshot<br/>system/data/agent-backups/日期/时间-路径"]
    E --> F["trace.snapshot<br/>UI「已备份」"]
    F --> R["工具成功后<br/>result.backup 回执"]
    D -->|"否"| G["tool.run"]
    E --> G
    G --> H["onToolResult"]
    H --> I["assertToolResult<br/>空结果 / 执行报错 / 形态不符"]
    I -->|"失败"| J["返回 AssertionError<br/>原结果不进入上下文"]
    I -->|"通过"| K["原结果进入上下文"]
    H --> L["lifecycle trace<br/>confidence / reversible / asserted"]
    L --> M["agent-island 时间轴<br/>置信 42% · 不可逆 · 断言失败"]
```

**控制字段**

| 字段 | 加在哪 | 作用 |
|---|---|---|
| `expectedOutput` | 查询工具（`readFile` / `searchFiles` / `listFiles` / `run_vault_shell`） | 调用前先写预期；空结果、执行报错、预期表格/JSON 但形态不符时，`onToolResult` 用 `[AssertionError: …]` 替换结果，迫使模型重试。预期明确写 `null` / `undefined` 时，对应返回值按正常结果放行；预期本身在验证错误路径（报错 / 被拦截 / 找不到 / 不存在 / 无效等自然语言）时，工具失败也算正常结果；预期明确是「0 命中 / 为空」时，空结果通过、有内容才判 `nonempty`；写「可能为空」时空与非空都放行 |
| `reversible` | 写工具（`writeFile` / `editFile` / `appendToNote` / `trashFile` / `move` / shell `move`） | `false` 表示难以撤销；执行前一定快照 |
| `confidence` | 写工具与 shell | 0–1；低于 0.6 时时间轴标黄，卷宗写入「控制面警告」 |

**快照规则**（`home/lib/agent/control-plane.js`）

- 触发：`reversible: false`；覆盖已有文件；`editFile` 删除原文、批量替换或替换超过 500 字；`appendToNote` / `writeFile` 超过 500 字；`trashFile`（移入回收站）与 `move` / shell `move`（源路径会消失）。
- 位置：`home/system/data/agent-backups/<日期>/<时分秒-毫秒>-<路径编码>`；保留 14 天、每天最多 60 份。
- 回执：快照按 `event.id` 暂存在 `run.callSnapshots`；工具成功后把路径挂到结果对象的 `backup` 字段（`onToolResult` 在序列化前写入），失败 / 被拦截的结果不附回执并清掉映射。
- 备份失败只告警，不阻止工具执行；断言失败也不会把工具标成 `error`，而是单独用 `asserted` 标记，避免与真实故障混淆。
- **工具代码不走这份快照**：`home/lib/**/*.js` 与生成工具清单由 `tool-surgery.js` 单独记账（写前快照、成功待校验、异常回滚），不写 `agent-backups`，避免普通快照的 14 天轮转把手术备份清掉；细节见 [[home/architecture/agent#图 20 · 安全自举与架构演化|图 20]]。

---

## 图 17 · 断点续传与长任务分治

```mermaid
flowchart TB
    subgraph CP["断点存档（home/lib/agent/checkpoint.js）"]
        A1["onToolResult 成功<br/>补上尚未入列的工具结果"] --> A2["saveCheckpoint<br/>normalizeCheckpointMessages"]
        A2 --> A8["plan_nodes · active_step<br/>DAG 权威状态随存档"]
        A2 --> A3["home/system/checkpoints/<br/>&lt;task_id&gt;.json"]
        A4["正常 task_end / 用户 abort"] --> A5["removeCheckpoint"]
        A6["崩溃 / 插件卸载<br/>keepCheckpoint → 保留"]
        A7["工具手术 pending-verify<br/>turn-end 暂不删断点"] --> A3
        A7 -.->|"导入通过 → close"| A5
        A7 -.->|"导入失败 → 回滚后 resume"| B4
    end

    subgraph RS["启动恢复"]
        B1["agent-island 启动扫描<br/>listCheckpoints"] --> B2{"isCheckpointCandidate<br/>15 秒 ~ 7 天"}
        B2 -->|"是"| B3["灵动岛：恢复中断的任务：【标题】<br/>恢复 / 放弃"]
        B2 -->|"否"| B8["忽略"]
        B3 -->|"恢复"| B4["agent.resume(checkpoint)"]
        B4 --> B5["taskFromCheckpoint 沿用 task_id<br/>回放消息 + &lt;resume&gt; 系统提示"]
        B3 -->|"放弃"| B9["removeCheckpoint"]
    end

    subgraph LP["长任务分治"]
        D1["task_start（lifecycle.start）"] --> C1["计划图超过 5 步"]
        C1 --> C2["ensurePlanFile<br/>buildDagPlanMarkdown<br/>&lt;task_id&gt;_plan.md"]
        C2 --> C3["longPlanLedger<br/>只把当前步骤交给主脑"]
        C3 --> C4["plan_done / plan_skip<br/>推进权威 planGraph"]
        C4 --> C5["updatePlanFile 刷新镜像<br/>notePlanOutcome → collapsePending"]
        C5 --> C3
    end

    A3 -.->|"下次启动扫描"| B1
```

**关键机制**

- **存档时机**：`onToolResult` 触发时内核还没把本次工具结果放进 `messages`，`messagesWithResult` 先补齐结果，再由 `normalizeCheckpointMessages` 只保留「user / 完整 assistant+tool 组」，避免恢复时发出没有结果的 `tool_calls`。存档最多 12 条消息、14000 字符，工具结果截到 1200 字符。
- **存档内容**：`task_id / start_time / updated_at / session_id / goal / current_plan / completed_steps / current_step / plan_nodes / active_step / plan_file / trace / messages`。其中 `plan_nodes` 与 `active_step` 是 DAG 的权威状态；`current_plan / completed_steps / current_step` 由计划图派生，供旧界面与旧断点兼容。`load_tools` 与 `task_end` 不写存档；断言失败或不以成功结束的工具也不写，避免把坏状态当成断点。
- **删除策略**：正常 `task_end` 收尾与用户主动中止删除 JSON；报错、崩溃、插件卸载/热重载保留（`abort({ keepCheckpoint: true })`）。中止时会话补的说明要区分来源：用户停止写「用户停止了这次任务」，界面重载写「界面重新加载，执行被中断；断点已保留」；`task_end` 摘要同步写「任务被用户中止」/「任务因界面重新加载而中断」。计划 `.md` 收尾后保留，供回查。
- **恢复**：新建存档保留原 `task_id`，`taskFromCheckpoint` 把任务视为已开工并从 `trace` 播种卷宗；带 `plan_nodes / active_step` 时重建计划图，旧断点没有这两个字段则按 `completed_steps + current_plan` 退回线性图。`normalizeCheckpointMessages` 回放历史，系统提示追加 `<resume>` 块（固定句「系统检测到断点，请接着刚才的状态继续执行。」，DAG 任务额外列出节点状态与当前步骤），随后仍走 `runGuarded` 与强制反思。
- **与工具手术联动**：`runTurn` 成功收尾时若有手术日志，`markSurgeryPending` 先把状态转 `pending-verify` 并**暂不删除断点**；灵动岛导入校验通过才 `closeSurgery` 并清理断点，失败则 `rollbackSurgery` 后用这份断点直接 `resume`（恢复说明走 `<auto_recovery>`）。执行报错在 `runTurn` 内回滚并保留断点；用户中止回滚后删除；界面重载保持日志 `open`，下次挂载由 `listOpenSurgery` 补做校验。
- **长任务分治**：`task_start` 的计划超过 5 步时由 `lifecycle.start` 调 `ensurePlanFile` 写 `home/system/checkpoints/<task_id>_plan.md`，DAG 镜像带 `s1 | 文本 | depends: …`；权威状态始终是内存里的 `planGraph`，每次 `plan_done / plan_skip / plan_select` 用 `updatePlanFile` 刷新勾选与状态，模型改文件里的勾选也会在 `hydrateLongPlan` 时由 `applyProgress` 合回图。`notePlanOutcome` 发现完成数增加就置 `collapsePending`，下一次 `onRequest` 用 `longPlanLedger` 把上下文替换为「目标 + 节点状态 + 当前步骤 + 计划文件路径」，保留 system 消息与已载入工具。
- **事件**：`plan-file`（计划文件创建）、`plan-init / plan-graph / plan-step-start / plan-step-done / plan-step-skip / plan-blocked / plan-complete`（计划图推进与拦截）、`plan-step`（旧版完成一步）、`plan-collapse`（上下文已收窄）；灵动岛用它们更新计划清单。

---

## 图 18 · MCP 与技能接入

```mermaid
flowchart TB
    subgraph CFG["配置来源"]
        C1[".mcp.json<br/>只读内置"]
        C2["system/data/agent-mcp.json<br/>用户覆盖 · disabled"]
        C3[".claude/skills/<br/>*/SKILL.md 或 *.md"]
        C4["system/data/agent-skills.json<br/>disabled 路径"]
    end

    subgraph MCP["MCP 客户端（lib/agent/mcp.js）"]
        M1["loadMcpConfig<br/>合并 + normalizeServer<br/>mtime 缓存"] --> M8["toolAllowed<br/>allowTools / denyTools<br/>注册 · 设置页 · 调用"]
        M8 --> M2["syncMcpTools<br/>每轮开跑前 · 并行连接 + 策略过滤"]
        M2 --> M3{"transport"}
        M3 -->|"http"| M4["requestUrl / fetch<br/>JSON 或 SSE · Mcp-Session-Id"]
        M3 -->|"stdio（桌面端）"| M5["window.require<br/>child_process.spawn"]
        M4 --> M6["initialize → notifications/initialized<br/>tools/list（分页）→ tools/call"]
        M5 --> M6
        M6 --> M7["mcpToolDefinition<br/>mcp_server_tool · reason 必填不转发"]
    end

    subgraph SK["技能（lib/agent/skills.js）"]
        S1["listSkills<br/>扫描 + 排除 disabled<br/>frontmatter mtime 缓存"] --> S2["formatSkills<br/>每行 name：description（path）"]
        S2 --> S3["use_skill / readFile<br/>readSkill 取全文"]
    end

    C1 --> M1
    C2 --> M1
    C3 --> S1
    C4 --> S1
    M7 --> R["runtime.registerTool<br/>隐藏工具目录 → load_tools"]
    S3 --> A["按技能步骤执行任务"]
    U["capabilities.js<br/>设置页：检测 / 启停 / 增删<br/>灵动岛：MCP x/y · 技能 n"] -.-> M1
    U -.-> S1
```

**MCP**

- **配置合并**：Vault 根 `.mcp.json` 只读；`home/system/data/agent-mcp.json` 存用户新增 / 覆盖 / `disabled`。同名时逐字段覆盖，`source` 保留 `builtin`；`transport` 缺省按 `url` / `command` 推断。
- **连接缓存**：按 `transport/url/headers/command/args/env/cwd` 签名缓存客户端；同一服务器并发调用复用 pending；失败进入 30 秒冷却，避免每轮重试卡住；连接空闲 10 分钟关闭，页面 `pagehide` / 插件卸载时释放子进程。
- **stdio 仅桌面端**：通过 `window.require('child_process')` 拉起配置里的命令，不经 shell 拼接；移动端或没有 Node 能力时只报「当前平台不支持 stdio」，其它服务器与工具照常工作。
- **错误隔离**：`syncMcpTools` 并行连接，单个服务器初始化或 `tools/list` 失败只把该行标为 `error`，不阻断本轮对话；已停用或连接失败的服务器会注销其 `mcp_*` 工具。
- **工具级策略**：`allowTools` / `denyTools` 接受数组或逗号 / 空格分隔字符串，`*` 表示全部；deny 优先，allow 为空表示全部允许。策略在注册（`syncMcpTools` → `registerServerTools`）、设置页（`listMcpServers` 的 `filteredCount`）与 `callMcpTool` 三处同时校验；连接签名不含策略，改策略后下一次同步即生效，无需重连。内置服务器的策略以用户层覆盖保存，清空且无其它覆盖时删除条目、回退 `.mcp.json` 原样。
- **扫描缓存**：`.mcp.json` 与用户层按 `mtime + size` 缓存 JSON 文本，每次解析出独立对象，调用方修改返回值不会污染缓存；`writeUserConfig`（新增 / 启停 / 策略 / 删除）写入后立即失效。

**技能**

- 来源 `.claude/skills/<name>/SKILL.md`，也兼容目录下的扁平 `*.md`；frontmatter 取 `name` / `description`，缺少 `name` 时用目录名。
- 启停写 `home/system/data/agent-skills.json` 的 `disabled` 路径，不改源文件；停用后既不出现在系统提示，也不能被 `use_skill` 读取。
- 系统提示只给名称、描述与路径，索引每行一个技能（`- 名称：描述（路径）`，描述上限 200 字符，只保留 `<available_skills>` 外层标签）；命中描述后模型用 `use_skill`（隐藏工具）或 `readFile` 取全文。技能内相对路径相对于技能文件所在目录。
- **索引缓存**：frontmatter 按 `mtime + size` 缓存，文件未改时每轮只扫目录、不重读正文；改动或删除后自动失效，`readSkill` 仍单独读取全文。

**界面**：`home/system/widgets/capabilities.js` + `system/components/capabilities.js` 注册为设置页「能力」标签；概览显示 MCP / 技能数量与连接状态，支持检测、启停、增删服务器、编辑工具策略与打开技能。首次打开自动检测一次，不连接服务器时只读配置。

---

## 图 20 · 安全自举与架构演化

```mermaid
flowchart TB
    subgraph BOOT["安全自举（create_agent_tool）"]
        A1["create_agent_tool<br/>reason · tool_name · schema · js_code"] --> A2["validateToolName<br/>normalizeToolSchema<br/>compileToolCode<br/>语法自测 · 禁用 require/eval/window"]
        A2 -->|"写入前快照"| S2
        S2 --> A3["generated-tools.installGeneratedTool<br/>写 home/lib/agent-tools/&lt;name&gt;.js<br/>登记 system/data/agent-tools.json"]
        A3 --> A4["runtime.registerTool<br/>当前运行立即生效，无需重启"]
        A4 --> A5["saveCheckpoint<br/>system/checkpoints/&lt;task_id&gt;.json"]
        A5 --> A6["run.pendingNotes<br/>「你的新工具 X 已安装完成，请继续」<br/>index.js 下一轮并入 system"]
    end

    subgraph SURG["工具手术（home/lib/agent/tool-surgery.js）"]
        S1["hooks.onToolCall<br/>beginToolSurgery<br/>home/lib/**/*.js · agent-tools.json"]
        S2["create_agent_tool<br/>beginGeneratedToolSurgery<br/>生成工具 .js + 清单"]
        S3["agent-surgery/&lt;task_id&gt;.json<br/>状态 open · 每路径只记一次修改前版本<br/>备份在 agent-surgery/&lt;task_id&gt;/"]
        S4["turn-end<br/>markSurgeryPending<br/>pending-verify · 断点暂不删"]
        S5{"agent-island<br/>逐个 api.import"}
        S6["closeSurgery<br/>清理断点"]
        S7["rollbackSurgery<br/>逆序恢复备份 / 删除新建<br/>注销生成工具"]
        S8["recoverAfterSurgery<br/>buildRecoveryPrompt<br/>→ &lt;auto_recovery&gt; + resume 原断点<br/>同一任务只试一次"]
        S9["runTurn error / 用户中止<br/>立即 rollbackSurgery"]
        S10["插件重载 / 崩溃<br/>日志保持 open"]
        S11["启动 listOpenSurgery<br/>补做导入校验"]
        S1 --> S3
        S2 --> S3
        S3 --> S4
        S4 --> S5
        S5 -->|"通过"| S6
        S5 -->|"失败"| S7
        S7 --> S8
        S9 --> S7
        S10 --> S11
        S11 --> S5
    end

    subgraph HEALTH["运行时护栏（hooks.onToolResult）"]
        B1["生成工具调用结果"] --> B2["noteGeneratedToolOutcome<br/>失败 +1 / 成功清零"]
        B2 -->|"连续 3 次失败"| B3["quarantine<br/>注销运行时 / 墓碑"]
        B3 --> B4["恢复安装前备份<br/>没有备份则删除 .js"]
        B3 --> B5["记录 rolled-back<br/>pendingNotes 提示换工具"]
    end

    subgraph ARCH["架构演化（evolve/architecture.js）"]
        C1["handleTaskEnd<br/>evolution_feedback + excluded 标签"] --> C2["observeArchitecture<br/>按 category|target 连续计数"]
        C2 --> C3["system/memory/architecture/state.json<br/>streak · lastSeq · status"]
        C3 -->|"同一问题连续 3 次"| C4["repairs-&lt;month&gt;.jsonl<br/>triggered"]
        C4 --> C5["buildArchitecturePrompt<br/>repair_id 注入下一轮 system"]
        C5 -->|"Agent 调 create_agent_tool"| A1
        C4 --> C6["markArchitectureRepaired<br/>installed / repaired"]
    end

    subgraph COG["认知参考"]
        D1["buildArchitectureContext<br/>最近修复摘要"] --> D2["review Actor / Critic<br/>只作背景，不写认知节点"]
    end

    A3 -.-> B1
    B5 --> C4
    C4 --> D1
    C6 --> D1
```

**要点**

- **自举边界**：生成工具只能写纯 JS 函数体，经静态拦截（`require / import / eval / Function / app.plugins / window / document`）与 `AsyncFunction` 语法自测后才落盘；运行期 API 由模板注入（`readText / writeText / appendText / exists / list / remove / requestUrl` 等），路径同样过 `failPath` 保护。
- **同一轮继续**：安装完成后 `create_agent_tool` 主动存档并把提示塞进 `run.pendingNotes`；`index.js#handleRequest` 在下一轮请求把提示并入 system 末尾，模型直接调用新工具，不需要重新创建或重启插件。
- **三振回滚**：健康计数只对生成工具、只对真实 `{ error }` 结果生效；第 3 次失败注销运行时、恢复安装前备份（无备份则删文件），写 `rolled-back` 记录并提示模型换工具。下一次启动时文件已删除，不会被重新发现。
- **工具手术日志**：改 `home/lib/**/*.js`（含生成工具文件）或 `agent-tools.json` 前，`onToolCall` 与 `create_agent_tool` 先调 `beginToolSurgery` / `beginGeneratedToolSurgery`，把修改前版本写到 `system/data/agent-surgery/<task_id>/`，日志写同目录 `<task_id>.json`；同一任务同一路径只记一次，回滚时逆序恢复，因此「先改名再写」也能还原到最初状态。`agent-surgery` 在受保护目录里，模型不能读写。
- **成功 / 失败闭环**：成功收尾先 `markSurgeryPending`（`pending-verify`，保留断点），灵动岛在 `turn-end` 对日志里的文件逐个 `api.import`；全部能加载才 `closeSurgery` 并清理断点，任一失败就 `rollbackSurgery`（恢复备份、删除新建文件、注销生成工具），再由 `recoverAfterSurgery` 把错误与回滚清单写进 `<auto_recovery>` 并 `resume` 原断点。执行报错或用户中止在 `runTurn` 内立即回滚；界面重载保留 `open` 日志，下次挂载由 `listOpenSurgery` 补做校验。同一任务只自动恢复一次（全局标记，跨热重挂共享），已回滚的任务不再排「自改验证」轮，避免去读已被删除的新建文件。
- **架构演化独立成线**：`observeArchitecture` 不读认知标签状态机，也不受 `cognition.enabled` 开关影响；`seq / lastSeq` 保证「连续」而不是「累计」，中间隔一次任务就重新计数。来源包括 `task_end` 的 `evolution_feedback`（缺少工具 / 工具缺陷 / 环境）与 `classifyErrors` 的 `excluded` 运行层标签。
- **修复回填**：`create_agent_tool` 带 `repair_id` 时调用 `markArchitectureRepaired`，问题退出待办并写 `installed` 记录；`buildArchitectureContext` 把最近修复摘要交给 Actor / Critic 作背景，帮助认知审查理解自身边界，但运行层问题始终不写认知节点。
- **面板呈现**：认知演化面板的「架构线」是独立标签页（与「认知线」并列），`system/components/memory-monitor/cognition.js#renderArchitecture` 只读演化快照里的 `architecture` 与 `repairs`，分「待修复 / 观察中 / 最近修复记录」三组；错误类型表也按层拆开——认知线只列 `logic. / rule.` 的「认知层」，`tool. / env. / path. / edit. / mcp.` 等「运行层」标签与修复记录一起放在架构线。「记忆引擎」面板则保留概览 / 用户轨 / Agent 轨 / 灵动岛 / 配置五个页签。

---

## 图 21 · 会话树与分支

```mermaid
flowchart TB
    subgraph STORE["会话日志（home/lib/agent/sessions.js）"]
        A1["home/system/data/agent-sessions/&lt;id&gt;.jsonl<br/>meta / message / title / snapshot / compaction / branch / checkout"]
        A2["replaySessionEntries<br/>按事件顺序重建 nodes · leafId · title"]
        A3["pathToRoot(nodes, leafId)<br/>只回溯当前叶 → 模型上下文"]
    end

    subgraph TREE["消息树"]
        B1["appendNode(message)<br/>id · parentId · at · 推进 leafId"]
        B2["persistDelta<br/>当前路径 vs nextMessages<br/>逐条写 message，整体变化写 snapshot"]
        B3["branchHeads<br/>按叶列分支 · 标记 current"]
        B4["branchOutline<br/>DFS 折叠线性链 → 分叉点 / 叶行<br/>预计算 ├─ └─ 前缀 · 当前叶可回切"]
    end

    subgraph BRANCH["分支与切换"]
        C1["createBranch(fromMessageId)<br/>以该节点为父重开一条线"]
        C2["switchBranch(leafId)"]
        C3["checkoutSession<br/>写 branch / checkout 事件"]
        C4["restoreSessionPath<br/>回放叶路径 + 补未落节点的尾部"]
    end

    subgraph TITLE["会话命名（titling.js）"]
        D1["首轮主回复后 maybeModelTitle<br/>仅在 default / stub 时自动命名"]
        D2["namingContext<br/>首条提问 + 最近 5 轮 · 跳过摘要"]
        D3["SiliconFlow：loadConfig + chat<br/>JSON {title} → sanitizeTitle"]
        D4["renameSession(source=user)<br/>regenerateTitle(force=true)"]
    end

    subgraph CP["断点续传"]
        E1["checkpoint 记录 leaf_id<br/>+ 当前分支消息"]
        E2["resume → restoreSessionPath(leaf_id, messages)<br/>锚点失效则退回线性基线"]
    end

    subgraph UI["界面"]
        F1["agent-island<br/>常驻 agent：重挂时按 plugin 共享同一实例<br/>提交 / 恢复前用 AGENT_MODULE_STAMP 判断是否换代码<br/>轮末对本轮 lib 改动做导入校验 → selfUpdate 快照<br/>有手术日志时 close / rollback，失败自动恢复原断点<br/>已回滚任务不再排自改验证轮<br/>导入通过且有改动 → 等空闲后自动提交「自改验证」轮（最多 2 轮）<br/>启动扫描 open 手术日志补做导入校验<br/>session:rename / retitle · branch:create / switch<br/>panel:open / close → 会话在前台时隐藏自身<br/>订阅 memory/bus → 认知 / 架构演化卡片（前因 + 结果）"]
        F2["agent-task<br/>左侧会话列表：按 updatedAt 分组<br/>今天 / 昨天 / 7 天内 / 30 天内 / 更早<br/>标题 / 消息数 / 修改时间变化即静默重读（无「最近任务」）<br/>回放用 displaySessionEntries：压缩前对话保留<br/>上下文摘要默认折叠 · 标题行显示阶段 / 步数<br/>标题行 ✎ / ↻ / ⑂ · 回复下 ⑂ 分支 / ⧉ 复制（历史条目只留复制）<br/>用户消息也带 ⧉ 复制；注入的 &lt;memory_pack&gt; 拆成默认折叠的「记忆注入」条<br/>⑂ 浮层渲染 tree rows（┬ 分叉 · ○ ● 叶）· 点叶切换<br/>前台实时块：阶段 / 计划 / 逐条轨迹（正文段与工具行按发生顺序追加，连续工具行合并成一框）/ 思考 / 流式正文 / 续跑提示<br/>对话流末尾：自更新校验行（成功 / 失败原因）· 自改验证轮（标题「自改验证」）"]
    end

    B1 --> B2 --> A1
    A1 --> A2 --> A3
    A2 --> B3
    A2 --> B4
    B1 --> C1 --> C3
    C2 --> C3 --> C4 --> B1
    E1 --> E2 --> C4
    D1 --> D3
    D2 --> D3 --> D4 --> A1
    D4 --> F1
    C1 --> F1
    C2 --> F1
    F2 -->|"panel:open / close"| F1
    F1 -->|"task:state.live"| F2
    A2 -.->|"当前分支 messages"| D2
```

**关键机制**

- **事件溯源**：会话仍是一个 JSONL 文件，每行一条事件。`message` 事件带 `{ id, parentId, message, at }`；`snapshot` / `compaction` 写入完整 `nodes` 与 `leafId`，作为新的基线（压缩后旧分支被收拢为单叶）；`branch` / `checkout` 只移动当前叶，不改消息内容。`replaySessionEntries` 是纯函数，运行时与测试共用；界面另走 `displaySessionEntries`（见下）。
- **模型上下文只取当前叶**：`pathToRoot(nodes, leafId)` 从叶回溯到根，按根→叶顺序返回消息；`session.messages` 始终等于这条路径，因此分支不会把另一条线的历史带进请求。节点 `id/parentId` 只存在于日志与回放结果中，不塞进发给模型的 `message` 对象。
- **兼容旧会话**：没有 `id/parentId` 的 `message` 事件按行号合成稳定 id（`m_l<index>`），快照里的消息按 `m_s<entry>_<i>`、压缩基线按 `m_n<entry>_<i>` 合成，旧文件打开后即可参与分支，不需要迁移。
- **写入**：`persistDelta` 比较「当前叶路径」与 `nextMessages`；共同前缀不变、尾部是新消息时逐条 `appendNode` 并写 `message`；路径结构变化（压缩、恢复基线）时整体写 `snapshot`。分支操作在运行时之外执行，先 `waitCompaction()`，运行中禁止改名 / 切分支。
- **断点续传兼容**：`saveCheckpoint` 记录 `leaf_id` 与当前分支消息；`resume` 先回到该叶，再由 `restoreSessionPath` 用重叠前缀补上尚未落成节点的尾部（如「工具执行中」），找不到锚点时退回线性基线，不重复已完成消息。
- **命名**：`titling.js` 走记忆引擎的硅基流动配置（`loadConfig` + `chat`），未配 `apiKey` 时回落 `api.agent.quick`；`sanitizeTitle` 清理 JSON、引号、句末标点并拒绝「新会话」。标题来源分为 `default / stub / model / user`：自动命名只覆盖前两者，手动改名写 `user` 后不再被自动覆盖，`↻` 按钮强制重新命名。占位标题（stub）只取**第一条**用户消息并写一条 `title` 事件，之后追加「继续」等消息不会覆盖已有标题。Node 环境没有 `window` 时直接跳过，避免单测触发网络。
- **分支树而非平铺列表**：`branchOutline(session)` 对 `nodes` 做深度优先遍历，把无分叉的线性链折叠掉，只保留分叉点（`┬`，显示子分支数）与叶节点（`○` 未选中 / `●` 当前）；每行预计算 `prefix`（`├─ / └─ / │`）与缩进 `depth`，界面不用自己算树。当前叶若还有子节点也算叶（`pending`，等待新消息），点它可以回到分叉点继续。`branchHeads` 保留为扁平叶列表供旧调用方与测试使用。
- **界面回放与运行时回放分开**：运行时用 `replaySessionEntries`，压缩 / 快照会重置基线（模型只拿摘要 + 尾部）；界面用 `displaySessionEntries`，在基线重置前冻结旧分支路径，历史条目标 `archived`（不渲染分支按钮，只保留复制）。基线重置时用 `carriedMessages` 按消息内容做多重集抵消：快照会用新 id 重写整条历史，只比较「旧路径尾部 ↔ 新基线头部」会把同一批消息重复归档，面板块数随快照次数成倍增长（实测 16 条事件膨胀到 821 块、重复 483 条）。比对前 `messageKey` 会剥掉用户消息里的 `<memory_pack>` 与 `memory-state` 注释：快照落盘的是注入后的正文，增量事件是注入前的，不剥会把同一条提问当成「归档 + 当前」两条。当前分支若仍停在 tool 消息上（旧记录 / 异常结束），面板在末尾补一条系统提示，只影响显示。上下文摘要渲染成默认折叠的块，首次展开才渲染 markdown，展开状态按节点 id 记住。**面板静默刷新先比会话文件的 `mtime:size`**：打开面板时 `task:ping` 会让状态广播再排一次刷新，文件没变就直接返回，不重建整段对话。文件确实变了也不一定整段重画：`loadTranscript` 按内容给每块算 key（消息 / 摘要用 `role + 正文摘要 + archived`，工具组只看首条调用，重复文本按出现次序加 `#2`），同会话刷新做 keyed reconciliation——复用同 key 节点的 DOM（保留展开状态与已渲染 markdown），新增块就地创建、消失块移除、顺序用 `insertBefore` 校正；只有换会话 / 首次加载 / 解析失败退纯文本才 `textContent=''`。压缩与快照会给带回的消息换新 id，按 id 认领会整段失配；按内容认领后，压缩只是在中间插入一块摘要、把旧前缀标成归档，不再触发「重置区块」。工具组边跑边追加结果时 key 不变、内容签名变化，只重画这一组。滚动跟随用 `followTail` 记「用户是否贴底」：只有用户把对话往上翻（scrollTop 变小且不贴底）才停止跟随，内容长高、平滑滚动动画途中都不改变它；实时渲染期间用 requestAnimationFrame 逐帧贴底，避免长文本一跳一跳。
- **后台 surface 不随 lib 热更新**：内核处理 `home/lib/**` 变更只 `invalidateAll() + requestRender()`，不会重挂 `surfaces: { background: true }` 的常驻组件，`agent-island` 构造时留下的旧 `createVaultAgent` 会一直生效。因此岛在每次空闲 `task:submit` 与断点恢复前 `api.import('lib/agent/index.js')`，用模块求值戳 `AGENT_MODULE_STAMP`（不是工厂函数引用）判断是否真的换过代码；戳变了才取消旧订阅、换新实例并 `agent.open(当前会话)`。widget 自带 import 图与 `api.import` 缓存是两份模块求值，函数引用永远不相等，拿它比较会在每次提交都误报「检测到 lib 热更新」。
- **自改后的闭环校验与自动验证轮**：`agent-island` 在 `tool-start` 记录本轮对 `home/lib/**` 的 `writeFile / editFile`，`turn-end` 后清缓存逐个 `api.import`，结果写入 `state.selfUpdate` 并随快照广播；`agent-task` 在对话流末尾画一行自更新校验结果（成功 / 失败原因）。导入全部通过且确有 lib 改动时，岛用 `lib/agent/self-verify.js` 的 `shouldAutoVerify` 判断，再以 400ms 轮询等 `agent.busy` 归零（`turn-end` 时 `busy` 尚未清）后向同一会话自动提交 `buildVerifyPrompt` 生成的**自改验证轮**，标题「自改验证」。默认最多 `AUTO_VERIFY_LIMIT = 2` 轮；用户中止、出错、已有排队输入、会话被切换、手动提交 / 新建会话 / 新建任务都会取消它。验证轮要求直接做行为验证（调用改动过的工具或搭最小复现场景），不得用「导入成功」代替；需要回归时用 `run_vault_check`。Agent 在同一轮也可主动调 `verify_lib` 做导入校验、`run_vault_check` 跑仓库测试与架构检查。**导入失败且有手术日志时不再只标红**：先 `rollbackSurgery` 按日志恢复 `home/lib` / 生成工具清单，再 `recoverAfterSurgery` 把错误写进 `<auto_recovery>` 并恢复原断点（同一任务只恢复一次）；用户中止轮跳过校验，界面重载则留待下次挂载补做。
- **演化可见性**：认知 / 架构演化在任务收尾后异步运行，结果走 `lib/memory/bus.js`。`agent-island` 订阅 `evolve-start / evolved / evolve-dry-run / evolve-rejected / evolve-skip / evolve-error / evolve-rollback-done / architecture-triggered / architecture-repaired / architecture-rolled-back`，把「任务、量级、标签累计、触发原因、具体信号」与「写入版本 / 演练草案 / 打回意见 / 修复待办」画成演化卡片；任务仍在跑时不抢焦点，收尾或空闲时重新亮岛。没有认知标签的 skip 不弹，避免每轮都打断。
- **后台重挂不能杀任务**：`background.restart` / 视图重绘会先卸载再挂载灵动岛。两个实例通过 `globalThis[Symbol.for('space-runtime.agent.island.instance')]` 共享同一个 Agent（键含 plugin 实例）；新实例挂载即接管并清掉旧实例排的「无人接管再中止」定时器。旧实例卸载时只在自己仍是 `shared.agent` 且 `busy` 时排 2 秒定时器，真没人接管（插件卸载 / 长期离线）才 `abort({ keepCheckpoint: true })`。实测 `background.restart('agent-island')`（`restartCount` +1）期间把 `busy` 打桩为 true：仍是同一个 Agent 实例、`pendingAbort` 归零、`abort` 未被调用。
- **界面**：`agent-task` 标题行提供 ✎ 手动改名、↻ 按上下文重新命名、⑂ 分支浮层（渲染 `tree.rows`，点叶行切分支）。用户消息与 assistant 回复下方都有 ⧉ 复制，assistant 回复另有 ⑂ 分支。用户消息在落盘时可能带着 Agent 注入的 `<memory_pack>`：展示时 `splitInjectedMemory` 把注入段拆出来，正文只显示用户自己写的话（没有正文时气泡隐藏），注入段渲染成默认折叠的「记忆注入」条，标题行给出模块 id 与 tokens，展开才显示原文；复制只取正文，不带注入包与状态注释。按钮通过 `api.bus` 发 `session:rename / session:retitle / branch:create / branch:switch`，由 `agent-island` 调运行时 API。历史会话的分支 / 改名 / 重命名请求都会先打开该会话；`regenerateTitle` 失败返回 `null`，界面提示检查模型配置。
- **会话状态要随轮次刷新**：`turn-start / main-done / turn-end / error` 都带 `session: sessionInfo(...)`，灵动岛写回 `state.session`；否则分支树与消息数会停在打开会话那一刻。快照同时携带 `createdAt / updatedAt / titleSource`，会话列表据此判断是否需要重读。`task:state.live` 携带阶段、计划、工具轨迹、逐条轨迹 `items`、思考片段、当前正文与重试 / 续跑提示，会话面板据此在对话流末尾绘制「思考 / 计划 / 逐条执行过程 / Agent 生成中」，面板标题行同时显示「阶段 · N 步」；面板打开时通过 `panel:open / close` 让灵动岛隐藏，过程只在前台出现。系统提示要求长任务每 3–5 步用一两句话汇报进度。
- **运行时逐条落进对话流**：`state.liveItems` 按发生顺序累积本轮的「正文段」与「工具行」——`chunk` 正文在下一次 `tool-start / tool-blocked` 时由 `closeLiveText` 收成一条 text 项（已收起的段清空 `state.text`，避免同一段文字再被画一次），工具开始 / 被拦截时推入 step 项，快照取末尾 40 条并回填步骤最新状态。面板用「text 用时间 + 长度、step 用 id」做键，前缀一致就只追加新节点，连续 step 项并进同一个步骤框；状态变化只改 `is-*` 类名与标记（`· / × / ⊘ / ✓`），不重建节点。这样工具一跑、一段话一说完就出现在对话流末尾，而不是等落盘后才整段冒出来；轮末实时块被撤下，落盘消息刷新后无缝接上。新增的对话块与实时行带 `is-enter` 进场动画（`prefers-reduced-motion` 下关闭），落盘追加时平滑滚到底。追加是否跟底仍只看 `followTail`：用户停在上面时新节点照常追加但不抢滚动，回到底部后继续跟随。
- **会话列表按改动时间分组**：`agent-task` 左侧只列会话（无「最近任务」），按 `updatedAt` 分今天 / 昨天 / 7 天内 / 30 天内 / 更早。面板对 `state.session` 取 `id|title|messageCount|updatedAt|leafId` 指纹，指纹变化（模型自动命名、手动改名、本轮落盘）且面板开着就 debounce 重读，读取消进行中记 `pending` 读完补跑；当前会话的时间取运行时值与列表值较大者，标题优先运行时值，重读落地前也不会闪回旧名。`listSessions` 在条目没有时间时退回文件 mtime。
- **流式正文**：主循环以 `stream: true` 调用内核，默认 provider 用 SSE 解析 `delta.content` 与 `delta.reasoning_content`，工具调用参数按 `index` 拼接；桌面端 `fetch` 受 CORS 阻挡时回落 Node `http/https`，移动端两端都不可用时退回 `requestUrl` 整段响应。流式期间每个 chunk 都会刷新 `run.lastActivity`，长回复不再被空闲超时误杀；思考片段只走 `onChunk(reasoning:true)`，不写入会话，也不混进收尾反思的正文。

---

## 图 22 · 计划 DAG 与执行闸门

```mermaid
flowchart TB
    subgraph IN["登记（task_start）"]
        A1["steps[{id,text,dependsOn}]<br/>plan_mode: auto / linear / dag"] --> A2["normalizePlan<br/>补 id · 去重改名<br/>丢弃未知 / 自环依赖"]
        A2 --> A3{"topoOrder 有环？"}
        A3 -->|"是"| A4["拒绝 task_start<br/>回环路径 s1 → s2 → s1"]
        A3 -->|"否"| A5["graph {nodes, active}<br/>唯一就绪节点自动激活"]
    end

    subgraph GATE["执行闸门（lifecycle.checkTool）"]
        B1["写操作<br/>writeFile / editFile / appendToNote"] --> B2{"存在 active 节点？"}
        B2 -->|"是"| B3["放行"]
        B2 -->|"否，多个就绪"| B4["拦截：先 plan_select"]
        B2 -->|"否，零就绪"| B5["拦截：先 plan_done / plan_skip"]
        B6["task_end"] --> B7{"全部 done / skipped？"}
        B7 -->|"否"| B8["拦截：先走完计划图"]
        B7 -->|"是"| B9["进入收尾反思"]
    end

    subgraph ADV["推进工具"]
        C1["plan_select<br/>step_id · reason"] --> C2["selectStep<br/>只能选依赖已满足的节点"]
        C3["plan_done<br/>step_id · reason"] --> C4["markDone<br/>唯一后继自动激活"]
        C5["plan_skip<br/>step_id · reason · note"] --> C6["markSkip<br/>skipped 视为后继已满足"]
        C2 --> G["planGraph<br/>权威状态"]
        C4 --> G
        C6 --> G
    end

    subgraph PERSIST["落盘与恢复"]
        D1["plan_nodes · active_step"] --> D2["checkpoint JSON"]
        G --> D1
        D3["&lt;task_id&gt;_plan.md<br/>DAG 镜像 / 超过 5 步"] --> D4["parsePlanText + applyProgress"]
        D4 --> G
        D2 --> D5["taskFromCheckpoint<br/>重建 graph + active"]
        D5 --> G
    end

    subgraph UI["界面"]
        E1["agent-island<br/>plan-init · plan-graph<br/>plan-step-start / done / skip<br/>plan-blocked · plan-complete"]
    end

    A5 --> B1
    A5 --> G
    G --> D3
    G --> E1
```

**关键机制**

- **约束范围**：DAG 只约束任务计划步骤，不约束同一轮里的工具调用顺序、回滚顺序或后台作业；读工具、`plan_*` 与 `task_end` 的完成校验之外不受写闸门影响。
- **规范化**：字符串 / 字符串数组按线性链自动串前置；对象数组按显式 `dependsOn` 建 DAG，`plan_mode:"linear"` 可强制串行。最多 8 步、每步 160 字；重复 id 自动改名并警告；不存在的前置与自环只丢边并警告；真正的环直接拒绝 `task_start`，错误里带回环路径。
- **激活语义**：恰好一个节点就绪时自动激活；多个节点同时就绪时不自动选，写操作被拦截并要求 `plan_select`；零个就绪时提示先用 `plan_done / plan_skip` 处理前置。`plan_done / plan_skip` 都只能作用在依赖已满足的节点上，越序会被拒绝。
- **完成与跳过**：`skipped` 对后继等同已满足；`isPlanComplete` 只认 `done / skipped`。`task_end` 的完整性校验放在 `checkTool`，模型主循环里提前调用也会被拦；失败路径、用户中止与反思回合绕过该闸门。
- **落盘**：计划图状态只存在 `lifecycle.planGraph`；`plan_nodes / active_step` 写入断点，`current_plan / completed_steps / current_step` 由它派生以兼容旧界面。超过 5 步的计划文件只是镜像，推进与恢复都以图为准；文件勾选变化在恢复时用 `applyProgress` 合回。
- **失败与兼容**：计划图成环或为空时 `task_start` 抛错；恢复时若 `plan_nodes` 成环则退回 `planItems` 的线性图；旧计划没有依赖信息时同样按线性链处理。
