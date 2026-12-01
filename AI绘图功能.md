# AI 绘图功能说明（给接手的 AI / 开发者）

> 项目：xhz6.com 博客（Astro 全静态 + Cloudflare Pages Functions + D1 + R2）。
> 本文覆盖 `/ai-image/` AI 绘图工作台，以及 2026-11-30 新增的 **AI 配方分享**
> （`/ai-image/` 结果上的「分享配方」+ 公开广场 `/recipes/`）。
> 读完后应能独立修改生图参数、扩展模型、维护配方功能，不必翻聊天记录。
>
> 相关历史文档：`AI生图改动.md`（2026-11-28 ~ 29 的生图系统交接，Colab 时代历史）。
> 本文以当前代码为准，与旧文档冲突时信本文。

---

## 0. 一句话架构

登录用户在 `/ai-image/` 提交提示词 → `POST /api/ai-image/generate` 校验模型与积分、
预扣积分、写 `image_job` → `src/lib/image-service.ts` 调 `image-router.ts`
按 `image_provider.features` 白名单选供应商适配器 → 云端出图 → 存 R2
`ai/images/YYYY/MM/<jobId>.<ext>` → 写 `image_asset`、任务置 `succeeded`。
失败自动退积分。

分享配方：用户对某张成功结果点「分享配方」→ `POST /api/ai-image/recipes`
校验图片归属 → 把私有 R2 对象 **复制** 一份到公开桶 `ai/recipes/...` →
写 `image_recipe` 快照 → 广场 `/recipes/` 展示；别人点「用这个配方创作」会
带着提示词与参数回到 `/ai-image/?recipe=<id>`。

---

## 1. 代码地图

| 路径 | 作用 |
| --- | --- |
| `src/pages/ai-image.astro` | 生图工作台页面（HTML + 全部前端逻辑，单文件） |
| `src/pages/recipes.astro` | 配方广场页面（列表 + 详情弹层，纯前端取数） |
| `src/pages/my-images.astro` | 「我的生图历史」 |
| `src/styles/recipes.css` | 配方广场样式（站点 design-system 令牌） |
| `src/lib/image-service.ts` | 建任务、扣/退积分、调用路由、落 R2、写 `image_asset` |
| `src/lib/image-router.ts` | 按特征白名单与优先级选供应商，处理冷却熔断 |
| `src/lib/image-providers.ts` | 各适配器能力（是否支持参考图、是否英文优先） |
| `src/lib/image-settings.ts` | `image_setting` / `image_provider` 读取与类型 |
| `src/lib/image-schema.ts` | Drizzle 表定义：`image_job` / `image_asset` / `image_provider` 等 |
| `src/lib/image-recipe.ts` | **配方**常量、行类型、序列化、公共列清单 |
| `functions/api/ai-image/generate.ts` | `GET` 配置+模型列表；`POST` 生图 |
| `functions/api/ai-image/translate.ts` | 提示词中译英 |
| `functions/api/ai-image/mine.ts` | 我的生图记录列表 |
| `functions/api/ai-image/mine/[jobId].ts` | 删除自己的一张生图（R2 + asset，job 置 deleted） |
| `functions/api/ai-image/recipes/index.ts` | **配方**列表（GET）/ 发布（POST） |
| `functions/api/ai-image/recipes/[id].ts` | **配方**详情（GET）/ 删除（DELETE） |
| `functions/api/ai-image/recipes/[id]/image.ts` | **配方**效果图（公开桶） |
| `functions/api/ai-image/recipes/[id]/use.ts` | **配方**使用计数 +1 |
| `functions/api/image/asset/[jobId].ts` | 生图原图读取（按 `image_job.permission` 分公开/私有桶） |
| `migrations/0047_image_recipes.sql` | **配方**表与索引 |

页面数据全部走 `functions/` API，Astro 侧没有 SSR；不要在 `.astro` 里
直接读 D1/R2。新增页面同样用「静态壳 + 客户端 fetch」。

---

## 2. 数据模型

### 2.1 `image_job`（一次生成任务）

关键列：`id`、`request_id`（客户端 UUID，和 user 组成唯一索引防重）、
`user_id`、`feature`（`image_studio` / `story_chapter` / `admin_test`）、
`prompt`、`english_prompt`、`negative_prompt`、`quality`（`standard` / `hd`）、
`aspect_ratio`、`points_cost`、`balance_after`、`status`
（`pending|processing|succeeded|failed`，删除后写 `deleted`）、`provider_id`、
`model`、`permission`（`private` / `public`）、`is_free_trial`。

