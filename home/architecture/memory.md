---
date: 2026-10-27
updated: 2026-11-03
verified: 2026-11-03
tags:
  - architecture
  - mermaid
permalink: home/architecture/memory
---

# 记忆 · 组成 / 时序 / 被动意图

> 索引：[[home/ARCHITECTURE]]。本文件只放 4 张图，按需读取。

## 图 11 · 记忆引擎组成

```mermaid
flowchart LR
    subgraph SRC["来源"]
        S1["task_end 自评<br/>magnitude / errors"]
        S2["用户行为<br/>打开 / 停留 / 修改 / 切空间 / 拖拽"]
        S3["用户指令文本"]
    end

    subgraph REC["记录（system/memory）"]
        F1["facts-YYYY-MM-agent.jsonl"]
        F2["facts-YYYY-MM-user.jsonl"]
        C1["clusters-YYYY-MM.jsonl"]
        E1["evolution-YYYY-MM.jsonl"]
        A1["cognition/audit/audit-YYYY-MM.jsonl"]
        A2["architecture/state.json<br/>repairs-YYYY-MM.jsonl"]
    end

    subgraph THINK["认知加工"]
        T1["tracker / cluster<br/>连续性聚类"]
        T2["evolve/taxonomy<br/>错误标签归类<br/>只留 logic.* / rule.*<br/>（micro 只做本地匹配）"]
        T3["evolve/state<br/>标签状态机 · 水位线<br/>全局 evolve:run / evolve:apply 锁"]
        T4["evolve/review<br/>管理者 quick · 审查者只读子 Agent<br/>（Core 画像窗口）"]
        T5["evolve/graph<br/>Core / Category / Basic 双链"]
        T6["evolve/architecture<br/>工具 / 环境问题独立计数<br/>3 次触发修复待办"]
        T7["evolve/role-tools<br/>read_task_record · search_cognition_nodes<br/>只读 · 主 Agent 不可见"]
    end

    S1 --> T2
    S1 --> F1
    S2 --> T1
    S3 --> T1
    S3 -->|"指令语言样本"| T4
    T1 --> F2
    T1 --> C1
    T2 --> T3
    T2 -->|"excluded（运行层）"| T6
    S1 -->|"evolution_feedback"| T6
    T3 -->|达到触发条件| T4
    T4 -->|"审查者按需调用（≤3 步）"| T7
    T4 --> T5
    T5 --> E1
    T5 --> A1
    T5 --> V["cognition/version.json<br/>active_anchor.json"]
    T5 -->|"onRequest 切片"| P["系统提示中的 cognition_slice"]
    T6 --> A2
    T6 -->|"onRequest 修复待办"| P2["系统提示中的 architecture_repairs"]
    T6 -->|"仅作背景"| T4
```

**原则**

- 记忆是**旁路**：失败只记录日志，不阻断主线对话。
- 演化只吸收**认知层错误**（`logic.* / rule.*`）；工具失败、路径/权限/超时/平台限制等运行层问题不累计认知标签、不触发认知审查，只留在任务记录、审计 `excluded` 与 `tool_backlog`，并另走 `evolve/architecture` 独立计数（同一「分类｜目标」连续 3 次触发修复待办）；修复记录只作认知审查的背景，不进节点。门卫（gatekeeper）不再参与指令演化，旧 `anchor` 只在 `cognition.enabled === false` 时回退注入。
- 提示词只拿**切片**：Core 全取 + 命中 Basic + 父 Category + 一层邻居，不把整张图谱塞进上下文；同一 trace 的后续步骤复用 60 秒缓存。
- 用户画像走同一条审查链，不另设管道：Actor 读最近高权重**用户指令样本**归纳稳定偏好，默认攒够 `profileMinTasks`（20）个任务且距上次更新 `profileCooldownDays`（14）天才允许改 Core；窗口未到期时 Core 只能因两条 Category 互斥而改动。改 Core 一律走 **major** 版本，更新后窗口计数清零。

---

