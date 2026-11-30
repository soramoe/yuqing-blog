# xhz6.com 最初版 UI 缺陷档案

> 只读档案，给后续接手的 AI / 工程师看。
> 描述的是**改动前**的原始状态，不是当前工作区。当前工作区已有一套未提交的修复，读当前文件会和本文对不上。

---

## 0. 元信息与复现方式

| 项 | 值 |
| --- | --- |
| 站点 | `xhz6.com` / `E:\clblog` |
| 技术栈 | Astro 7 + Tailwind v4 + Cloudflare Pages Functions |
| 原始提交 | `c91dae5`（`main`，2026-11-29） |
| 档案日期 | 2026-11-30 |
| 范围 | 全站视觉、布局、组件、可达性、移动端、样式工程 |
| 原始截图 | `.shots-home.png`、`.shots-blog.png`、`.shots-post.png`、`.shots-mobile.png`（均被 git 跟踪） |
| 规划文档 | `网站ui优化.md` §1（当时的评估）、§2（改版方案） |

**复现原始源码，不要直接读工作区：**

```bash
cd /e/clblog
mkdir -p .orig && git archive HEAD src/styles src/pages src/components src/layouts src/lib astro.config.mjs | tar -x -C .orig
# 然后读 .orig/src/...，所有行号均以该副本为准
```

**复现统计数据：**

```bash
cd .orig
grep -rhoE '#[0-9a-fA-F]{3,8}\b' src/styles --include=*.css | tr 'A-F' 'a-f' | sort -u | wc -l
grep -rho '1px solid' src/styles/*.css | wc -l
grep -rhoE 'letter-spacing: *-[0-9.]+em' src/styles/*.css | wc -l
grep -ro 'var(--text-xs)' src | wc -l
grep -rhoE 'font-family: *(Consolas|var\(--font-family-mono\))' src --include=*.css --include=*.astro | wc -l
grep -rn 'outline: *none' src/styles/*.css | wc -l
```

**对比度公式**：WCAG 相对亮度，`L = 0.2126R + 0.7152G + 0.0722B`（通道先做 sRGB 线性化），比值 `(L1+0.05)/(L2+0.05)`。本档案所有比值都用这个公式复算。

**术语**

- `P0`：可直接导致读不清、点不到、移动端不可用或内容跳变。
- `P1`：显著拖累观感、可读性或一致性，但不阻断访问。
- `P2`：维护性 / 工程一致性。
- “原色”指 `c91dae5` 中的十六进制值。
- “表面色”指 `--color-bg-secondary` / `--surface`（`#171815`），不是页底。

---

## 1. 一句话结论

不是“没设计”，而是四套配色、两套标题层级和 381 条几乎看不见的描边同时在运行；最硬的问题是白字压蓝只有 2.66:1、输入框边界 1.41:1、移动端 120px 双层吸顶，以及首页 / 图库没有可见标题。版式骨架（左侧栏、列表、文章页）本身可用。

---

## 2. 严重度总表

| 级别 | 问题 | 数量 / 证据 |
| --- | --- | --- |
| P0 | 白字压强调蓝 | 2.66:1（`#fff` on `#8298ff`） |
| P0 | 输入框边界与焦点 | 边框 1.41:1；12 处 `outline: none` |
| P0 | 文章标题只有 14px | `global.css:1142-1145` |
| P0 | 移动端双层吸顶 | 56px + 64px = 120px |
| P0 | 首页 / 图库无可见 h1 | `index.astro:42`、`gallery.astro:42` |
| P1 | 配色系统四分裂 | 48 个 CSS 色值 / 64 个全源色值 |
| P1 | 描边泛滥且不可见 | 381 处 `1px solid`，线对底 1.41:1 |
| P1 | 中文负字距 | 53 处，`-0.075em` 9 处 |
| P1 | 12px 承载全部元信息 | CSS 385 处 + 模板 19 处 |
| P1 | 等宽字体当正文 | 173 处 |
| P1 | 博客 4 列 + 标签无上限 | `global.css:732`；`blog.ts:44-52` 无截断 |
| P1 | 导航编号跳号 | 01–10 后直接 12 |
| P1 | 移动端导航折行 / 标签裁切 | `global.css:2425-2431`、`2496-2508` |
| P1 | 工具页整页浅色孤岛 | `tools.css:1-35`，25 个色值 |
| P1 | 代码块写死 GitHub Dark 内联色 | `#24292e`，见 §5.6 |
| P1 | 无浅色模式 | `color-scheme: dark`，`prefers-color-scheme` 0 次 |
| P2 | 样式分散 / 内联 | 20 个 CSS 文件，7 页 + 5 组件内联 `<style>` |
| P2 | Tailwind 引入但零 utility | `global.css:1`，utility 命中 0 |
| P2 | 圆角 / 层级 / 动效无刻度 | 9 种圆角、8 个 z-index、7 种时长 |

