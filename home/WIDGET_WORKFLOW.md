---
date: 2026-10-19
updated: 2026-10-20 21:40
tags: null
permalink: home/WIDGET_WORKFLOW
---

# WIDGET_WORKFLOW.md — 小组件制作流程与规范

> 把「做一个 widget」从需求到验收的步骤固定下来。
> **开工先查图**：按 `ARCHITECTURE.md` 的图索引定位模块，再只读图中标注的 1–2 个文件。
> **契约以 `KERNEL.md` 为准**，完整 token 表与 API 细节见 `WIDGET_GUIDE.md`、`widget-api.d.ts`；本文只写流程、判断顺序与验收口径。
> 设计原则参考 Refactoring UI，但**以本插件现有的 `--sr-*` 系统为准**，不另造第二套设计体系。

## 0. 先检测现有系统

| 项 | 本插件的事实 |
| --- | --- |
| 运行环境 | Obsidian 插件 `space-runtime`；widget 是纯 JS ES module，无 React/Vue、无构建 |
| 样式方案 | 无 Tailwind；内核 token `--sr-*` + 通用类 `.sr-*` |
| 设计 token | 间距 / 圆角 / 字号 / 字重 / 文本色 / 边框 / 阴影 / 控件尺寸，均在 `WIDGET_GUIDE.md` |
| 组件库 | 内核通用类（`.sr-card` / `.sr-btn` / `.sr-input` / `.sr-empty` / `.sr-chip` / `.sr-kpi` 等） |
| 明暗主题 | 自动跟随 Obsidian；结构色用 `--sr-*`，数据色/装饰色用字面值 |

**既有系统优先**：不覆盖内核类或 `--sr-*`，不引入第二套配色/字号体系，只在自己的命名空间（如 `.my-widget-*`）里写样式。

## 1. 一条总原则

**先功能，后外观；先灰度，后颜色；先层级，后装饰。**

一个 widget 只要把「什么最重要」表达清楚，就已经合格；颜色、阴影、圆角是最后一层，不是第一层。

## 2. 制作流程

### Step 0 · 识别上下文

先回答四个问题，再动手：

1. **宿主**：主区 / 侧栏 / 笔记内嵌代码块。三者共用 `api`，但尺寸、布局和持久化分区不同。
2. **数据源**：`api.settings`（本实例配置）/ `api.state`（只读状态）/ vault 文件 / 第三方插件 / `api.bus`（跨 widget）。
3. **是否需要呼出**：普通卡片、`surfaces` 命令/Ribbon、模态框、独立窗口、快捷热键。
4. **是否有瞬时状态**：排序、搜索、滚动、未提交输入 → `liveRefresh: false`，否则会被自动重挂清空。
5. **组件类型**：普通卡片 / 系统设置组件（`home/system/components` + 薄外壳）/ 后台服务（`surfaces.background`）/ 需要 Agent 的组件。

### Step 1 · 定义身份与元信息

```js
export default {
  id: 'my-widget',            // 与文件名一致
  name: '我的组件',
  meta: {
    name: '我的组件',
    category: '效率',          // @ 菜单一级分类
    previewType: 'list',      // list|table|chart|kanban|heatmap|clock|form|text
    description: '一句话说明这个组件做什么',
  },
  icon: 'star',               // 侧栏/卡片图标，Lucide id
  aspect: 4 / 3,              // 可选，固定宽高比
  chrome: true,               // false = 整页模式
};
```

- 文件放在 `home/spaces/<空间>/widgets/<id>.js`。
- **新组件必须写 `meta`**：否则 `@` 菜单只能落到「其他」并使用默认 `text` 缩略图。
- 需要被模板收录时，`meta` 同样会带过去；模板只复制代码，不含数据。
- 系统组件写 `meta.system: true`：不出现在添加/`@`/侧栏绑定，也不会被收录为模板。
- 设置组件额外写 `meta.settings`；渲染函数放 `home/system/components/`，薄外壳放 `home/system/widgets/`。

### Step 2 · 排内容和动作的层级

在写第一行 DOM 之前，先列出：

- **内容**：主角（primary）/ 支撑信息（secondary）/ 次要细节（tertiary）。
- **动作**：一个主操作（primary），少量次操作（secondary），其余用 ghost/图标。

把这个判断写成 3–5 行注释放在文件顶部，方便后续自查：

```js
// 设计摘要：主内容=今日待办；次内容=日期与计数；主操作=新增；次操作=筛选；其余收进菜单。
```

**一屏最多一个 `.sr-btn.is-primary`。** 危险操作不自动等于高亮操作；层级优先于语义。

