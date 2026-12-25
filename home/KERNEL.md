# KERNEL.md — 内核契约

> 这是**契约**，不是教程。写 widget 前先读这里。
> 系统分层、调用流程与文件定位见 `[[home/ARCHITECTURE]]`：**先查图，后看码**。

## 这是什么

一个**可编程的空间运行时**。内核极薄，只负责运行时保障；内容全部生长在 `home/`。
内核不做任何 UI、不做任何领域逻辑、不做任何第三方插件封装。

## Widget 契约

每个 widget 是一个 **ES module** 脚本（`.js`，放某空间的 `widgets/` 下），默认导出：

```js
export default {
  id: 'my-widget',          // 建议与文件名一致
  name: '我的组件',          // 可选。显示名（缺省用空间 meta.names[id] 或 id）
  meta: {                   // 可选。@ 菜单的元信息
    category: '效率',        // 一级分类（默认「其他」）
    previewType: 'list',    // list|table|chart|kanban|heatmap|clock|form|text
  },
  surfaces: {               // 可选。声明式呼出方式（见下）
    command: { name: '快速记录' },
    ribbon: { icon: 'pencil', title: '快速记录' },
    modal: { title: '快速记录', width: 420 },
  },
  icon: 'star',             // 可选。侧栏切换按钮图标（Lucide 名）
  aspect: 4 / 3,            // 可选。固定宽高比（w/h）
  chrome: true,             // 可选。false = 整页模式（去外框）
  mount(el, api) {          // el: 干净的 DOM 容器；api: 见下
    // 渲染与交互
  },
  renderSettings(container, ctx) {  // 可选。声明后卡片工具条出现齿轮，点开渲染此面板
    // ctx.get(key, default) / ctx.set(key, value) —— 与 api.settings 同一分区
  },
  unmount() {               // 可选。api 注册的副作用会自动清理，只有手动资源才写这里
  },
};
```

约束：

- 禁止使用 Node 的 `fs` / `path` 等模块（手机端不支持）。
- 禁止直接 `app.workspace.on(...)`，用 `api.events.on(...)`。
- 禁止正则 lookbehind（iOS 16.4 以下不支持）。
- 优先用 `api` 提供的方法，不够时才穿透 `api.app`。

## API 面（就这些）

```ts
interface WidgetApi {
  app: App;                                  // 逃生舱：原生 Obsidian API
  getPlugin(id: string): unknown;            // 其他插件实例；null 表示未安装/未启用
  events: { on(name, cb): void };            // 事件监听，自动清理
  settings: {                                // 按 widget 实例分区的持久化
    get<T>(key: string, defaultValue?: T): T;
    set(key: string, value: unknown): Promise<void>;
  };
  effect(fn: () => void): void;              // 注册清理函数，卸载时自动调用
  css(text: string): void;                   // 注入 scoped 样式，卸载时自动移除
  navigate(spaceId: string): void;           // 切换空间
  currentSpace(): string;                    // 当前空间标识
  readonly state: Readonly<Record<string, unknown>>;  // 当前状态快照（只读）
  states: {                                          // 状态（独立维度）
    list(): StateMeta[];
    apply(id: string): void;
    current(): string | null;
  };
  import(path: string): Promise<unknown>;             // 动态 import vault 内模块
  host: {                                             // 宿主尺寸（只读）+ resize/布局回调
    type: 'main' | 'sidebar' | 'codeblock';
    width: number; height: number;
    grid: { cols; unitW; unitH; x; y; w; h; viewportW; viewportH } | null;  // 主区网格信息
    onResize(cb: (size: { width: number; height: number }) => void): void;
    onLayout(cb: () => void): void;
  };
  bus: {                                              // 跨 widget 事件总线（同空间）
    emit(event: string, payload?: unknown): void;
    on(event: string, cb: (payload: unknown) => void): void;
  };
  render: {                                           // 渲染工具（免 require('obsidian')）
    markdown(el: HTMLElement, text: string, sourcePath?: string): Promise<void>;
    icon(el: HTMLElement, name: string): void;
    sanitize(html: string): string;
  };
  requestSize(w: number, h: number): Promise<boolean>;                  // 申请改变网格占位
  requestSize(req: { w?; h?; x?; y?; fill? }): Promise<boolean>;        // 支持坐标与 fill
  register: {                                         // 声明式注册（卸载自动注销）
    command(opts: { id; name; callback }): void;
    ribbon(opts: { icon; title; callback }): void;
    viewType(opts: { type; name; creator }): void;
  };
}
```

### `api.host` — 感知宿主

- `type`：`main` / `sidebar` / `codeblock`。
- `width` / `height`：widget **容器**（挂载时的 `el`）的像素尺寸，只读。
- `onResize(cb)`：容器尺寸变化时回调（注册时会**立即回调一次**当前尺寸；回调自动清理）。
- `grid`（**仅主区**，其余为 `null`）：`{ cols, unitW, unitH, x, y, w, h, viewportW, viewportH }` —— 网格列数、单元格 px、自己的网格坐标与占位、可视区尺寸。**用它做自适应，别再反推/猜魔数**（实测 12 列、单位约 75×48px，视主题而定）。
- `onLayout(cb)`：布局变化（自己/他人移动、`整理布局`、缩放）时回调；配合 `requestSize` 使用。
- 注意：`width/height` 是**内容区**（不含卡片外框/工具条）；需要含外框的尺寸请用 `grid` 或 `getBoundingClientRect`。

### 语义色（`--sr-*`）

内核在 widget 挂载时把下列变量注入到 widget 容器上（值用 `var()` 间接引用主题变量 → **主题切换自动跟随**）：

| 变量 | 语义 | 映射 |
|---|---|---|
| `--sr-surface` | 卡片/面板背景 | `--background-primary` |
| `--sr-surface-hover` | 悬停背景 | `--background-modifier-hover` |
| `--sr-divider` | 结构分隔线 | `--background-modifier-border` |
| `--sr-text` | 主文本 | `--text-normal` |
| `--sr-text-muted` | 次要文本 | `--text-muted` |
| `--sr-accent` | 强调色 | `--sr-space-accent`（回退 `--interactive-accent`） |

**只用 `--sr-*`，不要直接依赖主题变量**（主题可能把它们定义成意外颜色）。
注意：语义映射只保证“跟随主题”，**不保证选对色**——数据色/装饰色请用字面值，别借 `--sr-*`。

### `api.bus` — 跨 widget 通信

- `emit(event, payload?)` / `on(event, cb)`；`on` 的回调随 widget 卸载自动移除。
- **同空间内**传递；**不持久化、不回放、不跨空间**。
- 事件名请用足够具体的前缀（如 `memo:changed`），内核只加 `space-runtime:bus:` 前缀防外部冲突。

### `api.requestSize(w, h)` — 申请格子尺寸

- **只申请，不决定**：内核校验越界/冲突/锁定后接受或拒绝；返回 `true` / `false`。
- 形式：`requestSize(w, h)` 或 `requestSize({ w?, h?, x?, y?, fill? })`。
  - grid 下：`x/y` 移动位置（网格单位）；`fill: true` **填满可视高度**（消灭“猜 h”）。
  - flow 下：`w` = `colSpan`（1..12），`h` = `rowSpan`；`fill: true` = 满宽 + 按可视高固定行数；`x/y` 忽略。
- 仅**主区**有效；`codeblock`/侧栏/锁定/冲突/越界 → `false`。
- 成功后写回 `space.json`、更新布局并触发 `api.host.onResize` / `onLayout`。
- 失败是正常结果，widget 应据此调整渲染（滚动条 / 省略号）。
- widget **不要直接写 `space.json`**，一律走 `requestSize`。