---

## 3. 配色系统

### 3.1 原始令牌与实测对比度

`src/styles/design-system.css`：

| 行 | 令牌 | 值 | 对页底 `#10110f` | 判断 |
| --- | --- | --- | --- | --- |
| 10 | `--color-bg` | `#10110f` | — | 橄榄绿黑，大面积发脏绿 |
| 11 | `--color-bg-secondary` | `#171815` | 1.06:1 | 与页底几乎同色 |
| 12 | `--color-text` | `#eef0e9` | 16.48:1 | 过亮，长文发白 |
| 13 | `--color-text-secondary` | `#92968e` | 6.29:1 | 合格 |
| 14 | `--color-border` | `#2c302a` | **1.41:1** | 线基本不可见 |
| 15 | `--color-border-strong` | `#474c44` | 2.15:1 | 偏低 |
| 18 | `--color-primary` | `#8298ff` | 7.11:1 | 冷紫蓝，与橄榄底冷暖相反 |
| 19 | `--color-primary-dark` | `#6a7dd9` | 3.78:1（白字） | 实心按钮 hover 不够 |
| 20 | `--color-primary-light` | `#a8b8ff` | 1.92:1（白字） | 更低 |
| 23-25 | success / warning / danger | `#62d28a` / `#e3b341` / `#e38276` | 10.01 / 9.73 / 6.96 | 语义色本身可用 |

**最硬的失败**：`--on-accent: #fff`（`global.css:25`）压在 `--color-primary: #8298ff` 上只有 **2.66:1**。AA 正文要 4.5、大字要 3，两头都不够。登录按钮 hover 用 `#eef0e9` 压同色蓝，低到 **2.32:1**（`auth.css:144-148`）。

深色写在同一组：`#eef0e9` 在 `#8298ff` 上 2.32，`#fff` 在 `#6a7dd9` 上 3.78。

### 3.2 四套配色同时存在

1. **站点主色板**：橄榄黑 + 冷紫蓝（上表）。
2. **代码块**：Astro Shiki 默认 `github-dark`，以内联样式写死 `background-color:#24292e;color:#e1e4e8`。内联样式优先级高于样式表，光改 CSS 改不掉。
3. **工具页**：`src/styles/tools.css:1-35` 在 `body.page-tools` 作用域重定义 `--background:#f3f6fa`、`--surface:#fff`、`--accent:#1f6fb2`、`color-scheme: light`，整页浅色天蓝；而组件里用 `--color-primary` 的部分仍是 `#8298ff`，形成浅底上的第二套蓝。
4. **页面局部硬编码**：`SnakeGame.astro` 有 `#0e1311`、`#8298ff`、`#c6d0ff`、`#ffb45c`（约 320-370、662-926 行）；`admin/ai-config.astro` 有 `#7ec699`、`#e2a355`（约 265-271 行）。

结果是同一页同时“发绿 + 发蓝 + 发灰”，强调色既当链接、又当标签底、又当装饰，信号功能失效。

### 3.3 色值总量

- `src/styles` 内不同 hex：**48**。
- 全 `src`（含 Astro 内联样式）：**64**。
- 令牌层只定义了 16 个颜色，其余是页面自造。
- `tools.css` 一个文件 25 个。

### 3.4 分层靠线，而线是看不见的

表面色对页底 1.06:1，边框对页底 1.41:1。卡片与页面几乎没有明度差，只能靠边框分组；边框又看不见，于是继续加线。这是 §4.1“描边泛滥”的根因。

---

## 4. 排版

### 4.1 标题层级倒挂

| 元素 | 字号 | 文件 |
| --- | --- | --- |
| 文章 h1 | **14px** | `global.css:1142-1145` |
| 文章提要 `.article-deck` | 18px | `global.css:1156-1161` |
| 文章正文 `.prose` | 18px | `global.css:1260-1265` |
| 列表页 h1 | `clamp(2.2rem, 4.2vw, 3.4rem)` ≈ 35–54px | `global.css:1118-1123`、令牌在 `design-system.css:48` |

