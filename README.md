# 空间运行时（Space Runtime）

> A programmable space runtime for Obsidian. A thin kernel, with all content grown from hot-reloadable widget scripts — plus a built-in Vault Agent, memory engine and widget template library.

一个**可编程的空间运行时** Obsidian 插件，而不是一个普通的主页插件。

内核极薄，只负责运行时保障（宿主、加载、热重载、状态、错误边界、API 注入）；
所有具体内容由 Vault 内 `home/` 目录下的 widget 脚本定义，保存即热重载。
仓库同时附带一套可选的起始用户空间 `home/`（组件、共享库、文档、测试）与一个可用的 Vault Agent。

> 宿主稳定，内容生长，AI 生产。

## 特性

- **三种宿主，共享同一个 `api`**：主编辑器整页视图、侧边栏视图、笔记内嵌 `space-widget` 代码块。
- **widget 即 ES module**：`mount(el, api)` 即可渲染；保存 `home/**/widgets/*.js` 即热重载。
- **声明式呼出与布局**：组件可声明命令 / 功能区按钮 / 弹窗、侧栏绑定、网格布局、状态分区与设置面板。
- **Vault Agent**：对话面板（流式）、工具调用（读写 / 搜索 / 移动 / 回收站 / 任务 / 计划 / 子 Agent 等）、会话与压缩、技能、工作流与上下文规则。
- **记忆引擎**：事件采集、聚类、闸门与认知演化，配置位于 `home/system/memory/config.json`。
- **起始组件库**：内置 / 系统组件（AI 设置、布局设置、侧栏、启动页、系统链接、记忆监视器、上下文触发、模板抽屉等）与 `home/widget-templates/` 模板。
- **文档即契约**：`KERNEL.md`、`widget-api.d.ts`、`WIDGET_GUIDE.md`、`WIDGET_WORKFLOW.md`、`UI_AESTHETIC.md`，以及 Mermaid 架构图与一致性检查脚本。
- **开箱可测**：内核单元测试（tsc/esbuild + Node）、用户空间 Agent 测试（`home/tests/agent`）、架构图检查（`home/tests/architecture`）。

## 仓库结构

```
.
├── src/                  # 内核 TypeScript 源码
│   └── kernel/           # 加载器、脚手架、设置、Agent、工具、布局、宿主…
├── main.js               # 构建产物（已提交，可直接安装）
├── manifest.json         # 插件清单
├── styles.css            # 内核样式
├── scripts/              # build / verify / deploy / smoke / verify-bundle
├── tests/                # 内核回归测试（Node）
├── home/                 # 起始用户空间（复制到 Vault 根目录使用）
│   ├── KERNEL.md         # 内核契约与 API 面
│   ├── WIDGET_GUIDE.md   # widget 编写指南
│   ├── WIDGET_WORKFLOW.md# 流程与验收清单
│   ├── UI_AESTHETIC.md   # 视觉基线
│   ├── ARCHITECTURE.md   # 架构图索引（+ architecture/ 主题文件与 manifest.json）
│   ├── DEV_NOTES.md      # 开发日志（问题与取舍记录）
│   ├── widget-api.d.ts   # widget API 类型契约
│   ├── AGENTS.md / CLAUDE.md  # 给 AI 助手的操作说明
│   ├── lib/              # 共享库：agent、agent-tools、memory、记忆契约、模板服务…
│   ├── spaces/           # 空间数据：home / work / weekly / 模板 / 多维表格
│   ├── system/           # system 空间：组件、服务、默认配置（含 Agent 与记忆配置）
│   ├── widget-templates/ # 组件模板
│   ├── states/           # 状态覆盖层
│   └── tests/            # 用户空间测试（Agent / 架构检查）
└── .github/workflows/    # CI：build + lint；tag 发布
```

## 快速开始

要求：Obsidian **≥ 1.8.7**；桌面端（Agent 的流式请求与部分工具依赖桌面能力，移动端可用但能力有限）。

### 1. 安装插件

任选其一：

- **下载构建产物**：从 Releases 取 `main.js`、`manifest.json`、`styles.css`，放入
  `<Vault>/.obsidian/plugins/space-runtime/`。
- **直接使用本仓库**：把仓库根目录的 `main.js`、`manifest.json`、`styles.css`
  复制到 `<Vault>/.obsidian/plugins/space-runtime/`（或先 `npm install && npm run build` 重新构建）。