### 2.2 `image_asset`（出图文件）

`job_id` 一对一，`r2_key`、`content_type`、`width`、`height`、`size_bytes`、
`prompt`。原图存哪个桶由 `image_job.permission` 决定：
`private` → `MEDIA_PRIVATE_BUCKET`（`yuqing-private-media`），
`public` → `MEDIA_BUCKET`（`yuqing-media`，对外 `https://media.xhz6.com`）。
`/api/image/asset/<jobId>` 按权限判断后从对应桶读。

### 2.3 `image_recipe`（配方，迁移 0047）

```sql
image_recipe(
  id text primary key,
  user_id text not null -> user(id) on delete cascade,
  job_id text -> image_job(id) on delete set null,
  title text not null,
  description text not null default '',
  prompt text not null,
  english_prompt text,
  negative_prompt text not null default '',
  provider_id text, provider_name text not null default '',
  model text not null default '',
  quality text not null default 'standard',
  aspect_ratio text not null default '1:1',
  image_key text not null,             -- 公开桶里的副本
  image_content_type text not null default 'image/png',
  width integer not null default 0,
  height integer not null default 0,
  status text not null default 'published',  -- published|hidden|deleted
  use_count integer not null default 0,
  created_at integer not null,
  updated_at integer not null
)
```

索引：

- `image_recipe_job_unique`：`(job_id)` 部分唯一，条件
  `job_id IS NOT NULL AND status != 'deleted'`——同一张图只能分享一次，
  删掉后可重新分享。
- `image_recipe_public_idx`：`(status, created_at DESC)`。
- `image_recipe_hot_idx`：`(status, use_count DESC, created_at DESC)`。
- `image_recipe_user_idx`：`(user_id, created_at DESC)`。

设计要点：配方是**快照**（提示词、比例、清晰度、模型名都复制），不依赖
`image_job` 行继续存在；图片是**独立副本**，不是原图硬链接。因此：

- 用户在「我的生图历史」删除原图，已发布配方仍可看、可用；
- 删除配方只删公开副本，不影响用户的原始生图；
- 原图权限永远是 `private`，分享不修改 `image_job.permission`，
  也不会让 `/api/image/asset/<jobId>` 变成公开。

---

## 3. 生图链路（当前行为）

### 3.1 前端提交

`src/pages/ai-image.astro` 的 `form#gen-form` 提交时：

```json
POST /api/ai-image/generate
{
  "requestId": "<crypto.randomUUID()>",
  "model": "<image_provider.id>",
  "prompt": "中文或英文提示词，6~2000 字",
  "english_prompt": "可选，英文框内容优先",
  "quality": "standard | hd",
  "aspectRatio": "1:1|4:5|16:9|9:16|4:3|3:4|21:9|auto",
  "init_images": ["data:image/png;base64,...", null]
}
```

`init_images` 是参考图槽位数组（最多 2 张）：下标 0 对应提示词里的 `@图1`，
下标 1 对应 `@图2`；中间空槽用 `null` 占位，尾部空槽可省略。旧字段
`init_image`（单张字符串）仍兼容，标注重绘 `/api/ai-image/edit` 就走它。

响应 `201`：

```json
{
  "jobId": "...",
  "url": "/api/image/asset/<jobId>",
  "pointsCost": 450,
  "balance": 1234,
  "width": 1280,
  "height": 720,
  "providerId": "ark-seedream",
  "providerName": "火山方舟 Seedream",
  "note": "可选提示"
}
```

**`jobId` 是分享配方的钥匙**：前端把它存进每个批量结果槽
`BatchSlot.jobId`，成功后才渲染「分享配方」按钮。

### 3.2 服务端

`createAndRunImageJob`（`src/lib/image-service.ts`）：

1. 校验 feature/quality/比例，按 `studio_points`（1K）与
   `studio_hd_points`（2K）计价，免费试用额度优先；
2. 原子扣积分（`point_account` + `point_transaction`）；
3. 写 `image_job`（`pending`→`processing`）；
4. `routeImageGeneration` 选供应商出图；
5. 写 R2，写 `image_asset`，job 置 `succeeded`；
6. 任一步失败：refund 积分，job 置 `failed`，错误写 `error_message`。

