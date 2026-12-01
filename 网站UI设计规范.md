# 网站 UI 设计规范（交接用）

> 适用：`xhz6.com`（仓库 `E:\clblog`，Astro 7 + Cloudflare Pages Functions）。
> 读者：接手的 AI 或开发者。**先读这份，再动样式**。
> 最后更新：2026-11-30（与当前代码全面对齐：补配方广场、中转站、阅读器与后台台账）

---

## 0. 这份文档和其他文档的分工

| 文件 | 管什么 | 不要在里面写什么 |
| --- | --- | --- |
| `网站UI设计规范.md`（本文件） | **当前生效**的设计语言、令牌、组件契约、页面台账、验收流程 | 未落地的提案、功能逻辑 |
| `AI生图改动.md` | AI 生图的功能与接口改动（翻译链、计费、迁移） | 视觉规范 |
| `网站ui优化.md` | 改造过程与历史决策（含被推翻的方案）、预览稿索引 | 现状（可能已过时） |
| `网站UI原始问题.md` | 一次性问题清单 | — |
| `中转站设置.md` / `用户管理.md` / `积分设置.md` / `账号概览钱包方案.md` | 对应功能的后台配置、数据模型与产品规则 | 视觉规范 |

本文件描述的是**代码里正在跑的形态**。如果代码和文档冲突，以代码为准，然后回来改文档。**新增公开路由必须同时补 §5 台账和 `Header.astro` navItems**，后台与账户内页只补台账即可；漏一处下个会话就当它不存在。

---

## 1. 技术底座

- Astro 7 + `@astrojs/cloudflare`；Tailwind v4 只作工具链存在，**页面样式一律手写 CSS，不写 utility class**。`global.css` 顶部的 `@import "tailwindcss"` 提供 preflight（因此 `h1/h2/h3`、`a`、`button` 的浏览器默认外观被清掉，这是全站显式写字号/字色的前提），也提供 `--font-weight-semibold` 这类主题变量；本文件的 `--w-*` 是新名，新代码用新名。
- 内容宽度 `--content: 1080px`（`--container-max-width` 指向它），全站只有这一个内容宽。工具台类页面按 §7.1 在页内放宽，不改令牌。
- 左侧栏 `--rail: 216px`，`≤820px` 折成顶部条 + 横滑导航。
- 样式分四层，改动前先确认改的是哪层：

| 层 | 文件 | 作用 |
| --- | --- | --- |
| 令牌 | `src/styles/design-system.css` | 颜色 / 字号 / 间距 / 圆角 / 动效。**只有一个来源** |
| 组件 | `src/styles/components.css` | 旧组件库：`.btn` 基类（`.button` `.auth-button` `.tool-button` `.deals-btn` `.story-*-button` 共用同一组几何）、`.card` `.tag` `.badge` `.list-item` `.grid-*` `.flex-*` `.sr-only` `.hidden`。**只用不改**，新页面不往里加类 |
| 骨架 | `src/styles/global.css` | 侧栏、正文排版、代码块、`.container`、`.eyebrow`。它同时 `@import` 了 tailwindcss / design-system / components / `home.css` |
| 页面 | `src/styles/<page>.css` 或页面内联 `<style>` | 每页一块，页面类挂在 `<body class="page-xxx">` 上限定作用域 |

`home.css` 由 `global.css` 引入，**全站每页都会加载**，`.page-home` 只是限定作用域——不要以为它只服务首页，往里面加页面专属规则会发到全站。

内联 `<style>` 的页面：`ai-image.astro`、`my-images.astro`、`notifications.astro`、`admin/index.astro`、`admin/announcements.astro`。走 `AuthLayout`（自带 `auth.css`）的页面：`login.astro`、`forgot-password.astro`、`account.astro`；`points.astro`、`shop.astro` 在 AuthLayout 之上再加自己的页面 css。其余用独立 css。

新增页面时：独立 css + `bodyClass="page-xxx"` + `.page-xxx` 前缀，不要往 `global.css` 里加页面专属规则。

---

## 2. 设计语言

一句话：**夜航底上的纸感编辑部版式**——衬线标题、发丝线分组、一个樱粉强调点、方形控件。浅色是「跟随系统」下的备用外观，不是默认。

`/ai-image/` 是**形态例外、配色不例外**：站长 2026-11-30 要求按 PosterFlow 参考图重做工作台结构（顶栏 + 左编译器 + 右网格画布），随后明确「结合当前网站 UI 来做，不要连背景色都模仿」。因此页内 `--aw-*` 令牌**全部指向 `design-system.css` 的站点令牌**（`--aw-bg: var(--bg)`、`--aw-accent: var(--accent)` …），夜航与浅色纸感自动跟随；唯一允许私有的是布局尺寸（`--aw-radius` 也走 `--r-2`）。不要把 `--aw-*` 提到全局，它只在 `<main>` 内有效。

### 2.1 五条原则

1. **一个强调色，只给「当前、可点、数字」。** 全站只有 `--accent` 一个彩色；其余靠明度分层。成功/危险色只用于状态，不做装饰。
2. **线是发丝，不是框。** 分组之间画一条 1px `--rule`；卡片靠底色差 + 留白分层，不叠边框。一个面板最多一个边框。
3. **中文衬线做标题，无衬线做正文。** `h1/h2/h3` 已经是 `--font-display`（`global.css`），不要再改回无衬线或加负字距。
4. **方形。** 圆角只有 `--r-1`(4px) / `--r-2`(6px)；胶囊（`--r-pill`）只留给极少数状态点。
5. **等宽只给数字与序号。** `--font-mono` 用于金额、尺寸、耗时、`01/02` 步骤号、`CANVAS 01` 这类对齐项，不要拿它排句子。

### 2.2 反模式（见到就改）

- 卡片描边 + 内层卡片再描边（盒中盒）。
- 彩色胶囊标签堆一排（`background: 10% accent` + 全圆角）。
- 正文里出现 12px 以下的句子（`--text-2xs` 只能承载角标、序号、单行技术信息）。
- 一个页面出现第二种强调色（绿/橙/红各自成体系）。
- `letter-spacing` 负值、`font-weight: 800`、`border-radius: 10px+`。
- 用 `!important` 打补丁，除非是在修 `[hidden]` 那类框架问题（见 §9）。
- 按钮做胶囊、`--on-accent` 带 `#fff` 兜底。按钮一律 `--r-1` / `--r-2` 方角，胶囊只留给状态点。

---

## 3. 令牌

全部定义在 `src/styles/design-system.css`。**默认夜航深色**；浅色由 `:root[data-theme="light"]` 覆盖，只在「跟随系统」+ 系统浅色时出现。**不要在页面里写十六进制颜色**，需要新色先加令牌。

主题只有两档：**暗色（默认，固定）** 和 **跟随系统**，切换器是侧栏底部的两枚文字 tab（`Header.astro` 的 `[data-theme-set]`）。`html[data-theme]` 写的是**已解析值** `dark|light`——`BaseLayout` 头部内联脚本在首帧前按 `?theme=` > 本地偏好解析，没有 JS 时静态标记就是 `data-theme="dark"`。所以页面里的 `:root[data-theme="dark"]` 和 `:root:not([data-theme="dark"])`（=浅色）两种写法都照旧可用。localStorage 键仍是 `theme`，只认 `dark|system`；旧的 `light` 一律按暗色处理。`?theme=dark|light|system` 是调试用的强制覆盖，优先级高于本地偏好，也会被切换器尊重（高亮仍跟随本地偏好）。

### 3.1 颜色

| 语义令牌 | 深色（默认） | 浅色 | 用途 |
| --- | --- | --- | --- |
| `--bg` | `#101214` | `#ffffff` | 页面底 |
| `--bg-2` | `#171a1d` | `#f8f6f2` | 面板 / 悬停底 |
| `--bg-3` | `#1e2226` | `#f0ece5` | 抬起层：画布底、缩略图底、行内代码底 |
| `--code-bg` | `#182027` | `#faf8f4` | 代码块底板。**必须与 `astro.config.mjs` 里 `editor.background` 逐字节一致** |
| `--ink` | `#eae6df` | `#191714` | 正文与标题 |
| `--ink-2` | `#aaa49a` | `#6b655c` | 次要文字、动作链接 |
| `--ink-3` | `#8f877c` | `#736d62` | 标签、序号、说明 |
| `--rule` | `#262b30` | `#e9e5df` | 发丝线（组内） |
| `--rule-2` | `#3a4147` | `#d8d1c7` | 分区线、输入框边框 |
| `--accent` | `#f7b0c4` | `#b03a63` | 唯一强调色（樱粉） |
| `--accent-2` | `#ffd3dd` | `#8f2c55` | 强调色悬停 / 容器内强调字 |
| `--accent-ink`（别名 `--on-accent`） | `#1a1014` | `#ffffff` | 压在意色块上的字 |
| `--ok` / `--red` / `--teal` | `#7fb68a` / `#d4736a` / `#74aba3` | `#1f7a4d` / `#b42318` / `#0f766e` | 仅状态 |

