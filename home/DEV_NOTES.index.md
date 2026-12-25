---
date: 2026-10-01
updated: 2026-11-03
tags:
permalink: home/DEV_NOTES.index
---

# DEV_NOTES 索引 —— 先读这个，再按需只读相关小节

> `[[home/DEV_NOTES]]` 是**追加式**开发经验（新在上、旧在下，正文很长且多数与当前任务无关）。
> **不要整篇读完**。流程：读本索引 → 按关键词定位到一节 → 只读那一节。
>
> 下面每条**加粗文字 = 该小节标题里的一段连续文字**，直接拷进去 grep 就能命中：
> `grep -nF "<加粗文字>" home/DEV_NOTES.md` → 从该行读 ~15–30 行。
> 行号是当前快照、会随追加漂移，**以标题 grep 为准**。Obsidian 里也可点 `[[home/DEV_NOTES#<标题>]]`。

## 读法（渐进式）

1. 在下面按**主题**找到相关条目，看「关键词」判断是否命中。
2. `grep -nF "<加粗那串>" home/DEV_NOTES.md` 得到行号。
3. `Read`（或 `sed -n 'a,b p'`）**只读该行起的十几~几十行**，不要读整篇；要别的主题再回索引。

---

## A. 多维表格 bitable（widget 自身，最常用）

- **多维表格打开慢：`fitMultiCell` 的强制同步布局**（L709）
  关键词：`renderTable` 430ms / 多选格逐格读 `scrollWidth/clientWidth` → 强制全表布局 / 改 canvas 测宽 + `colWByKey` 列宽推算 / 876ms→172ms / **纯换 CSS 不会让 JS 变慢，先量阶段再怀疑**。
  何时看：进多维表格要等半秒以上、或改了多选芯片/列宽逻辑后回归。

- **详情抽屉改「可编辑」+ 字段支持双链**（L944）
  关键词：`renderTable(keepDetail)` 跳过 `closeDetail` / `rerenderKeepScroll` 透传 / `selectCellPage` 的 `ctx={keepDetail,refresh}` / select 值 click `stopPropagation`（否则刚开自关）/ **菜单 z-index 30→39 必须 > 抽屉 38**（否则「选项字段点了没反应」，`elementFromPoint` 验命中）/ `api.render.markdown` 内链 `closest('a')` 别进编辑 / 含 `[[` 才渲 markdown / 飞书式（标题＝主字段值、整行 hover、标签列）/ **`fieldIcon` 用 `api.render.icon`（坏名字静默→`!querySelector('svg')` 兜字形）** / 空值占位「请输入内容」 / chip 带「×」去值（`bt-chip-rm`/`bt-chip-x`，单选置 null、多选 filter）/ 「▸ N 个隐藏字段」`visibleCols` 折叠 / **值区 click 用 `host.onclick=` 不用 `addEventListener`（重画会累积监听器）** / **eval 里凡触发 renderTable 都不回显**（另起一次 eval 读结果）/ **主表格：格线要留（别删！）+ 内距 `4px 10px` 刚好撑满 + 表头类型图标 + 多选折叠 `+N`（`renderChip` 返回元素、`fitMultiCell` 判 `scrollWidth>clientWidth`、首芯片先压 `calc(100%-3.5em)`）** / **菜单甩到最右→`openMenu(...,{align:'left'})` 只在详情传** / **「外观」面板：CSS 变量驱动（`--bt-cell-py/px`·`--bt-font`·`--bt-idx-w`·`--bt-chip-font`·`--bt-text-px`），`display` 存 `api.settings.get/set('display')`，range input 事实时改·change 才落盘；`renderTable` 里 idx 列的内联宽必须删（内联盖 CSS 变量）；「文字左右内距」改不动居中留白（居中留白＝`(列宽−文字宽)/2`），只给贴边文字留余量；用户自己拖着调，别覆盖其 `display` 值 / **列宽自适应：`autoColWidth` 用 canvas 量最宽内容（无回流）+ 封顶 `autoMax`；`display` 里混布尔要按类型 sanitize；手动拖列/关自适应先 `bakeAutoWidths()` 固化，否则列宽跳回旧值** / **内链悬停预览：内核不派发 `hover-link` → `el` 上委托 `mouseover`，直调 page-preview `onLinkHover(activeLeaf, a, data-href, 活动文件)`；合成 `mouseout` 要 `relatedTarget:null` 才关**。
  何时看：动抽屉的「编辑/双链/样式」、或 eval 明明生效却不回显时。
- **「记录详情」侧滑抽屉（只读）**（L1034）
  关键词：drawer / off-canvas 裁切 / `el` 是包含块 / z-index 37·38 / `opacity:0` 吃点击 / checkbox `0` 判空 / **笔记嵌入不随热重载刷新**。
  何时看：动抽屉、遮罩、点行号/`↗`、或「嵌入里点了没反应」。
- **加「按字段分组」（单级 group-by）**（L1072）
  关键词：粘性组头 `--bt-thead-h` / 分组键归一（checkbox 恒 0·1、多选 sort）/ 行内改值不重分组 / `collapsed` 不持久化。
- **筛选加「相对日期」运算**（L1104）
  关键词：今天/本周/本月/过去 7·30 天 / 不固化结果 / 按「今天」现算。
- **筛选升级为「条件树」**（L1120）
  关键词：条件组可嵌套 / 递归求值 / `sanitizeNode` 兼容旧平铺 / MAX_GROUP_DEPTH。
- **加「视图」标签栏**（L1149）
  关键词：`_views` 表 / 默认视图「全部」不可删 / `config` ⇄ 内存 sort·search·filters 桥接。
- **加「筛选」+「字段显隐」面板**（L1177）
  关键词：面板不能复用 openMenu / 面板内点击会自关 → `composedPath` 判「点在哪层内」/ 按类型给运算符。
- **`bitable` 多表化：一个 `data.db` 装多张逻辑表**（L1264）
  关键词：`_tables`/`_cols` + 物理表 `d<id>` / 旧单表库迁移 / `createSchema()` 返回状态串 / 声明顺序坑。
- **表格列宽「越拖越宽」**（L1294）
  关键词：`table-layout:fixed`+`width:100%` / 余量按比例摊派 / filler 列独吞余量。
- **第一个 sql.js 驱动的 widget**（L1306）
  关键词：入口 / 端到端测试点 / 存储落盘形态。

## B. 内核 / 契约 / 环境 / 构建（想改内核或疑惑 API 行为前必看）

- **Agent 计划 DAG：task_start steps / 写闸门 / plan_select·done·skip / 断点恢复**（L16）
  关键词：`lib/agent/plan-graph.js` / `normalizePlan`·`topoOrder`·`readyIds`·`blockedIds`·`writeGate`·`markDone`·`markSkip`·`applyProgress` / 字符串→线性链、对象数组→DAG / 成环拒绝 `task_start`、未知依赖·自环丢边警告 / 唯一就绪自动激活 / `writeFile·editFile·appendToNote` 写闸门、多个就绪要 `plan_select`、零就绪要 `plan_done·plan_skip` / `task_end` 完成校验在 `checkTool` 不在 `finish` / 常驻 8 个（新增 `plan_select·plan_done·plan_skip`）/ 断点 `plan_nodes·active_step`、旧断点退回线性 / 计划文件 DAG 镜像只读、权威状态在 `planGraph` / 测试 1051、图 8·9·10·17·22。
  何时看：改任务计划步骤 / 执行顺序 / 写操作闸门、排查「任务乱序」「计划没走完就 task_end」「多分支不知道先做哪步」，或调整 DAG 断点恢复。

- **自改工具闭环：verify_lib / run_vault_check / 轮末导入校验 / 自动验证轮**（L87）
  关键词：`verify_lib` `loader.invalidateAll` + `importModule`（home 相对路径）· 8s 超时 · 最多 12 个 / `run_vault_check` 固定 `node home/tests/agent/run.mjs` 与 `architecture/check.mjs`、过滤词白名单、10–300s、输出头尾 6000 / 灵动岛 `tool-start` 记 lib 写入、`turn-end` 逐个 `api.import` → `selfUpdate` 快照 → 面板 `.agent-chat-selfupd` / **`self-verify.js`：导入通过且有改动 → 400ms 轮询等 `agent.busy` 归零 → 自动提交「自改验证」轮（标题同名，最多 2 轮）；中止 / 出错 / 排队输入 / 切会话 / 手动提交均取消，非 auto 提交清零深度** / 规则：同轮行为不能证明生效，写「待自动验证」 / `checkPaths` 连 `paths` 一起校验 / 测试 855。
  何时看：Agent 要自改 `home/lib` 工具、判断改动是否生效，或排查「同轮验证了但还是旧代码」「验证轮没自动接上」。

- **新任务交接：上一任务摘要带进新会话**（L125）
  关键词：`handoff.js` 当前会话最近 `task_end`（首次启动取全局）→ 目标·结果·遗留问题·关键路径·原计划 → ≤1000 字符 `<previous_task>` / 当前会话无卷宗退回其问答 `source="session"`、别串到别的会话 / 待用摘要 `system/data/agent-handoff.json` 按 `sessionId` 隔离、首条消息注入一次后删除 / 每次都开新会话、连点两次沿用挂起摘要、`newSession()` 清摘要 / 总线 `task:newtask`、卡片与对话面板「新任务」 / **交接块必须并入 `text: delivered`（`messages` 用 `slice(0,-1)` 排除了最后一条）** / 测试 814。
  何时看：换任务后想保留上一任务脉络又不想重放旧会话，或排查摘要没进模型请求。

- **searchFiles 增加 namesOnly / 写参数折叠保留头尾预览**（L135）
  关键词：`searchFiles` 命中上限后 3,298 字符落盘 → 统计文件数改用 `listFiles` / `namesOnly:true` 只列 `路径（N 处）`、默认 limit 500、截断时提示计数可能偏少 / `hooks.js#writeArgMarker` 保留 120 字头 + 80 字尾、path 不动 / 测试 779。
  何时看：统计「哪些文件包含 X」、某目录同后缀文件数，或写参数折叠后模型看不到正文又回读。

- **断言：表格形态误判 readFile 行号前缀**（L142）
  关键词：`control-plane.js#SHAPE_RULES` 表格判定只认 `^|` 行 / readFile 行号前缀 `24|| … |` 让中段表格被 `[AssertionError]` 拦下 / 判形态前 `stripLineNumbers` 剥 `^\s*\d+\|` / 只动断言不改工具结果 / 新增 5 项、测试 774。
  何时看：断言误判「明明是表格却说没有表格」、或调整 `expectedOutput` 形态检查。

- **工具结果维护：最新值去重 / 步龄折叠 / 写参数折叠**（L148）
  关键词：`hooks.js#dedupeToolResults` 同签名只认最后一次（旧结果改指最新；内容不同先落盘/复用 `spillPathOf` 路径再换标记；**落盘指针也参与去重**）/ `AGE_FOLD_STEPS=8` 步龄折叠、事件 `stage:'age'`、写操作换 Diff / `foldWriteArguments` 成功写入且步龄 >2 才折叠 ≥700 字符的 `content·oldText·newText·text`，占位保留 path + **120 字头 / 80 字尾预览** / `foldStaleReads` 同路径写后旧读取换 `[已被后续写入取代]` 指针（写失败·写前读·写后重读不动）/ 顺序 write-args → dedupe → stale-reads → prune / **hard 判定用折叠后的 `conversation - savedTokens`** / 测试 775。
  何时看：工具结果或 assistant 参数反复重发、上下文长任务线性膨胀，或调去重 / 折叠阈值。

- **重算索引行号时把标题写成 undefined（恢复方法）**（L161）
  关键词：双引号 `node -e "…"` 被 zsh 展开模板字符串 / `replace` 回调返回 undefined → 84 条标题变 `undefined` / 从会话 transcript 的完整 Read 输出按**关键词行**对齐还原标题 / 新增一条从 DEV_NOTES 标题补 / 按 `## 标题` 唯一匹配重算 L / **含反引号·`${}`·正则的 Node 脚本走 heredoc 或临时 .mjs** / 整份重写要「未匹配数 = 0 才落盘」。
  何时看：脚本批量改索引 / 文档标题后行号不对，或误写坏索引要恢复。