参考图只发给 `providerSupportsInitImage(adapter)` 为真的适配器，并按
`providerMaxInitImages(adapter)` 截断（当前 ark-images / openai-images 各 2 张）；
其他适配器回退纯文生图并在 `note` 说明「参考图已忽略」。提示词里的 `@图N`
由 `applyReferencePrompt`（`src/lib/image-providers.ts`）替换成对应语言的指代并
补一行「图1=第1张参考图」式说明；没有 `@` 记号且只有 1 张时保持原文不变。
只有槽位字段 `init_images` 会触发替换，标注重绘的 `init_image` 模板原样发送。

负面提示词是**内置**的：`src/lib/image-limits.ts` 的 `BUILTIN_NEGATIVE_PROMPT`
在 `createAndRunImageJob` 里与调用方追加的词合并后写入 `image_job.negative_prompt`，
调用方只能追加不能覆盖。分发规则：

- 有 `negative_prompt` 参数的路径原文发送：`dashscope-images`、`workers-ai`，
  以及 `openai-images` 文生图分支里的 SD 系模型；
- 没有该参数的路径（GPT `images/edits`、GPT 文生图、方舟 Seedream、智谱 GLM）
  由 `appendAvoidClause` 拼成 `Avoid: …` / `避免：…` 从句加到提示词末尾；
  GLM 的 1000 字上限内负面从句最多占 300 字。

提示词与负面词上限常量都在 `src/lib/image-limits.ts`，页面、接口、翻译/改写共用。
ark 把参考图按槽位顺序作为 `image: Base64[]` 发送；openai 适配器走
`images/edits` multipart，单张用 `image`、多张用重复的 `image[]`。

### 3.3 模型与开关

- `image_setting.enabled`：生图总开关。
- `image_setting.story_enabled`：互动小说插画独立开关。
- `image_provider.features` 含 `image_studio` 才会出现在 `/ai-image/` 下拉框。
- 供应商状态优先级：`unconfigured` > `error`（最近调用失败）>
  `cooldown` > `ready`，前端服务灯跟随当前选中模型。
- 当前在架适配器：`workers-ai`、`dashscope-images`、`openai-images`、
  `ark-images`、`bigmodel-image`。新增适配器要同时改
  `IMAGE_PROVIDER_ADAPTERS`、路由与后台表单白名单。

---

## 4. 配方分享（本次新增）

### 4.1 用户视角

1. 在 `/ai-image/` 生成成功后，结果下方操作条出现「分享配方」。
2. 点击弹窗，预填提示词前 60 字为标题，可改标题（≤60 字）与说明（≤300 字）。
3. 发布后按钮变成「查看配方」，跳到 `/recipes/?id=<recipeId>`。
4. `/recipes/` 广场可按「最新 / 最热」排序；登录用户有「我的配方」。
5. 详情弹层展示效果图、提示词、英文提示词、模型/比例/清晰度、作者、使用次数。
6. 「用这个配方创作」→ `/ai-image/?recipe=<id>`：自动填入提示词、英文提示词、
   清晰度、比例；若该模型仍在线则一并选中。页面顶部出现「正在使用配方」横幅。
7. 真正点「开始生成」时，前端 `POST /use` 给配方计数 +1（刷新页面不计）。

### 4.2 发布服务端流程（`POST /api/ai-image/recipes`）

请求体：

```json
{ "jobId": "<生图任务 id>", "title": "可选", "description": "可选" }
```

校验顺序：

1. `Origin` 必须与站点同源（防 CSRF）；必须登录；
2. `jobId` 格式 `^[a-zA-Z0-9-]{8,80}$`；
3. 查 `image_job JOIN image_asset LEFT JOIN image_provider`：
   记录存在、`user_id` 是当前用户、`feature='image_studio'`、`status='succeeded'`；
4. 同一 `job_id` 已有非 deleted 配方 → `409` 并回传 `recipeId`；
5. 该用户非 deleted 配方数 ≥ `RECIPE_USER_LIMIT`（60）→ `429`；
6. 从原图所在桶读对象（≤20MB）；
7. 生成 `recipeId = crypto.randomUUID()`，写入公开桶：
   `ai/recipes/YYYY/MM/<recipeId>.<ext>`，`Cache-Control: public, max-age=31536000, immutable`；
8. 插入 `image_recipe`；插入失败则删除刚写的对象（唯一索引竞争时二次查询并回 `409`）。

成功 `201`：

