---
date: 2026-10-27
updated: 2026-11-03
verified: 2026-11-03
tags:
  - architecture
  - mermaid
permalink: home/architecture/runtime
---

# 运行时 · 总览 / 启动 / 热重载

> 索引：[[home/ARCHITECTURE]]。本文件只放 3 张图，按需读取。

## 图 1 · 总体分层

```mermaid
flowchart TB
    subgraph HOST["Obsidian 宿主"]
        H1["App · Workspace · Vault adapter"]
        H2["ItemView / Modal / Ribbon / CSS"]
    end

    subgraph KERNEL["内核 src/（TypeScript，插件 space-runtime）"]
        K1["main.ts<br/>生命周期 · 命令 · 热重载"]
        K2["loader.ts<br/>SpaceLoader + WidgetHost"]
        K3["view / sidebar / codeblock / popout<br/>挂载宿主"]
        K4["navigate / states / layout / flow"]
        K5["surfaces / launcher / background<br/>扩展面注册"]
        K6["api.ts<br/>createApi（widget 唯一入口）"]
        K7["agent.ts<br/>Provider + 运行循环"]
    end

    subgraph HOME["用户空间 home/（纯 JS，保存即热重载）"]
        U1["spaces/空间/widgets/*.js"]
        U2["system/widgets · system/components"]
        U3["lib/agent · lib/memory · lib/*"]
        U4["styles.css · states · widget-templates"]
    end

    subgraph DATA["运行数据（都在 home/ 内）"]
        D1["states/*.json · base-state.json"]
        D2["system/data<br/>会话 · 缓存 · 意图状态"]
        D3["system/memory<br/>facts · 聚类 · 锚点"]
    end

    HOST --> KERNEL
    K1 --> K2
    K2 -->|"import 重写为 Blob URL"| U1
    K3 --> K2
    K5 -->|"按 surfaces 打开"| U1
    K6 -->|"注入 mount(el, api)"| U1
    K7 -->|"prepareAgentRuntime"| U3
    U1 --> U3
    U2 --> U3
    K4 --> K3
    KERNEL --> DATA
    U3 --> DATA
```

**读图要点**

- 内核**不做业务**：它只负责加载、挂载、清理、提供 `api`。
- `home/` 里的 widget 和 lib 才是功能本体；`lib/**` 改动会触发 `loader.invalidateAll()`。
- 数据写入 `home/system/data`、`home/system/memory`，避免触发看板重绘。

---

## 图 2 · 启动与布局就绪

```mermaid
flowchart TD
    A["Obsidian 加载 space-runtime"] --> B["onload<br/>loadSettings → new SpaceLoader / SpaceNavigator / StatesManager"]
    B --> C["registerView：主视图 / 侧栏 4 个位置 / popout · tab"]
    B --> D["registerMarkdownCodeBlockProcessor('space-widget')"]
    B --> E["命令 / Ribbon / 设置页 / vault 事件 / 输入建议"]
    E --> F["trigger('space-runtime:ready', api)"]
    F --> G["workspace.onLayoutReady"]
    G --> H["ensureScaffold + ensureSystemSpace<br/>补齐 home 骨架与系统空间（.ui-version 迁移）"]
    H --> I["loader.invalidateAll → surfaces.scan<br/>→ launchers.refresh → background.scan"]
    I --> J["reloadGlobalStyles → states.init<br/>→ apply(activeState)"]
    J --> K["migrateSidebarBindings / warnLegacySpaceStates"]
    K --> L{"openMainOnStart?"}
    L -->|是| M["openMainView()"]
    L -->|否| N["等待用户导航"]
    M --> O["主视图 mount → WidgetHost.render"]
    N --> O
```

**注意**

- `space-runtime:ready` 在 `onload` 末尾触发，**早于**布局就绪；其他插件借此注册 widget。
- 启动骨架只补缺、不覆盖，见 `ensureScaffold` / `ensureSystemSpace`。

---

## 图 3 · 热重载分派

```mermaid
flowchart TD
    A["vault create / modify / delete / rename"] --> B{"路径在 home/ 下?"}
    B -->|否| C["maybeScheduleDashboard<br/>只关心 md / base / canvas / duowei / json"]
    C --> D["去抖 → refreshLiveViews()<br/>只重挂 liveRefresh 组件"]
    D --> E{"焦点在 .sr-host 输入框?"}
    E -->|是| D
    E -->|否| F["保持当前视图，不销毁输入"]

    B -->|是| G{"最近 1.5 秒内由插件写入?"}
    G -->|是| H["忽略（避免自写自毁）"]
    G -->|否| I["去抖 250ms → handleFileChange"]

    I --> J{"路径分支"}
    J -->|home/styles.css| K["reloadGlobalStyles()"]
    J -->|home/states/**| L["states.rescan + requestRender"]
    J -->|home/base-state.json| M["states.init + apply(activeState)"]
    J -->|"*/space.json"| N["requestRender"]
    J -->|"*/state.json"| O["警告：已废弃，忽略"]
    J -->|"*/widgets/*.js"| P["loader.invalidate → surfaces.schedule<br/>→ background.schedule → launchers.refresh<br/>→ requestRender"]
    J -->|home/lib/**| Q["loader.invalidateAll + requestRender"]
    J -->|home/system/components/**| R["loader.invalidateAll<br/>+ requestRender + background.schedule"]
    J -->|home/widget-templates/**| S["loader.invalidate（只失效缓存）"]
```

**两条刷新路线**

| 触发 | 行为 | 适用 |
|---|---|---|
| `requestRender()` | 主视图 / 侧栏 / 笔记预览整体重绘 | 改 widget、lib、布局、状态 |
| `refreshLiveViews()` | 只重挂 `liveRefresh !== false` 的组件 | 笔记、数据文件变化 |
