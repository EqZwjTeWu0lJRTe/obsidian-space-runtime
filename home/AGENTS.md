# AGENTS.md — 给 AI Agent 的 widget 开发交接说明

> 你在一个**已装好的 Obsidian「空间运行时」**里写 widget。内核稳定、契约固定；
> **你只写 `home/` 下的内容，不要改内核源码。**
> **架构与流程图索引：`home/ARCHITECTURE.md`（开工先查图）**；机器可读契约：`home/widget-api.d.ts`；
> 权威契约：`home/KERNEL.md`；指南：`home/WIDGET_GUIDE.md`；
> 流程与验收：`home/WIDGET_WORKFLOW.md`；**UI 审美基线：`home/UI_AESTHETIC.md`**。

## 0. 先查图，后看码（强制）

1. 接任务先读 `home/ARCHITECTURE.md`，按图索引选中 1–2 张图，定位模块与上下游。
   **快速通道**：已有明确文件、报错行号或编辑器选区时直接读该文件；只有模块边界 / 上下游不清楚时才先查图。
2. 从图中标注的 1–2 个文件开始，可顺着直接 import 继续读（每多读一个文件要能指回图上的边）；**禁止全库遍历**。定位不到时先说明卡点再扩大范围，不要默默翻全库。
3. 只有**结构变化**（模块边界、调用方向、文件路径、关键导出）才必须改图；只改实现细节时核对图仍准确，把主题文件 `verified` 更新到当天。
4. 需偏离现有图时：先报告、更新 `home/architecture/` 的 Mermaid 与 `manifest.json`、经确认后再改代码；图未覆盖时先补图。
5. 图超过 30 天或引用文件在 `verified` 后被改过时，先核对代码再相信图。
6. 改完跑 `node home/tests/architecture/check.mjs`，FAIL 清零；细节见 `ARCHITECTURE.md` 的「工程化检查」。

## 1. 铁律

- **不改内核**。任何需求先问：能否在 `home/` 层解决？能就别碰内核。
- widget 是 **vault 内的纯 JS（ES module）**：不用 TypeScript、不经过构建。
- **不用 Node**：`require` / `fs` / `path` / `process` 一律禁止（手机端不支持）。
- 用 `api.*`；**不要**直接 `app.workspace.on(...)`（用 `api.events.on`）。
- **禁止 lookbehind 正则**（`(?<=` / `(?<!`，iOS<16.4 崩）。
- 不用 `eval` / `new Function`。
- 定时器 / 观察者 / DOM 用 `api.effect(() => ...)` 清理；事件用 `api.events`。

## 2. 放哪里（vault 路径，均相对 vault 根）

| 产出 | 路径 |
|---|---|
| 新 widget | `home/spaces/<空间>/widgets/<id>.js` |
| 新空间 | `home/spaces/<id>/`（`space.json` + `widgets/`） |
| 新状态 | `home/states/<id>.json` |
| 共享模块（可被 import） | `home/lib/*.js` |
| 全局样式 | `home/styles.css`（保存即热重载） |

## 3. 契约骨架

```js
export default {
  id: 'my-widget',            // 建议与文件名一致
  mount(el, api) {
    // el：干净的 DOM 容器；api：见 home/widget-api.d.ts
  },
  unmount() {
    // 可选；api 注册的副作用会自动清理，只有手动资源才写这里
  },
};
```

## 4. api 速查（完整签名见 `home/widget-api.d.ts`）

| 你要做的 | 用 |
|---|---|
| 任意 Obsidian 能力 | `api.app`（逃生舱） |
| 别的插件 | `api.getPlugin('dataview')` → 实例或 null |
| 监听事件 | `api.events.on('modify', cb)`（vault/workspace/metadataCache） |
| 持久化 | `api.settings.get(key, def)` / `api.settings.set(key, val)` |
| 清理副作用 | `api.effect(() => clearInterval(id))` |
| 注入样式 | `api.css('.x{...}')` |
| 切空间 | `api.navigate('work')` / `api.currentSpace()` |
| 读当前状态 | `api.state.indexPaths` 等（只读） |
| 状态管理 | `api.states.list() / .apply(id) / .current()` |
| 感知宿主尺寸 | `api.host.type/width/height` + `api.host.onResize(cb)` |
| 结构色 | `--sr-surface / --sr-divider / --sr-text / --sr-accent` 等 |
| 跨 widget 通信 | `api.bus.emit/on`（同空间） |
| 申请格子尺寸 | `await api.requestSize(w, h)`（仅主区，可能 false） |
| 按需加载模块 | `api.import('lib/utils.js')` |
| 注册命令/ribbon/视图 | `api.register.command/ribbon/viewType`（卸载自动注销） |
| 复用 vault 模块 | `import { x } from 'lib/utils.js'`（静态 import 自动解析） |

## 5. 黄金示例

```js
import { elide } from 'lib/utils.js';   // 可直接 import vault 内模块

export default {
  id: 'todo',
  mount(el, api) {
    el.createEl('h4', { text: '待办 · ' + api.currentSpace() });
    const items = api.settings.get('items', []);
    const list = el.createEl('ul');

    const render = () => {
      list.empty();
      items.forEach((text, i) => {
        const li = list.createEl('li', { text: elide(text) });
        li.onclick = () => { items.splice(i, 1); void api.settings.set('items', items); render(); };
      });
    };
    render();

    const input = el.createEl('input', { attr: { placeholder: '回车添加…' } });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      items.push(input.value.trim());
      input.value = '';
      void api.settings.set('items', items);
      render();
    });

    // 需要的话：随文件变化刷新
    api.events.on('modify', () => { /* ... */ });

    // 需要的话：定时器（自动清理）
    const timer = window.setInterval(() => {}, 60000);
    api.effect(() => window.clearInterval(timer));
  },
};
```