然后在 Obsidian **设置 → 第三方插件** 中启用「空间运行时」。

### 2. 准备用户空间 `home/`

- **想用附带的起始内容**：把本仓库的 `home/` 目录复制到你的 Vault 根目录（与 `.obsidian/` 同级）。
- **想从零开始**：不复制即可。首次启用插件时内核会自动生成最小 `home/` 骨架
  （`base-state.json`、`styles.css`、`home` 空间与一个示例组件）；系统组件会在缺失时按需生成。

`homePath` 可在插件设置中修改，默认 `home`。

### 3. 打开与配置

- 命令「空间运行时：打开主空间」/「打开侧边栏空间」；或在笔记中插入 `space-widget` 代码块。
- AI 密钥在插件设置里填写（保存在插件自身的 `data.json`，不会被本仓库跟踪）。
- 记忆引擎的可选独立端点与权重在 `home/system/memory/config.json`；
  `apiKey` 留空时回退到插件设置里的 Agent 配置或内核 `api.agent.quick`。
- 请勿把含密钥的 `data.json` 或 `home/system/memory/config.json` 提交到公开仓库。

## 开发

要求 Node.js 20+（CI 覆盖 20 / 22 / 24）。

```bash
npm install
npm run dev      # watch 构建
npm run build    # tsc 类型检查 + esbuild 生产构建 + 产物安全扫描
npm run lint     # eslint（含 obsidianmd 规则）
npm test         # 内核回归测试（tests/*.test.ts|mjs，esbuild + Node 桩）
npm run verify   # build + lint + 测试；设 SR_VAULT 时再部署 + smoke
```

部署到本地 Vault 与冒烟测试：

```bash
SR_VAULT="/path/to/vault" npm run deploy              # 复制三件套到 .obsidian/plugins/space-runtime
SR_VAULT="/path/to/vault" npm run verify              # 全流程；再跑 smoke 需 Obsidian 桌面 + obsidian CLI
VAULT="<vault 名>" bash scripts/smoke.sh
```

用户空间（`home/`）的测试：

```bash
node home/tests/agent/run.mjs              # Vault Agent / 工具 / 记忆等 1000+ 用例
node home/tests/architecture/check.mjs     # 架构图与代码一致性（FAIL 退出 1）
node home/tests/architecture/check.mjs --strict
```

架构图检查默认会在仓库布局中自动把 `src/` 当作内核源码根；也可用
`SPACE_RUNTIME_KERNEL_ROOT=/path/to/repo` 覆盖，或在 `home/architecture/manifest.json` 中配置 `kernelRoot`。
文档里的图有「超过 N 天未复核 / 引用文件已改动」的日期告警（WARN）属于提示，不阻塞检查。

## 文档

| 文档 | 用途 |
| --- | --- |
| `home/KERNEL.md` | 内核契约、API 面与约束 |
| `home/WIDGET_GUIDE.md` | widget 编写指南与示例 |
| `home/WIDGET_WORKFLOW.md` | 组件流程与验收清单 |
| `home/UI_AESTHETIC.md` | 界面与视觉基线 |
| `home/widget-api.d.ts` | widget API 类型契约 |
| `home/ARCHITECTURE.md` | 架构图索引（配合 `home/architecture/`） |
| `home/DEV_NOTES.md` | 开发日志与踩坑记录 |
| `home/AGENTS.md`、`home/CLAUDE.md` | 给 AI 助手的项目说明 |
| `AGENTS.md` | 本仓库（内核）开发说明 |

## 已知限制

- 起始 `home/` 是一个可工作的样例，不含作者的个人笔记、会话、记忆数据与密钥。
- `scripts/smoke.sh` 与 `obsidian dev:*` 调试命令依赖 Obsidian 桌面端和 obsidian CLI；纯 Node 环境只能跑不依赖 Obsidian 的测试。
- 架构图带 `verified` 日期；长时间未复核会出现 WARN，请先核对代码再相信图。
- `home/` 下的个人运行数据（会话、缓存、备份、`data.db` 等）已加入 `.gitignore`；若你把自己的 Vault 当仓库用，建议在私有分支或独立仓库中保留这些内容。

## 许可

[0BSD](./LICENSE)