最该被第一眼看到的页面，标题比提要和正文都小。截图 `.shots-post.png` 的第一视觉落点是提要，不是标题。

### 4.2 负字距打在中文上

- 负 `letter-spacing`：**53 处**。
- `-0.075em`：**9 处**，分布于 `about.css:31`、`design-system.css:108`、`games.css:28`、`global.css:524`、`global.css:1123`、`points.css:84`、`shop.css:77`、`stories.css:22`、`tools.css:355`。
- 另有 `-0.085em`、`-0.08em`、`-0.07em` 等。
- 中文是方块字，负字距让笔画相接；再叠 `line-height: 0.9` 一类紧行高，长标题会挤成一块。
- `letter-spacing` 取值共 31 种，没有刻度。

### 4.3 12px 断档

- `--text-xs`（12px）被引用 **404 次**：CSS 385、模板 19。
- 日期、分类、标签、统计、按钮说明、筛选项、页脚全在 12px。
- 字号表是 12/14/16/18/20/24/30/40，12 与 14 之间没有 13。
- 正文用 14px（`--text-sm`）的情况同样普遍。

### 4.4 等宽字体当普通字体用

- 等宽声明 **173 处**：硬编码 `Consolas` 101 处 + `var(--font-family-mono)` 72 处。
- 序号、日期、分类、标签、按钮说明、统计、页脚都等宽，整页像命令行。

### 4.5 衬线栈没有跨平台落点

```css
/* global.css:1262 */
font-family: Georgia, "Songti SC", "Noto Serif SC", serif;
```

- Georgia 没有汉字。
- `Songti SC` 只有 macOS 自带。
- Windows 直装时一路退到系统宋体；18px 细宋在 `#10110f` 暗底上发虚。
- 开发机装了 Noto Serif SC 才正常，用户机器未必。
- `--font-family-serif` 令牌虽在 `design-system.css:34` 定义，但全站 **0 次使用**，正文是硬编码的 `Georgia` 栈，令牌名存实亡。
- 全站无 `@font-face`、无自托管。

### 4.6 正文与标题的字体分裂

- 正文 `.prose` 用衬线（上）。
- 文章小节标题 `.prose h2` 用无衬线 `"Segoe UI", "Microsoft YaHei"`（`global.css:1271-1277`）。
- 结论：标题无衬线、正文衬线，和常规编辑排版相反。

### 4.7 长中文标题被强制单行截断

```css
/* global.css:927-938 */
.post-card h2 {
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

在 4 列、每列约 230px 的卡片里，中文标题被切成一行省略号，例如“10 月 29 日 AI 观察：模型越来越强…”。摘要也被 `-webkit-line-clamp: 3` 截断（`global.css` 附近），但标题只剩一行。

### 4.8 字体栈

- 全局正文：`"Segoe UI", "Microsoft YaHei"`（`global.css:61`），即默认模板观感。
- 展示体、中文衬线过渡都没有。

---

## 5. 结构与组件

### 5.1 描边泛滥

- `1px solid` **381 处**。
- 卡片、标签、统计格、按钮、输入、页脚、导航项全部描边。
- 线的对比度 1.41:1，盒子既不像结构也不像留白，只剩一排看不见的框。

### 5.2 博客 4 列 + 标签无上限

- `global.css:732`：`grid-template-columns: repeat(4, minmax(0, 1fr))`（≥1201px）。
- `PostCard.astro` 渲染全部标签；`src/lib/blog.ts:44-52` 的 `rankTagsForCard` 只排序、**不截断**。
- 卡片上的标签用 `max-height` 限制两排后裁掉（`global.css:989-1003`），文章页顶部可挂 6 枚。
- 截图 `.shots-blog.png` 里，标签区比标题加摘要还高。

### 5.3 一个页面三种 chip

- 分类：描边小块（`global.css:707-712`）。
- 标签：10% 蓝底胶囊（`components.css:114-123`）。
- 统计：三格描边表格（`global.css:660-689`）。
- 后台导航又是一种胶囊（`AdminNav.astro` 内联样式）。

### 5.4 圆角无刻度

硬编码至少 9 种：`50%`、`999px`、`99px`、`24px`、`20px`、`16px`、`14px`、`12px`、`11px`、`10px`、`9px`，另有 5 档 token。同一页面混用直角、圆角、全圆。

### 5.5 统计做成表格

博客统计（文章/分类/标签）是三格描边表（`global.css:660-689`）；列表页和关于页也各自重复了一套。

### 5.6 代码块

- `astro.config.mjs` 没有 `markdown.shikiConfig`。
- 构建产物：`<pre class="astro-code github-dark" style="background-color:#24292e;color:#e1e4e8”…>`。
- 页面底 `#10110f`，代码块 `#24292e`，是第四套颜色。
- 内联色压过样式表；无语言页眉；行内码用 `--surface`（对页底 1.06:1）做底，几乎分不出。