- **readFile 显式读取默认限额 / task_end schema 再瘦身 / 索引命名统一**（L167）
  关键词：`readFile` 新增 `maxChars`（默认正文 1,500，夹 1,000–400,000，整条 <2000 不落盘）/ 截断标记改 `offset=N&limit=1&maxChars=…`（按原长 +64 给足预算）/ **maxChars 是正文预算，默认值须低于落盘线** / `task_end` schema 描述再压到 JSON 1,755 字符（字段·required·13 个标签 id 不动，完整语义在 `lifecycle.js#REFLECTION_SYSTEM`）/ `.claude/memory/INDEX.md` 模块名 `Obsidian CLI` → `Obsidian CLI 操作规则` / 测试 751。
  何时看：调 readFile 读取口径或落盘阈值、精简 tool schema、核对记忆索引命名。

- **断言误判：正文引用「未找到命中」被当成空结果**（L178）
  关键词：`control-plane.js#emptyReason` 子串判空 / readFile 10,584 字符结果含「未找到命中」被整份替换成 `[AssertionError]` / **空结果提示都很短 → 先加 `text.length > 600` 闸** / 标记改行级锚定（`^（空文件）$`·`^搜索「…：未找到命中`·`:无命中（扫描 n/m 个文件）`·`^（空）$`）/ 测试 746。
  何时看：排查「工具明明返回了内容却报空」「预期断言误伤」，或新增工具的空结果文案。

- **readFile：长行截断标注 + 文件快照头**（L185）
  关键词：`readTextWithStat`（一次 stat+read，`readText` 薄包装）/ 文件头 `大小 · 本地修改时间`，mtime < 2000 年不显示 / `formatReadResult` 与 `tailPreview` 长行截断标 `…[本行已截断，原 N 字符；用 offset=N&limit=1 读取整行]` / **标记计入字符预算，剩余 <40 字符就放弃该行** / 显式 `offset+limit=1` 上限 50,000 可读整行 / 测试 742。
  何时看：调 readFile 预览、截断口径、文件头信息，或排查「长行被截却看起来像完整行」「跨轮行数变化分不清版本」。

- **记忆契约第 3 步：固定开销瘦身 / 两端转 inject / 路由统计**（L194）
  关键词：system 7,067→约 4,600 tokens / `agent_self.md` 只给 space-runtime Agent（不再读 `AGENTS.md` 与 `.claude/CLAUDE.md`）/ `prompt.js#CONTEXT_FILES`、`RULES` 18→12（细节下沉 `core.md`）/ `skills.js` 描述 320→200、每行一个技能 / `behavioralAnchorText` 过滤「未决问题 · 待验证」，锚点块 1,302→872 字符 / 两端 `mode: inject` / `.claude/scripts/memory-route-stats.mjs` 统计两份日志 / **直接 `inst.agent.prompt()` 绕过 island stamp，改入口模块要 `plugin:reload`** / 测试 738、图 21。
  何时看：调固定开销、改 Agent 入口或规则、技能索引格式、锚点注入内容，或排查「改了 prompt.js 但剖析还是旧内容」。

- **内核 import 重写误伤字符串里的 from：widget 加载失败**（L208）
  关键词：`agent-island` / `agent-settings` 显示「加载失败」/ 红字 `无法解析 import：… 中的 ", "（候选：home/, ）` / `dev:errors` 为空，错误在 `.sr-error` / `src/kernel/loader.ts#rewriteImports` 的 `\bfrom\s*['"]` 不区分字符串 / `STOPWORDS` 里 `'from'` 后紧跟引号被当成 import / **注释也会被扫描** / 停用词表改空格分隔字符串再 split / `Object.fromEntries`·`Array.from(` 安全 / 用 `obsidian eval` 读 `.sr-error` 排查 / 测试 733、两 widget 恢复。
  何时看：widget 突然加载失败、错误提到某个 lib 文件里的奇怪 import 名，或往模块里加了含英文 from 的字符串/注释。

- **记忆契约第 2 步：两端接线 / 影子模式 / 路由调参**（L216）
  关键词：`lib/memory-contract/pipeline.js`（`planMemoryPack` / `appendPack` / `collectMemoryState`）/ `memory-state` 增量 / `mode: off·shadow·inject` 默认 shadow / Claude `.claude/hooks/memory-router.mjs` + `.claude/settings.json` 的 `UserPromptSubmit`（stdin→`hookSpecificOutput.additionalContext`，失败静默 exit 0，会话状态 `.claude/logs/memory-router/<session>.json` 6h TTL）/ Claudian 传 `settingSources: ['project','local']` 会加载项目 hook / Agent `lib/agent/memory-pack.js` 在 `onRequest` 的 nudge 后、`contextPass` 前，只跑用户回合，反思与 subagent 跳过 / `home/system/data/agent-config.json` 的 `memoryPack` / 日志 `.claude/logs/memory-route.jsonl` 与 `home/system/memory/memory-route.jsonl` / **`core.md`（always）只在 inject 进系统提示** / 关键词 32 + `GRAM_EDGE_STOP` / 弱目录名只认 frontmatter `paths` / priority ≤3 / 分级过滤 70%·60%·MIN_SCORE / 测试 733（22 项）、图 21。
  何时看：改两端记忆注入、排查 hook 没触发 / 注入了旧模块 / shadow 却改了请求 / 常驻记忆没加载 / 路由误命中。

- **记忆契约第 1 步：双库索引 / 确定性路由 / 尾部注入**（L229）
  关键词：`home/lib/memory-contract/`（policy·text·derive·compile·router·render）/ 两端隔离 `.claude/memory` 与 `home/agent-memory` / 自动生成 `context-index.json` / FNV-1a·frontmatter·触发词·路径·工具名·显式负向 / 路由顺序 **显式 @memory 1000 → 路径 80 → 工具 60 → 关键词 3·4 → 标题 2 → 先判正向命中再加 priority** / 负向一票否决 / `sectionOnly` 400 / 同 hash 增量 / **priority 先加会选中全部 rules 模块（必须 gate）** / `stripFrontmatter`·无 H2 退回 excerpt·预留头尾 4 tokens·转义闭合标签 / CLI `memory-index.mjs --check/--blocks/--route` / `parseRouteHints` 跳过自动块 / `memory-check.py` 检查 Agent 库与索引覆盖 / 测试 711（53 项）、图 21。
  何时看：改记忆派生 / 路由 / 预算 / 渲染，新增或改名记忆模块，排查「没命中却注入」「该注入没注入」「注入超预算」「索引过期」。

- **三层上下文压缩管道：2000 落盘 / 300 字提纯 / 滑窗兜底**（L242）
  关键词：机制 6 闭合 / 第一层 `hooks.js#DEFAULT_TOOL_RESULT_CAP` 3,600→**2,000**、历史 `MIN_ELIDE_CHARS=700`、头 320·尾 120、写操作恒走 `writeResultDigest`（分支顺序 **write → 旧结果 → 近期摘录**）/ `readFile` 预览 3,000→**1,900**（头 1,050·尾 320·索引 320，**索引前置**），必须低于落盘线 / 第二层 `DISTILL_MAX_CHARS=300`、`DISTILLER_SYSTEM` 四字段「目标·进度·易错·路径」、`clipDistill` 句末切、`tailCap(24000)`、`runtime.quick` 失败走 `mechanicalDistill` / 第三层 `slideToBudget()` 保留 system·摘要·最新消息、**跨过 `role:'tool'` 不留孤儿结果**、接入 100% 兜底 + reuse/ready/sync 四处、事件 `reason:'slide'` / **测试坑：`messageBudget` 下限 1,000×0.5，内容要写到 6,000、budget 5,000、旧步 1 vs 当前 10 才走折叠** / 实测 readFile 1,796 字符·1,067 tokens、剖析 12,767→14,474、无告警 / 测试 658（pipeline 20）、图 21。
  何时看：改上下文压缩任一层、工具结果阈值、readFile 预览、摘要字数，或排查「超预算却没压缩」「压缩后历史全丢」「切完留下孤儿 tool 结果」「大文件预览被换成指针」。

- **用户输入上限：超长粘贴落盘，只交头尾与路径**（L253）
  关键词：机制 13 缺失 / `INPUT_INLINE_CHARS=6000`、头 2,000·尾 1,000 / `guardUserInput()` 用 `runtime.utils.toFilePointer` 落 `agent-cache/user-input-*.md` / 落盘失败也截断 / **只改 `appendNode` 不够：`runGuarded` 的 `text` 也要传 `delivered`，否则内核返回的 messages 把原文写回会话** / `handleRequest` 改 `async`，插话前也 guard / 实测输入 7,039→会话 3,244 字符，usage 10,392 / 测试 638、图 21。
  何时看：调用户输入上限、做长粘贴落盘，或排查「缓存文件生成了但会话里还是全文」「插话太长顶爆上下文」。

- **工具结果阈值收紧：readFile 预览 3000 / 落盘 3600 / 指针预览 1200**（L263）
  关键词：机制 4 阈值太松 / `readFile` 主动回吐 7,400 字符刚好低于 8,000 落盘线 / `read-file.js` 头 4,200→1,900、尾 2,200→700、MIN·MAX 7,600·7,400→3,000 / `hooks.js#DEFAULT_TOOL_RESULT_CAP` 8,000→3,600、`PREVIEW_CHARS` 4,000→1,200 / **落盘阈值必须略高于 readFile 预览上限（3000<3600），否则头尾+章节索引被换成短指针** / 真实任务 3,033 字符·1,766 tokens 原样进上下文，省 ~2.5k / 测试 633、图 21。
  何时看：继续调工具结果体积、readFile 预览、落盘阈值，或排查「大文件读了跟没读一样」「章节索引不见了」「改了一边另一边把预览落盘」。

- **固定开销瘦身：工具 schema 压缩 / 多入口去重 / 锚点只进一次**（L272）
  关键词：固定开销 11,005→8,974 / `task_end` schema 981→794（字段与 13 个标签 id 不删）/ `prompt.js#dedupeContextText` 后加载入口只留独有的**表格行与独立段落**（标题·列表·引用·代码不动，全重复整表删，空标题剪掉，`prior` 存原始行、<8 字不参与）/ CLAUDE.md 1,401→750 / `buildSlice` 新增 `includeAnchor`（默认 true）+ `buildCognitionSlice` 透传 + `memory/engine.js#hasAnchorBlock` 判 system 已有 `<memory_anchor>` → 切片不再复制核心认知，intro 改口，`sliceCache` 键要带 `includeAnchor` / 认知切片 1,477→285 / **`plugin:reload` 后立刻跑任务可能还是旧 realm agent，再跑一次才算数** / 测试 632、图 21。
  何时看：继续砍上下文固定开销、改项目上下文注入、认知切片与锚点关系，或排查「去重把编号砍断了」「切片里又出现一遍用户画像」。

- **task_end 在主循环提前调用：usage 后到补写**（L282）
  关键词：真实任务 `task_end.usage` 为 `null`、卡片不显示 token / 根因是模型在主循环内调 `task_end`，`finish()` 先写盘、`runtime.run` 返回后才 `addUsage` / `paths.js#updateJsonLine(app, path, match, patch)` 与 `appendJsonLine` 共用写链、尾部倒序找命中行、`patch` 返 `null` 表示不改 / `tasks.js#updateTaskUsage` 查当月 + 上月 facts、只补无 usage 的记录（幂等）/ `lifecycle#backfillUsage()` 写回 `task.record.usage` + `emit('task-usage')` / **`index.js` 首轮与自动续跑两处都要 `await backfillUsage()`** / 测试 610、实测 `10,935 total` 卡片 `10.9k tokens`。
  何时看：任务结束没有用量、Agent 卡片缺 token chip、或改 `task_end` 用量口径时。

- **Context Profiler：四段 token 剖面 / 步号连续 / 堆叠柱与快照**（L292）
  关键词：`hooks.js#onRequest` 请求定稿后调 `profileRequest` / 四段 `system·tools·history_convo·tool_results` / 子 Agent 与反思回合跳过 / **`step` 按任务上一条 +1，不能用内核 `ctx.step` 或缓存在 run 上** / 先同步拆分再 `await baselineFor` / 同任务 Promise 链串行 / `delta` 增量 + `tool-results-spike`（+5000）+ system/tools FNV 前缀指纹告警 / **首步无基线不报暴涨** / `timestamp` 无 `now` 兜底 / **固定开销归因：`splitSystemSections` 按行首顶格标签切（`\n(?=<tag)`，不是 `\n\n`），`<project_instructions path>` 按文件拆、纯包装标签跳过，工具按 `JSON.stringify([tool])` 逐个算** / 真实 system 8,898 = AGENTS 1,804 + 认知切片 1,477 + CLAUDE 1,401 + 技能索引 1,291 + 锚点 1,276 + 规则 1,006，`task_end` schema 独占 981 / JSONL `system/memory/context-profile.jsonl` / 面板「上下文分析」任务下拉 + 堆叠柱 + 单步快照 + 「固定开销归因」排序列表 / **改 `system/components/**` 要 `plugin:reload`** / 测试 619、图 21。
  何时看：改上下文剖析采集、步号/增量/告警/归因口径、剖析面板，或排查「所有记录都停在 1」「剖析时间 Invalid time value」「面板没有上下文分析页签」「只看四段不知道 token 花在哪」「曲线是平的找不到黑洞」。