### Step 3 · 先用灰度搭骨架

- 所有间距、尺寸从 token 取：`--sr-space-1..7`、`--sr-radius-sm/md/lg`、`--sr-control-sm/md`。
- **组间距 > 组内间距**；先用足够大的留白，再往回减。
- 用 `api.host.width/height`、`api.host.onResize` 自适应；**不写魔数**。
- 主区可用 `api.host.onLayout` + `api.requestSize` 调整占位；侧栏/内嵌不要假设自己能改布局。
- 容器可能很窄：先保证 320px 左右仍可读，再考虑宽屏铺开。
- 此时**不要上颜色**；只靠字号、字重、间距和分隔线表达层级。

### Step 4 · 排版

- 字号只从 `--sr-font-xs/sm/md/lg/xl/xxl` 取。
- UI 文本至少 400；层级主要靠**两档字重**（400/500 与 600）和**三级文本色**（`--sr-text-1/2/3`）。
- 正文行宽控制在约 45–75 字符（20–35em）；行越长行高越大，字号越大行高可越小。
- 数字用 `.sr-num` 或 `tabular-nums`；小标签可大写 + 字距。
- 不要用字号承担全部层级；先试字重和颜色。

### Step 5 · 上色

- **结构色只用 `--sr-*`**：`--sr-surface` / `--sr-surface-hover` / `--sr-divider` / `--sr-text` / `--sr-text-muted` / `--sr-accent`。
- **数据色/装饰色用字面值**，不要借 `--sr-*`（它只保证跟随主题，不保证选对色）。
- 文本色最多三级；正文对比度 ≥ 4.5:1，大字 ≥ 3:1。
- **禁止灰字压彩色背景**：需要降对比时，取同色相、调饱和度和明度，而不是叠灰或白字降透明。
- **颜色不能是唯一信号**：状态同时用文字、图标或形状表达。
- 一个界面只保留一个强调色焦点；主操作之外不要到处用强调色。

### Step 6 · 加深度

- 阴影只用 `--sr-shadow-1/2/3`；现有三档足够，不自造第四档。
- **光从上方来**：凸起 = 上缘略亮 + 下方短而实的阴影；凹陷 = 上方内阴影 + 下缘略亮。
- 卡片优先用边框或阴影中的一种，不要两者同时加重。
- 浮层（菜单、弹窗、抽屉）才用较高层级；普通内容不要靠阴影堆层级。

### Step 7 · 交互与生命周期

- 事件用 `api.events.on`；定时器/观察者用 `api.effect(() => ...)` 登记清理。
- 持久化用 `api.settings`，**不要写 `space.json`**。
- 跨 widget 通信用 `api.bus`；不要用 `document` 自定义事件。
- 键盘可达：可点元素用真正的 `button`/`input`，给 `:focus-visible` 留样式；点击目标不小于 24px（常用 32px）。
- 长任务不要同步塞进 `mount`；分帧、异步或去抖。
- 有瞬时状态的组件设 `liveRefresh: false`，自己按需刷新。
- 设计好四种状态：加载中、空状态、错误、组件缺失。空状态是功能的一部分，不是事后补的占位。

### Step 8 · 呼出与模板

- 声明式呼出写在 `surfaces`：

```js
surfaces: {
  command: { name: '快速记录' },
  ribbon: { icon: 'pencil', title: '快速记录' },
  modal: { title: '快速记录', width: 420 },
  floating: { width: 420, height: 260 },   // Obsidian 1.13+ 独立窗口
}
```

- `surfaces` **只对空间内组件生效**；模板文件本身不注册，复制进空间后才出现命令/Ribbon/modal。
- 需要热键时用卡片工具条「呼出设置」配置；热键必须含 Ctrl/Cmd 或 Alt（或 F1–F12）。
- modal / Pop-out 与同 id 空间组件共享 `space:<空间>#<id>` 设置分区。
- `background: true` → 后台服务：不渲染可视 UI，不随空间切换卸载；清理仍用 `api.effect`。
- 系统设置/系统入口放 `home/system/`，不是普通空间；独立外壳必须声明 `surfaces.modal` 才会注册 command/ribbon。
- 做成模板时只放通用逻辑和代码；不要依赖某个空间的数据或路径。

### Step 9 · 验证

```bash
obsidian dev:errors
obsidian dev:dom selector=".sr-host-main .sr-widget" attr=data-sr-widget-id
obsidian dev:screenshot path=.screenshots/latest.png
```