### 5.7 卡片封面 fallback

- 紫蓝渐变 + 竖条纹 + `FIELD NOTE` + 分类首字（`global.css` 约 840-900 行）。
- 没有封面时整块是装饰渐变，和正文没有关系。

### 5.8 按钮

- 实心蓝 + 6px 圆角（`components.css:8-53`）。
- 主按钮白字压蓝 2.66:1。
- 次要按钮透明描边，线 1.41:1。

---

## 6. 可达性

### 6.1 表单边界与焦点

```css
/* auth.css:224-242 */
.auth-email-form input {
  border: 1px solid var(--color-border); /* 1.41:1 */
  outline: none;
  background: var(--color-bg);           /* 与页底同色 */
}
.auth-email-form input:focus {
  border-color: var(--color-primary);    /* 只换 1px 边框颜色 */
}
```

- 字段边界对背景 1.41:1，低于 UI 组件要求的 3:1。
- 背景等于页底，字段像“浮在页面上的一块空”。
- 焦点只改 1px 边框颜色，没有环、没有加粗；`outline: none` 全站 12 处。
- 覆盖：admin 三处、auth、deals、shop、stories、upload、global 的评论与搜索。

### 6.2 强调色过载

`#8298ff` 同时是链接、标签文字、标签底、按钮底、当前项、统计数字、装饰线。页面里“蓝”出现十几次，没有一处独占“当前 / 可点 / 数字”。

### 6.3 12px 标签低于 AA

`--color-text-secondary` 6.29 合格，但 12px 的 `--text-xs` 大量用于序号、日期、标签，很多落在 `--color-border` 或更低的组合上；`#6e7579` 一类灰在浅色工具页只有约 4.0:1。

### 6.4 无浅色模式

- `design-system.css:6`：`color-scheme: dark`。
- 全站 `prefers-color-scheme` **0 次**。
- 没有切换组件，没有 `data-theme`。
- 唯一浅色是工具页硬编码，且只覆盖工具页。

### 6.5 图库信息只能 hover

- 公开图库条目没有可见标题 / 日期，信息只在 `alt` 和 `aria-label` 里（`gallery.astro` 约 70-95 行）。
- 注记显隐绑定 `:hover` / `:focus-visible`（`global.css:2066-2095`），触屏没有 hover。
- 私密图只用 blur 加遮罩，没有文字说明。

---

## 7. 移动端

### 7.1 双层吸顶吃 120px

```css
/* global.css:2253-2269 */
body.has-search-island { padding-top: 56px; }
.site-header { position: sticky; top: 0; }        /* 只在搜索岛页面 */
body.has-search-island .site-header { top: 56px; }
.site-header .container { height: 64px; }
```

- 搜索岛 `position: fixed`（`global.css:188-208`）。
- `body` 预留 56px，顶栏再吸在 56px 下方，合计 120px 常驻。
- 844px 高的屏幕占 14%。
- 只在 `/blog/` 列表类路径出现（`BaseLayout.astro:60-61` 的 `showSearchIsland`）。

### 7.2 导航折行

```css
/* global.css:2425-2431 */
.site-nav a[href="/stories/"] > span:last-child {
  width: 2.15em;
  line-height: 1.08;
  word-break: break-all;
}
```

- 11 项横向滚动（`global.css:2284-2296` 隐藏滚动条），到 520px 又把“互动小说”强拆两行。
- 顶栏变高、基线不齐，右侧“游戏/工具/额度/兑换”被挤出视口。
- 没有渐隐、没有当前位置提示。

### 7.3 标签裁切

- 卡片标签最多两排，`overflow: hidden` 整枚裁掉（`global.css:989-1003`）。
- `@media (pointer: coarse)` 又把标签最小高度加到 36px（`global.css:2496-2508`），进一步加高。
- 390px 截图 `.shots-mobile.png` 可见标签贴到视口右缘、末枚被切。

### 7.4 图库

- 注记依赖 hover（§6.5）。
- 私密图 blur 7px，触屏上点按前不知道是什么。

### 7.5 断点

