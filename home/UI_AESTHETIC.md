---
date: 2026-10-23
tags:
  - home
  - design
permalink: home/UI_AESTHETIC
---

# 小组件 UI 审美基线（EchoInk 提炼）

> 来源：EchoInk Agent（Obsidian 插件 `codex-echoink` 2.8.0）的 `styles.css` / `main.js`。
> 适用于 `home/**` 下所有 widget、设置页、弹窗与自建页面。
> 与 [[home/WIDGET_GUIDE]]「设计规范（强制）」配套：**本文件管审美与层级，那里管契约与 token**。
> 冲突优先级：用户当轮要求 > 本文件 > 既有实现 > 模型默认。

## 一句话

**纸与墨**：白纸底、深墨字、一道发丝线、一点印章绿。信息靠字号、字重和留白分层，不靠阴影、渐变和颜色堆叠。

## 六条原则

1. **纸面优先**：背景是纸，内容是字。卡片默认无阴影，或只有一层几乎看不见的投影；用 1px 发丝线建立结构，而不是让卡片「浮起来」。
2. **一个强调色**：一屏只允许一个饱和强调色（默认印章绿 `--ek-accent`）。其余状态用同色系浅底 + 深字；不要同时出现绿、橙、紫三个彩色按钮。
3. **编辑排版**：标题紧、正文松；小标签大写 + 字距；数字等宽对齐；正文行长控制在 32–34 个汉字左右。
4. **安静的界面**：工具按钮、次要操作、补充说明默认隐藏，在 hover / focus 时出现。默认只留「能读的内容」。
5. **克制的动效**：120–200ms；列表位移 ≤ 2px，bento 揭示一次性上移 8px。必须照顾 `prefers-reduced-motion`。
6. **文案像人说话**：短、具体、有温度。不用感叹号，不用「赋能 / 一站式 / 极致 / 革命性」这类营销词。

---

## 1. 调色板

调色板以 `--ek-*` token 提供（定义在 `home/styles.css`），浅色为默认，深色由 `body.theme-dark` 覆盖。**不要在 widget 里改这些值**；需要换主题时只换「强调色」一个变量。

### 浅色（纸）

| Token | 值 | 用途 |
| --- | --- | --- |
| `--ek-paper` | `#ffffff` | 页面底、卡片底 |
| `--ek-raised` | `#f7f8f5` | 比纸略深一档的抬升面 |
| `--ek-soft` | `#f1f3ef` | 浅底块、分组底 |
| `--ek-hover` | `#f1f3ef` | 行 / 卡片 hover 底 |
| `--ek-ink` | `#303b38` | 主文本 |
| `--ek-ink-2` | `#646e68` | 次级文本 |
| `--ek-ink-3` | `#68736b` | 辅助文本（仍可读） |
| `--ek-faint` | `#919791` | 标签、占位、弱信息 |
| `--ek-line` | `#e8ebe7` | 发丝线 |
| `--ek-line-strong` | `#cfd6cf` | hover 时的边界 |
| `--ek-accent` | `#2e7569` | 印章绿：主操作、关键数字 |
| `--ek-accent-soft` | `#eaf3ed` | 强调色的浅底 |
| `--ek-on-accent` | `#ffffff` | 强调底色上的字 |
| `--ek-focus` | `#51867b` | 焦点环 |
| `--ek-clay` | `#97573a` | 陶土色：警示 / 需要人处理的少量标记 |
| `--ek-clay-soft` | `#f5ece7` | 陶土浅底 |
| `--ek-success` | `#398260` | 成功 |
| `--ek-warning` | `#9a7b3f` | 提醒 |
| `--ek-danger` | `#ad5d61` | 危险 / 错误 |

### 深色（夜纸）

深色不是浅色加滤镜，而是另一组纸墨：底 `#202523`、抬升 `#2a312c`、墨 `#dde5df`、线 `#39433c`、强调 `#a0c9ad`。全部由 `body.theme-dark` 自动切换，widget 不用写两套。

### 用色约束