旧别名 `--color-*`、`--surface`、`--muted`、`--accent`、`--border` 仍然有效，指向上面这些。**新代码用新名**。`--amber` / `--amber-2` / `--amber-ink` 已经不存在，遇到就改回 `--accent*`。

实测对比度（WCAG，脚本按 sRGB 相对亮度算）：

| 组合 | 深色 | 浅色 |
| --- | --- | --- |
| `--ink` / `--bg` | 15.09 | 17.89 |
| `--ink-2` / `--bg` | 7.59 | 5.77 |
| `--ink-3` / `--bg` | 5.30 | 5.13 |
| `--ink-3` / `--bg-2` | 4.93 | 4.75 |
| `--ink-3` / `--bg-3` | 4.52 | 4.36 |
| `--accent` / `--bg` | 10.69 | 5.78 |
| `--accent-ink` / `--accent` | 10.60 | 5.78 |
| `--accent-2` / `--bg-3`（行内代码） | 11.90 | 6.71 |
| `--accent` / 10% 自身底色（选中态） | 8.91 | 4.98 |
| `--ok` / `--bg` | 8.01 | 5.32 |
| `--red` / `--bg` | 5.77 | 6.57 |
| 语法色 / `--code-bg`（代码块最暗一档） | 4.80 | 5.69 |

除 `--ink-3` / `--bg-3`（浅色 4.36，只许用在大号字或装饰）外全部 ≥4.5。**新加的前景色必须落在这张表的量级**，`--ink-3` 已经是最低一档，不要再往下调浅。代码块的 13 个语法色各自实测值写在 `astro.config.mjs` 的 `tokenColors` 注释里，改色时顺手更新。

樱粉和 `--red` 同属红系（深色相隔 18°、浅色 26°），靠明度和出现频率区分：强调色满地跑，红色只在报错 / 离线出现。别把状态灯做成「强调色 vs 红色」的相邻小点。

### 3.2 字号

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `--text-2xs`（`--fs-2xs`） | 11px | 序号、角标、单行技术信息（模型 id、`CANVAS 01`） |
| `--text-xs`（`--fs-s`） | **13px** | 元信息：日期、标签、字段名、说明句、按钮文字 |
| `--text-sm`（`--fs-s`） | 13px | 同上（别名） |
| `--text-base` | 16px | 正文 |
| `--text-lg` | 18px | 卡片标题 |
| `--text-xl` / `--text-2xl` | 22 / 28px | 小节标题 |
| `--text-page-title` | `clamp(2rem,3.4vw,2.5rem)` | 页面 `h1` |

> 注意：`--text-xs` 已从 12px 提到 **13px**。想写 12px 请改用 `--text-2xs`(11px) 或直接上 13px，**不要引入 12px 这个中间档**。

### 3.3 间距 / 形状 / 动效

- 间距：`--s-1…--s-9`（4 / 8 / 12 / 16 / 24 / 32 / 48 / 64 / 96）。
- 圆角：`--r-1` 4px、`--r-2` 6px、`--r-pill`。
- 动效：`--dur-1` 140ms、`--dur-2` 240ms、`--ease` = `cubic-bezier(.2,.8,.2,1)`；只做颜色/边框/透明度的过渡，不做位移弹跳。
- 焦点：输入控件 `border-color: var(--accent)` + `box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 12%, transparent)`；链接与按钮用浏览器默认焦点环，不要 `outline: none`。

### 3.4 其余令牌（文档以前漏掉的）

| 组 | 令牌 | 说明 |
| --- | --- | --- |
| 浮层 | `--on-dark`、`--scrim`、`--scrim-strong` | 灯箱 / 私密角标 / 弹层遮罩，**两种主题下都保持深色**，所以用写死的 `rgba()`；这是设计令牌里唯一允许的裸色 |
| 中性叠色 | `--overlay-faint` / `--overlay-soft` / `--overlay-line` / `--overlay-line-strong` | 悬停底、弱描边、分隔线；浅色是黑 alpha、深色是米白 alpha，已随主题切换 |
| 阴影 | `--shadow-pop` | 弹层与悬浮卡片，唯一阴影令牌 |
| 布局 | `--measure: 42rem`、`--pad-page: clamp(1.25rem,3vw,2.5rem)`；旧名 `--sidebar-width`、`--container-max-width`、`--container-padding` | 正文阅读宽度用 `--measure`，弹层内边距用 `--pad-page` |
| 字体栈 | `--font-ui` / `--font-display` / `--font-mono` | 旧名 `--font-family-sans/serif/mono` |
| 字号原始档 | `--fs-2xs…--fs-3xl`、`--fs-display` | 正文用 `--text-*` 别名；`--fs-xs`(12px) 只剩 `design-system.css` 的 `.type-label` 在用，页面里已无 12px。**新代码不引用 12px 档** |
| 行高 / 字距 / 字重 | `--lh-tight` `--lh-snug` `--lh-body`、`--track-display` `.01em`、`--track-label` `.04em`、`--w-regular/medium/semibold` | 页面里大量旧写法仍用 `--font-weight-*`（Tailwind 主题），等价但不算新名 |
| 预设类 | `.type-h1…type-code`、`.text-primary/.text-secondary/.bg-primary/.border-primary`、`.gap-*`、`.p-*` | 早期工具类，历史页面在用；**新页面不新增** |
| 旧强调色 | `--color-accent-orange` | 已别名到 `--accent`，`stories.css` 还有 57 处在用（见 §9.15）；`--color-accent-coral` / `--color-accent-sage` 已删除 |

---

## 4. 组件契约

下面是**已经定型、可直接抄**的模式。类名在每个页面里由 `.page-xxx` 前缀限定。

### 4.1 页头（page head）

结构：`eyebrow → h1 → deck`，底部一条 `--strong-border` 通栏线。右侧可挂读数（如公告页的计数、生图页的余额）。

```html
<header class="x-head">
  <div>
    <p class="eyebrow">SECTION / ENGLISH</p>
    <h1>页面标题</h1>
    <p>一句话说明，最多两行。</p>
  </div>
  <div class="x-summary"><!-- 数字读数：strong + span，竖线分隔 --></div>
</header>
```

```css
.x-head { display: flex; align-items: end; justify-content: space-between; gap: 28px;
  padding-bottom: 22px; border-bottom: 1px solid var(--strong-border); }
.x-head h1 { margin: 6px 0 5px; font-size: var(--text-page-title); letter-spacing: var(--track-display); }
.x-head > div > p:last-child { margin: 0; color: var(--muted); font-size: var(--text-xs); }
```

- `eyebrow` 用现成的全局类（`--ink-3`、13px、`--track-label`），不要再自定义大写小字。
- 读数块：`strong` 用 `--accent` + `--text-lg`，`span` 用 `--muted` + `--text-xs`，块之间 `border-left: 1px solid var(--rule-2)`。
- 页头**不要**加卡片底色或圆角。

### 4.2 仪表行（status rail）

页头下的一条细条：左边状态、右边读数，底边 `--rule`。用于「服务是否在线 + 账户数字」这类全局信息。

```html
<div class="x-rail">
  <span class="x-badge" data-state="online">● 服务在线</span>
  <div class="x-rail-stats">
    <span class="x-stat">剩余积分 <strong>128</strong></span>
    <a class="x-stat x-go" href="/my-images/">我的生图历史 →</a>
  </div>
</div>
```

约定：
- 状态灯**不加边框和底色**，用文字色表达状态：`online`→`--ok`，`cooldown/busy`→`--accent`，`offline`→`--red`。
- 读数数字：`--accent` + `--font-mono` + `font-variant-numeric: tabular-nums`。
- 分隔线用 `:not([hidden]) + :not([hidden])::before`，避免隐藏项留下孤立竖线。