## 图 12 · 记忆一次请求内的时序

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant G as Agent 运行时
    participant L as lifecycle
    participant E as evolve/engine
    participant X as taxonomy
    participant S as state
    participant R as review
    participant N as graph
    participant M as memory/engine

    U->>G: 对话 / 打开文件 / 修改笔记
    G->>M: onToolCall / onToolResult
    M->>M: tracker / cluster → facts / clusters

    G->>L: task_end（magnitude / errors[{tag,detail}] / trace）
    L-->>G: task-end 事件（界面先更新）
    L->>E: handleTaskEnd（异步，失败只记日志）
    E->>E: 只看 errors / errorTags<br/>（[{tag,detail}]，轨迹失败与 evolution_feedback 不进演化）
    E->>E: 画像窗口 + 用户指令样本<br/>（任务数 / 天数未达标不得改 Core）
    E->>X: classifyErrors<br/>只留 logic.* / rule.*<br/>运行层错误 → excluded
    E->>E: observeArchitecture<br/>excluded + evolution_feedback<br/>同一问题连续 3 次 → 修复待办
    E->>S: 读版本 / 错误状态 / 蒸馏水位线
    alt 已蒸馏 / micro / 无认知错误 / 未达阈值 / 冷却中
        E-->>S: 只记录并标记 distilled
    else 已修复标签复发
        E->>S: 目标快照=当前版本才自动回滚，否则记 rollback-candidate
    else 触发
        E->>R: reviewLoop（Actor 单次 → Critic 只读子 Agent，≤2 轮）
        alt dryRun 或审查失败
            E->>S: 写审计 + lastReviewAt 冷却，不改图谱
        else 通过且草案非空
            E->>N: 先写快照（含演化前状态）→ 写节点 → version.json → active_anchor<br/>（含 Core 则版本走 major）
            E->>S: 任一步失败按备份恢复文件 / 版本 / 状态
        end
    end

    G->>M: onRequest（每一步模型调用）
    M->>N: buildCognitionSlice（同一 trace 60 秒缓存）
    N-->>M: Core + 命中 Basic + 父 Category + 邻居
    M->>G: system 消息追加 cognition_slice<br/>（首轮另附 architecture_repairs 待办）
