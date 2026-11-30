# 网站 UI 设计规范（交接用）

> 适用：`xhz6.com`（仓库 `E:\clblog`，Astro 7 + Cloudflare Pages Functions）。
> 读者：接手的 AI 或开发者。**先读这份，再动样式**。
> 最后更新：2026-11-30（AI 生图页重做同时整理本文件）。

---

## 0. 这份文档和其他文档的分工

| 文件 | 管什么 | 不要在里面写什么 |
| --- | --- | --- |
| `网站UI设计规范.md`（本文件） | **当前生效**的设计语言、令牌、组件契约、页面台账、验收流程 | 未落地的提案、功能逻辑 |
| `AI生图改动.md` | AI 生图的功能与接口改动（翻译链、计费、迁移） | 视觉规范 |
| `网站ui优化.md` | 改造过程与历史决策（含被推翻的方案）、预览稿索引 | 现状（可能已过时） |
| `网站UI原始问题.md` | 一次性问题清单 | — |

本文件描述的是**代码里正在跑的形态**。如果代码和文档冲突，以代码为准，然后回来改文档。

---

## 1. 技术底座

- Astro 7 + `@astrojs/cloudflare`；Tailwind v4 只作工具链存在，**页面样式一律手写 CSS，不写 utility class**（历史遗留的 `--font-weight-extrabold` 这类 Tailwind 变量不要再新增）。
- 内容宽度 `--content: 1080px`（`--container-max-width` 指向它），全站只有这一个内容宽。
- 左侧栏 `--rail: 216px`，`≤820px` 折成顶部条 + 横滑导航。
- 样式分三层，改动前先确认改的是哪层：

| 层 | 文件 | 作用 |
| --- | --- | --- |
| 令牌 | `src/styles/design-system.css` | 颜色 / 字号 / 间距 / 圆角 / 动效。**只有一个来源** |
| 骨架 | `src/styles/global.css` | 侧栏、正文排版、代码块、`.container`、`.eyebrow`、`.button` |
| 页面 | `src/styles/<page>.css` 或页面内联 `<style>` | 每页一块，页面类挂在 `<body class="page-xxx">` 上限定作用域 |

页面 → 样式文件的对应见 §5。`ai-image.astro`、`my-images.astro`、`account.astro`、`notifications.astro`、`login.astro` 等用**内联 `<style>`**，其余用独立 css。

新增页面时：独立 css + `bodyClass="page-xxx"` + `.page-xxx` 前缀，不要往 `global.css` 里加页面专属规则。

---

## 2. 设计语言

一句话：**白底纸感的编辑部版式**——衬线标题、发丝线分组、一个琥珀色强调点、方形控件。

`/ai-image/` 是**形态例外、配色不例外**：站长 2026-11-30 要求按 PosterFlow 参考图重做工作台结构（顶栏 + 左编译器 + 右网格画布），随后明确「结合当前网站 UI 来做，不要连背景色都模仿」。因此页内 `--aw-*` 令牌**全部指向 `design-system.css` 的站点令牌**（`--aw-bg: var(--bg)`、`--aw-accent: var(--amber)` …），浅色白底纸感、深色夜航自动跟随；唯一允许私有的是布局尺寸（`--aw-radius` 也走 `--r-2`）。不要把 `--aw-*` 提到全局，它只在 `<main>` 内有效。

### 2.1 五条原则

1. **一个强调色，只给「当前、可点、数字」。** 全站只有 `--amber` 一个彩色；其余靠明度分层。成功/危险色只用于状态，不做装饰。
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

---

## 3. 令牌

全部定义在 `src/styles/design-system.css`，深色由 `:root[data-theme="dark"]` 覆盖。**不要在页面里写十六进制颜色**，需要新色先加令牌。

### 3.1 颜色