- **上下文分析页签重做：水位 KPI + 可读柱图 + 单步表**（L115）
  关键词：合并「膨胀曲线 / 步骤快照」为一条动线 / 4 个 KPI（最新·峰值·预算·固定开销）/ 纵轴取整 1·1.2·1.5·2·2.5·3·4·5·7.5·10 / 柱宽 22·步标 11·只标首尾与间隔 / ≤8 步居中 / 选中只描边 / 5 列一行式明细（类别·构成·tokens·占比·增量）/ 原生 `<details>` 收起归因与工具明细 / **快照 flex 子项 `flex: 0 0 auto`，否则占比条被压成 0 高** / `reload-widgets` 只重绘、JS 改动要 `plugin:reload`。
  何时看：改上下文分析页签、柱图刻度、单步明细，或排查「占比条不见了」「改了 memory.js 界面没变」。

- **跨会话线程 ID / 后台作业（异步子 Agent）**（L305）
  关键词：`threadId` 默认 `sessionId` / `task_start` 传 `thread` 串会话 / facts + `envelope.inner` + 补写任务全带 / `lib/agent/jobs.js` 全局 Symbol 单例 + `system/data/agent-jobs.json` / 写盘串行化、`publicJob` 剥 controller / `loadJobs` 把遗留 `running` 标 `interrupted` / `spawn_subagent async:true`（30–600s，默认 180s）立即返 `jobId` / 内核无进度回调 → 只有总超时 + 重载中断、`touchJob` 预留心跳 / `job_status`（reason 必填，`cancel:true` 需 `job_id`）/ Agent 轨「后台作业」区块 + `subscribeJobs` / 测试 579、图 8·9·10·15。
  何时看：改跨会话任务追踪、异步子 Agent、作业面板，或排查「子 Agent 一直等」「重载后作业卡在 running」「任务详情多出线程行」。

- **系统设置页签回跳修复 / 记忆引擎拆两面板 + 按需渲染**（L315）
  关键词：`advanced-settings` 未 `liveRefresh` → `refreshLive()` 重挂回「启动」 / `liveRefresh:false` + `localStorage` `sr:sys-settings-tab` / `memory-monitor.js` 变 re-export、拆 `memory.js`·`cognition.js`·`detail.js`·`helpers.js` / 新 `widgets/cognition-monitor.js` + `space.json#hidden` / 只渲染当前页签 / **`INTENT_OUTCOMES`·`errorText` 别从 helpers 再导，直接 import 原模块** / **Agent 轨只收 `task_start`·`task_end`，`distilled` 会被渲染成假「调用 工具 · 失败」卡片** / 任务详情首屏「需求 → 指标 → 开局 → 结果」，轨迹 / 环境 / 记录信息进 `<details>` 默认收起 / `task_end.usage` 由 `lifecycle.addUsage()` 累计主循环 token，旧记录为 `null` 显示「未记录」 / Agent 卡片只留动作 + 用时 + 一行计数 chip（`token` / `工具` / `反思` / `建议` / `环境` / `错误`）+ 需求两行 + 结果两行，`taskCardStats` 生成；顶部时间用 `timeRangeOf` 显示起止区间（同天只写一次日期）；`agentSections`·`renderSections` 已删，任务卡不再展开 / 反思由 `splitReflectionItems` + `reflectionParts` 拆成总起句与分点，自动收尾标 `auto` 不算反思点，详情按「加粗 lead + 正文」排版。
  何时看：改系统设置面板 / 记忆引擎 / 认知演化 / 任务详情与卡片密度 / token 用量，或排查「切页签跳回启动」「面板切换卡顿」「同一任务旁边多出工具失败卡」「点详情报 errorText is not defined」。

- **工具自测 5 处修复复核 / 快照回执要“返回”才生效 / 全库搜索不再按 4000 截断**（L328）
  关键词：`searchFiles` 空 `[]`（`notes.length ? … : ''`）/ `listFiles` 过滤后全隐藏时提示「N 项全部为隐藏/保护项…includeHidden=true」/ `editFile` `diffRepeated()` 多处累计并列出起始行 / `findBestMatch` 分隔符扩到 `/ \ _ - .` + 汉字覆盖率 ≥0.8 兜底（20–30 分，低于整词 40）/ **`onToolResult` 只改 `text` 不返回等于没改**（内核 `out !== undefined` 才替换）→ `return text === originalText ? undefined : text`；对象结果仍靠原地写 `result.backup` / 复核用 `loader.importModule` + `runtime.runTool`（`Symbol.for('space-runtime.agent.runtime')`），hooks 用临时换 `Symbol.for('space-runtime.agent.vault-hooks')` store + 假 run 跑 `onToolCall→runTool→onToolResult` / `recentWrites` 1.5s 会跳过 `home/lib/**` 的 `invalidateAll`，旧行为先查缓存 / `searchVault` 默认改扫全部文本文件（硬上限 20000），先算 `totalFiles` 再切，返回 `total/scannedFiles/skippedFiles`；`searchFiles` 与 `grep` 会提示未扫描数 / `listFolder` 内部上限 2000→20000 / 全库无命中 4611 文件约 0.5–0.9s / 测试 547、图 21。
  何时看：改 agent 工具结果、写工具回执、复核工具自测，或排查「move 后没有快照路径」「搜索明明有词却未找到命中」「工具改了没生效」。

- **上下文预算 64k / 85% 单飞预压缩 / 分级裁剪 / 灵动岛四态**（L337）
  关键词：新增 `home/system/data/agent-config.json`，`effectiveBudget = min(200000 × (1−0.15), 64000) = 64000`（**不是 54400**，模型窗口只管预留比例）/ `clampKeepRecent` 把 `keepRecentTokens` 压到 effective × 40%（默认 25600），否则压缩完立刻再触发 / `loadAgentConfig` 按 mtime+size 缓存，缺失·损坏回退默认并带 `error`；设置页 `tokenBudget 64000` 读真配置 / `rebuildContextAfterCompact` **只校验 `messages[0]` 含 `<memory_anchor>`·`<skills>`，缺了只补技能正文，不重写 system**（保前缀缓存）/ `pruneToolResults` 保护最近 2 步；6 步内读取留头 700·尾 300，写操作留 `chars/ lines/ diff`；更早折叠 `[结果已折叠，原路径: xxx]`；**绝不删 `role:'tool'`** / `contextPass` 每轮 emit `context`；85% `startPrecompact` 单飞 + `messageFingerprint` 前缀指纹，前缀变了丢弃摘要；100% `applyCompaction` 就绪摘要 → 同步压缩 → 机械摘要回退 / **不写 `folds/`**，隐藏工具 `search_session_history(keyword)` 直查 `agent-sessions/*.jsonl`，最多 10 条·每条 200 字·带路径行号·当前会话优先 / 灵动岛 `context·precompact·compaction` 四态：Idle(<85%)→Compacting…(85%)→Ready→Compacted(100%)，`.sr-island-budget`（is-hot/is-running/is-ready warn、is-compacted ok），`paintContextSoon` 300ms 节流 / 测试 542、图 21。
  何时看：改上下文预算 / 压缩 / 工具结果裁剪 / 灵动岛上下文胶囊，或排查「压缩后 system 提示丢了」「压缩完马上又压缩」「读文件结果被整段折叠」「后台摘要白算」「上下文占用不刷新」。

- **结果省略改为预算制 / 生成工具异步与修正 / codemode text 返回值**（L349）
  关键词：**根因不是 agent-cache，而是 `estimateTokens(messages)` 把 `messages[0]` 的 system（约 7190 tokens）与工具 schema 一起算进占比** → `pruneToolResults` 先扣 `systemTokens`，`messageBudget = 总预算 − system − 工具 schema`，只在对话本身超 55%/72% 时淘汰 / 单条 <2000 字符不淘汰；淘汰保留头 700 / 尾 300（`elidePreview`），净省 <600 不替换 / **空闲压缩同样先扣固定开销**：`maybeIdleCompact` 用 `observed − overhead × ratio` 与 `(tokenBudget − system − tool) × ratio` 比较，保留尾部 ≤ 对话预算 40%，否则 16.8k 阈值里 13.6k 被 system+工具占掉、读一个文件就摘要 / `agent.metrics` 暴露预算诊断 / `readFile` 预览约 7400 字符，注释不再提旧 8k 阈值 / 生成工具改用 `AsyncFunction`，顶层可 await；`api.readText` 挂 `Symbol.toPrimitive` 提示 await；缺文件报「文件不存在：<相对路径>」不泄露 ENOENT / `overwrite=true` 或相同 `repair_id` 可覆盖生成工具，`remove=true` 可删；内置/手写拒绝，先判运行时名再判格式 / codemode `text(value)` 返回字符串、可 `return text(x)` 且不重复输出 / writeFile 末尾换行不计行，13 行文档 `added:12` 不是 off-by-one / 架构状态里 agent-cache 递归描述已更正为全局省略策略，readFile 内置无法由 create_agent_tool 修 / 测试 515、图 21。
  何时看：排查「读小文件也被换成指针」「头尾预览看不到」「聊两轮就被摘要」「生成的工具报 `[object Promise]`」「坏工具改不掉 / 删不掉」「codemode text 当表达式用返回 undefined」「writeFile 行数差 1」，或要改结果淘汰 / 压缩阈值。

- **运行中白屏 / 后台重挂不中止 / 假热更新 / 中止措辞**（L364）
  关键词：**假「检测到 lib 热更新」根因：widget import 图与 `api.import` 缓存是两套求值，工厂引用永不相等** → `AGENT_MODULE_STAMP=Date.now()`，只在戳变化时换实例 / **后台重挂（`background.restart`·视图重绘）先卸载再挂载，旧 cleanup 直接 `abort({keepCheckpoint:true})` 会杀任务** → `globalThis[Symbol.for('space-runtime.agent.island.instance')]` 按 plugin 共享同一 Agent，新实例接管并清掉旧实例的 2 秒孤儿定时器，旧实例只在自己仍是 `shared.agent` 且 busy 时排定时器 / 实测 `restartCount` 0→1 下同 Agent、`pendingAbort` 归零、`abort` 0 次 / 中止措辞分来源：用户停止删断点写「用户停止」，界面重载保留断点写「界面重新加载」 / stub 标题只取第一条用户消息，后续「继续」不覆盖 / **白屏兜底：`loadTranscript` 先解析再清屏，单条 try/catch，解析失败或零块退回纯文本 + 系统提示；实时块也 try/catch** / 测试 500。
  何时看：排查「每次提交都报 lib 热更新」「切会话/重载后显示任务中断」「运行中屏幕变白清空」「标题变成『继续』」「中止到底是用户停还是界面重载」。

- **压缩保留历史 / 摘要折叠 / 步数自动续跑 / 进度汇报**（L374）
  关键词：界面回放不能跟 `replaySessionEntries` 走 / 新增 `displaySessionEntries(entries)`：基线重置前冻结旧路径、尾部按内容去重、历史条目标 `archived` / `agent-task` 的 `transcriptFromEntries` 改用它 / `is-context` 头部是按钮，正文默认 `hidden`，首次展开才渲染 markdown（`expandedContexts`）/ 历史条目只留复制、不渲染「⑂ 分支」/ **任务中断根因：内核到 `maxSteps` 返 `stopped:'max-steps'`，harness 原来当正常结束** → `runTurn` 自动续跑 `maxContinuations`（默认 3，受 `totalTimeoutMs` 约束）并广播 `auto-continue`，到上限补可见说明 / 压缩摘要每 5 秒刷新 `run.lastActivity` 防空闲超时 / `prompt.js` 加「每 3–5 步报进度」/ 面板标题行显示「阶段 · N 步」/ **「执行完工具就完了」根因：改 `home/lib/**` 只 `invalidateAll + requestRender`，不重挂 background surface，岛的常驻 agent 仍是旧模块** → 岛每次提交/恢复前 `api.import('lib/agent/index.js')`，工厂变了就换实例并 `agent.open` 当前会话 / `runTurn` 在 `content` 为空时补 assistant 收尾（含工具次数）/ 旧记录末尾是 tool 时面板补一条系统提示 / 测试 490。
  何时看：改压缩 / 回放 / 摘要样式，或排查「压缩后上面的对话没了」「摘要不折叠」「任务跑到一半停住」「执行完工具就没了」「改了 lib 但行为没变」。