### 4.3 面板（panel）

```css
border: 1px solid var(--rule);
background: color-mix(in srgb, var(--bg-2) 62%, transparent);
padding: 20px 22px;
```

一个面板只做一件事。面板里**不要再套描边盒子**，用 `border-top: 1px solid var(--rule)` 分节（见 4.4）。

### 4.4 分节表单（block / field / row）

长表单按「01 模型 / 02 提示词 / 03 输出参数 / 04 参考图」分节，节间一条发丝线：

```html
<div class="x-block">
  <div class="x-block-head"><span class="x-step">01</span><p>模型</p><span class="x-mini">● 在线</span></div>
  <label class="x-field">
    <span class="x-field-label">主体描述（必填）</span>
    <textarea rows="4"></textarea>
  </label>
  <span class="x-field-hint">补充说明，13px 一句。</span>
</div>
```

```css
.x-block { display: grid; gap: 10px; padding: 18px 0; border-top: 1px solid var(--rule); }
.x-block:first-child { padding-top: 0; border-top: 0; }
.x-step { color: var(--ink-3); font-family: var(--font-mono); font-size: var(--text-2xs); letter-spacing: .08em; }
.x-field { display: grid; gap: 6px; min-width: 0; }
.x-field-label { color: var(--ink-3); font-size: var(--text-xs); }
```

- 控件统一：`min-height: 38px; padding: 8px 11px; border: 1px solid var(--rule-2); border-radius: 0; background: var(--bg); font-size: 13px`。
- 三列参数用 `grid-template-columns: repeat(3, minmax(0,1fr))`，**390px 下也保持三列**（标签只有 2–3 字时才可行）。
- 表单底部：左边「单价/消耗」，右边主操作，上方 `--rule-2` 分隔线；`≤520px` 改纵向堆叠、按钮满宽。

### 4.5 按钮

| 类型 | 样式 | 用在哪 |
| --- | --- | --- |
| 实心（主操作） | `background/border: var(--accent)`，字 `--on-accent`，38px 高，方角 | 页面唯一主操作：开始生成、提交审核、去登录 |
| 描边（次操作） | 透明底 + `1px --rule-2`，悬停转 `--accent` 边框与字 | 翻译、清空、筛选 |
| 文字（第三级） | 仅 `border-bottom: 1px --rule-2`，悬停转 `--accent` | 打开原图、上传到图库、清空译文 |

一个屏里**最多一个实心按钮**。禁用态 `opacity: .45; cursor: not-allowed`。

实现上，`.btn` / `.button` 基类在 `components.css`，几何被 `.auth-button` `.tool-button` `.deals-btn` `.story-*-button` 共用；页面私有按钮（`.rl-btn`、`.recipes-primary`、`.ai-btn-solid`、`.aw-mode`）各自实现，不复用基类。**新增按钮写页面类**，不要再往 `components.css` 塞新选择器。

### 4.6 行列表（row list）

公告、站内信、额度、流水都用它，替代「卡片堆」：

```css
.row-item { display: grid; gap: 4px 16px; padding: 14px 0; border-bottom: 1px solid var(--rule);
  grid-template-columns: minmax(0,1fr) auto; align-items: baseline; }
.row-item h3 { margin: 0; font-size: 14px; font-weight: 400; }
.row-item p { margin: 2px 0 0; color: var(--ink-2); font-size: 13px; }
.row-item time { color: var(--ink-3); font-family: var(--font-mono); font-size: 11px; }
```

首行不要上边线；整块列表不要外框。

### 4.7 空态（empty）

- 容器 `--bg-3` + `1px --rule` + 居中，文字 `--ink-2` 13px，最多 26 字一行（`--ink-3` 在 `--bg-3` 上浅色只有 4.36:1，不要用）。
- 需要体量感时可加一个大号衬线字符做水印（例如生图页的「画」，`opacity: .1`），**不要加插图或图标套装**。
- 接口失败 → 展示友好的空态文案，**绝不把 `response.json()` 的异常原文打到页面上**（这是修过的真实 bug）。

### 4.8 状态点

`6px` 圆点 + `box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 14%, transparent)`，颜色跟状态走。不要做成带文字的胶囊徽标。

### 4.9 代码块（`.prose pre.astro-code`）

结构由 Shiki 生成，**不能改 DOM**，所以间距/边框/滚动全在 CSS 里做。三层职责必须分清：

```
pre.astro-code          ← 框：边框 + 圆角 + --code-bg + overflow:hidden（不是滚动容器）
├─ ::before             ← 语言标签条（attr(data-language)），绝对定位钉在框上
└─ code                 ← 真正的横向滚动容器（overflow-x:auto），承载 40px/22px/20px 内边距
```

```css
.prose pre { overflow: hidden; border: 1px solid var(--rule-2); background: var(--code-bg); }
.prose pre[data-language]::before { position: absolute; top: 0; left: 0; right: 0;
  border-bottom: 1px solid var(--rule-2); background: var(--code-bg);
  color: var(--ink-2); font: 11px/1.4 var(--font-mono); letter-spacing: .12em; text-transform: uppercase; }
.prose pre code { display: block; overflow-x: auto; padding: 20px 22px;
  font-size: 14px; line-height: 1.72; tab-size: 2; }
.prose pre[data-language] code { padding-top: 40px; }
```

约定：

- **滚动必须在内层 `code` 上。** 滚动容器放在 `pre` 上时，`::before` 的语言条会跟着代码横向滚走（老结构的真实 bug）。
- Shiki 给 `<pre>` 内联了 `background-color` **和 `overflow-x: auto`**，样式表压不掉，只能用 `!important` 覆盖 `.prose .astro-code`。全站 `!important` 现有 14 处，只剩四类：Shiki 双主题变量与这块内联覆盖、`[hidden]{display:none!important}` 兜底（`global.css`、`components.css`、`ai-image.astro`、`relay.css`、`admin-relay.css`）、`.hidden` 工具类、以及 `global.css` 里给所有输入控件的边框兜底。**新代码只允许前两类**，需要压过某条规则时优先加特异性，不要补 `!important`。
- 行内代码用 `--bg-3` 底 + **`--accent-2`**（浅色下 `--accent` 在 `--bg-3` 上只有 4.91:1，贴着达标线）。
- 块内字号 14px / 行高 1.72，**不要吃 `.prose code` 的 `0.86em`**（会掉到 13.76px）。
- 语法色在 `astro.config.mjs` 的 `shikiLight` / `shikiNight`（`tokenColors`），不在 CSS 里。改色时把对比度写在注释旁边，底座是 `--code-bg`，**每个 token 都要 ≥4.5**。

### 4.10 弹层（modal / dialog）

三处实现，形态一致、类名各自前缀：

| 页面 | 节点 | 结构 |
| --- | --- | --- |
| `/ai-image/` 分享配方 | `#share-modal.aw-modal` | `.aw-modal-backdrop` + `.aw-modal-card`（`--aw-panel` 底、`--aw-line-2` 边、`--aw-radius`）+ `.aw-modal-head/body/foot` |
| `/recipes/` 配方详情 | `#recipe-modal.recipe-modal` | `.recipe-modal-backdrop`（`--scrim` + `blur(2px)`）+ `.recipe-modal-card` 两栏 `1.05fr : 1fr`，`≤820px` 单栏 |
| `/account/` 充值档位 | `<dialog class="account-recharge-dialog">` | 原生 `<dialog>` + `showModal()`；档位每次打开重新拉取，后台保存即生效 |

约定：

- 遮罩 `var(--scrim)`；卡片 `var(--bg)` + 1px `--rule-2` + `--r-2` + `--shadow-pop`。不要 10px+ 圆角、不要彩色描边、不要居中卡片外再套卡片。
- 必须有 × 关闭、Esc 关闭、点遮罩关闭；打开时 `document.documentElement.style.overflow = "hidden"` 锁滚动，关闭时清回 `""`。
- 卡片一旦设了 `display: grid / flex`，必须补 `.xxx[hidden] { display: none }`（§9.2）。
- `/recipes/?id=` 是深链：打开 `pushState` 到 `?id=`，关闭或 `popstate` 回 `/recipes/`。`/ai-image/?recipe=` 是带入配方模式：顶栏下出现 `#recipe-banner`，退出时清 query；首次加载成功后 `POST /api/ai-image/recipes/:id/use` 计一次使用。