- **绿色只做强调**：主按钮、选中态、关键数字、一处活跃标记。不要在普通正文里用绿色。
- **陶土色只做提醒**：逾期、待处理、需要注意。不要用它做装饰。
- **状态色必须带文字**：颜色不能是唯一信号（色盲可用性）。
- **同一屏 ≤ 2 个有彩色**（主强调 + 一个状态色）。其余用墨色层级。

---

## 2. 字体层级

字号用固定层级（和 EchoInk 一致），不要每张卡片自己发明字号。正文优先继承 Obsidian 的界面字号；大数字可以略大。

| 用途 | 字号 | 字重 | 细节 |
| --- | --- | --- | --- |
| 页面标题 | 21–22px | 600 | `letter-spacing:-.02em` |
| 区块标题 | 18px | 600 | 与上一块间距 24px |
| 卡片标题 | 14px | 600 | 单行，超过省略 |
| 正文 | 13px | 400 | `line-height:1.55` |
| 辅助说明 | 11–12px | 400 | `--ek-ink-3`，`line-height:1.5` |
| 小标签 / kicker | 9–10px | 500 | 大写 + `letter-spacing:.08em` + `--ek-faint` |
| 大数字 / KPI | 28–42px | 600 | `letter-spacing:-.03em`，`tabular-nums` |
| 大 CTA 标题 | 21–30px | 600–640 | `clamp()`，最多两行 |

规则：

- 字重只用 **400 / 500 / 600** 三档；600 以上只给大数字。不要 700、800。
- 小标签用「大写 + 字距」代替加粗。
- 数字一律 `font-variant-numeric: tabular-nums`。
- 中文正文不要 `text-transform`；英文 kicker 才大写。
- 衬线体只用于日期、引语这类「编辑感」位置，界面文字不用。

---

## 3. 间距、圆角、描边、阴影

| 类别 | 用法 |
| --- | --- |
| 间距 | `--sr-space-1..5`（4/8/12/16/24）。卡片内距 14–16；列表行纵向 8–10 |
| 圆角 | 小元素 6；卡片 10；大卡片 / bento 12；CTA 16；胶囊 999 |
| 描边 | 默认 `1px solid var(--ek-line)`；hover 换 `--ek-line-strong` |
| 阴影 | 常态 `--ek-shadow`（近乎不可见）；hover `--ek-shadow-hover` |

- 组间距 > 组内间距。区块之间用 24px，块内行距用 8–12px。
- **层级靠线和留白**：能用 1px 线解决就别加阴影；能用留白解决就别加线。
- 不要给卡片再加一层卡片（嵌套卡片）。需要分组时用 `--ek-soft` 底 + 内距。
- 页面最大内容宽度 920px；整页内距 28px 32px（窄容器按比例缩）。

---

## 4. 卡片解剖

```html
<article class="ek-card is-hover">
  <header class="ek-card-head">
    <span class="ek-icon">…</span>
    <span class="ek-kicker">WIKI</span>
    <span class="ek-title">知识库</span>
    <span class="ek-meta">128 篇</span>
  </header>
  <div class="ek-card-body">
    <p>一句具体的描述，说明这里放什么。</p>
  </div>
  <span class="ek-cta">打开知识库 →</span>
</article>
```

- **上：身份**（图标 / kicker / 标题 / 右侧计数）
- **中：内容**（正文、列表、数字）
- **下：出口**（CTA 或辅助信息）
- CTA 可以常驻，也可以在 hover 时从下方 4–8px 淡入；同一个页面里只用一种。
- 卡片整体可点击时，用 `button` 或带 `role="button"` 的元素，并给 `:focus-visible` 焦点环。

### hover 编排

- 列表卡片：`translateY(-2px)` + 边界变深 + 阴影变 `--ek-shadow-hover`。
- bento 卡片：内容块上移 8px，底部 CTA 淡入；不要缩放整张卡。
- 动效只做「提示可交互」，不做装饰。

---

## 5. 布局

### 整页

