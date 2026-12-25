---
date: 2026-10-27
updated: 2026-10-27
verified: 2026-10-27
tags:
  - architecture
  - mermaid
permalink: home/architecture/render
---

# 渲染 · 加载 / 挂载 / 导航 / 扩展面

> 索引：[[home/ARCHITECTURE]]。本文件只放 4 张图，按需读取。

## 图 4 · 模块解析（SpaceLoader）

```mermaid
flowchart TD
    A["WidgetHost.mountFile(file)"] --> B["loader.importWidget(file)"]
    B --> C{"模块缓存命中?"}
    C -->|是| D["返回缓存的 module"]
    C -->|否| E["adapter.read 读取源码"]
    E --> F["analyzeWidget<br/>静态检查 id 与契约"]
    F --> G["buildModule<br/>递归重写 import → Blob URL"]
    G --> H{"循环依赖?"}
    H -->|是| I["记录错误 → 错误卡片"]
    H -->|否| J["importViaScript(blob)"]
    J --> K["按窗口 realm 缓存 module"]
    K --> D
    D --> L["返回 widget 定义"]
```

**关键约束**

- 缓存按 **窗口 realm** 隔离，popout 不会串模块。
- `lib/**` 用 `invalidateAll`；单个 widget 用 `invalidate(path)`。
- 源码里的 `from '…'` 也会被文本重写，生成含 import 的字符串时必须拆字面量拼。

---

## 图 5 · Widget 挂载与刷新

```mermaid
flowchart TD
    A["view / sidebar / popout.rerender<br/>codeblock.render"] --> B["WidgetHost.render<br/>renderChain 串行执行"]
    B --> C["doRender：读取 space.json / 布局"]
    C --> D{"宿主类型"}
    D -->|main| E["mode = canvas<br/>resolveLayout / autoPack"]
    D -->|sidebar| F["mode = sidebar<br/>按绑定顺序逐个挂载"]
    D -->|codeblock · popout| G["mode = flow<br/>只挂指定 widget"]
    D -->|modal| M1["WidgetModal 直接 createApi<br/>不走 WidgetHost"]
    E --> H["mountFile(file)"]
    F --> H
    G --> H
    H --> I["工具条 / 拖动 / 缩放<br/>+ EffectScope"]
    I --> J["createApi(plugin, scope, el, ctx, id)"]
    J --> K["def.mount(el, api)"]
    M1 --> J
    K --> L{"mount 抛错?"}
    L -->|是| M["错误卡片（不影响其他组件）"]
    L -->|否| N["登记 cleanup"]
    N --> O{"刷新方式"}
    O -->|rerender| B
    O -->|refreshLive| P["只重挂 liveRefresh 组件"]
    O -->|unmount| Q["dispose：清理 effect / DOM"]
```

**约定**

- 组件应为**无状态**：空间差异靠 `mount/unmount` 处理。
- `api.effect()` 注册的副作用由 `EffectScope` 统一清理；只有手动持有的资源才写 `unmount()`。
- 拖动、缩放、布局写入由内核经 `api.requestSize` 等入口处理，widget 不直接改 `space.json`。

---

## 图 6 · 空间导航与视图同步

```mermaid
flowchart LR
    A["用户切换空间 / 打开空间"] --> B["SpaceNavigator 更新 current"]
    B --> C["main.onSpaceChanged(spaceId)"]
    C --> D["requestRender<br/>主视图 + 侧栏 + 笔记预览"]
    C --> E["refreshSidebarIfChanged"]
    C --> F["读取 space.json.recommendedState<br/>→ Notice 提示应用"]
    D --> G["WidgetHost 按新空间布局重新挂载"]
    E --> H["sidebar.ts：getSidebarEntries<br/>按条件绑定匹配"]
    H --> I["同一停靠位多个条目<br/>→ 显示切换图标"]
    F --> J["StatesManager.apply(id)"]
    J --> K["应用 CSS 变量 / 主题 / 工作区"]
```

**边界**

- `space-widget` 代码块里显式写 `space:`，**不随当前空间变化**。
- 空间切换**不**整体 `invalidateAll()`；公共 lib 跨空间复用，只在 `lib/**` 变更时失效。

---

## 图 7 · 扩展面：命令 / Ribbon / 弹窗 / 悬浮 / 后台

```mermaid
flowchart TD
    A["surfaces.scan<br/>扫描全部 spaces/*/widgets"] --> B{"def.surfaces"}
    B -->|command| C["registerCommand<br/>→ 打开 modal / popout / tab"]
    B -->|ribbon| D["addRibbonIcon"]
    B -->|modal| E["WidgetModal<br/>直接 createApi + def.mount"]
    B -->|floating| F["Popout 窗口<br/>WidgetHost（flow）"]
    B -->|background| G["background.scan<br/>隐藏 div + EffectScope"]

    A --> H["launchers.refresh<br/>只收有 hotkey 的组件"]
    H --> I["LauncherRegistry：Ribbon 按钮<br/>+ 悬浮列表 + window keydown"]

    G --> J["services.json 决定自启"]
    J --> K{"5 秒内崩溃 3 次?"}
    K -->|是| L["停用该服务自启"]
    K -->|否| M["保持运行，崩溃重启"]
```

**入口对照**

| 声明 | 用户看到什么 |
|---|---|
| `command` | 命令面板项 |
| `ribbon` | 左侧 Ribbon 图标 |
| `modal` | 命令打开弹窗（直接 mount，无 WidgetHost） |
| `floating` | 独立 popout 窗口（WidgetHost flow） |
| `background` | 无界面常驻服务 |
| `hotkey`（设置里绑定） | 快捷呼出按钮 + 悬浮列表 + 全局热键 |