```json
{
  "item": { "...": "见 4.3 RecipeItem" },
  "id": "<recipeId>",
  "title": "实际落库标题",
  "description": "实际落库说明"
}
```

### 4.3 `RecipeItem` 序列化（`src/lib/image-recipe.ts`）

```ts
{
  id, title, description, prompt, englishPrompt, negativePrompt,
  providerId, providerName, model, quality: "standard"|"hd",
  aspectRatio, width, height, useCount, createdAt,
  imageUrl: "/api/ai-image/recipes/<id>/image",
  author: { id, name, image },
  isOwner: boolean   // 对当前会话
}
```

`RECIPE_SELECT_COLUMNS` 是各端点共用的 SELECT 列清单；改列名时只改一处。

### 4.4 API 一览

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/ai-image/recipes?sort=new\|hot&page=1` | 游客可 | 公开列表，每页 24；返回 `{items,page,pageSize,total,sort}` |
| `GET /api/ai-image/recipes?mine=1` | 需登录 | 自己的全部（含隐藏），`401` 未登录 |
| `POST /api/ai-image/recipes` | 需登录 + 同源 | 发布，见 4.2 |
| `GET /api/ai-image/recipes/<id>` | 公开 | 详情；隐藏配方仅作者/站长可见，否则 404 |
| `GET /api/ai-image/recipes/<id>/image` | 公开 | 公开桶图片，长缓存；非 published 返回 404 |
| `POST /api/ai-image/recipes/<id>/use` | 游客可 + 同源 | 使用次数 +1 |
| `DELETE /api/ai-image/recipes/<id>` | 作者或站长 + 同源 | 物理删除行 + 公开副本，返回 204 |

站长判定：`isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, userId)`。

### 4.5 前端实现位置

- `/ai-image/`：`openShareModal` / `closeShareModal` / `shareSubmit` 点击处理；
  `renderMeta` 在有 `slot.jobId` 时渲染「分享配方」或「查看配方」；
  `applyRecipeFromQuery` 读取 `?recipe=` 并预填；提交生成前 `POST /use`。
- `/recipes/`：`loadList`（分页 + 排序 + mine）、`openDetail`（写
  `?id=` 便于分享链接）、`popstate` 同步、删除、复制提示词。
  详情不是独立路由（站点全静态），所以分享链接是 `/recipes/?id=<id>`。

### 4.6 边界与限制

- 单账号最多 60 条非删除配方；单张图只能分享一次（删除后可重发）。
- 标题 ≤60 字，说明 ≤300 字，提示词快照 ≤2000 字，英文 ≤2000 字。
- 图片副本上限 20MB（生成图通常远小于此）。
- 不校验内容安全：配方内容就是用户自己的提示词与生成图，展示走用户主动发布。
- `status='hidden'` 已预留，但当前没有任何入口会写它；站长如需下架，可直接改库
  或后续加管理端点。
- 删除是物理删除；没有回收站。

---

## 5. 鉴权与安全约定

- 所有写操作（发布、删除、使用计数）检查 `Origin` 与当前请求同源；
  跨域直接 `403`。
- 会话：`createAuth(env, new URL(request.url)).api.getSession({headers})`。
- 图片读取：配方图只从公开桶 `MEDIA_BUCKET` 读；原图仍走
  `/api/image/asset/<jobId>` 的权限判断。
- 分享图片的 R2 key 由服务端生成（UUID + 固定前缀），不接收用户路径，
  无目录穿越面。
- 列表/详情返回的作者名来自 `user.name`；不要额外暴露邮箱等字段。

---

## 6. 本地开发与部署

### 6.1 本地

```bash
pnpm install
pnpm dev            # 只跑 Astro，/api 代理到 127.0.0.1:8788
pnpm dev:api        # astro build + wrangler pages dev dist --port 8788
pnpm dev:all        # 两条一起起（见 scripts/dev.mjs）
```

- 环境变量在 `.dev.vars`（不要提交真实密钥）。
- 本地 D1：`pnpm db:migrate:local`；也可单条执行：
  `npx wrangler d1 execute yuqing-auth --local --file migrations/0047_image_recipes.sql`。
- 本地 R2 持久化在 `.wrangler/state/v3`；手动塞对象时注意
  `wrangler r2 object put ... --local --persist-to .wrangler/state`
  （`--persist-to` 自己会再拼 `v3/`，别写成 `.wrangler/state/v3`）。

### 6.2 类型/构建检查

```bash
npx astro build                                   # 页面构建
npx wrangler pages functions build --outdir .wrangler/fnbuild   # Functions 编译
```

项目未安装独立 `tsc`；以上两步能覆盖语法与打包错误。

### 6.3 部署

1. **先执行迁移 `0047_image_recipes.sql`**（远程 D1）：
   `npx wrangler d1 execute yuqing-auth --remote --file migrations/0047_image_recipes.sql`
2. 推送 `main`，Cloudflare Pages 自动构建部署。
3. 部署后线上验证：
   - `GET /api/ai-image/recipes` 返回 `{items:[],...}` 而不是 500；
   - 生成一张图，结果条出现「分享配方」，发布后 `/recipes/` 能看到；
   - 点「用这个配方创作」回到生图页，提示词与参数被填入；
   - 删除配方后图片 URL 返回 404。

迁移只新增表，不改旧表，回滚代码不会破坏生图链路；但旧代码没有配方接口，
`/recipes/` 页面会调接口 404。

---

## 7. 常见坑 / 修改指南

1. **`hidden` 被 `display:grid` 压过**：动态容器样式写在 `<style>` /
   `<style is:global>` 里时，若要 `el.hidden = true` 生效，需补
   `[hidden]{display:none}`（如 `.recipes-grid[hidden]`）。
   `ai-image` 页面靠 `.ai-shell [hidden]{display:none !important}` 兜底。
2. **页面里动态创建的 DOM 用不到 scoped 样式**：必须放
   `<style is:global>`，生图页与配方页都遵守这一点。
3. **批量生图的每个槽位都有独立 `jobId`**：分享按钮必须绑定到槽位，
   不要用全局「最后一张」。
4. **不要把配方图改成引用原图的 key**：原图在私有桶且可能被用户删除，
   配方必须保留独立公开副本。
5. **不要修改 `image_job.permission` 来实现分享**：那会让
   `/api/image/asset/<jobId>` 对全网开放，也影响「我的历史」的私有语义。
6. **比例/清晰度枚举**：前端选项、`image-service` 的 `allowedRatios`、
   `isImageAspectRatio` 三处要保持一致；新增比例要同时改。
7. **积分**：生图扣费只在 `image-service` 里做；配方浏览、使用计数不扣费。
8. **配方 `use_count` 语义**：只在生图页真正提交生成时 +1；别在详情 GET
   里自增，否则刷新会刷量。
9. **`RECIPE_USER_LIMIT` 与页大小**在 `src/lib/image-recipe.ts`，需要调整就
   改常量，前端会从接口的 `total/pageSize` 自适应。
10. **迁移命名**：`migrations/` 下按四位序号递增，当前最新 `0047`；
    新增迁移不要再改 0047。
11. **参考图槽位是位次敏感的**：`@图1` / `@图2` 绑定的是上传槽位，不是
    「第几张非空图」，所以前端用 `null` 占位、服务端保留空槽，不要把数组压紧。
    新增支持参考图的适配器要同时改 `IMG2IMG_ADAPTERS` 与 `INIT_IMAGE_LIMITS`
    （`src/lib/image-providers.ts`），否则会按「不支持」忽略参考图。
12. **翻译/改写要保号**：`@图1`、`@图2` 是给服务端用的编号，翻译与按模型改写
    的 system prompt 已要求原样保留；改提示词模板时别删这两条。
13. **提示词长度上限只有一份**：`src/lib/image-limits.ts` 的 `MAX_PROMPT_CHARS` /
    `MAX_ENGLISH_PROMPT_CHARS` / `MAX_NEGATIVE_PROMPT_CHARS`。页面 `maxlength`、
    接口 `safeText`、翻译/改写入参、配方快照都从这里取或对齐，改上限只改这一处；
    别在任何端点里再写死 800/1200。

---

## 8. 可扩展方向（未实现）

- 站点后台的配方审核/下架页（写 `status='hidden'`，详情对非作者 404 已经支持）。
- 配方收藏 / 点赞（新表 + 计数，别塞进 `use_count`）。
- 配方标签与搜索（给 `image_recipe` 加 `tags`，列表加 `q` 参数）。
- 独立详情路由 `/recipes/<id>/`：当前 Astro 全静态，需改成按需渲染
  （`export const prerender = false` + Cloudflare adapter）或继续用 `?id=`。
- 一键「原图再生成」：把配方保存的 `init_image` 也快照下来需要额外存储，
  当前没有保存参考图（配方只保存提示词与出图）。

---

## 9. 变更记录

- 2026-11-30：新增 AI 配方分享（迁移 0047、`src/lib/image-recipe.ts`、
  4 个配方 API、`/recipes/` 页面、`/ai-image/` 分享弹窗与配方预填、顶栏入口）。

---

## 10. 2026-11-30 第二批：绘图广场 / 无限画布 / 标注重绘

### 10.1 导航与页面关系

`/ai-image/` 顶栏不再挂假的「局部重绘 / 无限画布」锚点：

- 「绘图广场」→ `/recipes/`
- 「无限画布」→ `/canvas/`
- 生图结果操作条新增「加入画布」→ `/canvas/?job=<jobId>`（新标签页）

`/recipes/` 是唯一的广场页面，同时承载两种内容，不另开 `/prompts/`。

### 10.2 广场数据（迁移 0048）

`image_recipe` 新增列：

```text
source           user | curated      内容来源
category         用途分类
author_name      精选内容的展示作者名（用户内容留空，用 user.name）
prompt_style     natural_language | keywords | mixed
needs_reference  是否需要参考图
needs_mask       是否依赖蒙版/局部编辑
supports_negative 是否含负面词
max_reference_count 参考图上限
model_hint       原始适用模型（展示用）
tested_provider  推荐/验证过的 image_provider.id（路由预选依据）
tested_model     推荐/验证过的模型名
```

初始 40 条种子填的是**推荐模型**，尚未逐条消耗额度实跑；上线后应抽跑校准并更新
这两列。前端文案展示为「推荐模型」，不要写成已实测。

模型筛选在广场上按模型名平铺成 chip，点选后无内容时给出「用该模型去创作」链接，
`/ai-image/?model=<id>` 会直接预选该模型。

分类固定枚举（`src/lib/image-recipe.ts` 的 `RECIPE_CATEGORIES`）：
`anime | illustration | portrait | scene | layout | product | sheet | style | retro | render3d | photo | other`。
分享弹窗的下拉与这里必须同步；新增分类只改这一处常量 + 弹窗，不需要迁移
（`category` 无 CHECK 约束）。

精选内容的 `user_id` 统一为系统用户 `guest-image`，`job_id=NULL`，`image_key=''`，
卡片与详情显示分类占位，不请求图片接口。迁移 0048 曾写入 40 条种子，
迁移 0049 已全部清空；当前广场只显示用户分享内容，结构保留，可直接再写 curated 行。

`image_job` 新增：`source_job_id`、`edit_mode`、`annotation_text`、`composed_prompt`。

### 10.3 广场接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/ai-image/recipes?source=all\|user\|curated&category=&model=&q=&sort=&page=` | 列表，每页 24；`source`/`category`/`model`/`q` 均可选 |
| `GET /api/ai-image/recipes/meta` | 分类（全部，计数 0 也返回）+ 全部在架绘图模型（含计数，0 也返回） |
| `GET /api/ai-image/recipes/<id>` | 详情，含能力元数据与 `imageUrl: string \| null` |
| `POST /api/ai-image/recipes` | 分享；新增 `category` 参数，写入 source=user |
| `GET /api/ai-image/recipes/<id>/image` | 精选无图时返回 404 |
| `POST /api/ai-image/recipes/<id>/use` | 使用计数，不变 |