### 整页 widget：`chrome: false`

默认导出里写 `chrome: false` → 内核加 `.is-bare`：**只去卡片外框/圆角，body 去内边距**；**工具条仍是绝对定位浮层**（hover 显现，不占版面），拖拽/缩放柄保留——所以整页 widget 依旧可重命名/移动/删除/拖拽/缩放，且“边到边”铺满。适合复刻整页应用。

### `api.render` — 渲染工具

- `render.markdown(el, text, sourcePath?)`：用 Obsidian 的 `MarkdownRenderer` 渲染，**自动加 `.markdown-rendered`**（主题样式生效）；内部自建 `Component` 并随卸载清理。渲染出的**内部链接已自动接管点击**（mod 点击新标签）。
- `render.icon(el, name)`：`name` 是 **Lucide 图标 id**（可在状态编辑器的图标网格里可视化确认）。**未知名字会渲染可见的 `?`** 并 `console.warn`，不会静默留空。
- `render.sanitize(html)`：净化 HTML。
- **不要再 `require('obsidian')`**（doctor 会告警）；用 `api.render` / `api.app`。

### `api.open` / `api.daily`

- `api.open(path, { line?, event?, newLeaf? })`：打开库内文件；`event` 带则按 ctrl/cmd 决定新标签；`line` 定位行；文件夹 → 文件浏览器定位；不存在 → Notice 提示。
- `api.daily.find(dateOrISO)` → 路径或 `null`；`api.daily.getOrCreate(dateOrIso)` → 路径（不存在则按核心 Daily Notes 的目录/格式/模板创建）。

> 布局说明：`.sr-canvas` 已 `flex:1 1 auto; min-height:0` 撑满宿主高度 → `api.host.grid.viewportH` 恒为真实可视高；`requestSize({fill:true})` 据此按 `floor((H - padding - y*(rowH+gap) + gap)/(rowH+gap))` 计算行数。若你曾在 `home/styles.css` 里加过 `.sr-host-main .sr-canvas { flex:1 1 auto; min-height:0 }` 的临时绕过，现在可以删掉（内核已修）。

### 模块复用与注册（内核代理）

- **静态 import 由 loader 自动解析**：widget 可直接写
  ```js
  import { formatDate } from 'lib/utils.js';      // 相对 home 根
  import { tag } from '../../../lib/helpers.js';  // 相对路径（含递归依赖）
  ```
  只处理 **vault 内**路径（相对 / `home/` 根 / 绝对 `/`）；不处理裸路径与 CDN；检测到**循环依赖**报错。
  改 `lib/` 下文件会**热重载**所有依赖它的 widget。
- **`api.import(path)`**：运行时按需加载（路径同上），用于"按条件加载子模块"。
- **`api.register.*`**：命令 / ribbon / 视图类型，id 自动加前缀 `本插件id:widget:<widgetId>:`；
  重名命令报错；**widget 卸载时自动注销**（命令移除、ribbon 移除、视图类型注销）。
  与 effect scope 并存：scope 管 widget 内部副作用，register 管宿主级扩展。
  **不提供默认快捷键**（快捷键是用户级设置，请在 Obsidian「快捷键」里自行配置）。

### `api.state` 只读语义

`api.state` 是**当前状态**（`base-state.json` → `states/<id>.json`）的合并**只读快照**，
与当前空间**无关**。widget 可以读取但不能修改它。典型用法：用它限定查询范围。

```js
const paths = api.state.indexPaths ?? [];   // 例如 ["home/"]
const hints = api.state.pluginHints ?? {};  // 例如 { dataview: { indexPaths: ["home/"] } }
```

### 状态（独立维度）

**空间管“你在哪”，状态管“系统处于什么配置”**，两者正交、自由组合。空间切换**不改变状态**。

```
home/
  base-state.json        # 所有状态的兜底基线（先应用）
  states/
    default.json         # 状态定义，与 spaces/ 平级
    focus.json
    presentation.json
  spaces/<id>/
    space.json           # 可选 recommendedState；spaces/<id>/state.json 已废弃（忽略并告警）
    widgets/*.js
```

`states/<id>.json`：

```json
{
  "id": "focus",
  "title": "专注",
  "icon": "target",
  "appliesTo": ["home", "work"],
  "plugins": { "disable": ["dataview"], "enable": [] },
  "appearance": {
    "cssVars": { "--sr-space-accent": "var(--color-purple)" },
    "cssSnippets": { "enable": ["focus-mode"], "disable": ["work-mode"] },
    "theme": null
  },
  "visibility": { "hiddenPaths": ["Daily/"], "visiblePaths": [], "hiddenSpaces": ["weekly"] },
  "layout": { "hideSidebar": true, "hideStatusBar": false },
  "workspace": "演示布局"
}
```

| 字段 | 作用 | 可靠性 |
|---|---|---|
| `appearance.cssVars` | 注入 CSS 变量（挂到 `body`，因主题调色板变量定义在 body） | 高（优先用） |
| `appearance.cssSnippets` | snippet 启停（跟踪「由本插件启用集合」） | 中 |
| `visibility.hiddenPaths` / `visiblePaths` | 文件浏览器可见性 | 高 |
| `visibility.hiddenSpaces` | 空间切换列表里隐藏 | 高 |
| `layout.hideSidebar` / `hideStatusBar` | 隐藏侧栏 / 状态栏 | 中 |
| `appearance.theme` | 切换主题（best-effort，切换时还原原主题） | 中 |
| `workspace` | 应用时加载已保存的工作区布局 | 中 |
| `plugins.disable/enable` | **真正启用/禁用插件**（切换状态时自动还原；**自动排除本插件自身**，防止自禁用循环） | 中 |

- **所有字段可选**；未声明 = 不改变。
- 应用/切换时用**应用栈**记录动作，切换前**反向清理**（CSS 变量、snippet、body class、可见性、主题），
  保证多次切换无残留。
- 空间可声明 `recommendedState`：进入时**提示**是否切换（不自动）。
- **状态面板**：命令「打开状态管理」、视图头 `layers` 图标，或高级设置 →「状态管理」标签页；由 `home/system/widgets/states.js` 渲染。
  列表支持 **应用 / 新建 / 删除**；编辑器是完整 `StateDefinition` 的 JSON（名称/图标/主题/CSS 变量/snippet/可见性/布局/插件启停）。

## 组件模板（`@` 菜单）