- 命令面板运行「检查 widget（静态）」。
- 分别检查**主区、侧栏、笔记内嵌**三种宿主。
- 至少看**窄、宽两种尺寸**；确认没有截断、横向溢出或按钮挤在一起。
- 走一遍空状态、错误状态和组件缺失状态。
- `home/**` 保存即热重载；只有改内核才需要重载插件。

## 3. 规范

### 3.1 契约与生命周期

| 项 | 规则 |
| --- | --- |
| 默认导出 | `{ id, name, meta?, surfaces?, icon?, aspect?, chrome?, mount(el, api), renderSettings?, unmount?, liveRefresh? }` |
| 挂载 | `mount(el, api)`；`el` 是干净容器，尺寸由内核给 |
| 清理 | `api.effect` / `api.events` / `api.register.*` 自动清理；手动资源才写 `unmount` |
| 设置 | 按宿主 + widget 分区；主区 `space:<空间>#<id>`，侧栏 `sidebar:<id>`，内嵌 `codeblock:<路径>#<id>` |
| 禁止 | Node `fs/path`、`require('obsidian')`、`app.workspace.on`、lookbehind 正则、`eval` |
| 状态 | `api.state` 只读；要持久化用 `api.settings` |

### 3.2 视觉

- **先读 `home/UI_AESTHETIC.md`**：纸墨调色板、字号层级、卡片解剖、bento 布局、动效与文案语气。视觉判断以它为准。
- 间距：`--sr-space-1..7`（4/8/12/16/24/32/48）。
- 圆角：`--sr-radius-sm/md/lg`（实际 4/8/10）+ `--sr-radius-pill`；纸墨层用 `--ek-radius-sm/base/lg/xl`（6/10/12/16）。
- 字号：`--sr-font-xs/sm/md/lg/xl/xxl`。
- 字重：`--sr-weight-regular/medium/semibold`（400/500/600）。
- 文本：`--sr-text-1/2/3`；纸墨层用 `--ek-ink` / `--ek-ink-2` / `--ek-ink-3`；数字用 `.sr-num` 或 `tabular-nums`。
- 颜色：纸墨用 `--ek-*`，需要贴合用户主题时用 `--sr-*`；**一屏一个饱和强调色**，状态色必须带文字。
- 通用类：`.sr-*`（见 `WIDGET_GUIDE`）+ `ek-*`（`.ek-card`、`.ek-row`、`.ek-empty`、`.ek-skeleton`、`.ek-badge`、`.ek-grid`）。
- `api.css()` 里不写 `px` 数值、`#hex`、`rgb()/hsl()`、阴影字面值；结构值 `0`、`100%`、`1fr` 例外。

### 3.3 布局

- 组间距必须大于组内间距。
- 容器尺寸从 `api.host` 读；不要假设主区宽度。
- 侧栏卡片铺满；声明 `aspect` 的按比例撑满。
- 主区需要改占位时走 `api.requestSize`，并处理返回 `false`。
- 整页应用用 `chrome: false`；工具条仍是浮层，不要自己删管理入口。

### 3.4 状态与反馈

- 空状态：说明这是什么、为什么空、下一步做什么；隐藏此时无用的筛选/标签。
- 加载：优先骨架或轻量占位，不要整屏 spinner。
- 错误：给出可读原因和重试入口，不要只打 console。
- 组件缺失：保留配置，显示占位卡，文件放回即恢复。

### 3.5 性能

- 全库扫描、大表渲染分帧或异步；不要阻塞首屏。
- 高频事件去抖；销毁时清理。
- 只渲染可视区域需要的内容；长列表考虑分页或虚拟化。
- 自动刷新默认会重挂组件；有状态就 `liveRefresh: false`。

### 3.6 系统组件、后台服务与 Agent

| 形态 | 放哪 / 怎么写 | 关键约束 |
| --- | --- | --- |
| 系统设置项 | 渲染函数 `home/system/components/foo.js` 导出 `renderX(container, api)`；外壳 `home/system/widgets/foo.js` 声明 `meta.settings` + `surfaces.modal` + command | 设置中心与独立弹窗共用同一渲染函数；`launcher:false` 只进设置中心 |
| 后台服务 | 任意空间 `widgets/*.js`，声明 `surfaces: { background: true }` | 挂隐藏 div；不随空间切换卸载；异常被隔离；定时器用 `api.effect`；状态发 `service:status` |
| Agent 调用 | `api.agent.quick/runTool`；自定义工具放 `home/lib/agent-tools/*.js` | 不允许任意 JS；自定义工具不能覆盖内置；`tools()` 异步 |
| 系统弹窗/面板 | `api.system.showModal` / `openPanel` / `requestPermission` | 内核 `system-ui` 兜底 UI 不可覆盖 |