| 语义令牌 | 浅色（默认） | 深色 | 用途 |
| --- | --- | --- | --- |
| `--bg` | `#ffffff` | `#101214` | 页面底 |
| `--bg-2` | `#f8f6f2` | `#171a1d` | 面板 / 悬停底 |
| `--bg-3` | `#f0ece5` | `#1e2226` | 抬起层：画布底、缩略图底、行内代码底 |
| `--code-bg` | `#faf8f4` | `#182027` | 代码块底板。**必须与 `astro.config.mjs` 里 `editor.background` 逐字节一致** |
| `--ink` | `#191714` | `#eae6df` | 正文与标题 |
| `--ink-2` | `#6b655c` | `#aaa49a` | 次要文字、动作链接 |
| `--ink-3` | `#736d62` | `#8f877c` | 标签、序号、说明 |
| `--rule` | `#e9e5df` | `#262b30` | 发丝线（组内） |
| `--rule-2` | `#d8d1c7` | `#3a4147` | 分区线、输入框边框 |
| `--amber` | `#b45309` | `#e4a055` | 唯一强调色 |
| `--amber-2` | `#92400e` | `#f1c68c` | 强调色悬停 |
| `--amber-ink`（别名 `--on-accent`） | `#ffffff` | `#18120a` | 压在意色块上的字 |
| `--ok` / `--red` / `--teal` | `#1f7a4d` / `#b42318` / `#0f766e` | 浅化 | 仅状态 |

旧别名 `--color-*`、`--surface`、`--muted`、`--accent`、`--border` 仍然有效，指向上面这些。**新代码用新名**。

实测对比度（WCAG，脚本按 sRGB 相对亮度算）：

| 组合 | 浅色 | 深色 |
| --- | --- | --- |
| `--ink` / `--bg` | 17.89 | 15.09 |
| `--ink-2` / `--bg` | 5.77 | 7.59 |
| `--ink-3` / `--bg` | 5.13 | 5.30 |
| `--ink-3` / `--bg-2` | 4.75 | 4.93 |
| `--amber` / `--bg` | 5.02 | 8.46 |
| `--amber-ink` / `--amber` | 5.02 | 8.37 |
| `--ok` / `--bg` | 5.32 | 8.01 |
| `--red` / `--bg` | 6.57 | 5.77 |
| `--amber-2` / `--bg-3`（行内代码） | 6.02 | 10.06 |
| 语法色 / `--code-bg`（代码块最暗一档） | 5.69 | 4.80 |

全部 ≥4.5。**新加的前景色必须落在这张表的量级**，`--ink-3` 已经是最低一档，不要再往下调浅。代码块的 13 个语法色各自实测值写在 `astro.config.mjs` 的 `tokenColors` 注释里，改色时顺手更新。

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
- 焦点：输入控件 `border-color: var(--amber)` + `box-shadow: 0 0 0 3px color-mix(in srgb, var(--amber) 12%, transparent)`；链接与按钮用浏览器默认焦点环，不要 `outline: none`。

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
- 状态灯**不加边框和底色**，用文字色表达状态：`online`→`--ok`，`cooldown/busy`→`--amber`，`offline`→`--red`。
- 读数数字：`--amber` + `--font-mono` + `font-variant-numeric: tabular-nums`。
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
| 实心（主操作） | `background/border: var(--amber)`，字 `--on-accent`，38px 高，方角 | 页面唯一主操作：开始生成、提交审核、去登录 |
| 描边（次操作） | 透明底 + `1px --rule-2`，悬停转 `--amber` 边框与字 | 翻译、清空、筛选 |
| 文字（第三级） | 仅 `border-bottom: 1px --rule-2`，悬停转 `--amber` | 打开原图、上传到图库、清空译文 |

一个屏里**最多一个实心按钮**。禁用态 `opacity: .45; cursor: not-allowed`。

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

- 容器 `--bg-3` + `1px --rule` + 居中，文字 `--ink-3` 13px，最多 26 字一行。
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
- Shiki 给 `<pre>` 内联了 `background-color` **和 `overflow-x: auto`**，样式表压不掉，只能用 `!important` 覆盖 `.prose .astro-code`——这是全站唯一被允许的两处 `!important`（另一处是 `[hidden]`）。
- 行内代码用 `--bg-3` 底 + **`--amber-2`**（`--amber` 在 `--bg-3` 上只有 4.26:1）。
- 块内字号 14px / 行高 1.72，**不要吃 `.prose code` 的 `0.86em`**（会掉到 13.76px）。
- 语法色在 `astro.config.mjs` 的 `shikiLight` / `shikiNight`（`tokenColors`），不在 CSS 里。改色时把对比度写在注释旁边，底座是 `--code-bg`，**每个 token 都要 ≥4.5**。

---

## 5. 页面台账

「形态」= 已经落地的结构，不是提案。