- **模板仓库**：`<home>/widget-templates/*.js` —— 普通代码目录，**不是空间**；放通用组件源码（示例：`pomodoro.js` / `counter.js` / `checklist.js`）。
- **`@` 菜单（三级）**：笔记里输入 `@` → 一级 **空间 / 模板**；**空间** 只列普通空间（**不含 system**）→ 该空间组件；**模板** → 模板的 `meta.category` 分类 → 模板组件。选中模板会**弹出空间选择框**：可选已有普通空间，也可新建空间；插入的代码块**始终写显式 `space:`**。各级都是右侧飞出子菜单（主菜单不关闭、可直接换分组），点击组件插入；输入文字 → 跨全部分组搜索。缩略图为 76×52 的纯 CSS 骨架。
- **缩略图**：按 `def.meta.previewType` 用**纯 CSS 骨架**渲染（`list/table/chart/kanban/heatmap/clock/form/text`），不截图。`@` 菜单用内核的 `buildWidgetPreview`；模板抽屉用 `home/lib/widget-preview.js` 生成同一套 `.sr-preview-*` 结构（内核未暴露该函数，别再退回单个图标）。
- **模板介绍**：模板抽屉每张卡片固定显示 `meta.description`（两行截断）；缺失时显示「暂无介绍」提示。收录新模板时应在 `meta` 里补一句说明。
- **模板预览**：`api.templates.preview(id)` 用 `WidgetModal` 以模板 id 挂载。它和画布上同名组件共用命令 ID，因此组件内的 `api.register.command` 必须在 `api.host.type === 'modal'` 时跳过，否则会抛「命令 ID 冲突」并让预览显示错误卡。
- **选中模板**：内核把模板复制到当前空间的 `widgets/`（已存在则不覆盖），再插入 `space-widget` 代码块；选中现有 widget 则直接插入（跨空间自动带 `space:`）。
- 模板文件改动会热失效缓存；`listTemplates()` / `insertTemplate(id, spaceId)` / `collectTemplate(spaceId, id)` 也在 `KernelPlugin` 上暴露。
- **自动收录**：在空间里新建 widget（`+` → 新建 widget）时，若设置「新建 widget 自动收录为模板」开启（**默认开**），会同时复制到 `home/widget-templates/`（同名模板存在则不覆盖）。
- **文件操作在脚本层**：`home/lib/template-service.js` 负责 `collect` / `insert` / `nextTemplateId`；内核只传参（`insertTemplate` / `collectTemplate` 是薄代理）。
- **收录过滤**：`system` 空间组件与带 `meta.system: true` 的组件不会出现在模板仓库的「未收录」列表，也不能被收录为模板；收录冲突时提供覆盖确认。
- **模板只复制代码，不含数据**；收录是**单向静态复制**，不会双向同步（新建实例有独立数据分区）。
- **元数据**：支持默认导出里的 `meta` 或 `export const meta = {…}`；字段 `name/category/previewType/description/version/author`。
- **模板仓库（可视化抽屉）**：命令面板「`打开模板仓库`」、左侧 Ribbon `layout-template`，或「打开 system 空间 → 高级设置 → 模板仓库」标签页打开；抽屉由 `home/system/widgets/templates.js` 渲染，仍按设置停靠在 6 个侧栏位置之一。**打开位置（左 / 左上 / 左下 / 右 / 右上 / 右下）可在「打开 system 空间 → 高级设置 → 侧栏与模板」选择**，切换后已打开的抽屉会自动移动；支持分类筛选/搜索、查看**使用情况**（哪些空间的 widgets 文件、哪些笔记的 `space-widget` 代码块，可点击跳转）、打开源码、修改分类、复制到当前空间、删除模板。

**主区/侧栏的「+ 添加组件」**：三栏 **空间 / 分类 → 分组 → 组件**（缩略图 + 搜索），并包含 `widget-templates` 模板；选中模板会先复制到当前空间再加入。

## 声明式呼出（`surfaces`）

- `surfaces.command` → 注册命令（可在「快捷键」里绑定）；`surfaces.ribbon` → 左侧 Ribbon 图标。
- **怎么用（推荐：快捷呼出）**：空间卡片工具条「呼出设置」→ 选择 **打开方式（模态框 / 标签页 / 独立窗口）** + **录制快捷键**。保存后：① 在任意笔记里按快捷键呼出；② 左侧面板出现**一个「快捷呼出」按钮**，悬停会列出**所有已绑定快捷键**的组件（缩略图 + 所在空间 + 快捷键），点其中一个打开。
- **通用入口（不依赖 surfaces/快捷键）**：命令面板「以模态框打开组件… / 以独立窗口打开组件…」；模板仓库「以模态框预览」。添加组件/@ 菜单会过滤 system 组件。
- **声明式 surfaces**：组件必须先在某个空间里（`spaces/<空间>/widgets/`）并声明 `surfaces`，命令/Ribbon 才会出现；模板文件本身不注册。示例：`home/widget-templates/quick-memo.js`（复制进空间后即可看到命令与 Ribbon）。
- `surfaces.modal` → 触发时用原生 `Modal` 呼出（移动端自动全屏/底部滑出）；`onOpen` 挂载、`onClose` 调 `unmount` 并释放 EffectScope。
- `surfaces.floating` → 用 **Obsidian 1.13+ 的独立系统窗口（Pop-out）** 打开；`WidgetPopoutView` 按该窗口的 `document/window` 加载模块与注入 `api.css`（跨窗口 realm 隔离）；系统 × 关闭会触发 `unmount` + EffectScope 清理。
- 模态框 / Pop-out 与同 id 的空间组件**共享数据分区** `space:<空间>#<id>`（适合「快速记录」这类要回写空间数据的场景）。
- 同一 id 在多个空间都声明 surfaces 时，命令/Ribbon 标题会追加 `· 空间` 区分。

## 后台服务（`surfaces.background`）

- 声明 `surfaces: { background: true }`；内核在 `onLayoutReady` / widget 文件变化时挂载到**隐藏 div**。
- **不参与空间切换卸载**；文件变化/热重载会先 `unmount` + 释放 EffectScope，再重新挂载（增量 diff：定义未变不重挂）。
- `mount` 异常会被 try-catch 捕获，不会拖垮内核。
- 定时器/监听器用 `api.effect` 管理；状态广播：`api.bus.emit('service:status', { id, lastRun, result })`；手动触发可监听 `api.bus.emit('service:force-sync')`。
- 外部插件可用 `api.registerWidget(def, provider)` 注册 `surfaces.background`，注册表同样接管（面板标为「外部插件」）。
- 管理：命令「打开后台服务」，或「打开 system 空间」→ 高级设置 →「后台服务」标签页；面板由 `home/system/widgets/services.js` 渲染：
  表格（状态/名称/空间/运行时长/重启次数/自启动/启停）、搜索、自动刷新、详情（最近错误、源码路径、最近运行）。
- **自启动**：默认 `surfaces.background: true` 即 `autostart: true`；覆盖配置在 `home/system/services.json`：
  `{ "my-service": { "autostart": false } }`。手动 `start` 仅当前会话有效；重载后恢复按 `autostart`。
- **API**：`api.system.services.start/stop/restart/setAutostart/scan/snapshot/subscribe`。
- **崩溃兜底**：启动 5 秒内连续失败 3 次 → 自动把 `autostart` 写为 false，并 Notice 警告。

## 本地 Agent（`api.agent`）

内核 `src/kernel/agent.ts` 只负责标准 OpenAI 循环：**请求 → 响应 → 工具 → 再请求**。
压缩、落盘、清洗、授权等策略一律由 `home/` 通过切面注入；内核不含任何硬编码的截断/持久化/清洗逻辑。

- 设置页保留 **API 密钥**；base URL / 模型在「打开 system 空间 → 高级设置 → AI」里配置。

### 运行

- `api.agent.run(input)`：完整循环。`input = { system?, text?, messages?, tools?: string[], model?, temperature?, json?, stream?, maxSteps?（默认 8）, tokenBudget?（默认 28000）, signal? }`，返回 `{ content, messages, toolCalls, usage?, stopped: 'done' | 'max-steps' }`。
- `api.agent.quick(systemPrompt, text, { json, model, temperature })`：单次推理，不经过切面；`json:true` 返回解析后的对象。
- `api.agent.runTool(name, args)`：直接执行一个工具；`await api.agent.tools()` 返回真实工具名列表；`isConfigured()`。
- 流式：`stream: true` 时默认 provider 用 SSE 逐段返回 `text` / `reasoning`，工具调用参数在流内按 `index` 拼接，结束后照常执行工具。桌面端优先 `fetch`（尊重系统代理，受 CORS 限制时回落 Node `http/https`）；两端都不可用时（如移动端跨域）自动退回 `requestUrl` 整段响应，不阻断对话。默认请求 `stream_options.include_usage`，兼容端点返回 400/422 时自动去掉该字段重试一次，`usage` 可能为空。正文与思考片段都只经 `onChunk` 展示，**思考片段不会写入会话**。