- **会话列表：去掉「最近任务」/ 按改动时间分组 / 改名同步**（L386）
  关键词：`agent-task.js#renderSessionList` 只画会话，删 `renderTaskRow`·`recentTasksFrom`·`taskMark`·`readTrack`·`.agent-chat-task-*` / 分组仍按 `updatedAt`，今天改过或新建就归「今天」/ **根因：模型命名·自动落盘·改名都不触发 `refreshSessions`，`updatedAt` 也没进 `task:state.session` 快照** / 灵动岛快照补 `createdAt`·`updatedAt` / `agent-task` 以 `id|title|messageCount|updatedAt|leafId` 指纹，变化且面板开着就 debounce 500ms 重读；读取消进行中记 `sessionsRefreshPending`，读完补跑 / `sessionStamp` 对当前会话取运行时与列表值较大者 / 当前会话行标题优先运行时 `state.session.title`（刷新落地前不闪回旧名）/ `listSessions` 条目缺时间时退回文件 mtime / 测试 484、图 21。
  何时看：改会话列表分组、刷新触发、改名同步，或排查「今天改过的会话不在今天」「自动命名后列表还是旧名」「列表下有最近任务」。

- **内核 Provider 流式化：SSE / Node 回落 / 思考片段**（L395）
  关键词：改 `src/kernel/agent.ts` → `npm run build` → `npm run deploy:main` → `plugin:reload` / 默认 provider `stream:true` 走 SSE：`fetch` → Node `http/https`（`window.require`，绕 CORS）→ `requestUrl` 整段回落（移动端跨域仍非流式）/ `delta.content` → text、`delta.reasoning_content` → reasoning、`delta.tool_calls` 按 `index` 拼 id·name·arguments（增量不能 emit，否则变多次调用）/ `stream_options.include_usage` 400/422 时去掉重试一次 / `AgentChunkEvent.reasoning` 与 `{type:'reasoning'}` / 思考不进 JSONL、反思 chunk 不进主正文 / 每个 chunk 刷新 `lastActivity`，长回复不再被 idle 超时误杀 / 实测 0→36→72→105 字 + 60 字思考 / 内核 agent 63 项、home 484、图 21。
  何时看：改模型传输层 / 流式 / 思考显示，排查「正文仍一次性到达」「流式请求 CORS 失败」「工具调用参数被拆成多次」「长回复被空闲超时中止」。

- **Agent 会话树：Git 式分支 / 标签标题 / 断点叶恢复**（L406）
  关键词：只改外部 JS 上下文组装，不碰内核 / `appendNode` 写 `{id,parentId,at}` 到 JSONL、`pathToRoot(nodes,leafId)` 只回溯当前叶 / 节点元数据不塞进 `message` / `persistDelta` 按共同前缀逐条写 `message`，结构变化写整棵 `snapshot` / `branch`·`checkout` 只移叶 / 旧会话按行号合成 `m_l…`，旧快照 `m_s…`·压缩 `m_n…` / `createBranch(fromMessageId)` + `switchBranch(leafId)` + `branchHeads` / **`branchOutline` DFS 折叠线性链 → fork/leaf 行 + `├─ └─` 前缀，⑂ 浮层按 rows 渲染、点叶切换** / 压缩收拢为单叶 / checkpoint 加 `leaf_id`，`restoreSessionPath` 重叠补齐、锚点失效退回线性 / `titling.js`：硅基流动 `loadConfig`+`chat`（无 key 回落 `api.agent.quick`）、`sanitizeTitle` 24 字、`namingContext` 首条+最近 5 轮跳过摘要 / **Node 无 `window` 直接返回空串** / 标题来源 `default→stub→model→user`，自动只覆盖前两者，✎ 写 user、↻ force、失败返 `null` 并提示 / 分支浮层挂 `mainHead`（`position:relative`）/ 每条 assistant 回复下 `⑂ 分支`·`⧉ 复制`，历史会话 ✎/↻/⑂ 都先 `task:open` / `renderBranches` 隐藏时直接返回 / **`turn-start`·`main-done`·`turn-end`·`error` 都带 `session` 刷新树，否则分支树停在打开时** / **面板无当前会话时 `readLastSession`+`task:open` 兜底** / **`task:state.live` 在对话流画阶段·计划·工具·思考·流式正文，`panel:open/close` 时灵动岛隐藏；内核已支持 SSE 流式，见上一节** / **`.agent-task .is-hidden` 管不到 body 上的对话面板，补 `.agent-chat-panel .is-hidden` 且放在 display 规则之后** / 测试 484、sessions 36、图 21。
  何时看：改会话分支 / 标题命名 / 断点恢复叶 / 前台实时过程，或排查「分支把另一条线历史带进上下文」「重新命名覆盖了手改标题」「恢复后消息重复」「✎/↻/⑂ 按钮错位」「分支树是空的」「过程只出现在灵动岛」。

- **Agent 任务小组件：全屏对话面板（历史回放 / 续聊 / 会话切换）**（L423）
  关键词：卡片「会话」→ `document.body` 的 `.agent-chat-overlay`（`fixed` + `z-index:4000`，不再受 317px 卡片限制）/ 左 `minmax(16rem,19rem)` 列表 + 右 `transcript` + 底部 composer / `readSessionEntries` + `transcriptFromEntries` 回放（snapshot·compaction 重置基线）/ assistant 与上下文摘要用 `api.render.markdown`；工具两套格式都要认：Anthropic `tool_use` + OpenAI `tool_calls` / `role:'tool'` / `buildBlocks` 合并成「执行步骤」（默认折叠，点开浅底等宽日志，`expandedRuns` 记状态）/ `HIDDEN_TOOLS` 隐藏生命周期工具 / 工具字形 ⌕ ›_ ✎ ▤ ◇ ⑂ ? λ / 用户消息右对齐绿色气泡、assistant 全宽 / 上下文摘要 `is-context` 浅灰块 + 标题降为 `1em`（`--font-smallest` 是 em 相对值）/ **Obsidian 全局按钮白底内阴影要盖掉**：面板设 `--input-shadow:none` + `.agent-chat-panel .agent-chat-xxx` 前缀（搜索框同理）/ Obsidian 的 `user-select:none` 要显式覆盖为 `text` 才能选中复制 / 左侧栏无边框（`--ek-raised` 底色 + hover/内嵌线）/ 分组 今天·昨天·7 天内·30 天内·更早 + `lastPreview`（原来的「最近任务」已去掉；分组按 `updatedAt` 实时刷新，见上方「会话列表」节）/ 预览历史会话 → 「切换并继续」：`task:open` 后等 `session.id` 再 `task:submit`（`pendingPrompt` + 6s 超时退回文本）/ `task:new` 后接纳新 id，busy 禁用 / **别用 `listSessions.messageCount` 当条数**（159 entry vs 3 气泡，用 `transcriptCount`，排除 tool/system）/ 静默刷新保 `scrollTop`、贴底才跟随 / 热重载后 overlay 可能脱离 body：`openChat` 里 `isConnected` 自愈重挂并清旧实例 / **Obsidian window `focusin` 会把焦点抢回 leaf**：overlay 上 `stopPropagation` 截住（否则点输入框 8ms 后焦点跳回「会话」按钮，`Input.insertText` 能写、keydown 不能）/ 行 `flex:0 0 auto` 防压扁；卡片 textarea autoSize 仍需 rAF + `host.onResize`（否则 `heightPx` 变 479）/ 测试 461。
  何时看：改 Agent 任务小组件或对话面板，或排查「面板太矮 / 看不到历史对话」「点会话没反应」「输入框又打不进字 / 焦点被抢回卡片」「对话不能选中复制」「看不到工具调用」「工具日志太吵」「白底方块按钮 / 内阴影」「上下文摘要太大」「左侧列表有边框」「对话条数不对」「新会话没切换」「卡片莫名变高」。

- **Agent 工具手术：改 home/lib 前快照 / 中止即回滚 / 错误推回并自动续跑**（L16）
  关键词：`lib/agent/tool-surgery.js` / `beginToolSurgery`·`beginGeneratedToolSurgery` / `agent-surgery/<task_id>.json` + 同名备份目录 / 同路径只记一次修改前版本、逆序恢复 / `open → pending-verify → closed`，失败 `rolled-back` / 成功轮暂留断点、导入通过才清 / 报错·用户中止立即回滚、重载保留 open 日志由 `listOpenSurgery` 补做 / `buildRecoveryPrompt` → `<auto_recovery>` + `resume` 原断点、同任务只恢复一次 / 写前 `recentWrites` 防热重载杀任务 / `agent-surgery` 受保护 / 测试 1002、图 8·9·10·16·17·20·21。
  何时看：改工具手术 / 生成工具安装、排查「改工具后 Agent 被重载打断」「回滚没生效」「报错后没有自动续跑」，或调整断点与手术日志的先后顺序。

- **虚拟终端三修 + 四工具补测：引号内元字符 / `-l` 文件计数 / 锚点提示 `-E`**（L16）
  关键词：`hasShellMetachar` 按引号内外判定（`grep -E "(foo|bar)"` 可用、引号外 `|` 仍拒绝、换行一律拒绝）/ `searchVault({countFiles:true})` 每文件一条 `{path,line,text,count}`、绕开 `matches.length>=limit` 早退 / `-l`·`-c` 不共享行命中配额（热点 50 命中 + 120 单命中文件，旧实现漏 70 个）/ 多路径按文件取最大计数合并、标题用 `totalHits` / 删除 `autoRegex` 自动重试，锚点零命中提示 `grep -E` / 补测 `run_vault_check` 真子进程、`verify_lib` 默认目标、`spawn_subagent` 假 runtime + 异步作业、`askApproval` 参数与中止 / 架构线用 `markArchitectureRepaired` 关闭 12 条已修缺陷（记录进 `architecture/repairs-2026-11.jsonl`）/ `move` 不更新 `permalink` 单列排期 / 测试 963。
  何时看：改虚拟终端解析 / grep 输出、排查「`-E` 分组正则被拦」「`-l` 少列文件」「`^$` 锚点被悄悄当正则」，或补子 Agent / 验证工具测试。
  另：`move` 不更新 `permalink` 未修；`askApproval` 弹卡交互与 `create_agent_tool` 自举仍需实时会话。

- **非 MCP 工具 27 项缺陷全修：断言放宽 / 契约统一 / 输出收敛 / 功能补洞**（L26）
  关键词：`EXPECTED_ERROR` 自然语言（报错/拦截/找不到/不存在/无效/越界/`{error}`）/ 新增 `EXPECTED_EMPTY`（0 命中·为空 → 空通过、有内容判 `nonempty`）与 `MAY_BE_EMPTY` / `stripEnd` 防「。。」/ `verify_lib` 只回 `exports·exportTotal` 数量 / `trashFile` 回 `trashPath·preservedPath` / 新增 `agent-tools/move.js`（`renameFile` + wikilink 同步，`to` 指向文件夹时保留原名）并接进 registry·sandbox·control-plane·hooks / `appendToNote` 回 `added·created`、补尾空行、`tags: []` / `writeFile` 缺 frontmatter 回 `warnings` / **落盘阈值 2000→8000**（2–7K 摘要不再落盘回读）/ `readFile.maxChars` 改纯正文预算 / `searchFiles` 行尾 `…` + 截断统计 / `listFiles` 超限独立 `[警告]` 行、只隐藏 `.obsidian/.trash/.git/.dashboard-backup` 与 `agent-backups` / `findBestMatch` 中英概念词典 + `details` / grep 的 `^$` 锚点后续改为提示 `-E`（见上条） / `codemode.tools` 白名单 Proxy（`tools.available`、非白名单 `undefined`）/ `use_skill.section` 中英概念匹配 / `compileToolCode` 行号 + 5 行摘录 / 测试 931。
  何时看：复核非 MCP 工具报告、调断言与写工具契约、改结果落盘阈值，或排查 move / trash / append / truncation 的返回形态。

- **Agent 第二轮工具缺陷：预期报错断言 / 超限回执 / 备份回执**（L441）
  关键词：agent 记录多数是旧缓存（`perFile:5` 实际 5 行 + 3 行省略）/ `EXPECTED_ERROR` 白名单（预期写报错·被拦截时工具失败也算正常）/ `limit=9999`·`depth=99`·`perFile=999` 超限回执 / 省略行写「每文件最多列 X 处」/ `run.callSnapshots` 按 `event.id` 暂存快照 / 成功结果 `result.backup` 回执 / 探查预算与 `cat` 边界未改 / 测试 460。
  何时看：复核 agent 报的工具缺陷、改断言策略或写操作备份回执。