- 系统组件不参与普通空间的添加/`@`/侧栏绑定/模板收录；需要入口时用 `surfaces.command` / `ribbon`，或统一收进「系统设置」悬浮列表。
- 后台服务只是「无头 widget」，仍然遵守同一套清理规则：`api.effect`、`api.events`、`api.register.*` 自动注销。

## 4. 验收清单（DoD）

- [ ] 文件在 `spaces/<空间>/widgets/<id>.js`，`id` 与文件名一致
- [ ] 写了 `name` 与 `meta`（`category` / `previewType` / `description`）
- [ ] 内容有主次，一屏只有一个主操作
- [ ] 空状态已设计，无用控件已隐藏
- [ ] 间距、字号、颜色全部来自 token 或 `.sr-*`
- [ ] 文本三级、字重两档；正文对比度 ≥ 4.5:1
- [ ] 没有灰字压彩色底，颜色不是唯一信号
- [ ] 用 `api.host` 自适应，没有魔数尺寸
- [ ] 事件/定时器/观察者都已登记清理
- [ ] 没有 Node / `require('obsidian')` / lookbehind / `eval`
- [ ] 状态写 `api.settings`，没有直接改 `space.json`
- [ ] 有瞬时状态的组件设了 `liveRefresh: false`
- [ ] 需要呼出时 `surfaces` 完整，且只对空间组件生效
- [ ] 模板只含代码，不依赖特定空间数据
- [ ] 系统组件写了 `meta.system: true`，没有被误收进模板
- [ ] 后台服务用 `surfaces.background`，清理走 `api.effect`，不依赖空间切换
- [ ] 用 `api.agent` 时处理未配置密钥、请求失败和 JSON 解析失败
- [ ] 设置组件的渲染函数与外壳分离，没有复制两份 UI
- [ ] `obsidian dev:errors` 无报错
- [ ] 「检查 widget（静态）」无告警
- [ ] 改动涉及模块边界 / 文件路径 / 关键导出时，`node home/tests/architecture/check.mjs` 通过
- [ ] 主区、侧栏、内嵌三种宿主都试过
- [ ] 窄、宽两种尺寸都看过，无截断/溢出

## 5. 反模式

| 反模式 | 改法 |
| --- | --- |
| `padding: 7px 13px`、`#3b82f6` | 用 `--sr-space-*`、`--sr-*` 或数据色字面值并集中定义 |
| 一屏多个 primary 按钮 | 只留一个，其余 secondary/ghost |
| 灰字放彩色底上 | 取同色相调明度/饱和度 |
| 只用红/绿表示状态 | 同时加文字或图标 |
| 先画彩色界面再补结构 | 回到灰度，先排层级 |
| 所有内容一样重 | 分出 primary / secondary / tertiary |
| 空状态最后补 | 设计功能时一起设计 |
| `mount` 里同步跑全库扫描 | 异步/分帧，先出首屏 |
| 用 `document` 自定义事件通信 | 用 `api.bus` |
| 在模板里写死某空间的数据路径 | 模板只放通用代码 |

## 6. 最小骨架

```js
export default {
  id: 'my-widget',
  name: '我的组件',
  meta: { name: '我的组件', category: '效率', previewType: 'list', description: '一句话说明' },
  icon: 'star',
  surfaces: { command: { name: '打开我的组件' } },

  mount(el, api) {
    const root = el.createDiv({ cls: 'sr-stack my-widget' });
    const title = root.createDiv({ cls: 'sr-title', text: '我的组件' });
    const empty = root.createDiv({ cls: 'sr-empty', text: '还没有内容' });

    const btn = root.createEl('button', { cls: 'sr-btn is-primary', text: '添加' });
    btn.onclick = () => { /* ... */ };

    api.effect(() => { /* 清理手动资源 */ });
  },

  renderSettings(container, ctx) {
    // 可选：卡片工具条齿轮
  },

  liveRefresh: true,
  unmount() { /* 通常不需要 */ },
};
```

## 7. 相关文档

- [[home/KERNEL|KERNEL.md]] — 权威契约
- [[home/WIDGET_GUIDE|WIDGET_GUIDE.md]] — 编写指南与完整 token 表
- `home/widget-api.d.ts` — 机器可读类型
- [[home/DEV_NOTES.index|DEV_NOTES.index.md]] — 开发经验索引
- [[home/DEV_NOTES|DEV_NOTES.md]] — 按索引查具体踩坑记录