### 4.11 标签条（chips）

中性、等宽、11px、`--r-1` 细边，**不填色**：`.recipe-chip`（配方参数）、`.rl-chip` / `.rl-chip-accent`（中转站能力与折扣）、`.aw-pill`（画布空态标识）。一行里最多一个 accent chip。

### 4.12 文字 tab

三处：账户 `.account-tabs / .account-tab`（序号 `--font-mono`，01–05）、后台 `AdminNav` 的 `.admin-nav a`（2px 樱粉下划线）、公共故事评论 `.public-story-comment-tabs`。规则：文字 + 下划线，不用胶囊、不用底色块；激活态同时写 `is-active` 与 `aria-current` / `aria-selected`。

### 4.13 工单弹层

`TicketCompose.astro` 是 `/messages/`、`/ai-image/`、`/relay/` 三处共用的 `<dialog>`，**不在当前页跳走**：任意 `[data-ticket-open]` 元素点下去就地弹出，提交成功后 `window` 上派发 `ticket:created`（detail.id 是新工单编号），`/messages/` 监听它收掉弹层并直接进会话。

- 触发元素可以是 `<a>` 也可以是 `<button>`，但要么长成链接、要么长成按钮，别半途改外观；生图页 `.aw-stage-link-btn`、中转站 `.rl-hint-link` 都是把 `<button>` 重置成文字链的两行样式。
- 附件只收位图（png / jpeg / webp / gif / avif），**单张 ≤2 MB、一次最多 4 张**，前端先拦一遍、服务端按魔数再判一遍（不看浏览器给的 Content-Type，也故意不收 svg）。上限常量在 `src/lib/message-attachment.ts`，改一处前后端一起变。
- 附件字节进 R2 私有桶 `tickets/<threadId>/<attachmentId>.<ext>`，元数据进 `message_attachment`；取图走 `/api/messages/attachments/<id>`，只放给发起人与站长，`Cache-Control: private` + `nosniff`。
- 缩略条 DOM 在 `src/lib/message-attachment-client.ts`，样式 `.attach-strip / .attach-thumb` 在 `global.css`，站内信用户页与后台工单页共用同一份。
- 成功态是弹层内的一块 `data-ticket-done`，不是 toast；关闭后重开会 reset 回表单。

### 4.14 侧栏导航
`Header.astro` 的 `navItems` 是唯一入口表，顺序：首页 / 博客 / 图库 / AI 绘图 / AI 配方 / 大模型AI / 接口文档 / 游戏 / 工具 / 额度 / 兑换 / 关于；后面跟站内信（默认 `hidden`，有未读才显）与登录 / 账户。`/relay/` 在 `exactOnly` 里，只在自己路径高亮，避免把 `/relay/docs/` 一起点亮。新页面先在这里加一行，再进 §5 台账。

---

## 5. 页面台账

「形态」= 已经落地的结构，不是提案。

| 路由 | 样式 | 形态 |
| --- | --- | --- |
| `/` | `home.css` | 刊头 + 左大图特写 + 右索引 |
| `/blog/`、`/categories/*`、`/tags/*` | `global.css` | 2 列封面卡，无封面用带樱粉顶线的文字卡；标签最多 3 枚 |
| `/blog/[slug]` | `global.css` | 衬线大标题 + 提要 + 页边注目录 + 双主题代码块（见 §4.9） |
| `/gallery/` | `global.css` | 瀑布流 3 列，按张数收缩：1 张 → 720 单列、2 张 → 900 双列；注记压在 35% 起的渐隐遮罩上 |
| `/upload/` | `upload.css` | 左虚线投放区 + 待提交列表（`n/5` 计数、清空），右今日额度 + 投稿须知，底部动作右对齐 |
| `/announcements/` | `announcements.css` | 描边类型标签 + 标题同行 + 右对齐日期的行列表；失败显示空态 |
| `/games/` | `games.css` + `SnakeGame.astro` | 整幅 24×15 屏幕区 + 记录条 + 按键帮助行，无卡片描边 |
| `/stories/`、`/stories/read/`、`/stories/community/` | — | **2026-12-02 已下线**，三者在 `_redirects` 里 301 回 `/`，页面与 `stories.css` 均已删除 |
| `/deals/` | `deals.css` | 筛选工具条（窄屏换行、tab 横滑）+ 自适应数据格（1440 三列 / 1920 四列）+ 方法说明；**舒展层**：≥1024 外壳放宽到 1440、卡片 20px 内边距、正文 14 / 注记 13（§7） |
| `/about/` | `about.css` | 竖版「渔」章 + 三列指标 + 侧栏标号的故事区 |
| `/points/` | `points.css` | 余额块 + 签到 + 流水表（正负分色）；**舒展层**：≥1024 AuthLayout 外壳放宽到 1200、面板 24–28 / 流水行 62px（§7） |
| `/shop/` | `shop.css` | 余额 + 兑换码表单 + 商品格（≥280px 自适应列，1440 三列 / 1920 四列）+ 兑换记录；**舒展层**：≥1024 AuthLayout 外壳放宽到 1280、商品卡 20px 内边距（§7） |
| `/tools/`、`/tools/[slug]` | `tools.css` | 工具卡 + 三步编号 + 功能网格；**自带浅色皮肤已拆，不要复活** |
| `/login/`、`/forgot-password/` | `auth.css` | 880px 双栏外壳：左导语 + 右表单；GitHub 走描边，只有主操作实心 |
| `/account/` | `auth.css` | 五分区 tab（概览 / 登录方式 / 图片 / 接口调用 / 后台）+ 概览钱包与充值档位 `<dialog>` + 改密表单 + 右积分与未读 |
| `/notifications/` | 内联 `<style>` | 未读点 + 筛选行 + 行列表；分页「加载更多」+ 单条删除 + 清空已读 |
| `/messages/` | `messages.css` | 工单列表（筛选行 + 分页）+ 会话视图（气泡 + 回复框 + 关闭/重开）+ 写信弹层；`noindex`，AuthLayout `compact` |
| `/my-images/` | 内联 `<style>` | 筛选行 + 历史卡（模型、尺寸、时间、删除） |
| `/ai-image/` | 内联 `<style>` + `<style is:global>` | **工作台形态，见 §6**——结构仿 PosterFlow，配色走站点令牌、明暗主题自动跟随；`?recipe=` 带入配方、结果可「分享配方」 |
| `/recipes/` | `recipes.css` | 配方广场：页头双动作 + 排序条（最新 / 最热 / 我的）+ `≥240px` 自适应卡墙 + 两栏详情弹层（左图右参数、复制、删除）；`?id=` 深链。可被收录（无 noindex，已进 sitemap） |
| `/relay/` | `relay.css` | 中转站：页头双动作 + 登录态四格仪表行 + 价目卡（模型 id / 成功率 / 五档价格 / 角标）+ 游客只藏用量；`noindex` |
| `/relay/docs/` | `relay.css` | 同一 `page-relay` 皮肤：`rl-doc` 长文档 + 手写 `rl-code` 代码块（不走 Shiki）；`noindex` |
| `/404` | `not-found.css` | 大号衬线 + 单个返回动作 |
| `/admin/` | 内联 `<style>` | 后台首页：运行状态 + 运营概览，`noindex` |
| `/admin/ai-config/`、`/admin/image/` | `admin-console.css` | AI 配置 / 生图开关与定价，共用一套控制台面板 |
| `/admin/announcements/` | 内联 `<style>` | 公告发布与列表 |
| `/admin/comments/` | `admin-comments.css` | 评论审核 |
| `/admin/gallery/` | `upload.css` + `admin-gallery.css` | 图库审核（复用投稿页投放区） |
| `/admin/points/`、`/admin/shop/` | `admin-points.css` + `admin-shop.css` | 积分调整 / 商城与充值档位 |
| `/admin/relay/` | `admin-relay.css` | 中转站模型与计费 |
| `/admin/users/` | `admin-users.css` | 用户管理 |
| `/admin/messages/` | `admin-messages.css` | 工单队列 + 会话（回复 / 关闭 / 拉黑）+ 群发与发送记录 + 设置弹层 |