### 注册表（均返回注销函数；在 widget 内注册会随 widget 卸载自动清理）

- `api.agent.registerTool({ name, description?, parameters?, group?, run(app, args, ctx) })`
- `api.agent.registerSkillGroup({ name, description?, tools })`：字符串引用已注册工具；工具带 `group` 字段时也会自动归组。
- `api.agent.registerProvider({ name, chat(request) })`：`chat` 可返回响应对象，或 `AsyncIterable`（`{type:'text'|'reasoning'|'toolCall'|'done'}`）；用来替换网络层。
- `api.agent.registerHook(name, callback)`：见下表。

### 五个切面

| 切面 | 时机 | 返回值 |
| --- | --- | --- |
| `onRequest(request, ctx)` | 每次发给模型前 | `{ messages?, tools? }` 可整体替换 |
| `onChunk({ text, done, reasoning? }, ctx)` | 流式文本 / 思考片段到达 | 无 |
| `onToolCall(event, ctx)` | 工具执行前 | `{ block: true, message }` 或抛错 → 错误回给模型 |
| `onToolResult(event, result, ctx)` | 工具执行后 | 任意值替换结果；返回 `undefined` 保持原值 |
| `onCompactNeeded(messages, ctx)` | 估算 token 超预算 | 压缩后的 `messages`；没有切面接管时只告警，不截断 |

`ctx` 含 `step / model / stream / signal / groups`；压缩切面额外带 `estimate / budget`。

```js
// 超长工具结果落盘，只给模型留指针；在 widget 里注册即随 widget 卸载。
api.agent.registerHook('onToolResult', (event, result) => {
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  return text && text.length > 4000 ? api.agent.utils.toFilePointer(text, { name: event.name }) : result;
});
```

### 工具箱 `api.agent.utils`

- `estimateTokens(textOrMessages)`
- `trimText(text, maxLines, { headRatio, marker })`
- `toFilePointer(text, { name, previewLines, dir })`：写入 `home/system/data/agent-cache/`，返回 `{ path, preview, chars }`。

### 工具来源与自举

- 内置工具：`readCurrentNote` / `appendToNote` / `findBestMatch` / `run_vault_shell`，定义在 `home/lib/agent.js` 的 `registerAgent(runtime)`；需要长期生效的切面/工具也写在这里。
- `home/lib/agent-tools/*.js` 默认导出 `{ name, run(app, args) }`（或具名导出）；保存后自动发现，无需改插件，`group` 字段自动生成技能组。
- 首次 `run` / `listAgentTools` 时自举；加载失败只告警，不影响插件启动。
- 自带 `askApproval`：审批卡片，支持 `single` / `multi` / `text` 与多问题，返回 `{ ok, answers }`；取消返回 `{ ok:false, cancelled:true }`。
- `run_vault_shell`：纯 JS 沙盒命令 `grep [选项] "词" [目录或文件]` / `tree [目录] [深度 1–5]` / `move 源 目标`；grep 支持 `-E` 正则、`-l` 只列文件、`-c` 按文件计数、`-a` 完整命中清单（`-n/-r/-i/-F` 为默认行为），可限定目录或单个文件；不调用系统 shell，拒绝 `..`、绝对路径与 shell 元字符，输出上限 6000 字符。实现在 `home/lib/agent/vault-shell.js`。
- `spawn_subagent`：把目标与文件清单交给隔离上下文的只读子 Agent（`runtime.run`，工具白名单 `readFile / listFiles / searchFiles / run_vault_shell`，最多 6 步），只回传 500 字以内结论；子 Agent 不能递归派遣。
- 沙盒切面：`onToolCall` 最前面的 `sandbox.inspectToolCall` 统一检查路径参数（`path / files / source / target …`）与高风险文本（`command / goal / prompt …`）；检查器异常按阻止处理。子运行标记 `subagent: true` 时，写工具与 shell `move` 一律拒绝。
- 控制面切面（`home/lib/agent/control-plane.js`）：查询工具可带 `expectedOutput`，结果为空、执行报错或预期表格/JSON 但形态不符时，`onToolResult` 用 `[AssertionError: 预期 X，实际返回 Y]` 替换结果，让模型重试；写工具可带 `reversible` / `confidence`，`reversible: false`、覆盖已有文件、删除式/批量 `editFile`、写/追加超过 500 字、shell `move` 会在执行前把原文件快照到 `home/system/data/agent-backups/日期/`（保留 14 天）。置信度低于 0.6 或 `reversible: false` 会在灵动岛时间轴显示警告徽标，并写入任务卷宗。
- 渐进式工具注入（`home/lib/agent/progressive-tools.js`，2026-10-27）：首轮 tools 只挂常驻工具 `readFile / writeFile / task_start / task_end / load_tools`，其余工具的 Schema 只留在注册目录里。`load_tools` 不带 `tool_name` 返回清单，带名称时标记 `pending`；`onRequest` 消费 pending，把 Schema 追加到 `request.tools` 末尾并清空，常驻前缀整轮不变以保护 KV cache。反思回合与子 Agent 不注入。`registerAgent` 包装 `runtime.registerTool` 捕获内置与自动发现工具的定义，不依赖内核暴露 `getTools`；直调隐藏工具时 `onToolCall` 也会补登记。事件：`tool-load`（登记）/ `tool-loaded`（注入）。
- 工具与环境反馈（2026-10-28）：`task_end` 必填 `evolution_feedback`（数组；无建议填 `[]`），每项含 `type`（`tool_issue` / `suggested_tool` / `environment`）、`tool`、`name`、`parameters`、`purpose`、`detail`。反馈随 agent 事实记录落盘（`system/memory/facts/facts-YYYY-MM-agent.jsonl`，旧 `agent_track.jsonl` 只读）；`suggested_tool` 额外抽取到 `home/system/memory/tool_backlog.jsonl`。灵动岛反思卡片底部与记忆面板任务卡片均按需渲染「💡 工具与环境改进建议」折叠区。该字段只进工具待办与任务记录，**不参与自我认知演化**。
- 任务自评（2026-10-29）：`task_end` 必填 `magnitude`（`micro / minor / medium / major`）与 `errors`（对象数组，无报错填 `[]`）；每项必须是 `{ tag, detail }`，`tag` 用错误标签 id，`detail` 写具体症状（工具 / 输入 / 返回结果或错误信息）；没有合适标签时 `tag` 填 `unknown`，但 `detail` 不能为空或只写「无 / 未知 / 失败」。`lifecycle.finish` 校验（拒绝字符串项、拒绝含糊的 unknown）后写入 agent 事实的 `errors` / `errorTags` / `errorText`，轻问答固定 `micro`，自动收尾按是否有报错取 `minor / medium`；旧记录里的字符串错误按 `{ tag:'unknown', detail }` 兼容读取。
- 自我进化（2026-10-28）：`lifecycle` 在 `task_end` 后异步调用 `home/lib/agent/evolve.js#handleTaskEnd`，失败只写日志。触发依据是任务自评：`micro` 只记录；`medium / major` 直接演化；同一错误标签累计 3 次也触发；观察期内已修复标签复发走回归测试通道并自动回滚。错误标签由 `evolve/taxonomy.js` 本地关键词匹配，未命中再交模型聚类；**只有认知层标签（`logic.* / rule.*`）进入演化**，`tool.* / env.* / path.* / edit.* / mcp.* / task.* / context.*` 只写审计 `excluded`，失败轨迹与 `evolution_feedback` 也不参与分类。触发演化时若出现 `unknown`，审查者必须逐条给出归类（现有标签或合法前缀的新标签），`reviewLoop` 校验覆盖后才放行；归类结果随审计记录为 `unknownClassify`，新标签由 `taxonomy.applyClassifications` 写回并标注 `auto: true`，信号上带 `suggestedTag / suggestedLabel`。管理者起草 + 审查者按「可执行 / 覆盖性 / 可证伪」审查，最多 2 轮。认知图谱是 `system/memory/cognition/{core,category,basic}` 下的双链 Markdown（`parent` 纵向、`related` 横向且必须带 `evidence`），Basic 满 3 条才可晋升 Category，只有两条 Category 互斥时才允许改 Core。`version.json` 按 semver 递增（micro 不变 / minor +patch / medium +minor / major +major），快照存 `system/memory/history/` 供观察期回滚；`distilled.json` 记录已提炼 taskId，同任务不重复演化。`onRequest` 注入 `<cognition_slice>`（Core 全取 + 命中 Basic + 父 Category + 一层邻居，字符预算 `cognition.sliceBudgetChars`）。门卫不再参与指令演化；配置块 `cognition` 默认 `dryRun: true`。
- 安全自举（2026-10-29）：`create_agent_tool`（`home/lib/agent-tools/create-agent-tool.js`）接收 `tool_name / description / parameters_schema / js_code`，校验名称、补必填 `reason`、静态拦截 Node / 插件内部 / 全局对象后，用 `new Function` **只编译不执行**做语法自测；通过后由 `home/lib/agent/generated-tools.js#installGeneratedTool` 包装成标准模块写入 `home/lib/agent-tools/<name>.js`、旧版本备份到 `system/data/agent-tool-backups/`、登记 `system/data/agent-tools.json`，并立即 `runtime.registerTool` 生效（不重启插件）。成功后强制 `saveCheckpoint`，并把「新工具已安装完成，请继续」写入 `run.pendingNotes`，下一轮 `onRequest` 合并进 system 消息。生成工具执行 15 秒超时；`onToolResult` 对生成工具做健康计数，**连续 3 次失败**（成功一次清零）自动回滚：注销运行时工具、恢复备份或删除文件，状态记 `rolled-back`，同时提示模型换做法并写入架构修复记录。工具文件写在 `home/lib/` 下会命中插件的文件监听（`invalidateAll + requestRender`），重挂 widget 会中止正在运行的 Agent；因此安装与回滚在写 / 删文件前会把路径登记到插件 `recentWrites` 抑制重挂，并手动 `loader.invalidateAll()` 刷新模块缓存（2026-10-29 真实任务测试发现）。
- 架构演化（2026-10-29）：`home/lib/agent/evolve/architecture.js` 与认知演化并行但独立。`handleTaskEnd` 把审计 `excluded`（`tool.* / env.* / path.* / edit.* / mcp.* / task.* / context.*`）与 `evolution_feedback` 交给 `observeArchitecture`，按「分类｜目标」在 `system/memory/architecture/state.json` 连续计数（相邻任务才累计，中断即重置）；同一问题连续 3 次（`cognition.triggerCount`）置 `triggered` 并写 `repairs-<月>.jsonl`。下一轮 `onRequest` 注入 `<architecture_repairs>`（含 `repair_id`），引导 `load_tools` + `create_agent_tool` 修复；修复后 `markArchitectureRepaired` 让问题退出待办。**即使 `cognition.enabled === false`，架构观察照常执行**；最近修复记录只作为认知审查的背景摘要，不进入认知节点。事件：`architecture-triggered`。
- 轻问答（2026-10-27）：主循环正常结束、没有调用实质工具（只允许 `task_start / task_end / load_tools`）、回复不超过 600 字且本轮没有触发压缩时，跳过额外的反思模型调用，由 `lifecycle.lightFinish` 自动写入 `task_end`（工具与环境反馈为空，反思注明轻量收尾）；任务记录照常成对，事件带 `auto: true / light: true`。options `lightTurns: false` 可关闭，`lightTurnMaxChars` 调阈值。
- **工具只拿到 `app`**，没有 widget `api`（因此没有 `api.system.showModal`）；要弹 UI 得自己建 DOM 覆盖层（`app.workspace.containerEl.ownerDocument` + `activeDocument` 兜底），并处理焦点、Esc/回车与清理（参考 `askApproval.js`）。