- 内容最大宽度 920px，居中；内距 28px 32px。
- 顶部标题行：左侧标题 + 一句话说明，右侧日期 / 搜索 / 主操作。
- 区块之间 24–28px；不要用大面积分割线切碎页面。

### Bento

- 12 列网格：`repeat(12, minmax(0, 1fr))`，gap 16；行高最小 150。
- 主卡 4×2，次卡 4×1，长列表 4×2，横向总结 8×1。
- 3 列紧凑版：gap 11–12，行高 108–116，适合侧栏或小空间。
- 同一 bento 内最多一个「主卡」（面积最大 + 强调色）。

### 响应式

- 给 widget 根节点设 `container-type: inline-size`，用 `@container` 断点：1100 → 6 列，800 → 2 列，520 → 1 列。
- 也要处理触摸：≤800 时取消 hover 位移，CTA 常驻，避免「点不到隐藏操作」。
- `space-runtime` 里容器尺寸由宿主决定：优先 CSS 容器查询；需要逻辑时读 `api.host.width/height` 或 `api.host.onResize`，**不要假设主区宽度**。

---

## 6. 组件模式

### 列表行

```
图标/色点 | 标题（13px 墨） …………… 右侧数字/时间（11px 辅助）
           一行补充说明（11px，可选）
```

行高 32–40；hover 底色 `--ek-hover`；选中用左侧 2px 强调条或 `--ek-accent-soft` 底，不要整行铺满绿色。

### KPI

大数字 28–42px + 下面一行 11px 标签。数字与标签左对齐；多个 KPI 之间用等宽网格，不要卡片套卡片。

### 空状态

- 说明这是什么、为什么现在空、下一步做什么。
- 一个可点击的出口（按钮或文字链接）。
- 不要用插画占半屏；一个 24–32px 的线性图标足够。

### 骨架

- 3–4 条与真实内容同高的浅灰条，圆角 6。
- 动画只做低对比度的透明度呼吸（1.6s），`prefers-reduced-motion` 时静止。

### 徽章

- 高 20，内距 8，胶囊；`--ek-soft` 底 + `--ek-ink-2` 字。
- 强调徽章用 `--ek-accent-soft` + `--ek-accent`；提醒用 `--ek-clay-soft` + `--ek-clay`。
- 徽章里不放图标 + 文字 + 数字三件套。

### 主操作

- 一屏最多一个主按钮（实心强调色）。
- 其余操作：文字按钮（`--ek-accent`）或 ghost 按钮。
- 危险操作才用 `--ek-danger`，并且二次确认。

---

## 7. 文案语气

- 标题说「是什么」，副标题说「为什么值得看」。
- 例：「最近笔记 / 思路还在，随时继续」「日记与足迹 / 日子，也值得被记住」「收件箱 / 灵感先放这里」。
- 空状态：「还没有内容。从今天的一件小事开始。」
- 按钮用动词：「打开」「记一笔」「继续写」，不要「确定」「提交」这类系统腔（除非表单语境）。
- 中文标点用全角；中英文之间留空格；不用感叹号堆情绪。

---

## 8. 反模式

| 不要 | 因为 |
| --- | --- |
| 大阴影、玻璃拟态、发光边 | 纸墨审美靠线和留白，不靠浮夸深度 |
| 同时多个饱和色 | 视觉噪声，强调失效 |
| 卡片套卡片 | 层级混乱，边界重复 |
| 每种信息都加边框 | 页面变成表格；用留白分组 |
| 9px 以下正文 | 可读性差；小字号只给 kicker |
| 纯黑 `#000` / 纯白 `#fff` 做正文对比 | 刺眼；用墨色 `#303b38` |
| 持续动画 / 自动轮播 | 干扰阅读；动画只做反馈 |
| 只靠颜色表达状态 | 色盲不可用；颜色 + 文字/图标 |
| 空状态只写「暂无数据」 | 用户不知道下一步做什么 |
| 每个 widget 一套配色 | 整体不像一个产品 |

---

## 9. 落到 space-runtime

### token 对照