`noindex` 页面：所有 `/admin/*`、`/upload/`、`/ai-image/`、`/my-images/`、`/notifications/`、`/404`、`/relay/`、`/relay/docs/`，以及 `/login/` `/forgot-password/` `/account/` `/points/` `/shop/`（这几个由 `AuthLayout` 默认带）。它们不得进 sitemap：排除规则在 `astro.config.mjs` 的 `SITEMAP_EXCLUDE`，同时 `public/robots.txt` 屏蔽 `/admin/` 与 `/api/`。**新增公开页要检查是否被误排除，新增私有页要同时加进两处。**

---

## 6. AI 生图页（`/ai-image/`）

**这一页的视觉可以改，功能一行都不能动。** JS 全在 `<script>` 里，靠 id 与 class 抓节点。

### 6.1 结构

```
main.ai-shell.container                站点纸感面板：--aw-* 在页内定义，但值全部来自 design-system 令牌；外壳放宽到 1600px
├─ div.aw-topbar                       左：✦ 标识 + 标题 + 副标题；右：五个模式片（AI 创作 / 配方广场 / 局部重绘 / 无限画布 / 平台图片服务）
├─ div#login-card.aw-login             未登录时与 #app 同屏的一条樱粉预览提示
├─ div#app                             hidden，JS 校验完服务后显示
│  ├─ div.aw-rail                      左：服务灯；右：余额 · 免费额度 · 历史入口
│  └─ div.aw-layout                    minmax(0,380px) + 1fr（≤1200 收 340px，≤1023 单栏）
│     ├─ div.aw-left
│     │  ├─ div#recipe-banner.aw-recipe   配方模式提示（hidden；图 + 名称 + 退出）
│     │  ├─ form#gen-form.aw-form      提示词编译器：面板头 + 图片模型 / 提示词 / 输出参数 / 参考素材 四节 + 表单底
│     │  └─ p#status.ai-status         状态/进度/报错一行
│     └─ div.aw-right
│        ├─ section.aw-stage           生成画面：画布 + 缩略图 + 结果信息行 + 右下「自动化示例」卡
│        └─ section#history-section.ai-history-section   本次会话缩略图
└─ div#share-modal.aw-modal            hidden；分享配方弹层（见 §4.10）
```

设计取舍（改之前请理解）：
- **`--aw-*` 在页内定义、但值是站点令牌的别名**：`--aw-bg: var(--bg)`、`--aw-panel: var(--bg-2)`、`--aw-panel-2: var(--bg-3)`、`--aw-text: var(--ink)`、`--aw-muted: var(--ink-2)`、`--aw-dim: var(--ink-3)`、`--aw-line: var(--rule)`、`--aw-line-2: var(--rule-2)`、`--aw-accent: var(--accent)`、`--aw-accent-2: var(--accent-2)`、`--aw-accent-ink: var(--accent-ink)`、`--aw-green: var(--ok)`、`--aw-red: var(--red)`、`--aw-radius: var(--r-2)`。**文件里不应再有裸 hex / `rgb()`**：半透明叠色一律 `color-mix(in srgb, var(--aw-*) N%, transparent)`，这样深色主题才能自动跟随。
- 顶栏五个模式片里只有「AI 创作」是 `<span aria-current="page">`，其余是链接到 `/recipes/`、`#ref-field`、`#result-canvas`、`/my-images/`；**不要加假的 onClick**，它们是形态元素。
- 配方链路：`?recipe=<id>` → `GET /api/ai-image/recipes/:id` 回填提示词/模型/参数 + 打开 `#recipe-banner`；退出时 `#recipe-banner-close` 清 query。结果动作条里的「分享配方」打开 `#share-modal`，`POST /api/ai-image/recipes` 发布；同一 slot 已发布过要看 `slot.recipeId` 去重。两处都在 JS 里按 id 抓节点，改弹层结构必须同时改脚本。
- 空画布的 `.aw-hero` 是模板里预置的；JS 的 `paintCanvas()` 会用新建的 `.ai-canvas-empty` **整块替换** `#result-canvas` 的子节点，所以标题/说明只在空态出现，不要指望它常驻。
- 网格底 + `CONTENT VISUAL SYSTEM` 水印在 `.ai-canvas::before/::after`；`::after` 的同心圆用了 `mask-image`，≤820px 直接隐藏，避免小屏糊成一片。
- 单价仍在**主操作旁**，文案「单价 450（2K 850）」**不写「积分」**——`renderPrice()` 免费时会写「免费」，带单位会变成「单价 免费 积分」。
- 缩略图 68px，选中项用 `--aw-accent` 内描边；结果动作是文字链不是按钮。
- 生成画面标题行右侧放两条文字链：工单反馈（`[data-ticket-open]`，就地弹工单层，见 §4.13）与「加载已有图片」。**不要再放「绘图广场」**——顶栏的模式片已经有一个，重复。中转站页脚 `rl-doc-hint` 同样挂一条工单反馈。
- 主按钮是**樱粉实色** `var(--aw-accent)`，字色 `--aw-accent-ink`（深色主题=深字 10.60:1，浅色主题=白字 5.78:1），hover 换 `--aw-accent-2`。**不要退回蓝色渐变**，那和站点「唯一强调色=樱粉」冲突；也别把字色方向写反（白字压深色下的浅樱粉只有 1.76:1，深字压浅色下的重樱只有 3.22:1）。
- `.aw-beta` 绿字必须换 `--aw-accent-2`：同色绿字压 14% 绿底只有 4.27:1，强调色压上去 10+。
- 审计脚本 `audit.mjs` 解析不了 `color(srgb …)`，会把 0–1 通道当 0–255，从而误报「对比度 2.95 / 3.63」这类值。真实对比度用 `.workbuddy/tools/contrast2.mjs`（正确解析 `color(srgb)` + 多层 alpha 合成）。

### 6.2 不能动的契约

改 UI 时以下三类东西**保持原样**，否则 JS 会静默失效：

1. **id 全表（50 个）**——按区块记：
   - 登录 / 服务：`login-card` `login-hint` `app` `service-badge` `service-badge-mini`
   - 余额：`balance-chip` `balance-value` `free-chip` `free-left` `price-chip` `price-value` `price-hd-hint`
   - 模型与表单：`model-select` `model-hint` `gen-form` `prompt` `quality` `batch` `ratio`
   - 翻译：`send-lang` `translate-block` `translate-btn` `translate-hint` `translate-panel` `english-prompt` `translate-meta` `translate-clear`
   - 参考素材：`ref-field` `ref-image` `ref-drop` `ref-preview` `gallery-check` `submit`
   - 结果与历史：`status` `result-canvas` `result-meta` `result-strip` `history-section` `history`
   - 配方模式：`recipe-banner` `recipe-banner-img` `recipe-banner-title` `recipe-banner-close`
   - 分享弹层：`share-modal` `share-heading` `share-preview` `share-title-input` `share-desc-input` `share-status` `share-submit`
2. **JS 生成的节点类名**：`.ai-canvas-empty`、`.ai-canvas-spinner`、`.ai-canvas-actions`、`.ai-thumb`、`#history > img`。这些节点不在模板里，**样式必须写在 `<style is:global>`**，否则拿不到 `data-astro-cid`。`.aw-recipe*`、`.aw-modal*`、`.aw-share-*` 在模板里，走普通 `<style>`。
3. **`result-canvas.dataset.state`** 的四个值 `empty / loading / failed / done`。`refDrop.style.borderColor` 会被 JS 直接写内联样式（拖拽高亮），所以 `#ref-drop` 必须是有边框的元素。

改结构但保留 id/class 是安全的；改文案、改 class、改布局都安全；**改 `type`、`value`、`option` 的 value 不安全**（`quality` 的 `standard/hd`、`ratio` 的比例值、`batch` 的数字都是请求参数）。
`quality` / `batch` / `ratio` 三个 `<select>` 上带 `style="min-width:0"`，不是历史垃圾：原生 select 会按最长 option 撑出 180px，360px 下三列会顶出屏幕；样式表里的 `min-width:0` 在 Chromium 上压不住，只能内联。

### 6.3 已知取舍

