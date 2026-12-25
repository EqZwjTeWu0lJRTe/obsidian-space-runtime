# WIDGET_GUIDE.md — widget 编写指南

> 开工先查图：`ARCHITECTURE.md`（图索引 → 只读图中标注的文件）。交接清单见 `AGENTS.md`；类型契约见 `widget-api.d.ts`。

## 从 0 到 1（5 步）

1. **新建**：主区视图头 `+` → 「＋ 新建 widget…」→ 输入名字（会生成 `spaces/<空间>/widgets/<名字>.js` 并上画布）；
   或直接手写 `home/spaces/<空间>/widgets/<id>.js`。
2. **写 mount**：在 `mount(el, api)` 里渲染。容器 `el` 已给好，直接用 `el.createEl/empty/…`。
3. **保存**：`home/**` 下的文件保存即**热重载**，不用重启插件。
4. **自检**：命令面板「检查 widget（静态）」看有无反模式告警；`obsidian dev:errors` 看报错。
5. **核对**：`obsidian dev:dom selector=".sr-host-main .sr-widget" attr=data-sr-widget-id` 确认挂载。

```bash
# 典型迭代循环
obsidian dev:errors
obsidian dev:console level=error
obsidian dev:screenshot path=.screenshots/latest.png
```

## 在笔记里插入 widget

在编辑器中输入 `@`（可继续输入关键字过滤）→ 弹出可选 widget 列表 → 选中即插入：

````
```space-widget
id: memo-flow
space: home
```
````

- 同空间的 widget 只写 `id`；跨空间的 widget 会自动补 `space:` 行。
- 笔记内嵌实例的数据分区独立（`codeblock:<路径>#<id>`），与主编辑器互不干扰。

## 最小骨架

```js
export default {
  id: 'hello',
  mount(el, api) {
    el.createEl('h3', { text: 'Hello, ' + api.currentSpace() });
  },
};
```

保存文件即**热重载**（内核监听 `home/**/widgets/*.js`）。

### 元信息：名称 / 分类 / 缩略图（`meta`）

`@` 菜单按 `meta` 做二级分类与缩略图；不写也能用（回退 id、分类「其他」、缩略图 `text`）。

```js
export default {
  id: 'pomodoro',
  name: '番茄钟',                       // 卡片/标题显示名
  meta: {
    name: '番茄钟',
    category: '效率',                   // 一级分类（效率/数据/图表/…）
    previewType: 'clock',               // list|table|chart|kanban|heatmap|clock|form|text
  },
  icon: 'timer',
  mount(el, api) { /* ... */ },
};
```

> 缩略图是**纯 CSS 骨架**（不截图），按 `previewType` 渲染：列表 / 表格 / 柱状图 / 看板 / 热力图 / 时钟 / 表单 / 文本。

## 组件模板（`home/widget-templates/`）

通用组件源码放 `<home>/widget-templates/*.js`（**普通代码目录，不是空间**）。在笔记里输入 `@`：

1. 一级列出 **空间 / 模板**：
   - **空间** → 各已创建空间 → 该空间的组件；
   - **模板** → 模板的 `meta.category` 分类 → 模板组件。
   每一级都是右侧飞出子菜单（主菜单不关闭，可直接换分组），点击组件插入。
2. 继续输入文字则跨分类搜索（名称 / id）。
3. 选中**模板**：自动把模板复制到**当前空间的 `widgets/`**，再插入 `space-widget` 代码块；选中**现有 widget**：直接插入（跨空间会自动带 `space:`）。

模板文件修改即热重载（内核监听 `home/widget-templates/*.js` 并失效缓存）。

**自动收录**：在空间里「新建 widget」时，默认会同时复制到 `home/widget-templates/`（可在设置关闭；同名模板不覆盖）。抽屉底部还会列出**空间里未收录的组件**，点「收录为模板」即可入库。

- 文件操作由 `home/lib/template-service.js` 执行（可自行扩展）；内核只传参。
- 同名冲突会弹窗让你选「覆盖 / 另存为… / 取消」；空间版本与模板不同会提示「空间版本与模板不同」。
- **模板只复制代码，不含数据**；收录是单向静态复制，不会双向同步。
- **元数据**：默认导出里的 `meta` 或 `export const meta = {…}`，字段 `name/category/previewType/description/version/author`。