## 6. 模块复用与宿主注册

```js
// 复用：相对 home 根，或相对路径（依赖会被递归解析，含热重载）
import { formatDate } from 'lib/utils.js';
import { tag } from '../../../lib/helpers.js';
const mod = await api.import('lib/utils.js');   // 运行时按需加载

// 注册（卸载自动注销；命令 id 自动加前缀，重名报错；不提供默认快捷键）
api.register.command({ id: 'hi', name: '打招呼', callback: () => {} });
api.register.ribbon({ icon: 'star', title: '我的按钮', callback: () => {} });
api.register.viewType({ type: 'myview', name: '我的视图', creator: (leaf) => /* 返回 View */ });
```

## 7. DoD 检查清单（写完自检）

- [ ] 默认导出含 `id` 与 `mount(el, api)`，文件名与 id 一致
- [ ] 不用 Node、不直接 `app.workspace.on`、无 lookbehind、无 eval
- [ ] **不写魔数尺寸**，用 `api.host.width/height` + `onResize`
- [ ] **结构色只用 `--sr-*`**，不直接依赖主题变量
- [ ] **跨 widget 通信用 `api.bus`**，不用 `document` 自定义事件
- [ ] **尺寸变更用 `api.requestSize`**，不直接写 `space.json`；处理 `false` 返回
- [ ] 定时器/观察者/DOM 副作用都登记到 `api.effect`
- [ ] 交互状态用 `api.settings`（或说明为何不用）
- [ ] 读取状态只用 `api.state`（只读），不试图改写
- [ ] 命令/ribbon/视图用 `api.register.*`
- [ ] 跑过 doctor（见下）无告警，`dev:errors` 无报错

## 8. 反模式（内置静态检查会告警）

`require(` · Node 内置 import · lookbehind 正则 · 直接 `app.workspace.on(` · `eval`/`new Function`
· 未清理的 `setInterval/setTimeout` · 直接访问 `.plugins.plugins[`。

## 8b. 运行时能力（务必使用）

- **别写魔数尺寸** → `api.host.type/width/height` + `api.host.onResize(cb)`；主区还有 `api.host.grid`（`cols/unitW/unitH/x/y/w/h/viewportW/viewportH`）与 `api.host.onLayout(cb)`。
- **结构色只用 `--sr-*`**：`--sr-surface / --sr-surface-hover / --sr-divider / --sr-text / --sr-text-muted / --sr-accent`（数据色/装饰色用字面值）。
- **跨 widget 通信** → `api.bus.emit/on`（同空间；事件名加前缀如 `memo:changed`）。
- **申请格子尺寸** → `await api.requestSize(w, h)` 或 `requestSize({ w,h,x,y,fill })`（仅主区，可能 `false`，要处理）；**不要手写 `space.json`**。
- **渲染 markdown/图标** → `api.render.markdown/icon/sanitize`；**不要 `require('obsidian')`**。
- **整页应用** → 默认导出加 `chrome: false`（去外框/圆角/工具条）。
- **固定比例** → 默认导出可写 `aspect`（w/h）；整理只等比例缩放、不改变比例（用户拖拽可改）。
- **移动 widget 到别的空间** → 卡片工具条的「移动到其他空间」按钮（或用 `api` 流程）。
- **侧栏**按**显示条件**绑定（与空间解耦）：条件可为 空间/文件/文件夹/webview（多条件 OR，空=总是）；中央视图满足才显示；匹配多个时视图头图标切换；卡片工具条「绑定条件」编辑；标签页右键也可添加/切换。

## 9. 迭代与验证（命令）

```bash
# 改 home/ 下任何文件 → 自动热重载，无需重启插件
# 检查运行时错误：
obsidian dev:errors
# 看日志：
obsidian dev:console level=error
# 校验 DOM（用 sr- 前缀选择器）：
obsidian dev:dom selector=".sr-host-main .sr-widget" attr=data-sr-widget-id
# 运行任意 JS：
obsidian eval code="app.plugins.plugins['space-runtime'].listStates().length"
# 截图：
obsidian dev:screenshot path=.screenshots/latest.png
```

- **静态检查**：命令面板「**检查 widget（静态）**」（`space-runtime:widget-doctor`）列出所有含反模式的脚本；有告警的卡片左上角会出现 ⚠ 角标（悬停看详情）。
- **仅当改了内核**（本仓库 `src/`）才需要 `npm run build` 并 `obsidian plugin:reload id=space-runtime`。

## 10. 常见任务

- **加一个 widget**：写 `home/spaces/<空间>/widgets/<id>.js` → 主区视图头 `+` → 「＋ 新建 widget…」或直接热重载后布局里就会出现。
- **加一个空间**：视图头 `⊞ 新建空间`（或建 `home/spaces/<id>/` 目录）。
- **加一个状态**：状态面板（视图头 `layers`）→「新建状态」，或写 `home/states/<id>.json`。
- **抽公共逻辑**：放 `home/lib/*.js`，别的 widget `import` 它。