- 服务灯文字里的 `●` 来自 JS 字符串，所以不要再用 CSS `::before` 加点，会变成两个点。
- 未登录不是「一张登录卡挡住整页」：`#app` 照常渲染（模型、参数、画布都能看），`#login-card` 是顶栏下方一条樱粉预览提示（标题「预览模式」），主按钮文案改为「登录后开始生成」，点击与提交都跳 `/login/?next=%2Fai-image%2F`。本地 `astro dev` 下 `/api/*` 一律 502，游客态会停在「● 生图未开放」，属正常。
- `.ai-shell [hidden] { display: none !important }` 是必需的：`.aw-mode`、`.aw-stat` 等 `display: inline-flex` 会压过浏览器默认的 `[hidden]`。
- 审计脚本报 `.aw-*` 元素的「对比度 1 / 2.12」是**误报**：探针取不到渐变与半透明底色。按令牌实算（§3.1 表）：正文 17.89 / 15.09、次要 5.77 / 7.59、最暗一档 5.13 / 5.30、樱粉压底 5.78 / 10.69、压樱粉的字 5.78 / 10.60，全部达标。真实值用 `.workbuddy/tools/palette-audit.mjs`（两套主题 × 四档宽度）复算。

---

## 7. 断点

| 断点 | 变化 |
| --- | --- |
| `≥1024px` | 舒展层生效（§7.1）；AuthLayout / 工具台外壳放宽 |
| `≤1200px` | `--container-padding` 收 1.5rem；生图左栏 380 → 340px |
| `≤1023px` | 生图页「侧栏 + 内容」双栏转单栏（侧栏 216px 还在，双栏放不下 392+40+画布） |
| `≤980px` | 刊头类页面降列：首页、博客、关于、工具、额度、小说；小说书库单列 |
| `≤860px` | 中转站价目网格、投稿页右栏收窄 |
| `≤820px` | 侧栏折成顶部条 + 横滑导航；搜索岛回到文档流；瀑布流 3 → 2 列；配方详情弹层两栏 → 单栏 |
| `≤760px` | 后台积分 / 商城 / 工具表格降列 |
| `≤720px` | 全站最常用的一档：认证外壳单栏、公告列表、后台卡片、中转站正文 |
| `≤640px` | 认证表单进一步收窄 |
| `≤620px` | 中转站后台表格 |
| `≤600px` | 额度页工具条改为换行 |
| `≤520px` | 按钮满宽、表单内边距降到 16px、页头留白收紧 |

媒体查询里还有 `min-width: 821px`（公告横幅）和 `min-width: 981px`（小说舒展层）两个反向补丁——改之前先确认它不是覆盖别的规则用的。

规则：
- 移动端**不隐藏信息**，只改堆叠顺序；唯一例外是重复的状态提示。
- 每加一个横向布局，都要在 360 / 390 下确认 `scrollWidth === clientWidth`。
- 三列数字行（清晰度/张数/比例）在 390 下保留三列；四列以上才降列。
- 断点不统一是历史包袱。新增响应式规则先看同页已有档位，不要再造 `780` 这种只服务单个组件的值（配方弹层已从 780 并到 820）。

### 7.1 「舒展层」——密集型页面怎么不挤

`.container` 的上限是 `--content: 1080px`，这对**刊头 / 编辑版式**（首页、博客、图库、关于）是合适的留白，但对**工具台 / 数据格 / 多节表单**就是把内容往窄带里塞。站长 2026-11-30 先后两次说「挤在一起」， `/ai-image/` `/deals/` `/shop/` `/stories/` `/points/` 五页都按同一个套路修过：

1. **放宽外壳**，不动 `.container` 本身：在页面自己的样式文件里给外壳类写 `width: min(100% - (var(--container-padding) * 2), Npx); max-width: Npx`。AuthLayout 页面用 `.page-xxx .auth-shell`（特异性压过 `.auth-shell-compact`）。各页上限：生图 1600、额度 1440、小说 1440、商城 1280、积分 1200。
2. **重新分栏**：数据格用 `repeat(auto-fill, minmax(min(≥280px, 100%), 1fr))`，列数随宽度走；固定栏位给明确像素。
3. **放大留白与字号**：卡片内边距 12 → 20px、控件 34 → 40px、正文 13 → 14px（`--text-sm`）、注记保持 13（`--text-xs`，不再往下）。
4. **间距部分整体包进 `@media (min-width: 1024px)`**，窄屏沿用文件里原有的断点，一行不受影响。追加在文件末尾、带 `/* MARK:xxx-spread */` 标记、**纯新增零删改**，方便别的会话对照 `git diff` 看清改了什么。

验收：登录态（mock `/api/*`，见 `.workbuddy/tools/serve-mock.mjs`）下六档宽度溢出 0、`contrast2.mjs` 明暗 0 项、浅/深/1920/390 各截图核对。

---

## 8. 验收流程

改完样式，按顺序跑：

```bash
npx astro dev --port 4321          # 1. 起本地站
npx astro build                    # 2. 构建（末尾出现 safe-delete 沙箱报错属正常，产物已写出）
```

视觉核对（脚本是本地临时工具，在 `.workbuddy/tools/`，**不入库**）：

```bash
cd .workbuddy/tools                 # 脚本读取同目录的 mock-ai.js
node shoot.mjs '[["name","/route/",1440,900]]'                   # 裸页面截图
node evalshot.mjs name /route/ 1440 900 '(()=>{...})()'           # 先注入 JS 再截图（看登录态）
node audit-ai.mjs                                                  # 生图页 6 档宽度溢出审计
node contrast-ai.mjs                                               # 生图页文字对比度（明/暗两轮）
node serve-mock.mjs                                                # 登录态 mock 服务（/api/* 全量假数据）
```

`serve-mock.mjs` 是带登录态的整站 mock（生图、配方、中转站、账户接口都在里面），页面新增接口时先补它，否则 evalshot 只能拍到游客态。

依赖：本机 Edge + `--remote-debugging-port=9222` 的无头实例；`ws` 从 `node_modules/.pnpm` 直接 import。

必须通过的检查：

1. **无横向溢出**：360 / 390 / 768 / 1024 / 1440 / 1920 六档 `scrollWidth - clientWidth === 0`。
2. **对比度**：正文 ≥4.5，≥24px 或 ≥18.66px 粗体 ≥3。新颜色按 §3.1 的表自测。
3. **键盘**：Tab 顺序符合视觉顺序，焦点可见，无 `outline: none`。
4. **双主题**：`document.documentElement.dataset.theme = 'dark'` 后重看一遍（生图页、表单页尤其容易漏）。
5. **空态 / 失败态**：断网或接口 502 时，页面给的是中文空态，不是异常堆栈。
6. **未登录态**：账户类页面必须能给未登录用户一个明确动作（去登录）；`/recipes/` `?id=`、`/ai-image/` `?recipe=` 直接打开也要能进入对应状态。
7. **收录口径**：`npx astro build` 后确认 `dist/sitemap-*.xml` 里没有 §5 标 `noindex` 的路由，且 `/recipes/` `/relay/` 等公开页没被误排除。

---

## 9. 已知坑