`RecipeItem` 新增 `source/category/categoryLabel/promptStyle/needsReference/needsMask/
supportsNegative/maxReferenceCount/modelHint/testedProvider/testedModel`，
`imageUrl` 允许为 null。

### 10.4 从广场创作（`?prompt=` 或 `?recipe=`）

`/ai-image/?prompt=<id>` 与 `?recipe=<id>` 等价，载入详情后：

1. 填入提示词、英文提示词、清晰度、比例；
2. `testedProvider` 在线则预选该模型；
3. 不在线/冷却/未配置时自动切到第一个可用模型，并在横幅写明「原用于 X，已切到 Y」；
4. `needsReference` 时提示先准备参考图；
5. 真正提交生成时 `POST /use` 计数一次。

### 10.5 按目标模型改写

- 新增 `POST /api/ai-image/adapt`，body `{ prompt, model }`。
- 服务端按 `image_provider.adapter` 选择改写策略：
  `openai-images` → 英文自然语言；`bigmodel-image` → 中文 ≤900 字；
  `ark-images` → 中文 80–220 字；其他 → 通用清晰化。
- 模型链：先走外部 OpenAI 兼容 LLM，再回退 Workers AI（scout → 70b）。
  外部配置为 `PROMPT_AI_API_KEY / PROMPT_AI_BASE_URL / PROMPT_AI_MODEL`，
  **默认不配置，翻译/改写只走 Workers AI**；不会自动借用故事线的 `STORY_AI_*`。