- 1200（3 列）/ 820（2 列）/ 520（1 列）三档卡片列数，和内容的 1040/1120/1180 三种宽度并存（§9）。

---

## 8. 信息架构与内容

### 8.1 首页没有可见标题

```astro
<!-- index.astro:42 -->
<h1 class="sr-only">{SITE.name} · {SITE.tagline}</h1>
```

- 页面上没有任何站名或标题；首屏是两个 24px 的 h2“最近的光影 / 最近写的”。
- 新访客落地不知道这是什么站。
- 截图 `.shots-home.png` 里整页找不到站点标题。

### 8.2 图库也没有可见标题

```astro
<!-- gallery.astro:42 -->
<h1 class="sr-only">{SITE.name}图库</h1>
```

- 整页只有一行工具条和图片流。

### 8.3 首页空态留大洞

- `src/data/gallery.json` 为 `[]`。
- 静态构建时首页左栏只输出一行“图库里还没有图片。”（`index.astro:82-86`），约 60% 版面空白。
- 整页高度全靠右栏文章索引撑（`.shots-home.png`）。
- 线上靠 JS 追加上传图，但首屏先看到洞。

### 8.4 导航编号跳号

- `Header.astro:4-14` 是 10 项；站内信永久 `hidden`，却占编号 `navItems.length + 1`（`:46-50`）；登录写死 `+2`（`:63-64`）。
- 实际显示 01–10，下一项直接 **12 登录**。
- 编号暗示顺序，但内容是并列的。

### 8.5 文章页标签抢在标题前

- `blog/[...slug].astro:70-77`：标签在 `.article-topline` 右上角，5–6 枚蓝胶囊。
- 标签块的视觉重量高于 14px 的标题。

### 8.6 装饰性组件

- 首页右下的网络状态心电图（`index.astro:146-186`）+ `4G · 1.4 Mbps · 100 ms RTT`，在编辑式版面里像监控面板。
- “继续逛逛”三张描边卡（`index.astro:197-225`）与文章列表同权。
- 首页标签云（`index.astro:227-236`）重复博客筛选。

---

## 9. 工程一致性

### 9.1 样式分散

- `src/styles` 下 20 个 CSS 文件。
- 7 个页面、5 个组件内联 `<style>`，共 18 个 `<style>` 块。
- `ai-image.astro` 1499 行（约 1300 行 CSS，`:176-1499`）；`stories.astro` 2923 行（`:1695-2923`）；`admin/ai-config.astro` 1163 行。
- 改一个令牌要在二十几个文件里核对。

### 9.2 Tailwind 空转

- `global.css:1` 引入 `@import "tailwindcss"`。
- 全站 utility class 命中 **0**（只有 preflight 生效）。

### 9.3 宽度不统一

- 内容 `--container-max-width: 1040px`（`design-system.css:99`）。
- 博客 `width: min(100%, 1040px)`（`global.css:619`）。
- 工具 `min(calc(100% - 64px), 1120px)`（`tools.css:56`）。
- 互动小说 `max-width: 1180px`（`stories.css:1788`）。
- 登录 shell `max-width: 1040px`（`auth.css:21`）实际另有规则。
- 同一站四种正文宽度。

### 9.4 层级与动效无刻度

- `z-index`：`1`（9 次）、`2`（5 次）、`3`、`40`、`100`、`450`、`500`、`1000`，共 8 个值。
- 过渡时长 7 种（140–320ms），`transition: all` 出现在 `components.css:31`。
- 阴影仅 19 处，暗底几乎不可见。

### 9.5 死令牌 / 静态文本

- `--font-family-serif` 定义但零使用。
- `--color-accent-orange/coral/sage` 仅 `admin-story.css` 使用。
- `NavBell`、`--text-strong` 等别名层层转发，难以追踪。
- 大量英文大写标签（`FIELD NOTE`、`WRITING ARCHIVE`、`ON THIS PAGE`）用等宽 + 拉字距，增加噪声。

---

## 10. 根本原因

1. **令牌层后来才补，页面没回填**：design-system 定义了变量，但页面仍各写各的 hex；`tools.css` 直接在作用域覆盖全局令牌。
2. **缺少“一个强调色”的约束**：蓝色同时承担链接、标签、按钮、状态，无法形成信号。
3. **对比度按“看起来深”而不是按公式验**：正文 16.48 很亮，边框 1.41 很暗，中间没有可用层级。
4. **移动端用补丁而不是布局**：搜索岛固定在 fixed，再给 body 和 header 各补 56px；导航用强制断词。
5. **组件历史各自实现**：按钮、标签、统计、后台导航各有一套几何和配色。
6. **无视觉回归 / 无 a11y 检查**：色值、描边、12px 数量持续增长（46→48 色、380→381 线、163→173 等宽）。
7. **编辑性装饰没有约束**：编号、英文小标签、心电图、渐变 fallback 同时出现，但没有主次。