- **Agent 工具回归修复：null 断言 / 不存在目录 / codemode source 误判**（L450）
  关键词：`control-plane.assertToolResult` 预期含 `null/undefined` 时放行 / `listFolder` 先用 `adapter.stat` 区分「目录不存在」「不是文件夹」「空目录」（`FakeAdapter.stat` 也要补目录推导）/ **`sandbox.PATH_KEYS` 的 `source` 会把 codemode 的 `// @options` 误判成绝对路径** → codemode 跳过 source 路径校验 / `listFiles` 截断提示给真实上限 1000 / `searchFiles` 默认 10 处是当前行为，agent 的「3 处」是旧缓存且和 grep 的 5 处记混 / 测试 450。
  何时看：修 Agent 工具断言、目录列举、沙盒误拦截，或复核任务记录里的「基础工具缺陷」。

- **codemode：iframe 只读沙盒脚本，并行调工具后只回过滤结果**（L459）
  关键词：`lib/agent/codemode.js` + `lib/agent-tools/codemode.js` / 隐藏工具靠 `load_tools` / `<iframe sandbox="allow-scripts" src="data:text/html,…">`（**`srcdoc` / `blob:` 在 Obsidian 里不执行脚本，`allow-same-origin` 不安全**）/ CSP `connect-src 'none'`、`frame-src 'none'` / **`worker-src 'none'` 拦不住 Worker，bootstrap 必须删 `Worker/fetch/XMLHttpRequest/WebSocket/localStorage` 等** / **宿主 `new Function` 只编译不执行，语法错误提前返回（否则内联解析失败会表现为超时 calls:0）** / `</script>` 大小写不敏感转义 / `tools.<name>()` → postMessage → 宿主 `inspectToolCall` + `lifecycle.checkTool` → `runtime.runTool` / **`runTool` 绕过 hooks，所以只开只读白名单** / 只读：`readFile/listFiles/searchFiles/readCurrentNote/findBestMatch/use_skill`（`run_vault_shell` 有 `move`，排除）/ **CSP 挡不住 iframe 自跳转，静态禁用 `location/window/fetch/require…` + `with(Proxy)` 屏蔽全局（别用 var 预声明，会和用户 `const top` 撞名致超时）+ `this=Object.create(null)` + 置空 Function 构造器，四层防外泄** / 首行 `@options` / 默认 30s·10000 字符·60 次，硬上限 120s·30000·100 / 测试 441 / **验证工具壳用 `plugin.loader.importModule` + `invalidate`，原生 import 会命中旧缓存** / `obsidian eval` 不 await Promise。
  何时看：扩展脚本能力、排查沙盒逃逸/网络、处理超时与结果截断，或想给 codemode 开写工具时（先读 `runTool` 绕过切面那段）。

- **系统设置导航改触边抽屉：悬停 / 点击 / 键盘三套输入**（L477）
  关键词：`.sr-sys-console--drawer` / `sr-sys-drawer-tab` 16×54 把手 / nav 绝对定位 `translateX(-100%)` / 鼠标 `pointerenter` 展开·`pointerleave` 160ms 延迟收起 / 触屏靠 click 切换 / **根节点 `focusin→open` 会和 click 打架（触屏点了没反应）** → 只 `:focus-visible` 或 nav `focusin` 展开 / 内容区 `pointerenter` 收起 / Escape 关闭并还焦点 / 选 Tab 后收起 / 改组件仍需 disable/enable 插件。
  何时看：调整系统设置导航、排查抽屉开合异常，或给其他面板套触边抽屉时。

- **认知审查升级为只读子 Agent：角色运行器与专用工具**（L486）
  关键词：`roles.js#runRole`（`quick` / `agent`）/ 审查者 `runtime.run` + `subagent: true`、3 步、JSON / 管理者保持单次推理 / 配置 `cognition.baseUrl+apiKey` 时回退 quick（`separate-endpoint`）、子运行失败回退（`agent-error`）/ `role-tools.js` 的 `read_task_record`·`search_cognition_nodes` 只在 subagent 可用 / `isRoleTool` 同时挡 `hiddenTools`·`requestToolLoad`·`queueDirectToolLoad` / `memory/engine.js` 三个钩子跳过 subagent（`onToolCall` 要补 `ctx`）/ 测试桩存在时不进 agent 模式 / agent 模式不传 `model`（用 `settings.agentModel`，认知 72B 只在 quick 直连）/ `llm.js#withTimeout` 在 Node 要补 `globalThis.window` / 审计 `review.reviewer` / 设置页「协作角色」读 `loadConfig`、审查者显示 `agentModel · 子 Agent` / **设置页组件改完要 disable/enable 插件，`reload-widgets` 不刷新** / **Xing4.0-29B 实测 185s、推理吃光 8k 输出预算，不适配 120s 超时** / 测试 412。
  何时看：改认知审查运行方式、给副角色加工具、排查「审查子 Agent 污染记忆 / 主 Agent 看到角色工具」时。

- **Agent 设置接入真实配置：详情弹窗与只读参数**（L500）
  关键词：单实例来自 `agent-island` 的 `createVaultAgent` / `agentModel`·`agentBaseUrl` 在 `api.system.settings` / 工具取 `TOOL_REGISTRY`、技能 `listSkills`、自建工具 `listGeneratedTools`、MCP `mcpSummary` / **`api.system.showModal` 做 资料·工具·技能·运行 tabs**，异步回填判 `closed || active` / 提示词预览惰性调 `buildSystemPrompt`（14k 字符）/ **自动压缩阈值是 `tokenBudget × ratio` 不是模型窗口** / 常驻 5 个含 3 个 internal，工具页单列「内部工具」 / 只读 disabled + `openPanel` 跳转。
  何时看：改 Agent 设置页、给它加详情弹窗、或核对 Agent 参数文案与真实实现时。
- **系统设置新增 Agent 标签页：弹窗 token 与 button 卡片**（L508）
  关键词：`meta.settings` + `components/renderX` 注册 tab / `space.json#hidden` / **`sr-widget-modal` 不在 `.sr-host` 内，`--sr-border` / `--sr-text-1` 取不到** → 用主题变量 / **`<button>` 卡片要 `height:auto; white-space:normal; overflow:visible`**，否则被钉成 30px / 预览页不接功能。
  何时看：给系统设置加新标签页、在弹窗里写组件样式、或用 button 做卡片时。

- **真实任务测试：架构自修复闭环 & home/lib 重挂中止 Agent**（L515）
  关键词：`installGeneratedTool` 装故意缺陷工具 → 真实任务连续 3 次 `tool_issue` → `streak` 1→2→3 `triggered` + repair_id / 下一轮读 `<architecture_repairs>` 后 `create_agent_tool` 装 `probe_manual_fixed`、调用验证、`markArchitectureRepaired` → `repaired` / **写或删 `home/lib/**` 触发 `invalidateAll + requestRender`，重挂 widget 会 `agent.abort`，任务落 aborted、兜底 `evolution_feedback` 为空** / 修复：`markToolFileWrite` 先登记插件 `recentWrites` 再手动 `invalidateAll` / 证据在 `/tmp/selfheal-evidence`。
  何时看：验证架构自修复链路、排查「自动隔离/安装工具后任务莫名中止」、或调试 home/lib 文件监听与 Agent 生命周期冲突。

- **认知进化数据完整性：错误对象 / 证据分离 / unknown 归类 / 晋升校验**（L523）
  关键词：`task_end` errors `{tag,detail}` / `normalizeFinishErrors` 拒绝字符串与含糊 unknown / `errorText` 统一展示 / `body` 禁 taskId 与「本次任务」/ Category·Core 至少 3 个 taskId 证据 / Critic `classify` 必须覆盖 unknown / `applyClassifications` 写回 `auto:true`。
  何时看：改 `task_end` 错误契约、审查 Prompt、`validateProposal` 门槛、unknown 归类或错误展示。

- **认知时间轴卡片重构：触发 / 起草 / 审查 / 结果四段式**（L533）
  关键词：审计行补 `signals`（原始描述 + `layer`）/ `draft`（actionLabel·summary·rationale·nodes）/ `review`（round·issues）/ `outcome` / `applied` 经 `applyProposal` 上下文带字段 / 旧记录 `signalsOf`·`draftOf`·`reviewOf` 兜底（review 合并 verdict.issues）/ `sr-cog-event-section.is-trigger|is-draft|is-review` + `<details>` 折叠 + `sr-cog-event-outcome` / reason 去重与校验错误去重 / 测试 375。
  何时看：改认知时间轴卡片、调整审计字段、或排查「卡片缺错误详情 / 审查意见空白」。

- **认知 / 架构演化触发可见性：dry-run 抑制、演练冷却与灵动岛演化卡片**（L16）
  关键词：`cognition.dryRun` 默认 true → 只写审计不写图谱 / `reviewCooldownMinutes` 360 对演化标签生效 / `lastReviewDryRun` 让关闭 dry-run 后不被演练冷却挡住 / 设置页新增「审查冷却（小时）」0–168 直接调 `reviewCooldownMinutes` / 架构线只认相邻任务 `streak`，累计次数 ≠ 连续 / `evolve-start`·`evolved`·`evolve-dry-run`·`evolve-rejected`·`evolve-skip`·`architecture-triggered`·`architecture-repaired` 事件带任务·量级·标签累计·原因·信号·草案 / `agent-island` 订阅 `memory/bus`，无认知标签的 skip 不弹 / 测试 968。
  何时看：排查「累计很多次却不演化」「看不到触发」「关掉 dry-run 仍不触发」，或改灵动岛演化卡片与记忆总线事件。

- **Agent 安全自举 + 架构演化：生成工具 / 健康回滚 / 独立修复线**（L541）
  关键词：`create_agent_tool` → `validateToolName`·`normalizeToolSchema`（补必填 `reason`）·`compileToolCode`（`new Function` 只编译）·`installGeneratedTool` / 写 `lib/agent-tools/<name>.js` 后**立即 `registerTool`**，不重启 / 覆盖先备份 `system/data/agent-tool-backups/`、清单 `agent-tools.json`、拒绝覆盖手写工具 / 成功后 `saveCheckpoint` + `pendingNotes`「已安装完成，请继续」+ `queueDirectToolLoad` / `hooks#onToolResult` 健康计数（成功清零，3 次失败 `quarantine`：注销/墓碑 + 恢复备份或删文件）/ `quarantine` 不能回传 `item.crashes`（已清零），用 `{quarantined:true, crashes:MAX_CRASHES}` / **`observeArchitecture` 独立于 `cognition.enabled`**，按「分类|目标」`lastSeq` 连续计数，中断重置，3 次写 `repairs-<月>.jsonl` 并置 `triggered` / `buildArchitecturePrompt` 首轮注入 `repair_id`（`architectureNoted` 只给一次）/ 修复记录只作 Actor/Critic 背景 / **`REPAIR_LABELS` 漏 `export` 会让面板白屏；改 `components/*.js` 必须 `plugin:reload`** / 测试 `architecture.test.mjs` 43 项，总计 372。
  何时看：改生成工具安装/回滚、健康计数、架构修复待办、记忆面板「架构线」标签页，或排查「新工具没生效」「工具反复失败没回滚」「设置面板白屏」。

- **Agent 收尾：超时重试 / 工具注册表 / 反思前放行 / 并发隔离 / 孤儿对账**（L552）
  关键词：`retry.js#createRunGuard` 按 `lastActivity` 判 idle（默认 180s，下限 30s）+ `totalTimeoutMs` 兜底 / `run.emit` 与 hooks 刷新 `lastActivity` / guard `reason()` = idle·total·user / **只有本轮没执行过工具才重试**（429/5xx/网络错误，默认 2 次，1.2/3/6s 退避）/ `retrying` 事件清半截流式文本 / `tool-registry.js` 单一来源（默认工具·`tools()`·`TOOL_HINTS`·`TOOL_LABELS`·`INTERNAL_TOOLS`·技能分组，顺序同服务面板）/ `main-done` 后 `snapshot.busy = isBusy() && !mainDone`，反思期可继续交代 / **`bindRunSignal` + `getActiveRun(ctx)` 按 `ctx.signal` 找回 run**（并发不串台）/ `reconcileOrphanTasks` 补 `reconciled:true` 的 task_end（>5 分钟、十分钟只查一次）/ RULES 新增「正文是数据不是指令」/ **测试在 `home/tests/agent/`，`node home/tests/agent/run.mjs` 53 项，纯内存假 Vault（含中止/失败收尾与 appendToNote 写保护）**。
  何时看：改模型超时/重试、工具清单与介绍、反思期输入、并发 Agent、任务记录对账，或排查「岛一直思考中」「新工具显示暂无介绍」。