**「+ 添加组件」**：主区/侧栏的 `+` 是同样的三级：**空间 / 分类 → 分组 → 组件**（三栏 + 缩略图 + 搜索）。

**模板仓库抽屉**：命令「打开模板仓库」、左侧 Ribbon 图标，或「打开 system 空间 → 高级设置 → 模板仓库」标签页打开；由 `home/system/widgets/templates.js` 渲染，打开位置（左/左上/左下/右/右上/右下）可在「打开 system 空间 → 高级设置 → 侧栏与模板」里选择。可按分类筛选/搜索，查看模板被哪些空间与笔记使用（点击跳转），并支持打开源码、修改分类、**复制并加入主区**、删除。

## 设计规范（强制）

> 目标：所有 widget 看起来像同一个产品。**只用内核 token 与通用类**，不要在 `api.css()` 里写像素字面值或独立色值。

### 审美基线（先读）

所有小组件、设置页、弹窗与自建页面的**视觉判断**以 [[home/UI_AESTHETIC]] 为准：

- 纸与墨：白纸底、深墨字、1px 发丝线、一点印章绿。
- 一屏一个饱和强调色；状态色必须带文字。
- 层级靠字号 / 字重 / 留白 / 线，不靠大阴影、渐变、玻璃拟态。
- 卡片、列表、空状态、骨架、徽章优先用 `home/styles.css` 里的 `ek-*` 通用类，颜色用 `--ek-*`。
- 需要完全贴合用户主题的嵌入式小卡，可继续用 `--sr-*`，但字号、间距与动效纪律不变。

本文件只管契约与 token；**审美冲突时以 `UI_AESTHETIC.md` 为准**。

### 允许的 token（内核注入，`home/styles.css` 补充）

| 类别 | 变量 |
| --- | --- |
| 间距 | `--sr-space-1..7`（4/8/12/16/24/32/48） |
| 圆角 | `--sr-radius-sm/md/lg`（实际 4/8/10，由 home 尺度层覆盖内核默认 6/10/14）；`--sr-radius-pill` |
| 纸墨 | `--ek-paper/raised/soft/hover`、`--ek-ink/ink-2/ink-3/faint`、`--ek-line/line-strong` |
| 强调 / 状态 | `--ek-accent/accent-soft/on-accent/focus`、`--ek-clay/success/warning/danger`（各带 `-soft`） |
| 纸墨阴影 / 圆角 | `--ek-shadow`、`--ek-shadow-hover`、`--ek-radius-sm/base/lg/xl`（6/10/12/16） |
| 字号 | `--sr-font-xs/sm/md/lg/xl/xxl` |
| 字重 | `--sr-weight-regular/medium/semibold`（400/500/600） |
| 行高 | `--sr-line-tight/normal`（1.25/1.5） |
| 文本 | `--sr-text-1/2/3`（主/次/弱）；`--sr-muted` 类 |
| 强调/危险 | `--interactive-accent`、`--sr-on-accent`、`--sr-danger`、`--sr-danger-bg` |
| 边框 | `--sr-border`、`--sr-border-color` |
| 阴影 | `--sr-shadow-1/2/3` |
| 控件尺寸 | `--sr-control-sm/md`（24/32） |

### 允许的通用类

`.sr-card`（`.is-flat` / `.is-raised`）、`.sr-card-title`、`.sr-card-meta`、`.sr-card-body`
`.sr-btn`（`.is-primary` / `.is-secondary` / `.is-ghost` / `.is-danger` / `.is-icon`）
`.sr-input`、`.sr-empty`、`.sr-chip`（`.is-active`）
`.sr-kpi`、`.sr-kpi-value`、`.sr-kpi-label`
`.sr-title`、`.sr-subtitle`、`.sr-muted`、`.sr-divider`
`.sr-row`、`.sr-stack`、`.sr-spacer`、`.sr-num`（等宽数字）

`ek-*`（纸墨审美层，见 `UI_AESTHETIC.md`）：`.ek-card`（`.is-soft` / `.is-hover`）、`.ek-card-head`、`.ek-card-body`、`.ek-kicker`、`.ek-title`、`.ek-meta`、`.ek-value`、`.ek-icon`、`.ek-cta`、`.ek-list` / `.ek-row` / `.ek-row-main` / `.ek-row-meta`、`.ek-empty`、`.ek-skeleton` / `.ek-skeleton-line`、`.ek-badge`（`.is-accent` / `.is-clay` / `.is-success` / `.is-warning` / `.is-danger`）、`.ek-grid`