| 路由 | 样式 | 形态 |
| --- | --- | --- |
| `/` | `home.css` | 刊头 + 左大图特写 + 右索引 |
| `/blog/`、`/categories/*`、`/tags/*` | `global.css` | 2 列封面卡，无封面用带琥珀顶线的文字卡；标签最多 3 枚 |
| `/blog/[slug]` | `global.css` | 衬线大标题 + 提要 + 页边注目录 + 双主题代码块（见 §4.9） |
| `/gallery/` | `global.css` | 瀑布流 3 列，按张数收缩：1 张 → 720 单列、2 张 → 900 双列；注记压在 35% 起的渐隐遮罩上 |
| `/upload/` | `upload.css` | 左虚线投放区 + 待提交列表（`n/5` 计数、清空），右今日额度 + 投稿须知，底部动作右对齐 |
| `/announcements/` | `announcements.css` | 描边类型标签 + 标题同行 + 右对齐日期的行列表；失败显示空态 |
| `/games/` | `games.css` + `SnakeGame.astro` | 整幅 24×15 屏幕区 + 记录条 + 按键帮助行，无卡片描边 |
| `/stories/` | `stories.css` | 创建表单与阅读区列宽 `1 : 0.52`，模板四卡，右侧空态与存档位 |
| `/deals/` | `deals.css` | 筛选工具条（窄屏换行、tab 横滑）+ 三列数据格 + 方法说明 |
| `/about/` | `about.css` | 竖版「渔」章 + 三列指标 + 侧栏标号的故事区 |
| `/points/` | `points.css` | 余额块 + 签到 + 流水表（正负分色） |
| `/shop/` | `shop.css` | 余额 + 兑换码表单 + 商品格 + 兑换记录 |
| `/tools/`、`/tools/[slug]` | `tools.css` | 工具卡 + 三步编号 + 功能网格；**自带浅色皮肤已拆，不要复活** |
| `/login/`、`/forgot-password/` | `auth.css` | 880px 双栏外壳：左导语 + 右表单；GitHub 走描边，只有主操作实心 |
| `/account/` | `auth.css` | 四分区 tab（绑定 / 图片 / 后台）+ 改密表单 + 右积分与未读 |
| `/notifications/` | `auth.css` | 未读点 + 筛选行 + 行列表 |
| `/my-images/` | 内联 `<style>` | 筛选行 + 历史卡（模型、尺寸、时间、删除） |
| `/ai-image/` | 内联 `<style>` | **工作台形态，见 §6**——结构仿 PosterFlow，配色走站点令牌、明暗主题自动跟随 |
| `/404` | `not-found.css` | 大号衬线 + 单个返回动作 |
| `/admin/*` | `admin-*.css` | 文字 tab + 数据面板 + 等宽表格 + 右侧调整面板 |

---

## 6. AI 生图页（`/ai-image/`）

**这一页的视觉可以改，功能一行都不能动。** JS 全在 `<script>` 里，靠 id 与 class 抓节点。

### 6.1 结构

```
main.ai-shell.container                站点纸感面板：--aw-* 在页内定义，但值全部来自 design-system 令牌
├─ div.aw-topbar                       左：✦ 标识 + 标题 + 副标题；右：四个模式片（AI 创作 / 局部重绘 / 无限画布 / 平台图片服务）
├─ div#login-card.aw-login             未登录时与 #app 同屏的一条琥珀预览提示
└─ div#app
   ├─ div.aw-rail                      左：服务灯；右：余额 · 免费额度 · 历史入口
   └─ div.aw-layout                    minmax(0,300px) + 1fr
      ├─ div.aw-left
      │  ├─ form#gen-form.aw-form      提示词编译器：面板头 + 图片模型 / 提示词 / 输出参数 / 参考素材 四节 + 表单底
      │  └─ p#status.ai-status         状态/进度/报错一行
      └─ div.aw-right
         ├─ section.aw-stage           生成画面：画布 + 缩略图 + 结果信息行 + 右下「自动化示例」卡
         └─ section#history-section.ai-history-section   本次会话缩略图
```