| 需求 | 用什么 |
| --- | --- |
| 纸底 / 墨字 | `--ek-paper`、`--ek-ink`、`--ek-ink-2/3` |
| 发丝线 / hover 边界 | `--ek-line`、`--ek-line-strong` |
| 强调 / 强调浅底 | `--ek-accent`、`--ek-accent-soft` |
| 状态 | `--ek-success`、`--ek-warning`、`--ek-danger`（各带 `-soft`） |
| 间距 / 圆角 | `--sr-space-1..5`、`--ek-radius-sm/base/lg/xl` |
| 阴影 | `--ek-shadow`、`--ek-shadow-hover` |
| 需要跟随用户主题时 | `--sr-surface`、`--sr-surface-hover`、`--sr-divider`、`--sr-text`、`--sr-text-muted`、`--sr-accent` |
| 图标 | `api.render.icon(el, name)` |

### 可用通用类（定义在 `home/styles.css`）

`.ek-card`（`.is-soft` / `.is-hover`）、`.ek-card-head`、`.ek-card-body`、`.ek-kicker`、`.ek-title`、`.ek-meta`、`.ek-value`（`.is-lg`）、`.ek-icon`、`.ek-cta`
`.ek-list`、`.ek-row`、`.ek-row-main`、`.ek-row-meta`
`.ek-empty`、`.ek-skeleton`、`.ek-badge`（`.is-accent` / `.is-clay` / `.is-success` / `.is-warning` / `.is-danger`）
`.ek-grid`（自适应卡片网格）

### 写法约束

- widget 自己的 `api.css()` 里：**只用 token 和通用类**，不写 `#hex`、`rgb()`、`px` 字面值、阴影字面值。例外同 `WIDGET_GUIDE`：`0`、`100%`、`1fr` 等结构值。
- 不要覆盖内核 `.sr-*` 类，也不要改 `--ek-*` 的定义；需要局部换色时只重绑 `--ek-accent` / `--ek-accent-soft` 这一个组合。
- 想和用户主题完全融合的嵌入式小组件（侧栏小卡、笔记内嵌），用 `--sr-*` 做底色，保留本文件的字号、间距、线宽与动效纪律即可。
- 组件结构优先语义标签（`article` / `header` / `footer` / `button`），键盘可达。

### 最小示例

```js
export default {
  id: 'reading-list',
  mount(el, api) {
    api.css(`
      .rl{display:flex;flex-direction:column;gap:var(--sr-space-2)}
      .rl-row{display:flex;align-items:center;gap:var(--sr-space-2);
        padding:6px 8px;border-radius:var(--ek-radius-sm)}
      .rl-row:hover{background:var(--ek-hover)}
      .rl-name{font-size:13px;color:var(--ek-ink)}
      .rl-meta{margin-left:auto;font-size:11px;color:var(--ek-ink-3);
        font-variant-numeric:tabular-nums}
    `);

    const list = el.createDiv({ cls: 'ek-list rl' });
    for (const item of [{ name: '一篇笔记', meta: '3 天前' }]) {
      const row = list.createDiv({ cls: 'ek-row rl-row' });
      row.createSpan({ cls: 'rl-name', text: item.name });
      row.createSpan({ cls: 'rl-meta', text: item.meta });
    }
  },
};
```

---

## 10. 验收清单

- [ ] 一屏只有一个饱和强调色；状态色不超过一个。
- [ ] 没有大阴影、渐变底、玻璃拟态。
- [ ] 层级由字号 / 字重 / 留白 / 1px 线建立。
- [ ] 正文 ≥ 12px；辅助文本 ≥ 11px；只有 kicker 可以 9–10px。
- [ ] 数字等宽；列表 / KPI 对齐。
- [ ] 空状态有解释和下一步。
- [ ] 主操作唯一；危险操作有确认。
- [ ] hover / focus 有明确反馈；键盘可达。
- [ ] `prefers-reduced-motion` 下无位移。
- [ ] 窄容器（≤520）下不横向溢出，CTA 不被隐藏。
- [ ] 文案没有营销腔和感叹号。