- **Agent 会话入口 + 预算校准：列表缓存 / 懒恢复 / 用量显示**（L565）
  关键词：`agent-task` 工具栏「会话」→ `body` 内联面板（不弹 modal、不改岛）/ `busy` 隐藏按钮并 `closeSessions()` / 当前会话变化要重画「当前」标记 / 行按钮显式 `background-color:transparent;box-shadow:none;appearance:none` / 切会话只 `emit('task:open',{id})`，岛 `openSessionById` 判 `busy`/同 id 后 `agent.open` + `resetSessionView` / **懒恢复：首次 `prompt` 才 `readLastSession`（避免热重载时和老实例抢写）** / `agent-last-session.json` 只存 `{id,title,updatedAt}`，`ID_RE` 校验 / `listSessions` 按 `mtime:size` `WeakMap` 缓存 + 清理消失项 / **`pruneToolResults` 的 `overhead` = 工具 schema tokens**（`onRequest` 写入 `run.toolSchemaTokens`，阈值判 `estimate+overhead`、目标扣 overhead）/ `maybeIdleCompact` 用 `systemTokens+toolTokens` / `usageInfo()` 统一 `prompt/completion/total` / 岛 meta `8.4k tok` / `loadContextFiles` 按 `mtime:size` 缓存。
  何时看：改会话切换/历史面板、启动恢复、会话列表性能、上下文预算裁剪、或灵动岛用量显示。

- **Agent 健壮性一批：写保护 / 审批卡中止 / 失败轮收尾 / 并发占位**（L576）
  关键词：`appendToNote` 曾绕过 `normalizeVaultPath`/`assertWritable` → 改用 `appendText` + `diffText`（`startLine` 是整段行号，第二次追加 =2）/ `askApproval` 接 `ctx.signal`，abort 时 resolve `{aborted:true}`、移除卡片并解绑监听 / 失败或中止补 assistant 标记（`mainStored` 标志，`noteFailure` 自身失败只 warn）/ `queued-dropped {texts}` 事件 + 灵动岛 `state.queued=0` / **`state.starting` 占位防同一 tick 两次 `prompt` 各建会话**（`newSession`/`open` 判 `busy || starting`）/ **点开头临时目录不在 Obsidian 索引，写盘冒烟用普通目录名**。
  何时看：改 Agent 写工具、审批卡、失败/中止收尾、排队输入，或排查「中止后审批卡不关」「一次提交跑出两个会话」「排队消息静默丢失」。

- **后台服务面板：Agent 工具加介绍**（L586）
  关键词：`listAgentTools()` 只给名字 / 介绍统一用 `TOOL_HINTS`（`lib/agent/prompt.js` 现在 `export`，含内核三件 `readCurrentNote·appendToNote·findBestMatch`）/ 按 `TOOL_HINTS` 键序排、未登记工具留末尾「暂无介绍。」/ 状态行「已配置 API 密钥 · N 个工具」/ **`.sr-svc-table { flex:0 0 auto }` 否则工具一多 flex 把服务表压到两行** / 工具列表两列 grid（900 单列、560 名称在上）/ `.sr-svc-tool-*`。
  何时看：改后台服务面板、Agent 工具列表或工具说明，或「服务表格只剩两行」。

- **事件簇详情：卷宗结构化 + 合成提示不再进用户轨**（L593）
  关键词：`reflectTurn` 的 `<task_dossier>` 被当 user 消息 → `scanInstruction` 写事实/聚类/门卫 / `isInternalPrompt` 拦 `[` 与 `<task_dossier>` / **`isInternalCluster` 只判 instruction 节点正文**（工具节点带路径会漏过滤）/ 列表卡片文本走 `instructionText` 不看 `summary` / `parseDossier` 七字段 + 步骤正则 `[理由] → 工具(目标) → 成功|失败（备注）` / **`</task_dossier>` 长度 15，用常量 `.length`** / `renderDossier` 卡片·chip·环境·变化链·轨迹行·红报错 / 主文本与节点「指令全文见上方」去重 / 摘要与主文本相同省略 / 节点正文=路径只显示一次 / 文件节点不补「（无内容）」改显示停留时长 / **详情执行轨迹不用 `detailKV`**（60px 标签列会把长意图挤成竖排）→ `.sr-mem-detail-trace-*` 每步一张卡：序号·工具·成功/失败·耗时·`+n/-m` + 意图整行 + 路径 + diff / **旧弹窗用旧闭包：全部 Escape 后重开一个（117→50 张）** / 合成验收后还原 JSONL。
  何时看：事件簇详情出现裸 `<task_dossier>`、主文本与节点重复、文件节点显示「（无内容）」，或改聚类过滤/详情渲染。

- **记忆引擎列表填满面板（用户轨 / Agent 轨只占半屏）**（L603）
  关键词：`.sr-mem-log` 旧 `max-height:480px` / `.sr-mem-shell`（容器 `flex:1 1 auto; min-height:0`）/ `.is-active` 面板同构 / 列表 section 显式加 `.sr-mem-fill` / 日志 `flex:1 1 0; min-height:200px; max-height:none` / **高度链任一环缺 `min-height:0` 就撑开** / **`flex-basis:0` 防高度不定时按 scrollHeight 撑满** / `.sr-widget-body > .sr-mem-shell { height:100% }` / 热重载后控制台回「启动」页。
  何时看：列表只占半屏、面板高度不随窗口变化、或日志在网格 widget 里异常拉长。

- **被动意图任务写入 Agent 轨 + 三种触发入口说明**（L611）
  关键词：`passive-intents.js` 的 `source` 区分 `file-open` / `leaf-change` / `selection`（旧日志 `event`）/ `intent:show` 带 `source` / 灵动岛 `chooseIntent` 组装 `trigger` → `agent.prompt(text,{trigger})` → `beginTask` / `followUps` 存 `{text,trigger}` / `tasks.js#normalizeTrigger` 与顶层 + `envelope.middle.trigger` / 被动意图轮 `source:'environment'` / `schedule` 里 `file-open` 优先于 `leaf-change` / `INTENT_ENTRY·TRIGGER_KIND·SOURCE_LABEL` / `.sr-mem-trigger-*`。
  何时看：改被动意图记录、Agent 轨触发来源、灵动岛触发入口说明，或排查「环境触发的任务显示成用户输入」。

- **Agent 轨单任务合并 + 灵动岛页签（意图日志）**（L619）
  关键词：`mergeAgentTasks` 按 `taskId` 合并 `task_start`/`task_end`（回填 goal/plan、`merged:true`、原始 JSONL 不合并）/ `agentSections` 计划不再判 type / `lib/intents-log.js` 统一路径与归一（`system/data/passive-intent-log.json`，上限 160）/ `current.logId` 找回晚到回执 / 结果口径 `timeout·ignored·busy·navigated·interrupted·accepted`、accepted 记按钮 label / 启动把 pending 收成 interrupted / 600ms 去抖、与冷却状态分开 timer / memory-monitor「灵动岛」页签 10s 刷新读日志 / **改 `system/components/*.js` 后设置弹窗要 `plugin:reload` 才换新，`reload-widgets` 不够** / 自定义 modal 用 Escape 才关（无 `.modal-close-button`）。
  何时看：改 Agent 轨卡片合并、被动意图历史、设置页灵动岛页签，或「组件改了弹窗没变」。

- **Agent 五模块：生命周期 / 卷宗 / 环境包裹 / 被动意图 / 灵动岛分层**（L628）
  关键词：`reflectTurn` 主循环后反思（工具只给 `task_end`、fallback 不重试）/ `checkTool` 反思全拦、task_start 前只拦写 / 卷宗 `{reason,tool,target,ok,ms,diff}` + `compactTrace` / `env.js` 三层包裹（`fileOpenBound` 防重复绑、光标 1.5s 轮询去抖）/ `passive-intents.json` + `intent:show/clear/action/dismiss` + `规则id|文件` 冷却 + 选中两次稳定 / **选中字数用 `{{selectionLength}}`，`{{wordcount}}` 是整篇** / 岛分层卡片：meta·目标计划·轨迹 diff·反思·意图独立层 / **同一 bus 事件 2 个订阅 = 两个 Agent 并发、trace 串线** → 全局 Symbol 先 dispose 旧订阅 + owner 空转旧实例，频道数必须为 1。
  何时看：动任务生命周期、收尾反思、执行卷宗、环境快照、被动意图，或排查「一次提交跑两次 / 两任务 trace 对不上」。

- **上下文收敛：两级淘汰 + 去重 + 空闲预压缩 + 摘要增强**（L648）
  关键词：`pruneToolResults` 55%/72% / 最近两步保护 / `toolSteps` 在 `onToolCall` 建 / 落盘 8k 头尾节选 / **判已压缩只认标记前缀，不搜 `agent-cache`** / **同轮去重放 `onRequest` 不污染记忆切面**（`[与上次相同]` + FNV 哈希 + 原文指针）/ **同签名连续 3 次补 `[提示]`** / `maybeIdleCompact` 仅在真压缩后冷却 / `compact('关注…')` 摘要重点 / `compactionModel` + 语言跟随 + 精确值保留 + 最近改动文件 + 最后指令回放 / `history()` 与「会话原文」路径 / `searchFiles` 归组·`readFile` 头尾·`listFiles` 封顶 / **`obsidian eval` 必须显式 `vault=`**（否则静默无输出）/ `importModule` 用 home 相对路径。
  何时看：上下文变长、工具结果重复或过大、压缩不触发、摘要丢细节，或 CLI eval 没回显。

- **任务状态机 + 用户行为事件簇（home/lib/memory）**（L665）
  关键词：任务收尾放 harness（`runTurn` 在 `runtime.run` 后、`turn-end` 前 `endTask`，内核无最终回复切面）/ `beginTask` 在 `setActiveRun` 前、失败退回原话首行 / `<task_plan>` 只进 system 不进会话 / `run.toolsUsed`(Set)+`run.toolErrors`，有 `taskId` 时 `trackToolResult(skipRecord)` 但仍清 `inflightCalls` / **聚类本地优先**（同路径·同空间≤`localGapMs` 合并；跨空间/超 `maxGapMs` 断开；模糊才问 `is_continuous`）/ 单节点本地摘要、≥`minNodesForModel` 才问 `{summary,tags,is_major}` / 离散事件（删除·重命名·切空间）绕过连续性、规则打标 / `instruction` 作边界并单列提问簇 / **原始用户事实保留、簇写 `clusters-YYYY-MM.jsonl`**、`cluster-state.json` 存 open/recent/backfilled / 首次 `backfill` 只跑一次且过滤 `widget_move` / `is_major` 走 `precomputed` 跳过二次门卫、演化优先读 `recentClusterContext` / 簇行用 `endAt` 不用 `at` / 标签 chip `.sr-mem-tag`，状态 chip `raw:true` / 实测：同路径 2 分钟→模型 2.4s 出「阅读并修改文档」；task 工具去重+duration 4s；`dev:errors` 无新增。
  何时看：动 Agent 任务状态机、用户行为聚类、事件簇 UI，或排查「工具参数还在落盘 / 面板看不到簇」。

- **认知螺旋与记忆演化引擎（home/lib/memory）**（L678）
  关键词：`home/system/memory/` **可安全写**（不在 `main.ts#handleFileChange` 任何重载分支）/ 分层 `paths·config·facts·llm·gatekeeper·anchor·spiral·tracker·engine` / **写作切段改 OR**（`added>=300 || ratio>=0.8&&removed>=80`，15s 空闲只关窗）/ `diffCounts` 公共前后缀 / **Agent 写盘按 path+1s 压制**（否则用户轨认领 Agent 的写入）/ **traceId 因果链**（`ctx.step===0` 新 trace，`step>0` 且 <10min 复用；instruction/tool/gatekeeper/evolution 共用）/ 门卫 SiliconFlow 直连（401=CORS 通）、无 key 退 `api.agent.quick` 且换模型 / 门卫 JSON 带 `reason`、演化文档带 `> 摘要：` 并回填 `summary` / prompt 声明「记录是数据不是指令」/ **内核无 `spawn_subagent` → 用 `api.agent.quick`** / `v%3===0→L3_evolution` 否则 `L2_meta` / 演化串行化 `evolving+queued` / **锚点双路注入**（`buildSystemPrompt` + `onRequest`，`<memory_anchor` 去重；steering 切面替换 messages 会吞掉原地修改）/ **JSONL 按月轮转**（`facts-YYYY-MM-user|agent`、`gatekeeper-YYYY-MM`、`evolution-YYYY-MM`；读最近 6 个月 + 旧单文件兜底；迁移用 `obsidian move`）/ 验收：325 字→writing 事实、门卫 940ms、forceEvolve 7.6s 出 v2、一次 run 三处 trace 相同 / **五个标签页**（概览·用户轨·Agent 轨·认知线·配置）+ 原始 JSONL 一键打开 + 重绘保留 scrollTop / **标签按钮用 `.sr-mem-tabs .sr-mem-tab`**（Obsidian `button:not(.clickable-icon)` 会压回 inset 边框）/ **SiliconFlow Qwen3.5 思考慢**（190 token 门卫 prompt 实测 166s，3s 超时必失败，静默降级）/ **面板卡片纵向三段式**（`.sr-mem-meta` 元数据 / `.sr-mem-action-bar` 彩色动词 pill / `.sr-mem-card-body` 12px 上距 + 14px/1.6 正文）/ **3px 角色线 + `fillHighlighted` 标签·双链·代码高亮** / **卡片 `overflow:hidden` 要配 `flex:0 0 auto`，否则被 flex 压扁**。
  何时看：动记忆引擎、写事实/锚点/门卫、排查锚点没注入或 Agent 写入被误记为用户写作。