设计取舍（改之前请理解）：
- **`--aw-*` 在页内定义、但值是站点令牌的别名**：`--aw-bg: var(--bg)`、`--aw-panel: var(--bg-2)`、`--aw-panel-2: var(--bg-3)`、`--aw-text: var(--ink)`、`--aw-muted: var(--ink-2)`、`--aw-dim: var(--ink-3)`、`--aw-line: var(--rule)`、`--aw-line-2: var(--rule-2)`、`--aw-accent: var(--amber)`、`--aw-accent-2: var(--amber-2)`、`--aw-accent-ink: var(--amber-ink)`、`--aw-green: var(--ok)`、`--aw-red: var(--red)`、`--aw-radius: var(--r-2)`。**文件里不应再有裸 hex / `rgb()`**：半透明叠色一律 `color-mix(in srgb, var(--aw-*) N%, transparent)`，这样深色主题才能自动跟随。
- 顶栏四个模式片里只有「AI 创作」是 `<span aria-current>`，其余是链接到 `#ref-field`、`#result-canvas`、`/my-images/`；**不要加假的 onClick**，它们是形态元素。
- 空画布的 `.aw-hero` 是模板里预置的；JS 的 `paintCanvas()` 会用新建的 `.ai-canvas-empty` **整块替换** `#result-canvas` 的子节点，所以标题/说明只在空态出现，不要指望它常驻。
- 网格底 + `CONTENT VISUAL SYSTEM` 水印在 `.ai-canvas::before/::after`；`::after` 的同心圆用了 `mask-image`，≤820px 直接隐藏，避免小屏糊成一片。
- 单价仍在**主操作旁**，文案「单价 450（2K 850）」**不写「积分」**——`renderPrice()` 免费时会写「免费」，带单位会变成「单价 免费 积分」。
- 缩略图 68px，选中项用 `--aw-accent` 内描边；结果动作是文字链不是按钮。
- 主按钮是**琥珀实色** `var(--aw-accent)`，字色 `--aw-accent-ink`（浅色主题=白字 5.02:1，深色主题=深字 8.37:1），hover 换 `--aw-accent-2`。**不要退回蓝色渐变**，那和站点「唯一强调色=琥珀」冲突；也别用白字压深色主题下的浅琥珀（只有约 1.9:1）。
- `.aw-beta` 绿字必须换 `--aw-accent-2`：同色绿字压 14% 绿底只有 4.27:1，深琥珀压上去 7+。
- 审计脚本 `audit.mjs` 解析不了 `color(srgb …)`，会把 0–1 通道当 0–255，从而误报「对比度 2.95 / 3.63」这类值。真实对比度用 `.workbuddy/tools/contrast2.mjs`（正确解析 `color(srgb)` + 多层 alpha 合成）。

### 6.2 不能动的契约

改 UI 时以下三类东西**保持原样**，否则 JS 会静默失效：

1. **id 全表**：`login-card` `login-hint` `app` `service-badge` `service-badge-mini` `balance-chip` `balance-value` `free-chip` `free-left` `price-chip` `price-value` `price-hd-hint` `model-select` `model-hint` `gen-form` `prompt` `send-lang` `translate-block` `translate-btn` `translate-hint` `translate-panel` `english-prompt` `translate-meta` `translate-clear` `quality` `batch` `ratio` `ref-field` `ref-image` `ref-drop` `ref-preview` `gallery-check` `submit` `status` `result-canvas` `result-meta` `result-strip` `history-section` `history`。
2. **JS 生成的节点类名**：`.ai-canvas-empty`、`.ai-canvas-spinner`、`.ai-canvas-actions`、`.ai-thumb`、`#history > img`。这些节点不在模板里，**样式必须写在 `<style is:global>`**，否则拿不到 `data-astro-cid`。
3. **`result-canvas.dataset.state`** 的四个值 `empty / loading / failed / done`。`refDrop.style.borderColor` 会被 JS 直接写内联样式（拖拽高亮），所以 `#ref-drop` 必须是有边框的元素。

改结构但保留 id/class 是安全的；改文案、改 class、改布局都安全；**改 `type`、`value`、`option` 的 value 不安全**（`quality` 的 `standard/hd`、`ratio` 的比例值、`batch` 的数字都是请求参数）。
`quality` / `batch` / `ratio` 三个 `<select>` 上带 `style="min-width:0"`，不是历史垃圾：原生 select 会按最长 option 撑出 180px，360px 下三列会顶出屏幕；样式表里的 `min-width:0` 在 Chromium 上压不住，只能内联。

### 6.3 已知取舍