```

**读图要点**

- `onRequest` 每步都会触发；`step 0` 视为新一轮，沿用同一 trace，切片缓存按 traceId + 用户文本命中。
- 用户指令只进「聚类」记录，不再过门卫；画像证据直接取用户轨里的高权重 instruction 样本。
- 演化整链**全局串行**：`handleTaskEnd` 持 `evolve:run`，写入段再持 `evolve:apply`；不再按标签并行，避免并发覆盖 `version.json` 与计数器。
- 审查者走**只读子 Agent**：`runRole(agent)` 以 `subagent: true` 启动内核循环，工具白名单 `read_task_record / search_cognition_nodes`，最多 3 步；配置独立认知端点或存在测试桩时自动退回单次推理。记忆切面对 `subagent` 运行整体跳过：不注入 `<cognition_slice>`，也不把角色任务记成用户指令或工具事实。
- 演化范围**只含认知层**：`classifyErrors` 把 `tool.* / env.* / path.* / edit.* / mcp.* / task.* / context.*` 与 `unknown` 归入 `excluded`，任务记录里的失败轨迹与 `evolution_feedback` 也不参与分类；`excluded` 除写审计外，还与 `evolution_feedback` 一起交给 `evolve/architecture` 做独立连续计数。无论认知是否启用，架构观察都会执行。触发演化时若仍有 `unknown`，审查者必须逐条给出归类建议（现有标签或合法前缀的新标签），`reviewLoop` 校验覆盖后才放行；结果写入审计 `unknownClassify`，新标签由 `taxonomy.applyClassifications` 持久化。
- 画像窗口按 `error-state.profile` 计数：普通任务 +1，更新 Core 后清零；窗口不改变任务量级。

---

## 图 19 · 认知演化引擎（触发 → 审查 → 写入）

```mermaid
flowchart TD
    A["task_end<br/>magnitude · errors[{tag,detail}] · trace[]"] --> B{"distilled.json<br/>已提炼?"}
    B -->|是| Z["跳过"]
    B -->|否| C["taxonomy.classifyErrors<br/>本地关键词 →（非 micro 才调用）模型聚类<br/>只留 logic.* / rule.*，其余进 excluded"]
    C --> CA["evolve/architecture<br/>excluded + evolution_feedback<br/>按「分类｜目标」连续计数<br/>3 次 → 修复待办 repair_id<br/>（认知关闭时仍执行）"]
    CA --> CA1["architecture/state.json<br/>repairs-YYYY-MM.jsonl"]
    CA -.->|"最近修复记录只作背景"| K
    CA -.->|architecture-triggered| EV["emitMemory → agent-island 演化卡片<br/>前因：任务 / 量级 / 标签累计 / 触发原因<br/>结果：写入 / 演练 / 打回 / 未触发 / 修复待办"]
    C --> E["state：标签状态机<br/>active / fixed · lastReviewAt 冷却"]
    E --> F{"触发条件"}
    F -->|micro| S1["只记录 + 水位线"]
    F -->|medium / major| G{"同批标签<br/>冷却中?"}
    F -->|fixed 标签复发<br/>不限观察窗口| H["回归测试通道"]
    F -->|非 unknown 标签累计 N 次| G
    G -->|是| S1
    G -->|否| R1["reviewLoop<br/>Actor quick · Critic 只读子 Agent<br/>持 evolve:run 全局锁"]
    H --> H1{"fixedVersion = 当前版本<br/>且 autoRollback?"}
    H1 -->|是| H2["rollbackObservation<br/>恢复文件 + version / latest / counters / anchor<br/>版本进黑名单"]
    H1 -->|否| H3["审计 rollback-candidate<br/>旧快照不回滚"]
    H3 --> R1
    E -.->|"error-state.profile"| PF["画像窗口<br/>tasksSince ≥ profileMinTasks<br/>且距上次更新 ≥ profileCooldownDays"]
    PF --> K
    R1 --> K["Actor：起草<br/>附黑名单 / 画像窗口 / 用户指令样本<br/>避免重复被回滚的变更"]
    K --> L["Critic：可执行 / 覆盖性 / 可证伪<br/>证据与规则分离 · unknown 必须逐条归类<br/>只读子 Agent：可核对任务卷宗与图谱（≤3 步）"]
    L -->|打回，≤ maxReviewRounds| K
    L -->|通过且 unknown 归类齐全| M["validateProposal<br/>层级 · 证据 · 晋升数量 · 重复 id<br/>body 不得混入 taskId / 日期<br/>Category / Core 至少 3 个真实 taskId<br/>Core 需互斥 Category 或画像窗口到期"]
    M --> N{"dryRun?"}
    N -->|是| O["写审计 + 置 lastReviewAt 冷却"]
    N -->|否| N2{"草案为空?"}
    N2 -->|是| O2["no-change：不推进版本、不改标签"]
    N2 -->|否| P["先写快照（含演化前 state）<br/>→ 写节点 → version.json → 锚点"]
    P -->|任一步失败| P2["按备份恢复文件 / 版本 / 状态<br/>并删除本次快照"]
    P --> Q["标签 fixed + 观察期"]
    O --> R["markDistilled 水位线"]
    O2 --> R
    S1 --> R
    P2 --> R
    Q --> R
    H2 --> R
    O -.->|evolve-dry-run| EV
    P -.->|evolved| EV
    O2 -.->|no-change| EV
