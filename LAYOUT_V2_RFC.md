# 画布布局 v2（双引擎）RFC

> 状态：已批准实施 · Phase 1 完成（待人工复核项见 §9）
> 关联文件：`src/kernel/types.ts`、`src/kernel/layout.ts`、`src/kernel/flow.ts`、`src/kernel/loader.ts`、`src/kernel/layout-io.ts`、`src/main.ts`、`styles.css`

## 1. 背景

当前主区是**自由网格**：`space.json` 的 `layout` 存单位坐标 `{x,y,w,h}`，渲染时换算成绝对像素。
它适合“我想把它放在这里”，但有三个结构性问题：

1. **绝对坐标对窄屏不友好**：列宽随容器变化，x 固定意味着卡片只能整体挤压；无法自然换行/重排。
2. **碰撞处理是机械下推**：`resolveCollisions` 只保证不重叠，不保证视觉意图；手动排列成本高。
3. **AI 难以直接产出可用布局**：AI 需要同时理解 12 列、行高、碰撞规则，产出坐标容易互相打架。

## 2. 目标与非目标

**目标**

- 保留现有自由网格引擎，行为完全不变（默认模式）。
- 新增**流式引擎**：按顺序 + 列跨度排版，由 CSS Grid 负责换行与响应式。
- 二者共享同一套 widget 外壳、工具条、拖拽/缩放、导入导出与 `api.host.grid` 契约。
- 为 AI 编排预留**规划层契约**：AI 只产出 arrangement（顺序 + 跨度 + 高度偏好），不直接摆坐标。

**非目标（Phase 1 不做）**

- 不引入 gridstack / SortableJS。
- 不做分组容器（Phase 3）。
- 不改 `meta.layout` 的既有语义；不迁移用户数据。
- 不做像素级自由摆放的流内定位（流式就是流式）。

## 3. Schema（加法式）

```ts
export type LayoutMode = 'grid' | 'flow';

export interface FlowItem {
  /** 占几列；主区 1..12，默认 6（半宽）。 */
  colSpan?: number;
  /** 最小高度占几行（可选）；行高沿用主区 48px。 */
  rowSpan?: number;
  /** auto = 内容撑开（默认）；fixed = 采用 rowSpan 高度。 */
  height?: 'auto' | 'fixed';
  /** 手动拉高后的固定像素高度；优先于 rowSpan，留空 = 跟随内容。 */
  heightPx?: number;
}

export interface FlowLayout {
  order: string[];
  meta: Record<string, FlowItem>;
}
```

`SpaceMeta` 新增：

```ts
layoutMode?: LayoutMode;   // 缺省 = 'grid'
flowLayout?: FlowLayout;   // 仅 flow 模式使用
```

**兼容原则**

- 老空间没有 `layoutMode` → 继续走 grid。
- 从 grid 切到 flow：若没有 `flowLayout`，用 `layout` 的 `y/x` 生成顺序、`w` 生成 `colSpan`（`flowFromGrid`）。
- 切回 grid：`layout` 原样保留，不做迁移。
- 导入导出版本升到 2，新增 `mode` / `flow`；解析器仍接受 v1（没有这两个字段就当 grid）。

## 4. 流式引擎语义

- 容器：`.sr-canvas.sr-canvas-flow`，`display:grid`，`grid-template-columns: repeat(12, minmax(0,1fr))`，`gap/padding` 沿用布局指标。
- 每个 widget：`order = 在 order 数组中的下标`，`grid-column: span <colSpan>`，`min-height`（`rowSpan * 48 + (rowSpan-1) * gap`，仅 `height:'fixed'` 时）；有 `heightPx` 时改用固定像素高度（`height`），不再写 `min-height`。
- 行高 `auto`：同一行取最高卡片的高度，其余卡片拉伸到行高（`align-items: stretch`）；手动拉高得到的是固定高度，同一行其他卡片随之拉伸。
- 空位不保留：流式布局没有“留白格”，顺序即位置。
- 拖拽 = **插入排序**：以拖动卡片与目标卡片的**最大重叠面积**判断落点（指针在空隙中不重排），实时调整 `order`，松手提交 `flowLayout`；拖拽开始时冻结几何，避免重排反馈导致指针下来回跳。
- 拖拽动画：被拖卡片用 **transform 幽灵**跟手（换槽位后按「指针目标位置 − 新槽位」重算基准，视觉不跳）；其余卡片用 **FLIP** 平滑让位。拖拽中的 FLIP 先量当前视觉位置、再取消上一轮动画，避免测量到动画中间值造成叠加抖动；松手 / Esc 时从幽灵位置滑回最终槽位。
- 拖拽性能：`pointermove` 合并到每帧一次（rAF），幽灵只在换槽后量一次基准，指针移动时不再读 DOM；`flipCapture` / `flipPlay` 都分两遍（先量完全部卡片，再统一取消/起动画），避免「量一个改一个」反复触发同步排版。
- 缩放 = 右下手柄或方向键：左右改 `colSpan`，上下改 `heightPx`（连续像素，最小 160px、最大 4000px）。拖动中高度实时跟手，徽标显示「跨度 格 × 高度px」；松手写回 `flowLayout`，Esc 还原。
- **分栏拖拽（横向）**：同一行相邻两卡之间的间隙生成 `.sr-flow-splitter`（绝对定位、`col-resize`）。拖动时左卡宽度直接跟手、右卡同步反向位移（宽度之和不变），徽标显示最近的整数格分配；松手才吸附到 `colSpan` 整数格（160ms 宽度动画过渡），两卡跨度之和不变。按住拖动期间卡片宽度是连续像素，不是按格跳变。
- **分栏拖拽（纵向）**：相邻两行之间的间隙生成 `.sr-flow-splitter-y`（绝对定位、`row-resize`）。拖动时按连续像素同时改上下两行所有卡片的 `heightPx`（两行总高不变，每行不小于 160px），徽标显示「上行 / 下行」像素；松手统一写回两行卡片的 `heightPx` 并清掉 `rowSpan`，Esc 还原。
- 拖动条在布局动画（FLIP）结束、拖拽/缩放结束后重建，避免量到 transform 中间位置；锁定画布时不生成。
- 主区视图头提供布局模式按钮：grid 时显示 `columns`、flow 时显示 `grid-2x2`，点击即切换，提示文字写明目标模式；标签页右键菜单同步提供入口。
- 侧栏/代码块/弹窗：不参与 flow（侧栏有自己的单卡布局；代码块本来就是纵向流）。