### Vault Agent 会话层（`home/lib/agent/`）

内核只管循环；`home/lib/agent/` 提供可直接复用的策略层：

- `createVaultAgent(api, options)`（`home/lib/agent/index.js`）返回有状态实例：`newSession/open`、`prompt`、`steer`（运行中插话）、`followUp`、`abort`、`resume`、`compact`、`history`、`subscribe`、`sessions/skills/mcpServers/templates/tools`。`abort({ keepCheckpoint: true })` 用于插件卸载/热重载，保留断点存档。widget 只负责画界面。
- 常用 options：`tools`（默认只有常驻工具，隐藏工具走 `load_tools`）/ `maxSteps / tokenBudget / keepRecentTokens / model / temperature / systemExtra`；压缩相关 `compactionModel`（摘要用便宜模型）、`autoCompactRatio`（默认 0.85，来自 `BACKGROUND_COMPACT_TRIGGER`）、`autoCompactKeepTokens`（默认 15000）、`autoCompactIntervalMs`（默认 60000）；收尾相关 `lightTurns`（默认 `true`）、`lightTurnMaxChars`（默认 600）。不传 `tokenBudget` 时由 `home/system/data/agent-config.json` 的 budget 段决定有效工作集；显式传入则锁定，不被配置文件覆盖。
- 系统提示按段组装：角色 + 工具清单 + 规则 + `AGENTS.md` / `.claude/CLAUDE.md` + 技能列表 + 环境（日期、活动文件、cwd、会话原文路径）。技能只列 `name/description/location`，命中后由模型用 `use_skill`（隐藏工具）或 `readFile` 读全文；停用的技能不出现，也不能被 `use_skill` 读取。
- 会话按事件写入 `home/system/data/agent-sessions/<id>.jsonl`：`meta / message / title / snapshot / compaction`；回放得到上下文。`/命令 参数` 会自动展开 `.claude/commands/<命令>.md`（`$ARGUMENTS`、`$1..$9`、`${N:-默认}`）。
- 上下文分五层处理：
  - **预算与工作集**（`budget.js`）：`effectiveBudget = min(contextWindowTokens × (1 - bufferRatio), maxWorkingTokens)`，默认 `min(200000 × 85%, 64000) = 64000`；`keepRecentTokens` 被压在有效预算的 40% 以内（默认 15000），避免压缩完立刻再触发。配置损坏或缺失退回默认值，`agent.metrics` 暴露 `budget / budgetPath / budgetError / context / precompact`。
  - **分级本地裁剪**（`onRequest`）：system 与工具 schema 先单列，只按对话预算判断。最近 2 步完全不动；最近 6 步内的读取保留头 700 + 尾 300，写操作保留 `chars / lines / diff` 摘要；更早的结果折叠为 `[结果已折叠，原路径: …]`。只改 `role: tool` 内容，绝不删除消息；同轮去重与重复提醒照旧。
  - **请求级预算与后台预压缩**（`onRequest#contextPass`）：达到 85% 时异步生成摘要，单飞 + 记录 `cutIndex + 前缀指纹`，前缀被用户改写则丢弃；达到 100% 时优先复用本步压缩结果，其次应用指纹匹配的摘要，否则同步压缩回退，绝不卡住请求。每一步重复超预算时复用同一份摘要替换前缀，避免每步都调摘要模型。
  - **压缩**（`onCompactNeeded` / 手动 / 空闲）：保留最近尾巴（默认 15000 tokens，不切断 tool 结果与它的调用），较早部分生成结构化摘要并以 `[上下文摘要]` 的 user 消息放回；摘要跟随对话语言，保留精确路径/命令/版本；附上最近 5 个改动文件路径；若最后一条用户指令落在压缩区，原文回放。压缩后由 `context.js#rebuildContextAfterCompact` 只校验 `messages[0]` 的 `<memory_anchor>` / `<skills>`，缺技能才插回，不重写整段 system。手动压缩可传摘要重点：`agent.compact('关注…')` 或 `agent.compact({ focus, keepRecentTokens })`。
  - **空闲预压缩**：一轮结束后若用量超过 85%，在后台压缩，用户不等待；成功后进入冷却（默认 60 秒）。用量优先取上一轮真实 `prompt_tokens`（包含系统提示与工具 schema），没有真实值时退回字符估算，并按历史「估算/实际」比值平滑校正；压缩完成后真实用量立即失效，等下一轮重新采样。