- 服务灯文字里的 `●` 来自 JS 字符串，所以不要再用 CSS `::before` 加点，会变成两个点。
- 未登录不是「一张登录卡挡住整页」：`#app` 照常渲染（模型、参数、画布都能看），`#login-card` 是顶栏下方一条琥珀预览提示（标题「预览模式」），主按钮文案改为「登录后开始生成」，点击与提交都跳 `/login/?next=%2Fai-image%2F`。本地 `astro dev` 下 `/api/*` 一律 502，游客态会停在「● 生图未开放」，属正常。
- `.ai-shell [hidden] { display: none !important }` 是必需的：`.aw-mode`、`.aw-stat` 等 `display: inline-flex` 会压过浏览器默认的 `[hidden]`。
- 审计脚本报 `.aw-*` 元素的「对比度 1 / 2.12」是**误报**：探针取不到渐变与半透明底色。按令牌实算：正文 16.4、次要 7.35、最暗一档 5.60、蓝底白字 4.92–5.13，全部达标。

---

## 7. 断点

| 断点 | 变化 |
| --- | --- |
| `≤1023px` | 生图页、投稿页等「侧栏 + 内容」双栏页转单栏（侧栏 216px 还在，双栏放不下 392+40+画布） |
| `≤820px` | 侧栏折成顶部条 + 横滑导航；搜索岛回到文档流；瀑布流 3 → 2 列 |
| `≤600px` | 额度页工具条改为换行 |
| `≤520px` | 按钮满宽、表单内边距降到 16px、页头留白收紧 |