## 5. 渲染与事件流

```
doRender(canvas)
  ├─ meta.layoutMode === 'flow' ?
  │    ├─ flow = normalizeFlow(meta.flowLayout, visible, { cols:12 })
  │    ├─ container += sr-canvas-flow
  │    ├─ mountFile(...)（不做 applyRect）
  │    └─ applyFlow()（order / grid-column / min-height / height）
  └─ else 现有 grid 分支（resolveLayout / autoPack / applyRects）不变
```

- `requestSize({w})` 在 flow 下把 `w` 解释为 `colSpan`；`{fill:true}` = 满宽；`h` 映射为 `rowSpan`。
- `api.host.grid` 在 flow 下仍返回对象：`x=0`、`y=order 下标`、`w=colSpan`、`h=rowSpan||1`，避免 widget 判空。
- `onLayout` 在顺序/跨度变化后照常触发。
- FLIP 动画复用于顺序变化（测量前后 rect，位移用 transform 补间）；动画实例按 card id 记录，新布局前先量当前视觉位置再取消旧动画，保证连续。

## 6. 交互确定性

AI/规划层只负责“顺序与跨度”，用户在界面上拖动只会**重排**，不会产生坐标冲突：

- 拖拽落点 → 插入下标（纯函数 `moveInOrder`）。
- 缩放 → `colSpan = clamp(round(...), 1, cols)`。
- 所有持久化经由 `mutateMeta` 串行队列写 `space.json`。

## 7. arrangement 契约（Phase 2）

`planArrangement` 作为纯函数放在 `src/kernel/flow.ts`（或后续 `arrangement.ts`）：

```ts
export interface ArrangementInput {
  widgets: Array<{ id: string; role?: string; aspect?: number }>;
  cols: number;
  intent?: string;
}
export interface Arrangement {
  order: string[];
  spans: Record<string, number>;
  height?: Record<string, 'auto' | 'fixed'>;
}
```

约束：

- `planArrangement` **不读写 DOM、不写文件**，只返回 arrangement。
- 校验层 `validateArrangement` 检查：id 全覆盖、span 合法、order 无重复。
- AI 工具只暴露 arrangement 结构；用户可在 UI 上继续微调，二者不冲突。

## 8. 分组（Phase 3）

- 一级分组：`FlowGroup { id, title, itemIds[], collapsed? }`，作为 flow 的顶层序列。
- 组内仍用 `colSpan` 排版；组框不使用嵌套 grid，避免与单卡 `order` 冲突。
- 暂不引入第三方拖拽库；分组拖拽先做“组间移动”，不做跨组拖入动画。

## 9. 验收清单（Phase 1）

- [x] `npm run build` 通过（tsc + esbuild + verify-bundle）。
- [x] grid 模式回归：拖动与持久化；渲染仍为绝对定位网格。
- [ ] grid 缩放 / 整理 / 重置 / 导入导出回归（本次未改动这些路径，需人工复核一次）。
- [x] flow 模式：默认半宽卡片自动换行；窄窗口自然重排，无横向滚动。
- [x] flow 拖拽：拖到目标卡片上实时换位，Esc 恢复原顺序，松手写回 `space.json`。
- [x] flow 拖拽动画：卡片跟手（transform 幽灵）、其余卡片 FLIP 让位、松手 / Esc 平滑落位；合成指针事件实测换位与提交正确、无运行时报错。
- [x] 视图头布局模式按钮：grid ⇄ flow 往返正常，图标与提示文字随模式更新；标签页菜单入口可用。
- [x] 分栏拖拽（横向）：并排卡片间隙拖动时宽度连续跟手，松手吸附整数格并写回 `space.json`、Esc 还原；锁定画布时拖动条消失。
- [x] 分栏拖拽（纵向）：上下两行间隙拖动连续改两行高度（总高不变）、实时徽标、松手写回 `heightPx`、Esc 还原。
- [x] flow 缩放：拖右下角左右改跨度、上下改高度；方向键左右改 `colSpan`、上下改 `heightPx`，均持久化。
- [x] grid ⇄ flow 切换往返不丢 `layout` 与 `flowLayout`。
- [x] `requestSize({fill:true})`、`requestSize({w>})` 在 flow 下生效。
- [x] 导入 v1 JSON 正常落到 grid（解析器未改 v1 路径）；导出包含 `mode` / `flow`。
- [ ] 侧栏、代码块、popout 人工复核（代码路径未改，flow 仅作用于主区）。
- [x] `npm test` 全绿（含新增 `flow` 纯函数测试）。

## 10. 分阶段

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| 1 | 类型 + `flow.ts` + loader flow 分支 + 拖拽/缩放 + main 持久化/切换/命令 + CSS + 测试 | 完成 |
| 2 | `planArrangement` / `validateArrangement` + AI 工具接入 + FLIP 打磨 | 待办 |
| 3 | 一级分组 | 待办 |
| 4 | 评估是否引入专门拖拽库（非必要不引入） | 待办 |