- 工具结果超过 8000 字符时落盘为头尾节选指针（`agent-cache`）；`readFile` 大文件默认只回头 90 行与尾 30 行（预览本身控制在阈值以下，Markdown 附章节索引），`searchFiles` 按文件归组、默认每个文件最多 10 处（`perFile` 可调）。`searchVault` 默认扫描全部文本文件（单次硬上限 20000 个；超出时结果标注「另有 N 个未扫描」，用 `path` 缩小范围），不再按 4000 个文件静默截断。
- 会话原文不会被压缩删除：系统提示给出「会话原文」路径，`agent.history()` 返回原始事件（含压缩前快照）。
- 断点续传（`home/lib/agent/checkpoint.js`，2026-10-27）：每次 `onToolResult` 成功（且不是 `load_tools` / `task_end` / 断言失败）写 `home/system/checkpoints/<task_id>.json`，含 `task_id / start_time / session_id / goal / current_plan / completed_steps / current_step / plan_file / trace / messages`。消息先用 `messagesWithResult` 补上尚未入列的工具结果，再由 `normalizeCheckpointMessages` 只留完整 assistant+tool 组（最多 12 条 / 14000 字符）。正常 `task_end` 与用户中止删除存档；报错、崩溃、插件卸载保留。`agent.resume(checkpoint)` 沿用原 `task_id`、回放消息、注入 `<resume>` 系统提示（「系统检测到断点，请接着刚才的状态继续执行。」）后继续循环；灵动岛启动扫描 `home/system/checkpoints/`，15 秒 ~ 7 天内的存档弹「恢复中断的任务：【标题】」，10 分钟内不重复提示。
- 长任务分治（2026-10-27）：`task_start` 的计划超过 5 步时，`lifecycle.start` 用 `ensurePlanFile` 写 `home/system/checkpoints/<task_id>_plan.md`；模型完成后用 `editFile` 把该行改成 `- [x]`，`notePlanOutcome` 发现完成数增加就置 `collapsePending`，下一次 `onRequest` 用 `longPlanLedger` 把上下文收窄为「目标 + 已完成 + 当前步骤 + 计划文件路径」，system 消息与已载入工具保留。计划 `.md` 收尾后保留，只有 `.json` 存档删除。
- MCP 接入（`home/lib/agent/mcp.js`，2026-10-27）：Vault 根 `.mcp.json` 只读，`home/system/data/agent-mcp.json` 存用户新增 / 覆盖 / `disabled`。每轮开跑前 `syncMcpTools` 并行连接已启用服务器，把 `tools/list` 注册为 `mcp_<server>_<tool>` 隐藏工具（保留 `inputSchema`，追加必填 `reason`，转发前删除）；单服务器失败只记录，不阻断本轮。HTTP 走 Obsidian `requestUrl`（无 CORS）或 `fetch`，兼容 JSON / SSE 与 `Mcp-Session-Id`；stdio 通过 `window.require('child_process')` 仅在桌面端可用，移动端降级为「当前平台不支持 stdio」。连接按配置签名缓存，失败冷却 30 秒，空闲 10 分钟关闭，`pagehide` / 插件卸载释放子进程。工具级策略 `allowTools` / `denyTools` 可写数组或逗号分隔字符串，`*` 表示全部，deny 优先、allow 为空表示全部允许；在注册、设置页（`filteredCount`）与 `callMcpTool` 三处同时校验，改策略立即生效、无需重连（内置服务器的策略以用户层覆盖保存，清空即回退）。两份配置按 `mtime + size` 缓存 JSON 文本，写入后失效。事件：`mcp-sync`。
- 技能启停（2026-10-27）：扫描 `.claude/skills/*/SKILL.md`（兼容扁平 `*.md`），`home/system/data/agent-skills.json` 的 `disabled` 路径控制启停，不改源文件。`use_skill`（`home/lib/agent-tools/use-skill.js`）按名称或路径读取全文。技能索引按文件 `mtime + size` 缓存 frontmatter，文件未改时不重复读。布局与界面在 `home/system/components/capabilities.js`，设置页「能力」标签；灵动岛任务元信息显示「MCP x/y · 技能 n」。
- 事件：`chunk / tool-start / tool-end / tool-assert / tool-cache / tool-load / tool-loaded / tool-quarantined / prune / dedupe / nudge / context / precompact / context-repair / compaction / plan-file / plan-step / plan-collapse / mcp-sync / architecture-triggered / turn-start / turn-end / error / steer-*`。
- `home/lib/agent.js#registerAgent` 已安装上述全局切面；**不要在别处重复安装**。新增文件工具：`readFile / writeFile / editFile / listFiles / searchFiles`，路径一律 Vault 相对，写入禁止 `.obsidian`、`.trash`、`.dashboard-backup`、`规则` 与 `home/system/data/agent-backups`；`run_vault_shell` 与 `spawn_subagent` 也同样受 `sandbox.inspectToolCall` 约束。

## 空间结构

```
home/
  spaces/<id>/
    space.json           # { title, icon, parent, children, layout, layoutMode, flowLayout, sidebar, recommendedState }
    widgets/*.js
```

空间只负责“加载哪些 widget 与画布布局”。状态见上节「状态（独立维度）」。
`spaces/<id>/state.json` 已废弃：读取时忽略并在控制台告警。

## 布局（工作台）

**入口（都放在视图头，与原生 ⋮ 平齐）**：

- `+` 添加 widget：弹窗列出**当前未上画布的 widget**，外加顶部「**＋ 新建 widget…**」可直接新建一个脚本并上画布（跨空间选择的会先复制到当前空间）。
- `⊞` **新建空间**：输入名字即创建 `spaces/<名字>/`（含 `space.json` / `widgets/`），并切换到新空间。
- `⇅` **切换空间**：弹出小列表（含「新建空间…」），点一项即切换。
- **`▦` 整理布局**（**一次性**动作，不常驻）：按「从上到下、从左到右」排满；**保持每个 widget 当前的宽高比**（等比例缩放，不拉变形），用户拖动改过的比例会被保留。
- **布局模式切换按钮**（主区视图头）：当前是网格时显示 `columns` 图标（点击切到流式），当前是流式时显示 `grid-2x2` 图标（点击切回网格）；悬停提示会写出目标模式。标签页右键菜单同样有「切换布局模式（网格 / 流式）」。
- 🔒 锁定/解锁画布（**画布级**：锁定后整体不可拖拽/缩放/接收拖入，分栏拖动条也会隐藏）。

**画布**（双引擎，按 `space.json` 的 `layoutMode` 切换；缺省 = 自由网格）：

**grid（自由网格，绝对定位，默认）**：