```

**规则**

- Basic 是具体动作；同类 Basic 至少 `promoteCount`（默认 3）条才允许晋升 Category；Core 只有两条通道：两条 Category 规则互斥，或**用户画像窗口到期**且多条指令/轨迹显示稳定偏好。
- 规则与证据分离：节点 `body` 必须是脱离本次任务也能照做的动作或可证伪判据；taskId、日期、「本次任务」经过只进 `evidence[].note`。`validateProposal` 发现正文混入 taskId 或「本次/本轮任务」直接打回。Category / Core 的晋升与重写至少要有 3 个不同 taskId 的 evidence（含当前任务、Category 下 Basic、Core 互斥 Category 的证据），不足则要求改写 Basic。
- 用户画像与 Core：证据取用户轨里最近的高权重 instruction 样本 + 最近任务列表；默认攒够 `profileMinTasks`（20）个任务、距上次更新 `profileCooldownDays`（14）天才允许改 Core，画像节点至少引用 **3 个真实 taskId**，更新后 `error-state.profile` 计数清零；任何 Core 改动都按 **major** 记版本。手动触发 / 重放旧任务不计入窗口。
- 横向 `related` 必须带 `evidence`，节点 `evidence[].task` 必须是真实 taskId。
- `version.json`：micro 不变、minor +patch、medium +minor 且 patch 归零、major +major。
- 演化范围只认认知层错误：`logic.* / rule.*` 之外（`tool.* / env.* / path.* / edit.* / mcp.* / task.* / context.*` 与 `unknown`）一律进审计 `excluded`，不累计标签、不进阈值、不会被标成 fixed。
- unknown 兜底归类：一旦进入审查，`unknown` 必须被审查者逐条归类（归入现有标签，或按 `logic. / rule. / tool. / path. / edit. / mcp. / task. / context. / env.` 前缀新建），覆盖不全则视为打回并带意见重写；归类结果进审计 `unknownClassify`，新标签写回 taxonomy。
- 运行层另走**架构演化**：`excluded` 与 `evolution_feedback` 交给 `observeArchitecture`，按「分类｜目标」连续计数；相邻任务连续 3 次才触发 `triggered` 并给出 `repair_id`，由下一轮系统提示交给 `create_agent_tool` 修复。认知关闭（`cognition.enabled === false`）时架构观察照常执行，只是不再进入认知审查。
- 不送入认知演化的字段：`trace` 里的失败调用（只保留成功调用作为审查脉络）与 `evolution_feedback`（工具/环境反馈，只进 `tool_backlog` 与架构演化）。架构修复记录只以摘要形式进入 Actor / Critic 的背景，用于理解自身边界，不得据此修改认知节点。
- 审查冷却：dry-run、被驳回或 no-change 的标签会写 `lastReviewAt`，`reviewCooldownMinutes`（默认 360）内同一标签不再重复跑整条审查链；设置页以「审查冷却（小时）」暴露 0–168（0 即不冷却）。演练冷却额外记 `lastReviewDryRun`，关闭 dry-run 后不被演练期记录挡住，第一次真实审查立即放行。
- 触发可见性：`handleTaskEnd` 在审查开跑前发 `evolve-start`，结束发 `evolved / evolve-dry-run / evolve-rejected / evolve-skip / evolve-error / evolve-rollback-done`；`observeArchitecture` 发 `architecture-triggered`，`markArchitectureRepaired` / `recordArchitectureRollback` 发对应完成事件。`agent-island` 订阅 `memory/bus`，把任务、量级、标签累计、触发原因与结果画成演化卡片；任务还在跑时不抢焦点，结束后重新亮岛。
- 写入原子性：先落快照（`manifest.json` 里含演化前 `version` / `errorState` / `anchor` 与全部待改文件内容）再动图谱；任何一步失败都按备份恢复，绝不留下半张图谱。
- 回滚只在 `fixedVersion === 当前版本` 时自动执行；快照恢复 `version.latest` / `counters` / 快照列表 / anchor，版本写入 `blacklist` 并作为 Actor/Critic 的输入。
- 容量控制：`history/` 只保留最近 20 份快照；审计超过 1.5MB 轮转为 `audit-<时间>.jsonl`，只留最近 3 份归档。
- 审查者运行方式写审计：`review.reviewer { mode, steps, tools, model, transport, fallback }`；agent 模式 `model` 为 `agent`（子 Agent 不传模型，沿用 `settings.agentModel`，认知模型只用于 quick 直连）。子 Agent 失败自动回退单次推理（`fallback: agent-error`），配置独立认知端点时直接走直连（`fallback: separate-endpoint`），审查语义不变。
- `cognition.dryRun` 默认 `true`：只写 `cognition/audit/` 审计，不改图谱。

---

## 图 13 · 被动意图与上下文触发

```mermaid
flowchart TD
    A["passive-intents（background 服务）"] --> B["workspace file-open / active-leaf-change"]
    A --> C["轮询选中文本<br/>连续两次相同才算稳定"]
    B --> D["120ms 去抖 → evaluate"]
    C --> D
    D --> E["contextOf：文件 / 文件夹 / 标签<br/>字数 / 选中长度"]
    E --> F["按规则顺序 matchRule"]
    F -->|命中| G["冷却检查 + 倒计时"]
    G --> H["bus 'agent' ：intent:show<br/>→ agent-island 显示"]
    H --> I{"用户操作"}
    I -->|执行| J["intent:action<br/>内置动作 / 带 prompt 进 Agent"]
    I -->|忽略 / 超时| K["intent:dismiss / clear<br/>写意图日志"]

    L["context-trigger（background 服务）"] --> M["读 context-rules.json"]
    M --> N["匹配当前文件 / 空间"]
    N --> O["广播 context:applied<br/>→ 侧栏绑定 / CSS 片段 / smart-sidebar"]
```

**配置位置**

- 被动意图：`home/system/passive-intents.json` + `home/system/data/passive-intent-*.json`
- 上下文规则：`home/system/context-rules.json`