### 硬性规则

- **禁止**在 `api.css()` 里写 `px` 数值、`#hex`、`rgb()/hsl()`、`box-shadow` 字面值；一律用上表 token / 通用类。例外：`0`、`100%`、`1fr` 等结构值，以及阴影里的 `hsla(0,0%,0%,.2)` 已在 token 中。
- **禁止**覆盖/重定义内核类（`.sr-card`、`.sr-btn` 等）与 `--sr-*` token；只在自己的命名空间（如 `.my-widget-*`）里加样式。
- **一个主操作**：同一屏最多一个 `.sr-btn.is-primary`；其余用 secondary/ghost。
- **两档字重**：400/500 与 600；UI 文本不低于 400。
- **三级文本**：主/次/弱，不要自己发明灰色。
- **一屏一个强调色**：饱和色只做强调；其余用 `--ek-ink-*` 层级。状态色必须同时有文字说明。
- **组间距 > 组内间距**（例如 `.sr-stack` 的 gap 大于行内 gap）。
- 数字用 `.sr-num` / `font-variant-numeric: tabular-nums`；表头大写+字距；空状态用 `.sr-empty` 作为功能的一部分。
- 不要给彩色底放灰字（改用同色系深色），不要把颜色作为唯一信号。

### 迁移示例

```js
// ❌ 旧写法
api.css(`.my-row{padding:6px 8px;border-radius:8px;background:#f5f5f5;color:#666}`);
btn.createEl('button', { text: '保存' });

// ✅ 新写法
api.css(`.my-row{display:flex;gap:var(--sr-space-2);padding:var(--sr-space-2);border-radius:var(--sr-radius-sm);background:var(--background-secondary)}`);
const row = el.createDiv({ cls: 'sr-row my-row' });
row.createEl('button', { cls: 'sr-btn is-primary', text: '保存' });
```

> 现有示例模板（`pomodoro` / `counter` / `checklist`）已按本规范重写，可直接作为范式。

## 布局与操作（主区 / 侧栏）

入口都在**视图头**（和 Obsidian 原生 ⋮ 平齐）：`+` 添加/新建 widget、`▦` 整理布局（一次性）、`🔒` 锁定画布、`⊞` 新建空间、`⇅` 切换空间（小列表）。

- `+` 弹窗：列出未上画布的 widget；顶部「＋ 新建 widget…」输入名字即可**自动生成脚本** `spaces/<空间>/widgets/<名字>.js` 并上画布。

**主区**（自由网格画布）：

- 拖拽换位（松手吸附网格）、右下角缩放、碰撞避让。
- 点 `▦` **整理布局**：一次性按「上→下、左→右、行内自适应宽度、行高自适应」排满。
- 首次无布局时自动按填充算法排布一次。
- widget 工具条与名字**悬停才显示**；**拖动柄居中**，右侧按钮为「移到侧栏 / 删除」；点名字可重命名；点空间名（视图标题）可改空间名。
- 🗑 删除仅从画布移除（文件保留，可再从 `+` 加回）。
- 拖到**窗口右缘**即可放入侧栏（未打开会自动打开）。

**侧栏 = 条件绑定**：侧栏 widget 不再属于某个空间，而是绑定**显示条件**（空间/文件/文件夹/webview，多条件 OR，空=总是）——中央视图满足条件时才显示。匹配到多个时，**视图头图标按钮**切换（图标取 widget 的 `icon`）。绑定在**主区视图头「侧栏绑定管理」按钮**里统一增删/编辑（标签页右键也有）。卡片铺满所在侧栏面板，声明 `aspect` 的按比例撑满。**停靠位置**（左 / 左上 / 左下 / 右 / 右上 / 右下）在「侧栏绑定管理」里按 widget 单独设置，或视图头右键 →「停靠到：…」。左/右 = 与文件列表同一 tab 行的普通面板；四角 = 独立上下分栏面板，可同时存在、互不干扰。
主区视图头有「**打开侧边栏空间**」按钮；把卡片拖到右缘或用「移到侧栏」会自动打开侧栏。

### 固定比例（`aspect`）

默认导出里可写 `aspect`（宽高比 w/h，网格单位）：

```js
export default { id: 'board', aspect: 4 / 3, icon: 'layout-dashboard', mount(el, api) { /* ... */ } };
```

- **整理布局**只做**等比例缩放**，不改变比例；用户手动拖拽/缩放可改变比例（之后整理会保留新比例）。
- 侧栏里声明了 `aspect` 的 widget 会按比例撑满。侧栏切换按钮用 `icon`（Lucide 名）。

### 组件设置面板（`renderSettings`）

默认导出里可写可选的 `renderSettings(container, ctx)`：声明后，卡片工具条会出现**齿轮按钮**（主区/侧栏），点开即渲染这个设置面板。

```js
export default {
  id: 'counter',
  name: '计数器',              // 显示名（缺省用 meta.names[id] 或 id）
  icon: 'hash',
  mount(el, api) {
    el.setText('count = ' + api.settings.get('count', 0));
  },
  renderSettings(container, ctx) {
    const input = container.createEl('input');
    input.value = String(ctx.get('count', 0));
    input.addEventListener('change', () => void ctx.set('count', Number(input.value)));
  },
};
```

- `ctx.get(key, default)` / `ctx.set(key, value)`：读写本 widget 的配置，**与 `api.settings` 同一分区**（主区 `space:<空间>#<id>`，侧栏 `sidebar:<id>`，内嵌 `codeblock:<路径>#<id>`）。
- `ctx.rerender()`：让本 widget 重新渲染（关闭设置面板时会自动重渲染一次）。
- 没写 `renderSettings` 的 widget 不显示齿轮。

### 声明式呼出（`surfaces`）

```js
export default {
  id: 'quick-memo',
  surfaces: {
    command: { name: '快速记录' },                 // 命令（可绑快捷键）
    ribbon: { icon: 'pencil', title: '快速记录' },  // 左侧 Ribbon
    modal: { title: '快速记录', width: 420 },       // 原生模态框
  },
  mount(el, api) { /* 与普通 widget 相同 */ },
  unmount() { /* 模态框关闭时自动调用 */ },
};
```

- 命令 / Ribbon 由内核在启动与 widget 文件变化时自动注册/注销；**widget 必须在某个空间里**声明才会注册（模板本身不注册）。
- **快捷呼出**：空间卡片工具条「呼出设置」→ 打开方式（模态框/标签页/独立窗口）+ 录制快捷键；保存后可用快捷键呼出；左侧面板只有一个「快捷呼出」按钮，悬停列出所有已绑定组件（缩略图+空间+快捷键），点其中一个打开。
- **不写 surfaces/快捷键也能用**：命令面板「以模态框打开组件… / 以独立窗口打开组件…」、模板仓库「以模态框预览」。
- 示例模板：`home/widget-templates/quick-memo.js`（复制进空间后会出现命令与 Ribbon）。
- 模态框是原生 `Modal`（移动端自动全屏/底部滑出），挂载/卸载与 EffectScope 自动清理。
- 模态框 / Pop-out 与同 id 的空间组件**共享 `space:<空间>#<id>` 数据分区**。
- `surfaces.floating` 用 Obsidian 1.13+ 的独立系统窗口打开；模块与 `api.css` 会注入到该窗口的 realm；系统 × 关闭会调用 `unmount` 并释放 scope。

### 后台服务（`surfaces.background`）

```js
export default {
  id: 'auto-tagger',
  surfaces: { background: true },
  mount(el, api) {
    // el 是隐藏 div；只跑逻辑，不渲染
    const timer = setInterval(() => {
      api.bus.emit('service:status', { id: 'auto-tagger', lastRun: Date.now() });
    }, 60000);
    api.effect(() => clearInterval(timer));
  },
};
```

- 插件启动/文件变化时挂载；**不随空间切换卸载**；热重载先停旧再起新。
- 用 `api.effect` 管定时器；`api.bus.emit('service:status', …)` 广播；监听 `service:force-sync` 做手动触发。
- 其他插件也可 `api.registerWidget({ id, surfaces:{background:true}, mount }, '插件名')` 注册外部服务。
- 管理面板：命令「打开后台服务」，或「打开 system 空间」→ 高级设置 →「后台服务」标签页；面板由 `home/system/widgets/services.js` 渲染，含表格、搜索、自动刷新、启动/停止/重启、自启动开关和详情。模态框尺寸可在高级设置 →「系统」标签页用滑块调节，下次打开生效。
- 自启动覆盖：`home/system/services.json`（`{ "id": { "autostart": false } }`）；手动启停仅当前会话，重载后按该配置恢复。

### 本地 Agent（`api.agent`）

```js
const tags = await api.agent.quick('你是标签分类器，只返回 JSON。', text, { json: true });
const note = await api.agent.runTool('readCurrentNote');
await api.agent.runTool('appendToNote', { path: 'inbox/新.md', text: '\n- 新条目' });
const best = await api.agent.runTool('findBestMatch', { query: '旅行', candidates: ['旅行', '工作'] });
```

- 先到 设置 → 空间运行时 填 **API 密钥**；Base URL / 模型在「打开 system 空间 → 高级设置 → AI」。
- 内置工具：`readCurrentNote` / `appendToNote` / `findBestMatch`；`await api.agent.tools()` 查看全部。

完整循环（工具调用 + 切面 + 上下文压缩）：

```js
const result = await api.agent.run({
  system: '你是库内助手，回答前先读当前笔记。',
  text: '总结这篇笔记，并追加一行结论。',
  tools: ['readCurrentNote', 'appendToNote'], // 省略 = 全部工具
  maxSteps: 8,
  tokenBudget: 28000,
  stream: true,
});
// { content, messages, toolCalls, usage?, stopped: 'done' | 'max-steps' }
```

切面与注册表（都返回注销函数，widget 卸载时自动清理）：

```js
// 拦截危险工具调用（让模型转而申请授权）。
api.agent.registerHook('onToolCall', (event) => {
  if (event.name === 'appendToNote') return { block: true, message: '需要用户确认后才能写入' };
});

// 超长工具结果落盘，只给模型留指针。
api.agent.registerHook('onToolResult', (event, result) => {
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  return text && text.length > 4000 ? api.agent.utils.toFilePointer(text, { name: event.name }) : result;
});

// 自己接管压缩（默认没有切面时只告警，不截断）。
api.agent.registerHook('onCompactNeeded', (messages) => {
  const kept = messages.slice(-8);
  return [{ role: 'system', content: '更早的对话已压缩。' }, ...kept];
});

// 临时工具 / 技能组 / 替换网络层。
const off = api.agent.registerTool({
  name: 'wordCount', description: '统计当前笔记字数',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async run(app) {
    const file = app.workspace.getActiveFile();
    return file ? (await app.vault.cachedRead(file)).length : 0;
  },
});
api.agent.registerSkillGroup({ name: 'writing', tools: ['wordCount', 'readCurrentNote'] });
api.agent.registerProvider({
  name: 'local',
  async chat(request) { return { content: await myLocalModel(request.messages) }; },
});
```

- `utils`：`estimateTokens(textOrMessages)`、`trimText(text, maxLines)`、`toFilePointer(text)` → `{ path, preview, chars }`（写入 `home/system/data/agent-cache/`）。
- 需要长期生效的策略写在 `home/lib/agent.js` 的 `registerAgent(runtime)` 里；widget 里的注册随 widget 卸载失效。
- 自定义工具放 `home/lib/agent-tools/*.js`，无需改插件：

```js
// home/lib/agent-tools/word-count.js
export default {
  name: 'wordCount',
  description: '统计当前笔记字数',
  async run(app) {
    const file = app.workspace.getActiveFile();
    if (!file) return 0;
    return (await app.vault.cachedRead(file)).length;
  },
};
```

```js
const tools = await api.agent.tools();      // ['readCurrentNote', ..., 'wordCount']
const n = await api.agent.runTool('wordCount');
```

需要让用户确认时，用自带工具 `askApproval`（单选 / 多选 / 填空，可多题）：

```js
const res = await api.agent.runTool('askApproval', {
  title: '清理确认',
  description: '请选择范围，确认后立即执行。',
  questions: [
    { id: 'scope', label: '清理范围', type: 'single', required: true, options: ['30 天前', '全部'] },
    { id: 'keep', label: '保留标签', type: 'multi', options: ['任务', '日记'] },
    { id: 'note', label: '备注', type: 'text', multiline: true },
  ],
});
if (res.ok) console.log(res.answers); // { scope: '30 天前', keep: ['任务'], note: '' }
```

- 返回 `{ ok: true, answers }`；取消 / Esc / 关闭返回 `{ ok: false, cancelled: true }`。实现见 `home/lib/agent-tools/askApproval.js`。
- **工具只拿到 `app`**，没有 widget `api`（因此没有 `api.system.showModal`）；要弹自己的 UI，按 `askApproval.js` 的方式建 DOM 覆盖层。

### 有状态 Vault Agent（`home/lib/agent/`）

不想自己拼提示词、管会话的话，直接用现成 harness（pi 式）：

```js
import { createVaultAgent } from 'lib/agent/index.js';

const agent = createVaultAgent(api, {
  tools: ['readFile', 'writeFile', 'searchFiles', 'readCurrentNote'],
  maxSteps: 12,
  keepRecentTokens: 12000,
  compactionModel: '',      // 摘要用便宜模型；空 = 主模型
  autoCompactRatio: 0.6,    // 空闲用量超过预算 60% 时后台压缩
  autoCompactKeepTokens: 8000,
});

const off = agent.subscribe((e) => {
  // session / turn-start / chunk / tool-start / tool-end / tool-cache / prune
  // dedupe / nudge / compaction / queued / followup-queued / steer-queued / steer-applied / turn-end / error / abort
  if (e.type === 'chunk') renderChunk(e.text);
});

await agent.newSession();                 // 或 await agent.open(id)
const res = await agent.prompt('/zhengli'); // `/命令 参数` 自动展开 .claude/commands/<命令>.md
agent.steer('优先处理 inbox');            // 运行中插话，下一请求以 `[插话] …` 追加
agent.followUp('处理完再总结');           // 本轮结束后续跑
agent.abort();                            // 中止并清空队列
await agent.compact('关注未完成的修复');   // 手动压缩（空闲时），可指定摘要重点

agent.messages; agent.summary; agent.busy; agent.session;
await agent.sessions(); await agent.skills(); await agent.templates(); await agent.tools();
```

- 系统提示自动组装：角色 + 工具清单 + 规则 + `AGENTS.md` / `.claude/CLAUDE.md` + 技能列表（只给 `name/description/location`，命中后由模型 `readFile`）+ 环境（日期、活动文件、cwd、会话原文路径）。
- 会话落盘 `home/system/data/agent-sessions/<id>.jsonl`（`meta/message/title/snapshot/compaction`），`open(id)` 回放；标题取首条用户消息。
- 上下文按三层处理：
  - `onRequest` 里先做**两级本地淘汰**：估算超过预算 55% 时省略较早的大工具结果，超过 72% 时连小结果也省略；最近两步保留，不调模型，事件里会看到 `prune`。
  - 同一轮里同工具同参数、结果逐字相同的后续结果换成 `[与上次相同]`（事件 `dedupe`）；同签名连续调用 3 次时，最后一条结果会补一句换方法提示（事件 `nudge`）。
  - `onCompactNeeded` 生成结构化摘要放回，保留最近尾巴且不切断工具结果与它的调用；摘要跟随对话语言、保留精确路径/命令/版本，附最近改动文件路径，并回放落在压缩区的最后一条用户指令。
  - 一轮结束后若估算用量仍超过 `autoCompactRatio`，在后台**空闲预压缩**，用户不等待。
- 工具结果超过 8000 字符会落盘为头尾节选指针（`home/system/data/agent-cache/`）；`readFile` 大文件默认只回头 90 行与尾 30 行（预览低于落盘阈值，Markdown 附章节索引），`searchFiles` 按文件归组、默认每个文件最多 10 处（`perFile` 可调）。
- 会话原文不会因压缩删除：系统提示带「会话原文」路径，`agent.history()` 返回原始事件；需要早期内容时直接 `readFile` 该 JSONL。
- **切面已由 `home/lib/agent.js#registerAgent` 全局安装**，widget 里不要重复装 `onRequest/onToolResult/onCompactNeeded`；`off()` 只注销自己的订阅。

### 系统 UI / 弹窗（`api.system`）

```js
api.system.showModal({
  title: '我的面板',
  width: 520,
  render(el, modal) {
    el.createEl('p', { text: '内容由外部组件渲染' });
    const btn = el.createEl('button', { cls: 'sr-btn is-primary', text: '关闭' });
    btn.addEventListener('click', () => modal.close());
  },
});

const ok = await api.system.requestPermission({ title: '确认', body: '继续？' });
if (ok) { /* ... */ }
```

- 业务面板（状态/后台服务/高级设置）默认在 `home/system/widgets/`，缺失会自动补默认实现。
- `api.system.settings.get()/patch()` 读写插件级设置；`api.system.services.*` 查看后台服务。
- `api.templates.*`：模板列表、未收录扫描、收录（冲突可覆盖/另存为）、插入、加入主区/侧栏（位置 6 选 1）；system 组件会被自动过滤。
- 设置 UI 复用：`home/system/components/*.js` 导出 `renderX(container, api)`；`home/system/widgets/*.js` 是独立外壳（`surfaces.modal + command`）。外壳声明 `meta.settings` 后，`advanced-settings.js` 自动生成 Tab，「系统设置」Ribbon 按钮自动生成悬浮列表；新增设置项不需要改内核或容器。
- 需要自定义分组按钮时：`api.system.registerRibbonButton({ icon, title, callback })`，返回 `{ el, dispose }`；背景服务里配合 `api.effect` 清理。外部插件可用 `SpaceRuntimeHostApi.registerRibbonButton(...)`。

### 瞬时状态与自动刷新（`liveRefresh`）

内核在**外部数据变化 / 返回空间视图**时会做一次**非破坏式刷新**（去抖 800ms，输入框聚焦时顺延）。默认会**重挂** widget 以读到最新数据；但若你的 widget 有**内部瞬时状态**（表格排序、搜索、滚动位置、未提交的输入……），重挂会丢状态。

```js
export default {
  id: 'bitable',
  liveRefresh: false,   // 不参与自动重挂；自己按需刷新
  mount(el, api) { /* ... */ },
};
```

- 默认 `true` → 会被自动重挂（适合纯展示、无本地状态的 widget）。
- 设 `false` → 自动刷新**跳过**它，DOM 原样保留；需要时自己监听 `api.events` / `api.bus` 刷新内部数据。
- **`home/**` 内自己的写盘不会触发全局刷新**（避免「写数据→被重挂」自毁）；状态建议放 `api.settings`。

### 组件缺失 / 加载失败

引用的 widget 找不到脚本时（侧栏绑定指向已删除的组件、笔记代码块写了当前空间不存在的 `id`），会显示**占位卡**而不是报错——**绑定与配置仍保留**，把同名 `.js` 放回对应空间即可恢复。真正的加载/运行错误仍显示错误卡与堆栈。

widget 本身**不需要关心布局**：它只拿到一个给定尺寸的容器 `el`。

## 常用片段
### 持久化

```js
const count = api.settings.get('count', 0);
api.settings.set('count', count + 1);
```

### 监听事件（自动清理）

```js
api.events.on('modify', (file) => {
  if (file.path.endsWith('.md')) console.log('changed', file.path);
});
```

### 定时器（自动清理）

```js
const id = window.setInterval(tick, 1000);
api.effect(() => window.clearInterval(id));
```

### 注入样式

```js
api.css(`.hello-title { color: var(--sr-space-accent, var(--text-accent)); }`);
```

### 导航

```js
api.navigate('work');
```

### 调用第三方插件

```js
const dataview = api.getPlugin('dataview');
if (dataview) { /* 使用 dataview API */ }
```

### 限定查询范围（读 state）

```js
const paths = api.state.indexPaths ?? [];
// 只在这些路径内查询，而不是索引全库
```

### 读取 / 切换状态

```js
api.states.list();        // [{ id, title, icon, appliesTo }]
api.states.current();     // 当前状态 id 或 null
api.states.apply('focus');
```

### 复用 vault 内模块

```js
import { formatDate } from 'lib/utils.js';        // 相对 home 根
import { tag } from '../../../lib/helpers.js';    // 相对路径（依赖会递归解析）
api.import('lib/utils.js');                        // 运行时按需加载
```

### 注册命令 / ribbon / 视图

```js
api.register.command({ id: 'hi', name: '打个招呼', callback: () => console.log('hi') });
api.register.ribbon({ icon: 'star', title: '我的按钮', callback: () => {} });
api.register.viewType({ type: 'myview', name: '我的视图', creator: (leaf) => new MyView(leaf) });
// widget 卸载时全部自动注销
```

### 感知宿主尺寸（别写魔数）

```js
const g = api.host.grid;      // 主区：{ cols, unitW, unitH, x, y, w, h, viewportW, viewportH }；非主区 null
if (g) el.createEl('div', { text: `${g.cols}列 ${g.unitW}x${g.unitH}px，我在 (${g.x},${g.y}) ${g.w}x${g.h}` });
api.host.onResize(() => { /* 尺寸变了，重排 */ });
api.host.onLayout(() => { /* 被我/他人移动、整理、缩放 */ });
```

### 语义色（结构色只用 --sr-*）

```js
api.css('.card { background: var(--sr-surface); border: 1px solid var(--sr-divider); color: var(--sr-text); }');
// 数据色/装饰色请用字面值，别借 --sr-*（它只保证跟随主题，不保证选对色）
```

### 渲染 markdown / 图标（免 require）

```js
await api.render.markdown(el, '**粗体** 与列表\n- a\n- b', api.app.workspace.getActiveFile()?.path);
const ic = el.createSpan(); api.render.icon(ic, 'star');   // Lucide id；未知名显示 '?'
const safe = api.render.sanitize('<b>x</b>');
```
> `render.markdown` 已自动加 `.markdown-rendered`；图标名用 **Lucide id**（`home` 实为 `house`、`more` 实为 `ellipsis` 等，可在状态编辑器图标网格里确认）。
> 渲染出的**内部链接（`[[双链]]`）已自动接管点击**（含 ctrl/cmd 点击新标签），无需自己绑定。

### 打开文件 / 文件夹（`api.open`）

```js
// 列表项点击跳转：普通点=当前标签；ctrl/cmd 点=新标签
row.addEventListener('click', (e) => void api.open(item.path, { event: e, line: 12 }));
await api.open('笔记/目录/某文件.md');     // 文件夹 → 在文件浏览器里定位；不存在 → 提示
```

### 日记助手（`api.daily`）

```js
const path = await api.daily.getOrCreate('2026-10-01');  // 不存在则按核心 Daily Notes 模板创建
const found = api.daily.find(new Date());                 // 只查，返回路径或 null
```

> 跟随核心 **Daily Notes** 插件的目录 / 日期格式 / 模板设置；缺文件时自动建目录并套模板。日记类 widget 不用再写死「日记/…」路径。

### 跨 widget 通信（api.bus）

```js
api.bus.on('memo:changed', (n) => { /* 刷新 */ });
api.bus.emit('memo:changed', { count: 3 });
```

### 申请格子尺寸 / 整页应用

```js
const ok = await api.requestSize(6, 3);              // 仅主区；可能失败
await api.requestSize({ fill: true });               // 填满可视高度
await api.requestSize({ x: 0, y: 0, w: 12 });        // 移动 + 变宽
// 成功后由 api.host.onResize / onLayout 通知

// 整页类应用：默认导出加 chrome:false → 去外框/圆角/工具条
// export default { id:'app', chrome:false, mount(el, api){...} }
```

> UI：卡片工具条右侧有「**移动到其他空间**」按钮（弹出空间列表）；侧栏卡片同样有。
> 布局间距（组件间距 / 画布四周间距 / 工具条显示延迟）可在视图头 `调节间距` 按钮或「打开 system 空间 → 高级设置 → 布局」调。

状态在**状态管理**（命令「打开状态管理」/ 视图头 `layers` 图标 / 高级设置 →「状态管理」标签页）里管理；面板由 `home/system/widgets/states.js` 渲染，
列表可应用/新建/删除，编辑器是完整 `StateDefinition` 的 JSON（可见性、主题、CSS 变量、snippet、工作区布局、插件启停）。

## 新增一个空间

在 `home/spaces/` 下建目录：

```json
// home/spaces/project-a/space.json
{ "title": "项目 A", "icon": "folder", "parent": "work", "children": [], "recommendedState": "work" }
```

再把 widget 放进 `home/spaces/project-a/widgets/`，用 `api.navigate('project-a')` 跳转。
状态不再写在空间里——改到 `home/states/` 下新建状态定义。

## 完整示例：space-nav（已在各空间内置）

```js
export default {
  id: 'space-nav',
  mount(el, api) {
    el.addClass('space-nav');
    el.createEl('div', { cls: 'space-nav-current', text: '当前空间：' + api.currentSpace() });
    const row = el.createEl('div', { cls: 'space-nav-row' });
    ['home', 'work', 'weekly'].forEach((id) => {
      const btn = row.createEl('button', { cls: 'space-nav-btn', text: id });
      if (id === api.currentSpace()) btn.addClass('is-active');
      btn.onclick = () => api.navigate(id);
    });
  },
};
```

## 调试

```bash
obsidian plugin:reload id=space-runtime
obsidian dev:errors
obsidian dev:console level=error
obsidian dev:dom selector=".sr-widget" text
obsidian dev:screenshot path=.screenshots/latest.png
```