- 可拖拽换位（松手吸附网格）、右下角缩放、碰撞避让（重叠的邻居自动下移）。
- 拖拽需超过 5px 才启动（避免误触）；拖动中按 **Esc** 取消并还原；指针中断 / 失焦自动清理。
- 缩放时右下角显示**尺寸徽标**（`w × h`）；按 **Esc** 还原原尺寸；右下角手柄获得焦点后可用**方向键逐格**调整宽高。
- 布局变化（拖动吸附、缩放、整理、碰撞避让）时，移动的卡片会**平滑滑到新位置**（FLIP；系统开启「减少动态效果」时直接跳变）。
- 首次没有 `layout` 时会自动按填充算法排布一次；之后位置由你拖动决定。
- 坐标存 `layout`：
  ```json
  { "layout": { "memo-flow": { "x": 0, "y": 0, "w": 7, "h": 4 } } }
  ```

**flow（流式，顺序 + 列跨度）**：

- 命令「当前空间：切换为流式布局 / 自由网格布局」切换；`layout` 原样保留，可随时切回。
- 顺序即位置，`colSpan` 决定占几列；同一行放不下自动换行，窄屏自然重排，无横向滚动。
- 拖拽 = **插入排序**：指针经过其他卡片时实时换位，Esc 取消，松手写回 `flowLayout`；被拖卡片跟手，其余卡片平滑让位。
- 缩放 = 拖右下角或方向键：左右改 `colSpan`，上下改 `heightPx`（固定像素，160–4000）；高度跟手拖拽，徽标显示「跨度 格 × 高度px」。
- **分栏拖拽（横向）**：同一行紧挨着的两张卡片之间会出现一条透明的竖直拖动条（悬停显示细线）。拖动过程中左卡宽度连续跟手、右卡同步反向位移，徽标显示最近的整数格；松手才吸附成整数 `colSpan`（两卡总和不变），写回 `flowLayout`，**Esc** 还原，锁定画布时不出现。
- **分栏拖拽（纵向）**：相邻两行之间会出现一条透明的横向拖动条。拖动时上下两行所有卡片的 `heightPx` 按连续像素同步变化（两行总高不变，每行 ≥160px），实时显示「上行 / 下行」像素；松手写回 `heightPx` 并清掉 `rowSpan`，**Esc** 还原。
- `requestSize({ w })` 在 flow 下把 `w` 解释为 `colSpan`，`{ fill: true }` = 满宽并按可视高固定行数；`api.host.grid` 仍返回对象（`x=0`、`y=顺序下标`、`w=colSpan`）。
- 配置存 `flowLayout`：
  ```json
  {
    "layoutMode": "flow",
    "flowLayout": {
      "order": ["memo-flow", "heatmap"],
      "meta": { "memo-flow": { "colSpan": 8, "heightPx": 420 } }
    }
  }
  ```
- `heightPx` 是手动拉高后的固定像素高度，优先于旧的 `rowSpan`+`height:"fixed"`（后者仍兼容）。
- 从 grid 首次切到 flow 时，按 `layout` 的 `y/x` 生成顺序、`w` 生成 `colSpan`。
- 「整理当前空间布局」在 flow 下 = 按文件顺序重排并恢复默认半宽。

**交互细节**：

- widget 卡片的工具条与名字**平时隐藏，鼠标悬停才显示**；**拖动柄固定在工具条正中**，右侧是操作按钮（移到侧栏 / 删除），按钮浅色。
- 点 🗑 **删除**只会把它从画布移除（文件保留、记入 `hidden`），可从 `+` 重新加回（会自动清除 `hidden` 记录）。
- **点名字**即可重命名（写入 `space.json` 的 `names`）；**点空间名**（视图标题）即可改 `title`。
- 拖到窗口**右缘**即可放入侧栏，未打开时会**自动打开**侧栏。

**侧栏 = 条件绑定（与空间解耦）**：侧栏 widget 绑定的是**显示条件**，不再属于某个空间。条件存插件设置（`data.json` 的 `sidebarBindings`）：

```json
{ "sidebarBindings": [
  { "id": "space-nav", "space": "home", "conditions": [ { "type": "space", "value": "home" } ] },
  { "id": "heatmap",   "space": "home", "conditions": [ { "type": "folder", "value": "Projects" }, { "type": "webview", "value": "https://x" } ] }
] }
```

- 条件类型：`space`（当前空间）/ `file`（当前文件路径）/ `folder`（当前文件所在文件夹）/ `webview`（当前网页 URL；留空=任一 webview）/ `always`（总是）。
- **多条件为 OR**；**空条件 = 总是显示**。当中央视图/文件满足任一条件 → 该 widget 出现在侧栏；不满足则不显示。
- 侧栏可同时匹配多个 widget：**一次显示一个**，视图头**图标按钮**（取 widget 的 `icon`，默认 `square`）切换。
- **绑定统一在主区视图头「侧栏绑定管理」按钮**（图标 `filter`）里管理：列出全部绑定 + 条件摘要，**添加 widget / 编辑条件 / 移除**；标签页右键也有「侧栏绑定管理…」。
- 标签页**右键菜单**还可：`添加 widget…` / `切换到：…` / `调节间距…` / `打开主空间` / `打开状态面板`。
- 卡片**铺满**侧栏；声明 `aspect` 的按比例撑满（无 aspect 则填满）。
- **停靠位置按 widget 单独设置**，共 6 项：**左 / 左上 / 左下 / 右 / 右上 / 右下**。在「侧栏绑定管理」编辑某条绑定的「显示位置」，或在该侧栏视图头右键 →「停靠到：…」快速改。**左/右** = 与文件列表/大纲等同一 tab 行的普通面板；**四角** = 在该侧栏内独立成一块上下分栏面板。多个位置可同时存在、互不干扰，也不会替换文件列表等原有面板。位置下已无匹配 widget 的视图会自动关闭；有匹配但被关掉时会自动重新弹出。
- 旧的 `space.json` 的 `sidebar.widget` / `sidebar.widgets` **已废弃**：首次加载会**自动迁移**为 `sidebarBindings`（条件=该空间）并清空。

配置结构：`"sidebar": { "widgets": ["space-nav","memo-flow"], "active": 0 }`（旧的 `sidebar.widget` 仍兼容，等价于单元素列表）。
命令/按钮：**打开侧边栏空间**（主区视图头 `panel-right` 图标，或命令）会**自动打开**侧栏容器标签页；把 widget 拖到右缘 / 用「移到侧栏」也会自动打开。

**命令**：`整理当前空间布局`、`重置当前空间布局`、`当前空间：切换为流式布局`、`当前空间：切换为自由网格布局`、`导出当前空间布局（JSON）`、`导入空间布局（JSON）`、`锁定/解锁画布`、`调节布局间距`。

**布局导入 / 导出 / 重置**：主区视图头右键 →「导出布局（JSON）… / 导入布局（JSON）… / 重置布局」，或命令面板。导出的是该空间的 `space.json` 布局部分（`layout` + `layoutMode`/`flowLayout` + `names` + `hidden` + `sidebar`），可跨库/跨空间分享；导入会**校验**（非法 JSON/结构报错并提示），合法项写回并立即重渲染。重置 = 删除 `layout`、`flowLayout`、`layoutMode` 并清空 `sidebar`/`hidden`（下次自动排布）。

**布局间距**（全局设置，作用于主区与侧栏）：视图头 `sliders-horizontal` 图标或命令「调节布局间距」可实时调节 **组件间距**（widget 之间）、**画布四周间距**（与边缘的距离）、**工具条显示延迟**（鼠标在卡片顶部横条上停留多少毫秒才显示按钮；0=立即）。也可在「打开 system 空间 → 高级设置 → 布局」里调。默认 8 / 8 / 400ms，会写入插件设置。