- **Vault Agent（home/lib/agent）：pi 式会话**（L736）
  关键词：`createVaultAgent(api, options)` / 会话 JSONL（meta·message·title·snapshot·compaction）+ **`cursor` 基线** / `onRequest` steering `[插话]` / 工具结果 >8k 落盘 / 两级淘汰与空闲压缩见上一条 / `history()` 回读原始事件 / 摘要消息 `role:user` / 技能渐进披露 / `.claude/commands` 模板 / **`vault.getFiles()` 不含 `.claude` 点目录 → adapter 遍历** / **`obsidian eval` 只等微任务，异步冒烟分两步写 `globalThis`**。
  何时看：写聊天/助手 widget、调会话与压缩策略、或工具结果过大。
- **画布布局 v2：flow 引擎**（L778）
  关键词：`layoutMode`·`flowLayout` 加法 schema / `heightPx`（160–4000，优先于 rowSpan）/ `src/kernel/flow.ts` 纯函数 / `sr-canvas-flow` CSS Grid / 拖拽=order 插入排序 / **拖拽动画：transform 幽灵跟手 + `flipCapture`/`flipPlay` 让位（先量再 cancel，别退回每次 move 都 `applyFlow(true)`）** / **拖拽顺滑：pointermove 合并 rAF、幽灵只换槽时量一次基准、FLIP 采集/播放分两遍量（交替测量会反复强制排版）** / 缩放=colSpan + 高度 / `requestSize` w→colSpan、fill→满宽固定行数 / **分栏横向 `.sr-flow-splitter`：拖动写连续 width+translateX，松手才吸附整数 colSpan + 160ms settle；纵向 `.sr-flow-splitter-y`：连续像素改上下两行 heightPx（总高不变、最小 160）；FLIP 结束≈220ms 后才重建** / **视图头模式按钮 `data-sr-layout-toggle`（columns ⇄ grid-2x2，`reportCanvasState(spaceId,locked,mode)` 刷新图标）** / `commitFlow`·`setLayoutMode` / 导入导出版本 2 / 坑：visible 用 basename、order 用 def.id / **`addClass('a b')` 会抛 InvalidCharacterError** / **新容器必须重置 flowGapCache/flowPaddingCache，否则 CSS 退回 8px 默认 gap** / **两行横向交集不能逐卡 max(left)/min(right)**。
  何时看：改画布布局、切 grid/flow、调拖拽缩放、调横向/纵向分栏拖动条、或导入导出布局。
- **AI 设置：模型字段自动列出可用模型**（L796）
  关键词：`/models` 自动读取 / 密钥从 `api.getPlugin` 取、不渲染 / DeepSeek CORS 放行 `app://obsidian.md`、其他 fetch 失败走常见模型兜底 / **筛选用 `queryText` 不用 `input.value`（旧模型名会把列表滤空）** / `.is-hidden` 在系统面板不生效 / 键盘选择 / `api.effect` abort。
  何时看：改 AI 设置、模型下拉、或接口列表读取失败。
- **AI 工坊 v2**（L807）
  关键词：五种形态 card·tool·background·module·settings / 保存路径分流 / 设置外壳 `meta.settings` 保存后才出现 / `buildPrompt` 固定段 / `inspectCode` 错误阻止保存、警告放行 / `stripCode`·`stripComments` / **loader 把字符串里的 `from '…'` / `import '…'` 也重写成 blob URL** / 报错「无法解析 import：… 中的 ", "」/ `IMPORT_WORD`·`FROM_WORD` 拆分 / `loader.importModule` 验证。
  何时看：改 AI 工坊、生成 shell、或组件突然「import 解析失败 / 提示里路径变 blob」。
- **上下文触发器 / 智能侧栏（system ↔ home 跨空间）**（L829）
  关键词：`context-trigger` 后台服务 / `home/lib/context-rules.js` / `context-rules.json` / **`api.bus` 分空间 → `plugin.busEmit/busOn('system')`** / `file-open`·`active-leaf-change`·`changed`·`navigator.onChange` 防抖 / **条件模型 `match:{mode:'all'|'any', items:[{type:'space'|'folder'|'tag'|'text',values,negate}]}`、空间是条件、条件内多值取或、旧 `{folder,tags,hasText}` 由 `normalizeMatch` 自动迁移** / 空 match 恒中、第一条生效 / `customCss.setCssEnabledStatus` + `ownedSnippets` 只关自己开的 / **规则 `position` → `setSidebarBindings` 物化真绑定（空条件 + `contextRule` 标记、失配移除、启动 `purgeStaleSidebar`、顺带清旧 `smart-sidebar`；用户同组件绑定优先）** / **后台服务里 `api.currentSpace()` 是 `system`，当前空间用 `plugin.navigator.current()`** / `nested-widget.js` Proxy 子 api（settings/events/bus/effect/css/host）/ **局部变量 `preview` 遮蔽同名函数** / **规则编辑模糊选择器：`getRoot().children` 文件夹、`metadataCache.getTags()`、`customCss.snippets`、`listAllWidgets()+importWidget()`、排除 `smart-sidebar` 防递归、`getSpaceTitle` 只缓存已加载空间、`is-up` 翻转、`optionCache`** / **条件 UI：条件/结果分块、类型下拉换类型清空值、删条件走 `touch()` 否则摘要过期**。
  何时看：改上下文匹配、条件与/或/排除、跨空间广播、智能侧栏、嵌套挂载、侧栏绑定或规则字段的候选列表。
- **system 空间 / 后台服务 / 本地 Agent / UI 降级**（L860）
  关键词：`home/system/` 不是 `spaces/system` / `.ui-version` 3 / 设置页只剩目录+密钥+打开高级设置 / 空壳 Modal `api.system.showModal` / `system-ui` 不可覆盖 / 工厂函数 `renderX(container,api)` + 薄外壳 / `meta.settings` 自动发现（`launcher:false`）/ 唯一「系统设置」Ribbon / `surfaces.background` 隐藏 div 不随空间切换卸载 / 增量 diff / `service:status` / `api.agent`（`tools()` 异步；引擎见 L249）/ `agent-tools/*.js` 自动发现 / `api.templates.*` / **模板插入 system 路径（`spaces/system` vs `home/system`）** / 系统组件统一过滤 / settings v6 / smoke 27。
  何时看：动 system 空间、设置组件、后台服务、Agent、模板仓库、模板插入或系统组件过滤。
- **Agent 引擎底层化：五个切面 / 注册表 / Provider / 工具函数**（L748）
  关键词：`src/kernel/agent.ts` 纯循环、无内置压缩/落盘/清洗 / `run`·`quick`·`runTool` / `registerTool`·`registerSkillGroup`·`registerProvider`·`registerHook` / 五切面 `onRequest`·`onChunk`·`onToolCall`·`onToolResult`·`onCompactNeeded` / `utils.estimateTokens`·`trimText`·`toFilePointer` / `prepareAgentRuntime` 自举 + `group` 自动技能组 / **测试 Provider 请求要深拷贝** / **`tokenBudget` 别 clamp 256** / **eslint 连 `setCssProps` 字面量值也报，静态样式走 CSS 类**。
  何时看：改 Agent 循环、加切面/工具/技能组/Provider、写上下文压缩或落盘策略。
- **Agent 自定义工具 askApproval：审批卡片**（L758）
  关键词：`home/lib/agent-tools/askApproval.js` / 自动发现无需改内核 / `single`·`multi`·`text` 多问题 / `{ok,answers}` 与 `{ok:false,cancelled:true}` / **工具只拿 `app`，没有 `api.system.showModal` → 自建 DOM 覆盖层** / `ownerDocument` + 行内 z-index / 必填拦截 / AI 工坊 `AGENT_TOOLS` + prompt。
  何时看：加/改 Agent 工具、工具里要弹选择/审批卡片、或工具「弹不出 UI」。
- **内核新增 surfaces / Launcher / Pop-out / 模板服务**（L910）
  关键词：surfaces 只对空间组件注册 / `launchers`(`mode,hotkey`) / settings v3 / 录制热键静默 / per-realm 缓存 `releaseRealm` / `ownerDocument` 不要 `instanceof HTMLElement` / `template-service` 单向复制 / 17 项验收基线 / 新组件必须写 `meta`。
  何时看：加命令/Ribbon/模态框/悬浮窗、配热键、改跨窗口逻辑、动模板收录。
- **内核修好了「自写自毁」+ 新增 `liveRefresh`**（L1212）
  关键词：自写自毁 / `liveRefresh` / 重状态组件保留 DOM / 跨实例同步 `api.bus`。
- **内核更新一轮：契约刷新 + 「写 home/ 会重挂 widget」这个大坑**（L1229）
  关键词：写 `home/**` → 自动重挂（**但笔记嵌入不重挂**）/ 契约刷新。
- **内核悬浮工具条 `opacity:0` 也照样吃点击**（L1246）
  关键词：卡片顶部 26px 雷区 / 隐藏元素仍吃点击 / 需 `pointer-events:none`。
- **`window.prompt` 直接抛异常**（L1255）
  关键词：原生弹窗不可用 / 自己造输入/确认框。
- **内核六处缺陷已修复**（L1317）
  关键词：历史缺陷清单 / 重建流程（改 TS 源码、main.js 重建）。
- **第三方库「供应商化」进 `home/lib/vendor/`**（L1326）
  关键词：loader 注释掩码**不认正则字面量**（假 `/*` 吞代码）/ 依赖写法 / sql.js 适配层。
- **内核烟测：状态 cssVars 挂 `:root`**（L1360）
  关键词：外观静默失效 / cssVars 归属（主题变量在 `body`）/ 烟测覆盖点。
- **`chrome:false` 一度「连工具条一起删」**（L1377）
  关键词：`chrome:false` / 工具条浮层 / `.is-bare`。

## C. 其它 widget / 页面（Memos、共享层、模板）

- **对话面板：流式抖动收敛 + 轮末「等正文画好再收实时块」**（L16）
  关键词：运行期间屏幕频繁抖动 / 流式气泡与思考框每 160ms 整段 setText → `appendStreamText` 前缀判断只 append 增量 / `overflow-anchor:none;scroll-behavior:auto`（默认锚定与逐帧贴底互相拉扯）/ 每批增量一次写到底导致上方整块上跳 → `pinEaseStep` 逐帧逼近（每帧最多 14px、比例 20%，超过一屏才直接跳），render 末尾先同步走一小步再起 rAF（防 rAF 被节流） / `renderLiveActivity` 仅当块不是 `lastElementChild` 才 appendChild / 内容收缩后浏览器夹紧 scrollTop 被当成上翻 → `lastScrollHeight` 判收缩不改 `followTail` / 实时去抖 160→90ms / 轮末原来是 900ms 定时器抢在 markdown 渲染前撤实时块（空白 + 硬跳）→ `scheduleLiveHandoff` 先静默 `loadTranscript({instant:true})`、`finalReplyShown` 比对前 16 字、最多重试 2 次，再 `handoffLive` 180ms 高度+透明度收起 / **起始高度后 `void node.offsetHeight` 强制布局；别用 rAF 启动过渡（后台窗口 rAF 不触发）** / 验收：`done` 后 164ms 开始收，630→0 约 180ms，全程贴底、无空白帧；流式单次采样跨度 22–33px、每帧 ≤14px、`finalGap=0` / 测试时钟脆弱点：task-a 也传 `now`。
  何时看：面板滚动/抖动、轮末收实时块出现空白或硬跳，或要改实时块的 DOM 更新方式。