规则：
- 移动端**不隐藏信息**，只改堆叠顺序；唯一例外是重复的状态提示。
- 每加一个横向布局，都要在 360 / 390 下确认 `scrollWidth === clientWidth`。
- 三列数字行（清晰度/张数/比例）在 390 下保留三列；四列以上才降列。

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
```

依赖：本机 Edge + `--remote-debugging-port=9222` 的无头实例；`ws` 从 `node_modules/.pnpm` 直接 import。

必须通过的检查：

1. **无横向溢出**：360 / 390 / 768 / 1024 / 1440 / 1920 六档 `scrollWidth - clientWidth === 0`。
2. **对比度**：正文 ≥4.5，≥24px 或 ≥18.66px 粗体 ≥3。新颜色按 §3.1 的表自测。
3. **键盘**：Tab 顺序符合视觉顺序，焦点可见，无 `outline: none`。
4. **双主题**：`document.documentElement.dataset.theme = 'dark'` 后重看一遍（生图页、表单页尤其容易漏）。
5. **空态 / 失败态**：断网或接口 502 时，页面给的是中文空态，不是异常堆栈。
6. **未登录态**：账户类页面必须能给未登录用户一个明确动作（去登录）。

---

## 9. 已知坑

1. **Astro 作用域样式**只作用于模板里的元素；JS `createElement` 出来的节点拿不到 `data-astro-cid` → 样式写进 `<style is:global>`。
2. **`[hidden]` 会被 `display` 覆盖**。给元素设了 `display: inline-flex/grid` 之后，`hidden` 属性失效，必须补 `[hidden] { display: none !important }`（生图页、公告页都踩过）。
3. **页面末尾要写 `</BaseLayout>`**。省略时多数情况能编译，但模板改动后会报 `Unexpected token` 且定位到 EOF，极难排查（11-30 生图页重做时踩到）。
4. **`--text-xs` 是 13px 不是 12px**，历史样式里写死 `12px` 的地方会显得跳档。
5. **`color-mix()` 与半透明底**：面板底用 `color-mix(in srgb, var(--bg-2) 62%, transparent)`，深浅主题自动适配；不要写死 `#faf8f5` 这类值。
6. **本地 `astro dev` 的 `/api/*` 是 502**（代理到 8788 的 wrangler 没起）。要跑接口用 `npm run dev:api`，否则登录态页面只能靠注入模拟。
7. **构建末尾的 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`** 是沙箱禁止批量删 `dist/.vite`，不影响产物，不要当成失败去回滚。
8. **Shiki 会往 `<pre>` 写内联 `overflow-x: auto`**，不只写 `background-color`。只在样式表里改背景不改 `overflow` 的话，语言条会跟着横向滚动跑掉，而且两个滚动容器会打架（见 §4.9）。
9. **代码块底板有两份来源**：`--code-bg`（CSS）与 `shikiLight/shikiNight` 的 `editor.background`（构建期内联）。改一个必须改另一个，否则主题切换时黑边/白边露出来。
10. **`astro.config.mjs` 是多会话共用的**：里面同时躺着 sitemap 过滤（SEO 会话）和 Shiki 主题（本文件）。只提交自己那部分时，用 `git show HEAD:astro.config.mjs` 取基线、手工拼出「只有自己改动」的版本再 `git add` 暂存，别整文件 `git add`。
11. **原生 `<select>` 的最小宽度不认样式表的 `min-width:0`**（Chromium 上 computed 仍是 `auto`，`!important` 也没用），三列参数必须靠内联 `style="min-width:0"` 才能收进 360px。
12. **页内私有色板要连同 `<style is:global>` 一起改**：JS 动态生成的 `.ai-thumb` / `.ai-canvas-spinner` 拿不到作用域令牌，它们的颜色写在全局块里，漏改就会出现「模板是深色、动态节点还是旧色」。

---

## 10. 变更记录

| 日期 | 改动 |
| --- | --- |
| 2026-11-30 | **生图工作台横向/纵向舒展**：站长说「挤在一起」。本页覆盖 `.container` 的 1080px 上限（`width: min(100% - 2*pad, 1600px)`），左右栏 300→380px（≤1200 收 340px，≤1023 单栏），栏间距 12→22px；面板/块/控件/画布/空态的 padding、gap、高度全面放大（画布 `clamp(360,42vw,500)`→`clamp(430,46vw,620)`，textarea 110→132px）。窄屏断点回收避免挤压。六档溢出 0，明暗对比度 0 项，JS/39 id 原样 |
| 2026-11-30 | **生图工作台改为融入站点 UI**：站长指出「不要连背景色都模仿」。保留 PosterFlow 形态（顶栏 / 左编译器 / 右网格画布 / 空态大字 / 示例卡），把 `--aw-*` 全部改为站点令牌别名（浅色白底纸感、深色夜航自动跟随），蓝主色改琥珀 `--amber` + `--amber-ink`，大标题改中文衬线；全部硬编码 hex/rgb 清零，半透明层走 `color-mix()`。修 `.aw-beta` 绿压绿（4.27→7+）与「热」角标深底（4.47→4.5+）。`contrast2.mjs` 正确解析 `color(srgb)`，明暗两套 0 项；六档宽度溢出 0；JS 与 39 个 id 原样。详见 §6 |
| 2026-11-30 | **AI 生图工作台按 PosterFlow 参考图重做**：页内私有 `--aw-*` 深色工具台，顶栏四模式片 + 300px 提示词编译面板 + 网格/水印画布（空态标题「从预设或自由提示词开始…」）+ 右下自动化示例卡；蓝为主色、琥珀只留给价格与服务提示。脚本与 39 个 id 原样，三列参数靠内联 `min-width:0` 收进 360px，主按钮白字对比度 4.92–5.13。详见 §6 |
| 2026-11-30 | **修浅色代码块看不清**：线上一直是 Shiki 默认 `github-dark`（内联 `#24292e`），暖白页上砸一块深色板、注释只有 2.9:1；同时双主题配置此前从未提交。现落地 `--code-bg`(#faf8f4) + 重调 `shikiLight` 全部 token（最低 5.69:1）、深色注释 `#6c767d`→`#828c93`(4.80)；行内代码改 `--amber-2`(6.02)；滚动容器移到内层 `code`，语言条不再随横向滚动跑掉；块内字号钉 14px/1.72。详见 §4.9 |
| 2026-11-30 | 本文件建立。同日重做 AI 生图页：状态胶囊→仪表行、表单分四节带序号、单价移到主操作旁、画布改为装裱框 + 衬线水印空态、缩略图 68px 带选中描边、结果动作改文字链；单栏时表单收窄到 560px；溢出与对比度全绿 |
| 2026-11-30 | 公告改行列表并修「接口失败把 JSON 错误打屏」；投稿改双栏投放；游戏改整幅屏幕区；互动小说表单列宽 1:0.52 |
| 2026-11-30 | 全站令牌收口：`--text-xs` 12→13px、Shiki 双主题、生图页色值令牌化、圆角并到 `--r-1/2` |
| 2026-11-30 | 白底默认 + 夜航深色；标题回中文衬线、正文无衬线；内容宽统一 1080 |