1. **Astro 作用域样式**只作用于模板里的元素；JS `createElement` 出来的节点拿不到 `data-astro-cid` → 样式写进 `<style is:global>`。
2. **`[hidden]` 会被 `display` 覆盖**。给元素设了 `display: inline-flex/grid` 之后，`hidden` 属性失效，必须补 `[hidden] { display: none !important }`（生图页、公告页都踩过）。
3. **页面末尾要写 `</BaseLayout>`**。省略时多数情况能编译，但模板改动后会报 `Unexpected token` 且定位到 EOF，极难排查（11-30 生图页重做时踩到）。
4. **`--text-xs` 是 13px 不是 12px**。代码里已无 12px 字面量，`--fs-xs` 只剩 `.type-label` 一处；新写样式一律 `--text-2xs`(11px) 或 `--text-xs`(13px)。
5. **`color-mix()` 与半透明底**：面板底用 `color-mix(in srgb, var(--bg-2) 62%, transparent)`，深浅主题自动适配；不要写死 `#faf8f5` 这类值。
6. **本地 `astro dev` 的 `/api/*` 是 502**（代理到 8788 的 wrangler 没起）。要跑接口用 `npm run dev:api`，否则登录态页面只能靠注入模拟。
7. **构建末尾的 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`** 是沙箱禁止批量删 `dist/.vite`，不影响产物，不要当成失败去回滚。
8. **Shiki 会往 `<pre>` 写内联 `overflow-x: auto`**，不只写 `background-color`。只在样式表里改背景不改 `overflow` 的话，语言条会跟着横向滚动跑掉，而且两个滚动容器会打架（见 §4.9）。
9. **代码块底板有两份来源**：`--code-bg`（CSS）与 `shikiLight/shikiNight` 的 `editor.background`（构建期内联）。改一个必须改另一个，否则主题切换时黑边/白边露出来。
10. **`astro.config.mjs` 是多会话共用的**：里面同时躺着 sitemap 过滤（SEO 会话）和 Shiki 主题（本文件）。只提交自己那部分时，用 `git show HEAD:astro.config.mjs` 取基线、手工拼出「只有自己改动」的版本再 `git add` 暂存，别整文件 `git add`。
11. **原生 `<select>` 的最小宽度不认样式表的 `min-width:0`**（Chromium 上 computed 仍是 `auto`，`!important` 也没用），三列参数必须靠内联 `style="min-width:0"` 才能收进 360px。
12. **页内私有色板要连同 `<style is:global>` 一起改**：JS 动态生成的 `.ai-thumb` / `.ai-canvas-spinner` 拿不到作用域令牌，它们的颜色写在全局块里，漏改就会出现「模板是深色、动态节点还是旧色」。
13. **AuthLayout 页面有两层上限**：`.container` 的 1080 加 `.auth-shell` 自己的 `max-width`（普通 880、compact 跟随容器）。要放宽得同时写 `width` 和 `max-width`，并用 `.page-xxx .auth-shell` 提特异性；不要改 `auth.css`（登录 / 账户 / 通知共用）。
14. **浅色下强调字压自己的半透明底会掉到 4.68–4.98:1**：`color-mix(in srgb, var(--accent) 5~14%, transparent)` 做的选中态 / 悬停态 / 提示块里，再放 `--accent` 的 13px 小字就只是贴着 4.5 线。这些容器里的强调字换 `--accent-2`（做法见 `stories.css` 末尾的 `:is(...)` 容器列表：容器内改局部令牌 `--color-accent-orange: var(--accent-2)`）；深色主题不用动（同底 8.15 起）。
15. **`--color-accent-orange: #c8823f` 是旧令牌**，白底只有 3.12:1，`stories.css` 里 57 处在用。已在 `stories.css` 里 `:root` 别名到 `--accent`；新代码别再引用它的裸色值。
16. **`recipes.css` 是 2026-11-30 收口后的范本**：外壳 `class="container recipes-shell"`、按钮方角、颜色全用新令牌、弹层断点 820。新增页面照它写，不要再出现 `--surface` / `--on-accent, #fff` / 999px 按钮。
17. **`/ai-image/` 当前是 50 个 id**（§6.2），不是早期记录的 39 个。配方模式（`recipe-*`）和分享弹层（`share-*`）的 11 个 id 是后加的；`#app` 初始带 `hidden`，由 JS 显式显示，模板里看不到它是正常的。
18. **sitemap 与 robots 是两份来源**：`astro.config.mjs` 的 `SITEMAP_EXCLUDE` 管「不写进 sitemap」，`public/robots.txt` 管「不许爬」。noindex 页面两边都要覆盖；新增公开页要确认没被正则误伤。
19. **互动小说已彻底下线（2026-12-02）**：页面、接口、`stories.css`、设置与用户内容表全部删除，旧地址 301 回 `/`。库里只剩图像任务里那几条历史流水被一并清掉，余额不受影响。
20. **`home.css` 在 `global.css` 里全局引入**，不是首页专属；往里加规则等于全站生效。
21. **程序聚焦 + `:focus-within` 会在鼠标点击时画出焦点环**。搜索岛点开会 `input.focus()`，`.island-search-form` 原来是一整圈圆角框 + `:focus-within` 琥珀边框和 2px 光晕，看起来像「点一下就多了一圈框」；全局 `input:focus` 还会再给输入框单独套一层 3px 琥珀光晕。现在搜索行只画一条底线（`--rule-2`），焦点时底线转樱粉 + 2px 下划线；输入框用 `#island-search-input:focus` 压掉全局光晕。输入模态仍要分开：`pointerdown` 记鼠标、`keydown` 记键盘，只在 `.is-keyboard` 下显示焦点色；不要改成 `:has(input:focus-visible)`，Chromium 对文本输入在鼠标聚焦时也匹配 `:focus-visible`。
22. **站内搜索不要再用 Pagefind**：它按字切中文（「小说」会命中所有带「小」的页面，作者署名里的「小」也算），而且会把作者简介、相关阅读、评论一并编进索引，导致首页文章互相污染。现在改为构建期输出 `/search-index.json`（文章标题 / 摘要 / 标签 / 纯文本正文 + 固定页面入口），前端做全词子串 AND 匹配，按标题 > 标签 > 分类 > 摘要 > 正文加权；页面标题命中直接置顶。索引约 156KB，只在第一次打开搜索岛时拉取，失败退回构建期元数据。

---

## 10. 变更记录