- 日限额沿用 `image_translate_usage`（100 次/人/天），翻译与改写分开计数上限。
- 生图页提示词区「按当前模型改写」按钮，成功后就地替换提示词，原文可再改。

### 10.6 无限画布 `/canvas/`

- 依赖 `fabric@7.4.0`（`pnpm add fabric`，已写入 package.json / lockfile）。
- Fabric Canvas + `viewportTransform`：滚轮 `zoomToPoint`（8%–400%）、
  手型/中键/Alt 拖平移、ResizeObserver 自适应。
- 工具：选择、平移、矩形标注、文字标注；图片支持缩放/旋转/层级/多选/删除。
- 本机持久化：IndexedDB `yq-canvas/scenes/main`，350ms 防抖；
  除 Fabric JSON 外单独存 `jobId/role` 元数据（自定义属性不保证进 toJSON）。
- 撤销：30 步快照栈，Ctrl/Cmd+Z；Esc 回选择；Delete/Backspace 删除选中。
- 图片插入按原始像素 1:1 摆放，只有长边超过 2048 的超大图才等比缩小；
  不再统一压到 640（那会让 2K 图和 1K 图看起来一样小）。
- 导出：按内容包围盒导出 PNG，倍率取「至少 1:1、能把图片原始像素还原回来」，
  再受最大边 8192px 压顶；导出时临时白底、
  隐藏标注对象（`role=annotation`），完成后恢复视口与选中。