- **对话面板：按内容复用块（压缩不再整段重置）+ 只认用户上翻 + 进场动画**（L25）
  关键词：自动滚到底只维持几轮 / scroll 监听无条件 `followTail = isNearBottom()`，内容增长超 80px 即误判「用户离开底部」/ 修：贴底或上翻才改跟随 + 实时 `requestAnimationFrame` 逐帧贴底 + 平滑滚动交给 scroll 监听更新 `lastScrollTop` / 压缩、快照给带回消息换新 id，旧 `blockKey` 按 id → 前缀失配整段 `textContent=''` 重建 / 修：内容 key（`type:role:摘要:archived`、工具组只看首条调用、重复加 `#2`）+ `renderedNodes` keyed reconciliation（复用节点、工具组按 sig 局部重画、`reorderTranscriptChildren` 校正顺序），只有换会话 / 首次 / 解析失败才清屏 / 新增块与实时行 `is-enter` 进场动画（reduced-motion 关闭）/ 测试 898、图 21。
  何时看：会话面板自动滚动会停、回复落盘时整段闪一下、压缩后区块被重置，或要给新增消息加过渡动画。
- **工具测试报告复修：回收站删除、落盘余量、沙盒原文与提示**（L35）
  关键词：新增 `trashFile`（`fileManager.trashFile`，回退 `vault.trash`）→ 接进 registry / sandbox 写工具 / `PATH_TOOLS`；**别再让 move 写 `.trash`，受保护目录必拦** / `editFile` 的 `replaceAll` 只在真的命中多处时快照 / JSON 断言收紧，`.json` 扩展名不再误触发 / `readFile` 显式 `maxChars` 贴 2000 时扣 320 字符给文件头与提示 / `appendToNote` 新建 `.md` 补 `date/updated/tags/permalink` / codemode `tools.readFile` 返原始正文（`trimRawRead` 20000 上限）/ `use_skill` 长技能给纲要 + `section` / listFiles 截断提示调大 limit / 正则报错归属 shell / readCurrentNote 返回 `{error}` / 会话回查历史优先。
  何时看：复修工具测试报告、删除文件、调 readFile 落盘阈值、或往 codemode 里加工具。
- **任务执行中逐条长进对话流，边跑边滚到底**（L46）
  关键词：面板等整轮落盘才一次性画过程 / 运行时跑的过程中会话文件没有增量（只在 submit 与 `persistDelta` 写）→ 进度只能走实时快照 / 岛侧 `state.liveItems`：`closeLiveText()` 在下次 `tool-start / tool-blocked` 把 `state.text` 收成 text 项并清空，`pushLiveStep()` 推 step 项，快照取末尾 40 条并回填 `status/error` / 面板 `.agent-chat-live-items` 按 `t:${at}:${len}`、`s:${id}` 做键，前缀一致只追加，连续 step 并进一个框，状态只改 `is-*` 与标记 `· × ⊘ ✓`；有 items 时隐藏汇总 stepsBox / 滚动仍只看 `followTail`，上翻不抢、回底继续跟 / 验收：合成注入多段文本+步骤、追加不重建（旧节点引用不变）、上翻不滚动、回底贴底；实跑 ad1m 抓轨迹 items 1→2→3 并截图。
  何时看：想让任务执行时像回放一样边跑边显示、边跑边滚动，或改实时块的逐条渲染。
- **会话里整段 `<memory_pack>` 的展示：折叠注入条 + 用户消息复制 + 快照去重**（L57）
  关键词：用户消息里出现 `<memory_pack store="agent">` / 记忆契约 `appendPack` 把包+`<!-- memory-state -->` 拼到最后一条 user content，`runTurn` 落盘注入后消息 → 进 JSONL / 展示用 `splitInjectedMemory` 剥注入段，正文只画原话（空正文隐藏气泡），注入段渲染默认折叠「记忆注入」条（`.agent-chat-memory*`，`[hidden]{display:none}`），展开看原文 / 用户消息也加 `⧉ 复制`，只复制 `bodyText` / `messageKey` 比对前剥注入段，否则快照（注入后）与 message 事件（注入前）被当成两条，一条 archived、一条当前 / 验收：ad1m 两条重复降一条、复制截获用户原话、测试 859、图 21。
  何时看：会话里冒出 `<memory_pack>`/状态注释、同一条提问显示两遍、或要给消息加复制 / 折叠展示。
- **会话面板每轮回复整段重画 + 实时块不长高就停止跟随**（L67）
  关键词：每轮消息落盘 → `messageCount` 变 → `scheduleTranscriptRefresh(400)` → `loadTranscript({silent})` 无条件 `textContent=''` 重建全部块，markdown 异步渲染期间整段对话是空的（「回复一次重置一次」）/ 修为 `blockKey` 稳定签名 + 只追加新增块（`renderedKeys / renderedId`），历史改写或换会话才整段重建 / `renderLiveActivity` 每次用 `isNearBottom()` 现算，实时块长高不触发 scroll → 被误判成用户离开底部而停止跟随 / 修为 `followTail` 只由 scroll 事件更新 / 验收：假状态触发静默刷新后首尾 DOM 引用不变、底部间距 0；测试 857。
  何时看：Agent 回复时对话区闪烁 / 整块重置、或实时回复不自动滚到底。
- **会话面板打开变慢：快照重复归档 + 打开时二次重绘**（L77）
  关键词：`resetSessionMessages` 每次换前缀重建节点 → 快照用新 id 重写整条历史 / `displaySessionEntries` 只按 `overlapTail` 去重（旧路径尾部 ↔ 新基线头部），快照的旧历史在头部 → 整段重复进 `archive`（16 条事件 → 821 块、重复 483）/ 修为 `carriedMessages` 按 `messageKey` 多重集抵消 → 338 块、重复 0 / `openChat` 的 `task:ping` 让 `lastStateCount=-1` 再排一次 `scheduleTranscriptRefresh(400)` → `loadTranscript` 记 `mtime:size` 指纹，静默刷新没变就返回 / `listSessions` 冷 32ms·热 2ms，慢在渲染块数不是 IO / 测试 856。
  何时看：会话列表或历史对话打开要等、长会话尤其明显，或排查面板重复显示旧消息。
- **Agent 会话面板：实时过程原地更新 + 打开面板对齐状态**（L99）
  关键词：`openSessionById` 同会话静默 return → 面板 `currentState` 空/旧、`liveActive()` false 看不到实时块 / 修：同会话也回快照 + `openChat()` 先 `emit('task:ping')` / 实时块每 160ms 整块重建 → 改 `ensureLive()` 复用骨架、plan/steps 签名比对、1s ticker 刷「已用」/ `scheduleDropLive(900)` 等对话刷新再接正文。
  何时看：面板里看不到实时思考/工具/流式回复、秒表停住、或「切换并继续」一直卡着。
- **Agent 会话面板：切换会话高亮同步 + 输入框快捷按钮**（L107）
  关键词：`previewSession` 只改 `viewingId` 不重画列表 → `.is-selected` 留在旧行 / 新增 `markSelectedRow()` 按 `data-id` 只切 class、不重建列表、挂在 `updateChatHeader()` 末尾 / 输入框上「＋ 新会话 / ＋ 新任务」、下条「中止」仅 busy 显示 / `.agent-chat-abort.is-hidden{display:none}`，同权重别被后面的 display 盖掉 / 窄屏侧栏隐藏仍可开新会话。
  何时看：改 Agent 会话面板的会话切换、输入框工具条，或发现高亮 / 按钮状态不同步。
- **Agent 任务输入框 + 顶部灵动岛**（L638）
  关键词：`spaces/模板/widgets/agent-task.js` + `system/widgets/agent-island.js`（background）/ 跨空间走 `plugin.busEmit/busOn('agent')` 而非 `api.bus` / 后台服务 `el` 是 `display:none` → 岛挂 `el.ownerDocument.body`、样式放 `home/styles.css` / **Obsidian 默认 button 覆盖胶囊底色 → `.sr-island button.sr-island-compact` + 显式 transparent/color** / `turn-end` 时 `agent.busy` 仍 true，用自维护 `queued` 判续跑 / chunk 110ms 合并绘制、秒表独立 interval / 卸载先 unsubscribe 再 `agent.abort()`、mount 末尾必须 `paint()` 一次；**分层卡片（meta/目标计划/轨迹 diff/反思/意图独立层）与 bus 双订阅串线见 2026-10-26「Agent 五模块」**。
  何时看：改 Agent 输入卡、灵动岛浮层、跨空间事件，或浮层「白底/空壳/不消失」。
- **模板仓库：骨架缩略图 + 每个模板一句介绍**（L768）
  关键词：`.sr-tpl-preview` 只有图标 → `api.render.icon` 顶替骨架 / 内核 `buildWidgetPreview` 未暴露 → `home/lib/widget-preview.js` 复刻 `.sr-preview is-<type>` / `meta.description` 两行截断 / `listUncollectedWidgets` 整文件比较，改模板必须同步空间副本 / 时钟 `aspect-ratio:1` / **预览复用模板 id → `api.register.command` 命令 ID 冲突（红屏），模态框里 `api.host.type !== 'modal'` 才注册**。
- **新建文件「带正文」不会触发 Templater**（L1019）
  关键词：`vault.create` 带正文不套文件夹模板 / 触发条件「去 frontmatter 后正文为空」/ 先建空文件再读回 / `home/lib/memo.js` `createWithTemplate`。
- **Memos 迁到新 API**（L1401）
  关键词：`api.render.markdown` 不加 `.markdown-rendered` / `a.tag` 无 `data-tag` / `api.render.icon` 名字错静默 / `requestSize({fill:true})` 别覆盖手动尺寸。
- **模板空间复刻 Memos 页面**（L1450）
  关键词：widget 里无 `window.setIcon`/`MarkdownRenderer` / Templater 文件夹模板 / 菜单 `stopPropagation` / 粘滞筛选留清除入口 / 12 列网格 / `home/lib/md.js`。
- **热力图重构 + 抽出共享卡片层**（L1519）
  关键词：`[data-sr-widget-id=…]` 是外壳不是 `el` / `--sr-*` 是角色名 / 先量再改 / doctor 结果是 modal 可机器读 / 自适应网格留白 vs 滚动条。

## D. 设计 / 审美

- **锁定/未锁定视觉双态：用内核现成类，不管 `.is-editing`**（L700）
  关键词：`locked` → `.sr-locked-canvas` / `.sr-locked`（内核已给，别加 `.is-editing`）/ **锁定时整体重绘 → 跨态 transition 不触发，用 `@keyframes sr-read-enter/sr-edit-enter` 入场** / 别覆盖内核 left/top/width/height transition / flow 模式 `transition:none` 要单独放行 / **`.sr-widget-body` 同时带 `.sr-card`，阅读态要一起透明** / 阅读态 toolbar·resize·badge 隐藏、内距 `22px 24px` / `home/system/styles.css` 不存在，落在 `home/styles.css`。
  何时看：调锁定/阅读态样式、改画布过渡动画，或「锁上后外框没了里面还是白卡」。

- **小组件纸墨化：token 替换即可，别重写结构**（L717）
  关键词：`--sr-*` → `--ek-*` 映射表 / **Obsidian 默认 button（≈0,1,1）压过单类选择器** → `button.memos-save` / `bitable.js` 样式只在 `const CSS` 里 / `quick-memo` 复用 `.memo-*` / 三份 bitable 同源 / `magick` 取色证明是 `#2e7569`。
  何时看：要把某个现有 widget 从主题色迁到纸墨体系，或按钮/输入框颜色「改了没生效」。

- **UI 审美基线：从 EchoInk 提炼纸墨体系**（L726）
  关键词：`home/UI_AESTHETIC.md` / `--ek-*` 纸墨调色板 / `ek-*` 通用类 / `body.theme-dark` 整组替换 / **`--sr-radius-*` 实际 4/8/10（home 覆盖内核 6/10/14）** / kicker 9–10px 大写 + 0.08em / 一屏一个强调色 / 容器查询 1100·800·520 / 文案忌营销腔。
  何时看：写或改任何 widget、设置页、弹窗的视觉，或调色、字号、圆角、卡片、空状态、动效。

---

## 维护约定

- **新增一节 DEV_NOTES 后**：在对应主题下补一条（**加粗串必须是标题里连续的一段** + 行号 + 关键词），别让两者同时过期。
- 行号漂移无妨——**标题才是锚**；读之前用 `grep -nF` 校正即可。
- 分类只增不并：新主题另起一个 `## X.` 段。