**笔记内嵌宿主没有布局**：位置由 Markdown 文档流决定。

> 旧版 `spaces/<id>/state.json` 已废弃；状态改由 `home/states/` 独立管理，详见上文「状态（独立维度）」。

## UI 降级协议（system 空间）

- 设置页只保留 **空间数据目录 / API 密钥 / 打开高级设置面板**；按钮会关闭设置并导航到 `system` 空间。
- `system` 空间位于 **`home/system/`**（独立于 `home/spaces/`），默认组件：
  `advanced-settings.js` / `states.js` / `services.js`；文件缺失时自动补默认实现，存在时不覆盖。
- 业务面板不再由内核 `ItemView` 构建；命令「打开状态管理 / 打开后台服务」用**空壳 Modal**挂载 `home/system/widgets/*.js`。
- 外部弹窗：`api.system.showModal({ title, render(el, api) })`；`api` 提供 `close/setTitle/effect`。
- 危险操作：`api.system.requestPermission({ title, body })` 返回 `Promise<boolean>`（内核自有权限弹窗）。
- `api.system.settings.get()/patch()`、`api.system.services.*`、`api.system.listAgentTools()`、`api.system.openPanel(id)`。
- `api.templates.list()/uncollected()/usage()/collect()/insert()/addToCanvas()/addToSidebar(..., position)`；模板插入后可绑定到 6 个侧栏位置。

### 设置组件化（工厂函数 + 统一外壳）

- **渲染函数**放 `home/system/components/*.js`：`export function renderX(container, api)`，只往传入容器里画，不导出 `mount`。
- **独立外壳**放 `home/system/widgets/*.js`：导入渲染函数，套一层容器后调用；声明 `surfaces.modal` + `command`/`ribbon` 即可被命令、Ribbon、快捷键或侧栏直接呼出。
- **设置中心** `advanced-settings.js` 自动发现设置组件：读取 system widget 的 `meta.settings`（`order/label/icon/description/component/export/launcher`），左侧导航，右侧调用对应 `renderX(content, api)`；同一份渲染函数同时服务独立弹窗和设置中心。
- 默认独立组件：`ai-settings` / `layout-settings` / `sidebar-settings` / `startup-settings`；每个都有命令 + Modal，在 system 空间主画布中被 `hidden`，只作为呼出入口。
- 左侧只保留 **一个「系统设置」Ribbon 按钮**（`system-launcher.js`，后台服务）：自动读取 `meta.settings` 中 `launcher !== false` 的组件，悬浮列出并点击打开，避免按钮膨胀。
- 自定义分组按钮：`api.system.registerRibbonButton({ icon, title, callback })`，返回 `{ el, dispose }`；在背景服务里用 `api.effect(() => dispose())` 清理。外部插件可直接用 `SpaceRuntimeHostApi.registerRibbonButton(...)`，返回注销函数。
- 新增设置项无需改内核或设置中心：加 `components/foo.js`，再放一个薄外壳 widget 并声明 `meta.settings`；设置中心与左侧「系统设置」悬浮列表会自动收录（`launcher:false` 可只进设置中心）。
  ```js
  meta: { system: true, settings: {
    order: 60, label: '我的设置', icon: 'settings',
    component: 'system/components/foo.js', export: 'renderFooSettings',
    launcher: true,
  } }
  ```
- 系统组件（`system` 空间 / `meta.system`）不会出现在添加组件与 `@` 菜单，也不会被收录为模板。

- **安全边界**：`src/kernel/system-ui/` 存放内核绝对不可被外部覆盖的 UI（错误卡片、加载进度、权限弹窗、弹窗壳），随 `main.js` 静态打包，不读取 vault 模块。

## 三种宿主（共享同一 api）

| 宿主 | 容器 | 打开 |
|---|---|---|
| 主编辑器 | `ItemView` | 命令「空间运行时：打开主空间」 |
| 侧边栏 | `ItemView` | 命令「空间运行时：打开侧边栏空间」 |
| 笔记内嵌 | 代码块 `space-widget` | 笔记里写代码块 |

```space-widget
id: memo-flow
space: work
```

`settings` 分区键：主区/侧栏 `space:<spaceId>#<widgetId>`；笔记内嵌 `codeblock:<sourcePath>#<widgetId>`。
因此**同一 widget 在笔记里的多个实例、以及笔记与主编辑器之间，数据互不干扰**。

## Claude 写 widget 时的常见错误

1. **直接 `app.workspace.on(...)`** → 用 `api.events.on(...)`，否则卸载后泄漏。
2. **`fs.readFileSync` / `require`** → 用 `api.app.vault.adapter.read(path)`。
3. **lookbehind 正则**（`(?<=...)`）→ iOS 16.4 以下崩溃，改用捕获组或 `matchAll`。
4. **在 `mount` 里同步执行长任务**（大循环、全库扫描）→ 阻塞渲染，应分帧或异步。
5. **忘记清理定时器 / 观察者** → 用 `api.effect(() => clearInterval(id))` 或 `api.events`。
6. **修改 `api.state`** → 它只读；要持久化请用 `api.settings`。
7. **`require('obsidian')`** → 用 `api.render.markdown/icon/sanitize` 或 `api.app`。
   （静态 `import 'lib/x.js'` 现已被 loader 自动解析，见「模块复用」；不要再内联复制或 require。）

## 对外宿主 API（其他插件注册 widget）

其他插件可以在**不落盘**的情况下注册 widget，方式与 `home-pages` 等宿主插件一致：

```js
// 方式一：直接取 API（插件可能晚于你加载，故建议配合就绪事件）
const api = app.plugins.plugins['space-runtime']?.api;

// 方式二：监听就绪事件（参数即 api），解决加载顺序
app.workspace.on('space-runtime:ready', (api) => {
  const off = api.registerWidget(
    { id: 'my-widget', name: '我的组件', icon: 'plug', mount(el, api) { el.setText('hi'); } },
    'my-plugin-id', // provider，用于占位提示
  );
  // 需要时注销：off();
});
```

- `api.registerWidget(def, provider?)`：同 `id` 覆盖，返回**注销函数**；注册/注销后所有空间视图会自动重绘。`def` 就是 widget 默认导出的那个对象（可含 `name/icon/aspect/chrome/renderSettings`）。
- `api.listWidgetIds()`：当前已注册（运行期）的 id。
- `api.refresh()`：手动触发重绘。
- 运行期注册的 widget 与文件式 widget **统一解析**：侧栏绑定、笔记内嵌代码块按 `id` 引用即可（找不到文件时回退到注册表；两者都没有才显示「组件缺失」占位卡）。

## 看板自动刷新

- 库内**外部**文件（笔记 / `.base` / `.canvas` / `.duowei` / `.json`）变化后，内核会**去抖 800ms** 做一次**非破坏式刷新**：只重挂 `liveRefresh !== false` 的 widget；声明 `liveRefresh: false` 的 widget（有排序/搜索/滚动/输入等瞬时状态）**保留 DOM 不动**。
- **`home/**` 内部不再触发全局刷新**（包括 widget 私有数据文件如 `data.db`）——避免「widget 写自己的数据 → 自己被重挂毁掉」的自毁回环；内核自管的 meta（`space.json`/`widgets`/`lib`/`states`/`styles`）仍由各自的精确监听处理。
- **输入优先**：焦点停在某个 widget 输入框里时刷新顺延，直到失焦。
- 返回一个「已打开的空间视图」时也会做一次非破坏式刷新。
- widget 状态建议走 `api.settings`（写在 `.obsidian/plugins/.../data.json`，不触发刷新）。