- 从生图结果「加入画布」带 `?job=<jobId>`，画布用 `/api/image/asset/<jobId>` 读取，
  图片对象上记 `jobId`。

### 10.7 标注重绘（Phase 1，无真蒙版）

- 画布选中一张带 `jobId` 的图片，画矩形/写文字，填修改要求，选支持图生图的模型；
- 面板显示本次单价（1K/2K 或今日免费）与清晰度选择；只列 status=ready 的模型；
  游客显示登录提示并禁用提交；生图总开关关闭时提示提交会失败；
- 前端把「原图 + 红色标注」按内容包围盒合成 PNG（最大边 2048、白底），
  连同 `annotationTexts` 提交 `POST /api/ai-image/edit`；
- 服务端校验来源任务归属、状态、feature、模型必须是 `image_provider` 中
  启用且 `providerSupportsInitImage(adapter)` 为真（当前为 `ark-images` 与 `openai-images`）；
GPT 图像系走 `images/edits` multipart，提示词自动改用英文模板并吸附到
1024/1536 三档尺寸；
- 用 `buildAnnotationEditPrompt`（`src/lib/image-edit.ts`）拼最终提示词，
  通过 `createAndRunImageJob` 的 `providerPrompt` 下发，`initImage` 为合成图；
- 计费/退款/历史/配方全部复用现有链路；结果自动放在原图右侧；
- 中转返回 `insufficient_user_quota` 时统一提示「中转账户余额不足」；
  该失败仍走退款，不净扣积分。
- 真蒙版要等有 `images/edits` 能力的供应商，届时增加 `mask` 导出与
  `edit_mode=mask` 分支，画布侧改动很小。

### 10.8 部署顺序（本批）

1. 远程 D1 执行 `migrations/0048_prompt_plaza.sql`、`0049_remove_curated_seed.sql`
   （0048 新增列并写 40 条，0049 清空精选）；
2. 推送 `main` 部署 Pages（新增 Fabric 依赖，需重新构建）；
3. 验证：
   - `/api/ai-image/recipes/meta` 正常返回，模型筛选不出现「（已删除）」供应商；
   - `/recipes/` 筛选、详情、`?prompt=` 预填、模型降级提示；
   - `/canvas/` 刷新可恢复，导出 PNG；
   - 选一张 ark 生成的图做标注重绘，结果在右侧；
   - `POST /api/ai-image/adapt` 对 ark/glm/openai 分别返回改写文本。