---

## 11. 审计脚本

### 11.1 对比度

```js
const L = (h) => {
  const c = [1, 3, 5]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
  const x = L(a), y = L(b);
  return ((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2);
};
// 原始关键对
console.log(ratio("#ffffff", "#8298ff")); // 2.66
console.log(ratio("#eef0e9", "#8298ff")); // 2.32
console.log(ratio("#2c302a", "#10110f")); // 1.41
console.log(ratio("#171815", "#10110f")); // 1.06
```

### 11.2 结构计数

```bash
grep -rho '1px solid' src/styles/*.css | wc -l
grep -rhoE 'letter-spacing: *-[0-9.]+em' src/styles/*.css | wc -l
grep -ro 'var(--text-xs)' src | wc -l
grep -rn 'outline: *none' src/styles/*.css | wc -l
grep -rn 'white-space: nowrap' src/styles/global.css | wc -l
```

### 11.3 路由与溢出

本地起 `astro dev` 后，逐路由在 360/390/768/1024/1440/1920 下测：

```js
document.documentElement.scrollWidth - document.documentElement.clientWidth
```

原始状态在 390 下不横向溢出，但导航折行、标签裁切仍然存在。

### 11.4 截图对照

- `.shots-home.png`：首页 h1 缺失、左栏空洞、右栏监控挂件。
- `.shots-blog.png`：4 列、6 枚标签、三格统计表。
- `.shots-post.png`：14px 标题、标题上方胶囊、GitHub Dark 代码块。
- `.shots-mobile.png`：双层吸顶、导航两行、标签贴边。

---

## 12. 如果重做，按这个顺序

1. **令牌**：统一色板、字体、字号、圆角、间距；给中文补落点；先换令牌再动任何选择器。
2. **可达性**：实心强调色改深字；输入框 3:1 边框 + 可见焦点环；补 `prefers-reduced-motion` 之外的 `prefers-color-scheme` 或主题开关。
3. **标题层级**：文章 h1 提到 30–38px；列表页 h1 不再 54px。
4. **移动端**：搜索岛移出 fixed 层；导航单行横滑 + 渐隐；标签改文本或限高。
5. **结构**：去描边、4 列改 2/3 列、标签限 3 枚、统计改行内、三种 chip 收敛。
6. **页面**：首页补可见 h1、空态补位；图库补标题与常显注记。
7. **代码块**：自定义 Shiki 主题，清掉 `#24292e` 内联色。
8. **工程**：内联样式迁回 CSS、统一宽度、删除死令牌、决定 Tailwind 去留。

规划与设计取值以 `网站ui优化.md` §2 为准；本文只负责记录“原来坏在哪”。

---

## 13. 验收清单

- [ ] 所有正文 / 背景对比度 ≥ 4.5，大字 ≥ 3。
- [ ] 表单控件边界 ≥ 3:1，焦点环可见且不是只换颜色。
- [ ] 文章 h1 大于提要、大于正文。
- [ ] 中文标题无负字距；衬线栈在 Windows 有落点或自托管。
- [ ] 卡片无“看不见的框”；分组靠留白 / 明度。
- [ ] 标签最多 3 枚且为文本或低视觉重量。
- [ ] 首页 / 图库有可见 h1；空态有内容。
- [ ] 360–1920 六档无横向溢出；导航不折行。
- [ ] 触屏不依赖 hover 获取信息。
- [ ] 代码块底色与页面同族；无内联 GitHub 色。
- [ ] 浅色模式可用，`color-scheme` 随主题切换。
- [ ] 全站只有一个强调色承担“当前 / 可点 / 数字”。

---

## 14. 备注

- 原始状态没有横向溢出（`scrollWidth === clientWidth`，390 实测），所以“没溢出”不等于“移动端没问题”。
- 工具页是唯一浅色页，检查时容易被误判为“已经有浅色模式”。
- 文章页标题的 14px 不是笔误，是当时的统一设置；`.article-header h1` 与 `.page-heading h1` 是两套规则。
- `.shots-*.png` 是原始证据，不要用修复后的截图覆盖。