| 日期 | 改动 |
| --- | --- |
| 2026-12-02 | **互动小说彻底清理**：在上面那条之后，把 7 张用户内容表（云存档 / 发布 / 投喂 / 试玩额度 / 开场历史）删掉，章节插画的 4 条 `image_job`、3 条 `image_asset` 与对应积分流水也清空，R2 的 3 个对象一并删除。余额存在 `point_account`，删流水不改余额。迁移 `0059` |
| 2026-12-02 | **互动小说下线**：删掉 `/stories/`、`/stories/read/`、`/stories/community/`、`/admin/stories/` 四个页面，9 个 `functions/api/(admin/)story/*` 接口，7 个 `src/lib/story-*` 模块与两份样式；导航、搜索岛、搜索索引、后台首页卡片与面板、图片配置里的 `story_enabled`/`standard_points`/`hd_points` 一并清掉；`admin-story.css` 改名 `admin-console.css` 只留生图与 AI 配置共用的控制台样式。旧地址 301 回 `/`。迁移 `0058` 只删设置表与三列，用户内容表保留。构建 200、story 路由全 404、三页 0 报错 |
| 2026-12-02 | **签到改成区间随机 + 周末/节日加成**：发放 = 随机(min,max) + 周六/周日加成 + 节日加成，撞一起就叠加，日历标成「调休上班」的日子不给周末加成。区间 0–100000、三项加成 0–100000，单次合计硬上限 30 万。随机只在服务端摇一次（拒绝采样去偏），`daily_checkin` 落 base/weekend/holiday/label 四列明细，流水描述带「春节 · 节日 +100」这种人话。后台加签到日历（单日 + 批量，上限 366 天），用户页只显示区间不泄露具体值。新增 `scripts/points-check.test.mjs`（11 条纯函数用例）与 `points-check.yml`，`npm run points:check` 可跑。迁移 `0057` |
| 2026-12-01 | **SEO 收尾**：首页与工具页把「站长自用」改成对外开放（AI 绘图与 LiveBot 都是给所有人用的）；34 个只挂 1 篇文章的标签页标 `noindex, follow` 并移出 sitemap（86 → 52 条），页面留着仍可访问，标签统计在 `astro.config.mjs` 里读 frontmatter 得到；补长两篇偏短的摘要；手册 slug 由 `-1-0-5` 改成 `-1-0-8` 并在 `_redirects` 里 301，内链 `manualUrl` 同步；`public/robots.txt` 顶部注明线上会被 Cloudflare 托管段拼接，改本地文件放不开爬虫 |
| 2026-12-01 | **SEO 体检修补**：首页 title 从「渔情」改成「渔情 · AI 与游戏的中文博客」并重写 description（原 33 字）；其余 6 个只有「X · 渔情」的短标题补 `seoTitle`；标签 / 分类页描述改成「带该词的 N 篇，最新一篇：标题」；`/canvas/` 本来 noindex 却进了 sitemap，补进 `SITEMAP_EXCLUDE`；LiveBot 手册正文的 `#` 降成 `##`（与版式 h1 撞了）；文章封面 `alt` 由空串改成标题；补 `og:image:alt` / `og:locale` / `article:published_time` / `article:modified_time`，`og:image:width/height` 只在默认图上写（文章封面是真实尺寸，写死会喂错比例）。sitemap 87 → 86 |
| 2026-12-01 | **工单弹层就地化 + 支持图片**：`/ai-image/` 与 `/relay/` 的工单入口从跳 `/messages/?compose=1` 改成在当前页弹层（`TicketCompose.astro`，三个页面共用，`/messages/` 的原弹层也换成它）。附件单张 ≤2MB、一次 ≤4 张，前端先拦、服务端按魔数再判；字节进 R2 私有桶，`message_attachment` 只存元数据，取图按发起人 / 站长鉴权。后台与用户端的会话里都能看到缩略条。新增迁移 `0056_message_attachment.sql`。本地实测：2 张正常图 201 且 R2 落 2 个对象、3MB / 非图片 / 5 张分别 400、取图 200 字节一致、他人 403、不存在 404 |
| 2026-12-01 | **强调色改樱粉，站点固定深色**：`--amber*` 三枚令牌改名 `--accent*`（全站 119 处引用一并替换，`--color-warning` / `--color-accent-orange` 跟着指过去；`tools.css` 里自指的 `--accent: var(--accent)` 删掉，避免自定义属性自循环）；深色 `#f7b0c4` / `#ffd3dd` / `#1a1014`，浅色 `#b03a63` / `#8f2c55` / `#ffffff`。默认改成夜航，去掉「浅色」这档，切换器改为「暗色 / 跟随系统」两枚文字 tab，`html[data-theme]` 恒写已解析值（无 JS 时静态就是 dark），localStorage 只存 `dark|system`。shikiNight 的 keyword / tag / inline-raw 跟 `--accent`，drawer 画布的选中框改成从令牌读色。新增 `.workbuddy/tools/palette-audit.mjs`（浏览器级 CDP，两套主题 × 四档宽度，同时查横向溢出）。15 页 60 组审计 0 溢出、0 真实不达标 |
| 2026-12-01 | **搜索岛匹配重做**：去掉 Pagefind 的单字切词与页眉页脚污染，新增构建期 `/search-index.json`（文章纯文本 + 站内入口），前端全词 AND + 字段加权并生成正文摘录；「小说」只回互动小说入口，「AI 绘图」先回工作台/广场页面再回文章，「seedream」只命中真正提到的文章 |
| 2026-12-01 | **搜索岛边界重做**：搜索行从「一整圈圆角框 + 全局 input 的 3px 光晕」改成一条下划线，和面板里的结果 / 快捷导航用同一套发丝线；焦点只在键盘操作时把底线转琥珀并加 2px 下划线，鼠标点开保持静态 1px。输入模态用 `.is-keyboard` 区分（`pointerdown` 清、`keydown` 置） |
| 2026-11-30 | **生图页模型下拉重做外观**：原来是浮在面板上的小三角 + 绝对定位的「热」标，读起来像标签不像控件。改成整块控件：`--aw-panel-3` 底 + `--aw-line-2` 框、右侧 38px 箭头槽（竖线分隔 + 实心三角）、hover 框与箭头转色、`:focus-within` 琥珀焦点环；「热」移到「图片模型」节标题。无可用模型时用 `:has(select[hidden])` 连同「热」整块隐藏，不再留空框 |
| 2026-11-30 | **按规范清理代码债**：`recipes.css` 全面收口（`.container` 外壳、按钮方角、新令牌、无 hex 兜底、空态改 `--ink-2`/`--bg-3`、780→820 断点）；`ai-image.astro` 13 处 12px、`auth.css`/`admin-users.css` 12 处 10–11px 全部换令牌，负字距改 `--track-display`，4/5/8px 圆角并到 `--r-1`/`--r-2`，`aw-pill` 改方角；6 处 `font-weight: 800` → `--w-semibold`；`!important` 39 → 14（改特异性替代）；删未使用的 coral/sage，橙色令牌别名到琥珀；`home.css` 从全局改为只在首页引入；`rl-empty` / `rt-empty` 对比度 4.36 → 4.90；`SITEMAP_EXCLUDE` 补 `/relay/`。构建通过，recipes / ai-image 六档溢出 0，明暗对比度 0 |
| 2026-11-30 | **文档与代码对齐**：补 §5 漏掉的路由（`/recipes/`、`/relay/`、`/relay/docs/`、`/stories/read/`、`/stories/community/`，并把 `/admin/*` 拆成真实样式映射，补后台首页与 AI 配置 / 生图管理），修正 `/account/` 为五分区 tab、内联样式页清单；§3 补 §3.4 其余令牌；§4 补弹层 / chips / 文字 tab / 侧栏导航四节，修正「全站只有两处 `!important`」；§6 更新为 5 个模式片、380px 左栏、50 个 id 与配方/分享链路；§7 补全 1200 / 980 / 860 / 760 / 720 / 640 / 620 断点；§8 补 sitemap 验收；§9 补 recipes 旧写法、全局 home.css 等 5 条坑 |
| 2026-11-30 | **四个挤的页面按生图页同一做法舒展**（§7.1）：全站 16 页体检后只有 `/deals/` `/shop/` `/stories/` `/points/` 挤——外壳突破 1080 上限（额度 / 小说 1440、商城 1280、积分 1200），数据格改自适应列（额度 1440 三列 / 1920 四列，商城四列改三列），卡片内边距 12→20、控件 34→46、正文 13→14；间距全包在 ≥1024，窄屏零影响。顺手修两处旧对比度：额度「首推 / 划算」角标 4.08 / 4.44 → 5.77 / 5.39，小说页旧橙 `#c8823f` 3.12 → 琥珀 5.1 并在琥珀底容器内换 `--amber-2`。四文件纯新增 657+ 行零删改；六档溢出 0、明暗对比度 0 项 |
| 2026-11-30 | **生图工作台横向/纵向舒展**：站长说「挤在一起」。本页覆盖 `.container` 的 1080px 上限（`width: min(100% - 2*pad, 1600px)`），左右栏 300→380px（≤1200 收 340px，≤1023 单栏），栏间距 12→22px；面板/块/控件/画布/空态的 padding、gap、高度全面放大（画布 `clamp(360,42vw,500)`→`clamp(430,46vw,620)`，textarea 110→132px）。窄屏断点回收避免挤压。六档溢出 0，明暗对比度 0 项，JS/39 id 原样 |
| 2026-11-30 | **生图工作台改为融入站点 UI**：站长指出「不要连背景色都模仿」。保留 PosterFlow 形态（顶栏 / 左编译器 / 右网格画布 / 空态大字 / 示例卡），把 `--aw-*` 全部改为站点令牌别名（浅色白底纸感、深色夜航自动跟随），蓝主色改琥珀 `--amber` + `--amber-ink`，大标题改中文衬线；全部硬编码 hex/rgb 清零，半透明层走 `color-mix()`。修 `.aw-beta` 绿压绿（4.27→7+）与「热」角标深底（4.47→4.5+）。`contrast2.mjs` 正确解析 `color(srgb)`，明暗两套 0 项；六档宽度溢出 0；JS 与 39 个 id 原样。详见 §6 |
| 2026-11-30 | **AI 生图工作台按 PosterFlow 参考图重做**：页内私有 `--aw-*` 深色工具台，顶栏四模式片 + 300px 提示词编译面板 + 网格/水印画布（空态标题「从预设或自由提示词开始…」）+ 右下自动化示例卡；蓝为主色、琥珀只留给价格与服务提示。脚本与 39 个 id 原样，三列参数靠内联 `min-width:0` 收进 360px，主按钮白字对比度 4.92–5.13。详见 §6 |
| 2026-11-30 | **修浅色代码块看不清**：线上一直是 Shiki 默认 `github-dark`（内联 `#24292e`），暖白页上砸一块深色板、注释只有 2.9:1；同时双主题配置此前从未提交。现落地 `--code-bg`(#faf8f4) + 重调 `shikiLight` 全部 token（最低 5.69:1）、深色注释 `#6c767d`→`#828c93`(4.80)；行内代码改 `--amber-2`(6.02)；滚动容器移到内层 `code`，语言条不再随横向滚动跑掉；块内字号钉 14px/1.72。详见 §4.9 |
| 2026-11-30 | 本文件建立。同日重做 AI 生图页：状态胶囊→仪表行、表单分四节带序号、单价移到主操作旁、画布改为装裱框 + 衬线水印空态、缩略图 68px 带选中描边、结果动作改文字链；单栏时表单收窄到 560px；溢出与对比度全绿 |
| 2026-11-30 | 公告改行列表并修「接口失败把 JSON 错误打屏」；投稿改双栏投放；游戏改整幅屏幕区；互动小说表单列宽 1:0.52 |
| 2026-11-30 | 全站令牌收口：`--text-xs` 12→13px、Shiki 双主题、生图页色值令牌化、圆角并到 `--r-1/2` |
| 2026-11-30 | 白底默认 + 夜航深色；标题回中文衬线、正文无衬线；内容宽统一 1080 |
