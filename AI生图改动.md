# AI 生图改动（2026-11-28 交接文档，2026-11-29 10:30 更新：已上线）

> **读者**：接手本项目的 AI 助手 / 开发者。读完本文即可继续开发，无需考古对话记录。  
> **项目**：xhz6.com 博客（Astro，Cloudflare Pages + D1 + R2），仓库 `soramoe/yuqing-blog`，main 分支推送即自动部署 Pages。  
> **本文覆盖**：2026-11-28 当天完成的全部 AI 生图系统改动（42+1 个 commit）+ Colab 侧改动 + 生产环境实况 + 待办与坑；2026-11-29 补充 **Colab 完全移除**，并在当天 09:2x **完成上线**（代码部署 + D1 迁移 + 环境变量清理 + 线上验证，记录见 §7.5）；09:4x 又把右侧结果区改成**画布 + 缩略图**并修掉图库勾选框错位（§7.6）；随后去掉生图相关界面的全部 emoji，改为纯文字（§7.7）；10:2x 新增**提示词英译**、适配器英文优先与后台总开关（§7.8）；10:3x 模型下拉去掉状态后缀，在线/异常/离线统一由服务灯表达（§7.9）。  
> **密钥零容忍**：本文不含任何密钥。云端模型密钥在 D1 `image_provider.api_key` / Pages 环境变量。



---

## 0. 系统一句话架构

用户在 `/ai-image/`（登录 + 积分墙）提交中文提示词 → `POST /api/ai-image/generate` 预扣积分并落 `image_job` → `src/lib/image-service.ts` 调 `image-router.ts` 按 **features 白名单** 选择供应商适配器 → 云端适配器出图 → 存 R2 `ai/images/` → 失败自动退积分。

## 0.5 2026-11-29：Colab 已完全移除（**已上线**，当前状态以此节为准）

Colab SDXL 自建管线、排队/付费插队、旧的 Colab 翻译链路（`translate.ts`）、掉线站内信与定时探活 Worker 已整体下线，代码、迁移、环境变量均已在生产落地（详见 §7.5）。**下文与 Colab 相关的内容仅作历史记录。**

- 适配器：仅保留 `workers-ai` / `dashscope-images` / `openai-images` / `ark-images` / `bigmodel-image`（`IMAGE_PROVIDER_ADAPTERS`）。`colab-sdxl` 已从类型、路由、后台新增表单和前台模型列表中移除；后台供应商列表与 PATCH 也会过滤/拒绝对应的遗留行。
- 已删除：`src/lib/translate.ts`、`src/lib/system-notify.ts`、`functions/api/ai-image/queue.ts`、`functions/api/ai-image/health.ts`、`colab-probe-worker/`，以及 `IMAGE_COLAB_URL` / `IMAGE_COLAB_KEY` / `IMAGE_TRANSLATE_API_KEY` 环境变量。
- 提示词：方舟 Seedream / 智谱 GLM 原生理解中文，默认直接传原文；10:2x 起新增**可选的提示词英译**（用户点按钮或模型英文优先时触发，见 §7.8），未翻译时行为与之前完全一致。互动小说插画的英文提示词由 `createSceneBrief` 自行生成，与翻译模块无关。
- 数据：`image_provider` 的 `colab-sdxl` 行**保留**（维持 `image_attempt` 历史关联）但 `enabled=0`；`image_setting.queue_jump_points` 删除（迁移 `0030` / `0031`）。
- 后台首页仪表盘不再显示「Colab 生图服务」卡片，生图状态以剩余供应商的探活/冷却结果为准。
- **部署顺序：先部署本批代码，再执行 `0030`、`0031` 迁移。** `0031` 会删除 `queue_jump_points`，旧代码仍会 SELECT 该列，顺序反了会 500。`0030` 可重复执行；`0031` 只需执行一次。生产环境如还配置了 `IMAGE_COLAB_*` / `IMAGE_TRANSLATE_API_KEY`，部署后从 Pages 环境变量中删除。

## 1. 请求链路关键约定（2026-11-28 历史约定，Colab 相关已作废）

| 环节           | 约定                                                                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| features 白名单 | `image_provider.features` 决定能力：`image_studio`=AI 生图页可用，`story_chapter`=互动小说可用，`admin_test`=后台可测试。路由时只挑 `enabled=1` 且含目标 feature 的供应商                                                                                           |
| 开关层级         | `image_setting.enabled` 是总开关（所有生图）；`image_setting.story_enabled` 是**互动小说插画独立开关**，仅在总开关开启时生效。关闭后 `/api/story/illustration` 在调用场景改写 LLM 前直接 503，`/api/story/status` 的 `imageGenerationEnabled` 变为 false（前台隐藏插画选项）。后台在「生图控制」页单独勾选 |
| 指定模型         | 前端传 `model`（即 provider id）时**只**调用该供应商，并给出精确错误（不存在 / 冷却中 / 未绑定密钥）                                                                                                                                                              |
| 积分           | 「AI 生图」按清晰度分别计价：1K = `studio_points`（当前 **450**），2K = `studio_hd_points`（当前 **850**）；互动小说插画 1K/2K = `standard_points`/`hd_points`。`chargeImageJob` / `refundImageJob` 原子扣退（point_account + point_transaction）                  |
| 提示词          | AI 生图页的方舟 Seedream / 智谱 GLM 原生理解中文，默认直接传原文；10:2x 起加了一层**可选英译**（`translate_enabled`，见 §7.8）——用户点「翻译成英文」或所选模型英文优先（目前仅 `openai-images`）时触发，结果作为 `english_prompt` 下发，失败一律回退原文。互动小说插画的英文提示词仍由 `createSceneBrief` 自行生成，不走这条链路        |
| 冷却熔断         | `image_provider.consecutive_failures / cooldown_until`，达到 `failure_threshold` 后冷却 `cooldown_seconds`；后台一键清零                                                                                                                    |
| 密钥脱敏         | 管理端点返回 provider 时剥掉 apiKey，给 `hasApiKey` + `apiKeyMasked`                                                                                                                                                                      |
| 参考图          | 支持 `ark-images` 与 `openai-images`（`init_image` data URL，页面限 8MB、API 限 12M 字符）；GPT 走 `/images/edits` multipart，其余适配器回退纯文生图并在响应 `note` 标注「参考图已忽略」                                                                                                                                     |

## 2. 尺寸表（image-service.ts，auto=不传宽高走模型默认）

| 比例   | standard(1K) | hd(2K)    |
| ---- | ------------ | --------- |
| 1:1  | 1024×1024    | 1536×1536 |
| 4:5  | 864×1080     | 1248×1560 |
| 16:9 | 1280×720     | 1920×1088 |
| 9:16 | 720×1280     | 1088×1920 |
| 4:3  | 1152×864     | 1536×1152 |
| 3:4  | 864×1152     | 1152×1536 |
| 21:9 | 1344×576     | 1920×832  |
| auto | 模型自适应        | 模型自适应     |

## 3. 今天的 git 提交（全部已推送，按主题分组）

**基础链路**：`f5d1abe` AI 生图页面 + Colab 代理 → `0befab9` 接入积分/站内信/掉线提醒  
**翻译**：`483aaa2` LLM 智能改写 → `61e255d` 移除千问链路 → `0c2fe4d` 独立密钥 `IMAGE_TRANSLATE_API_KEY` → `62c702c` 拟人动物保护 + 默认负面词  
**积分/排队**：`7bf12ea` 定价校准 → `2ebe601` VIP 队列 + 付费插队 → `ea459f9` 排队满文案 → `f486a94` 我的生图历史页 → `84302b6` 后台重置冷却  
**后台体系**：`435a74c` 后台重组 + AdminNav → `8542dda` 公告管理页 → `c89e603` 账户页站长工具精简 → `2d876ec` 模型自选/绑定/用量面板 → `43b13fc` 模型卡片视觉升级 → `476c816` 实时监控（15s 刷新）→ `ba3b18a` **独立 AI 配置面板**（`/admin/ai-config/`），生图管理瘦身为运营参数页 → `c2bea6f`/`d96f365`/`ead510a` 状态行与 PATCH 修复 → `3c9e5f1` 新增/删除供应商 + 在线拉取模型列表 → `90b334d` 类型标注  
**通知**：`4c2b9cb` 站内信编号导航 → `2c7a497` 邮件结果写入站内信 + **定时探活 Worker** → `56913b5` 登录态缓存消除闪烁  
**火山方舟**：`622bee9` ark-images 适配器（Seedream 原生中文直传不走翻译）→ `da78539` 修复 `.slice` 作用于 Promise 的优先级 bug  
**UI 坑修复**：`8ba46de` 公告管理选择器崩溃 → `2343468` 动态元素样式全局化 → `015a2b5` 安全响应头 + functions 独立 tsconfig + `english_prompt` 落库  
**大重构**：`9611e70` **生图页重做为左右布局工作台**（模型卡片 / 参考图 img2img / 批量 1-4 并发+槽位进度 / 1K·2K / 7 种比例含 auto / 可上传站内图库 / 计时器 / 历史区）  
**收尾修复**：`b23f0e5` auto 比例下三个云端适配器 size 缺省 1024×1024（修掉 `"undefinedxundefined"` 非法参数）  
**下午追加**：`5637896` 模型选择改为**下拉框**（模型卡片 UI 崩坏弃用）；火山方舟按官方 API 重写——`seedreamSize` 总像素守卫 [921600(1280x720), 8294400(2880x2880)]、参考图走 `image:[Base64]`（Seedream 5.x 单图生图语义）；新增智谱 **GLM 适配器** `bigmodel-image`（`POST https://open.bigmodel.cn/api/paas/v4/images/generations`、Bearer、返回 URL 由 `fetchProviderImage` 二次下载、`glmSize` 512–2048 且 32 倍数、prompt≤1000）；0027 迁移建 `glm-image` 供应商行 → `8d91b1d` 方舟 `SetLimitExceeded` 映射为「安全体验模式额度上限」明确提示

**链路补洞（交接后追加）**：`f6fafef` 生图 POST 真正接收 `init_image` 与全部 7 种比例（含 auto）——此前页面虽发了这两个字段，但 API 只白名单 3 种比例、且完全忽略 `init_image`，导致「大重构」的参考图/竖版/超宽/auto 全部静默失效（9:16 等被压成 1:1）。同时：Colab 适配器透传 `init_image`/`strength`；参考图只下发给支持 img2img 的适配器并在 note 提示；原生中文模型跳过翻译；插队只对 Colab 扣费；方舟/智谱 baseUrl 兼容完整 `/images/generations` 地址；后台新增供应商适配器白名单补 ark / GLM；模型列表按适配器拉取；未知适配器不再回落成千问。

**全站生图挂掉的根因（2026-11-28 下午定位）**：`015a2b5` 给 `image_job` 的 INSERT 列清单加了 `english_prompt`，但 VALUES 没补对应的 `?` → `D1_ERROR: 15 values for 16 columns`，**从那次部署起任何模型、任何用户都在建任务时 500**，前端只显示「生图任务创建失败。」且 D1 里无任何 `image_job` / `image_attempt` 记录（所以容易误判成供应商问题）。`335b393` 先临时把底层错误透到前端用于定位，`cdbba19` 补回占位符并恢复通用文案（保留 `console.error`）。修复后已用前台「火山方舟 Seedream」真实出图验证：job `7160ae13…`、1280×720、9.2s、扣 500 积分、`image_asset` 落库成功，方舟的「安全体验模式」限制当前也已解除（直调 200）。

**互动小说生图独立开关（2026-11-28 下午）**：`e4d303e` + 迁移 `0028`。`image_setting` 新增 `story_enabled`（默认 1）；后台「生图控制」页新增「互动小说生图」开关（总开关关闭时置灰）。关闭后：`/api/story/illustration` 在 LLM 场景改写之前就 503、服务层对 `story_chapter` 二次校验、`/api/story/status` 的 `imageGenerationEnabled` 置 false（前台隐藏插画选项）。迁移同时给现有的 `image_studio` 供应商补了 `story_chapter` 能力——此前白名单里**没有任何启用的 story_chapter 供应商**，小说插画本来是无模型可用的。

**后台首页仪表盘（2026-11-28 傍晚）**：`ddd5ae7` + `29960af` + `9041a14`（供应商徽标以探活结果为准，Colab 离线时不再误显示「就绪」）。去掉与 AdminNav 重复的 8 张入口卡片，改为运行状态：站点在线+API 延迟、生图总开关、互动小说插画开关、Colab 探活；生图面板（今日任务/成功失败、1K·2K 单价、本月预算、供应商状态）；互动小说面板（站点 Key、回合积分/上限、试玩额度）；最近 8 次生图调用。数据来自 `/api/admin/status`、`/api/admin/image`、`/api/ai-image/generate`、`/api/story/status`，60 秒自动刷新。注意动态 DOM 样式必须写在 `<style is:global>`。

**2026-11-29 提交（Colab 移除 + 上线 + 后续三改）**：`3154fb2` 移除适配器/排队插队/翻译链路 → `fce38b0` 移除前台与后台 Colab 入口 → `a2f2b43` 新增 0030/0031 迁移 → `b1fc55d` 记录移除与上线顺序 → `a47afcc` README 补现状 → `3da5dad` **修复后台模型测试忽略 `providerId`** → `cb448a4` 合入远端 deals 巡检后的 main 合并提交（生产部署点）→ `cd813f8` 结果区改画布+缩略图、修图库勾选框错位 → `87052bd` 对应文档 → `9ee147f` 生图相关页面去 emoji → `fa3501d` 对应文档 → `2bdbe48` **提示词英译 + 适配器英文优先 + 后台总开关** → `c2e0811` 记录英译方案与实测 → `b6629b3`/`3cc49ca` 交接文档补齐 → `89a9a0d` **模型下拉去状态后缀 + 服务灯三态（在线/异常/离线，含接口错误判定）**（当前 HEAD）。

> 同日另有 deals 数据巡检合并（PR #2 等），与生图无关。

## 4. 今天完成但不在 git 里的改动

> 以下 Colab 侧内容已于 2026-11-29 整体下线，仅保留作历史记录。

1. **Colab 笔记本 `yuyueyu.ipynb` 一键启动格 → v3**（已写入并保存到 Drive，现已停用）：
   - 新增 `init_image`（data URL / 纯 base64）+ `strength` → 有参考图走 img2img，无则文生图
   - 新增 `GET /queue` 排队状态端点
   - `GenQueue`：最多 4 人排队，VIP（`x-queue-jump`）插到最前，普通请求最长等 300s
   - 208 行语法校验通过；**本地备份**：`C:\Users\14055\.zcode\workspace\default\colab-oneclick-v3.py`
   - ⚠️ **尚未运行**（GPU 额度用完，见 §7）
2. **探活 Worker 已部署**（已下线）：`yuqing-probe.lwmoonmoe.workers.dev`，cron `*/15`，绑 D1，6 小时去重，掉线时站内信+邮件。仓库内 `colab-probe-worker/` 已删除；如线上 Worker 仍存在，可在 Cloudflare 控制台删除。
3. **生产 D1 运维操作**（通过后台 UI / 迁移）：0023-0026 迁移已执行；火山方舟密钥已由站长绑定、模型已切到 `doubao-seedream-5-5-261028`；`studio_points` 由 40 调为 500。

## 5. 生产环境实况（2026-11-28 经 wrangler 直查远程 D1）

`image_provider`（6 行，2026-11-28 下午复核）：

| id                    | adapter          | model                                | enabled                          | features                                | api_key                                                   |
| --------------------- | ---------------- | ------------------------------------ | -------------------------------- | --------------------------------------- | --------------------------------------------------------- |
| cloudflare-workers-ai | workers-ai       | @cf/black-forest-labs/flux-1-schnell | **0**                            | story_chapter, admin_test               | EMPTY（env 兜底）                                             |
| qwen-image            | dashscope-images | qwen-image-2.1-turbo                 | **0**                            | story_chapter, admin_test               | EMPTY                                                     |
| siliconflow-image     | openai-images    | Qwen/Qwen-Image                      | **0**                            | story_chapter, admin_test               | EMPTY                                                     |
| colab-sdxl            | colab-sdxl       | sd_xl_base_1.0                       | **0**（0030 已于 11-29 执行，行保留供历史关联） | image_studio, admin_test, story_chapter | EMPTY（环境变量已从 Pages 删除）                                    |
| ark-seedream          | ark-images       | doubao-seedream-5-5-261028           | 1                                | **image_studio**, admin_test            | **SET** ✅（`base_url` 直接填了完整 `/api/v3/images/generations`） |
| glm-image             | bigmodel-image   | glm-image                            | 1                                | **image_studio**, admin_test            | **SET** ✅（已绑定智谱密钥）                                        |

`image_setting`（id=global，2026-11-29 09:2x 迁移后复核）：`enabled=1`，`story_enabled=0`（站长已在后台关闭互动小说插画），`studio_points=450`，`studio_hd_points=850`，`standard_points=500`，`hd_points=1000`，`daily_job_limit=100`，`monthly_budget_cents=5000`，`point_value_cents=1`。⚠️ 1K/2K 单价已被站长从 500/1000 下调为 **450/850**（原文档写的 500/1000 已过时）；原 `queue_jump_points`（当时值 100）已由迁移 `0031` 删除；`0032` 又新增 `translate_enabled=1`（提示词英译总开关）。`image_setting` 现为 **13 列**，不含 `queue_jump_points`。

已开放的三个供应商（colab-sdxl / ark-seedream / glm-image）features 均已追加 `story_chapter`（0028 迁移）。2026-11-29 起 colab-sdxl 停用，实际生图只在 **方舟（优先级在前）与 GLM** 之间路由；线上 `GET /api/ai-image/generate` 返回的 `models` 数组也只剩这两个。

## 6. 端点地图

- **前台**：`GET/POST /api/ai-image/generate`（GET=配置+模型列表；POST=生图）、`POST /api/ai-image/translate`（中文提示词→英文，需登录）、`GET /api/ai-image/mine`（我的历史）、`POST /api/gallery/upload`（图库上传）；页面 `/ai-image/`、`/my-images`、`/notifications`
- **配方（2026-11-30 新增）**：`GET/POST /api/ai-image/recipes`、`GET/DELETE /api/ai-image/recipes/[id]`、`GET .../[id]/image`、`POST .../[id]/use`、`GET .../meta`；页面 `/recipes/`。详见 `AI绘图功能.md`
- **广场扩展 / 画布（2026-11-30 第二批）**：`POST /api/ai-image/adapt`（按模型改写提示词）、`POST /api/ai-image/edit`（标注重绘）；页面 `/canvas/`。迁移 `0048_prompt_plaza.sql`。
- **后台**（需站长会话）：`GET/PATCH/POST/DELETE /api/admin/image`（settings 与 providers 拆分提交）、`POST /api/admin/image/models`（按 base_url 拉模型列表）、`POST /api/admin/image/cooldown`（清零冷却）；页面 `/admin/`、`/admin/ai-config/`、`/admin/image/`、公告管理页


## 7. 2026-11-29 上线清单（Colab 移除）— **已全部执行完成**

> 逐条结果见 §7.5。以下保留为历史清单，便于回溯顺序要求。

1. 部署本批代码（main 推送后自动构建 Pages）。
2. 远程 D1 执行 `migrations/0030_remove_colab.sql`：停用 `colab-sdxl` 供应商行（可重复执行）。
3. 代码部署完成后，执行 `migrations/0031_drop_queue_jump_points.sql`：删除 `image_setting.queue_jump_points`。**顺序不可反**，旧代码仍会 SELECT 该列。
4. Cloudflare Pages 环境变量中删除 `IMAGE_COLAB_URL` / `IMAGE_COLAB_KEY` / `IMAGE_TRANSLATE_API_KEY`（如仍存在）。
5. 如仅服务 Colab 的定时探活 Worker（`yuqing-probe`）不再使用，在 Cloudflare 控制台删除。
6. 验证：
   - 前台 `/ai-image/` 模型下拉只剩方舟 / GLM；
   - 后台首页不再有「Colab 生图服务」卡片；
   - `GET /api/ai-image/generate` 不再返回 `queueJumpPoints` / `failures`（**`ok` 字段仍在**，它是该接口的成功标志，不是 Colab 遗留）；
   - 后台生图页保存设置成功（确认 INSERT 已不再引用 `queue_jump_points`）。

~~**已知小 bug（仍未修）**：后台「模型测试」面板会提交 `providerId`，但 `functions/api/admin/image/test.ts` 没有读取它，永远按优先级路由。~~

**已修复（2026-11-29，commit `3da5dad`）**：`functions/api/admin/image/test.ts` 现在读取 `providerId`，校验「存在 + `enabled` + 适配器受支持 + features 含 `admin_test`」后传给 `createAndRunImageJob`，未指定时才退回按优先级路由。后台测试面板选哪个模型就测哪个，冷却/未绑密钥等错误由 `image-router` 精确返回。

## 7.5 2026-11-29 09:2x 上线执行记录（本轮，已完成）

**代码（分支 → main → 自动部署）**

- 修复提交：`3da5dad fix(admin): 模型测试按所选供应商出图，不再忽略 providerId`，先推到 `refactor/remove-colab`（触发 Preview 构建），再 `git merge --ff-only` 到 `main`。
- 注意：远端 `main` 当时已被定时任务推到 `4fbd902 chore(deals): 更新来源巡检状态`，本地 main 落后 1 个提交，直接 push 被拒；`git fetch` + `git merge origin/main` 后得到合并提交 **`cb448a4`**（只带 `src/data/deals-status.json` 的巡检数据变化）。
- `npm run build` 本地通过（pagefind 索引 19 页）。
- Pages 生产部署 `f4e6b604-b7da-4e12-bb4e-f097d0eea063`，source `cb448a4`，状态 **success**（2026-11-29T01:25:10Z ≈ 北京时间 09:25）。
- 文档补记提交 `52a70d0`、`5d25bb0`，生产部署分别 `7fdb2cbf` / `17e47b42`，均 **Active**；特性分支已 ff 到同一提交并推送，两边一致。**文档类提交也会各自触发一次构建，后续以 `wrangler pages deployment list` 的最新 Production 为准，本文不再逐条追记部署 ID。**

**D1 迁移（先代码、后迁移，顺序已遵守）**

| 迁移 | 结果 |
|---|---|
| `0030_remove_colab.sql` | 执行成功，`changes=1`；`colab-sdxl.enabled=0`。执行前该行已是 0（此前手工停用过），0030 幂等无副作用 |
| `0031_drop_queue_jump_points.sql` | 执行成功；`image_setting` 现 12 列，`queue_jump_points` 已不存在（`PRAGMA table_info` 复核） |

- **迁移登记已补齐**：`d1_migrations` 原本只登记到 `0026`（0027-0029 手工执行未登记），本轮用 `INSERT OR IGNORE` 一次性补登记 `0027_glm_image.sql`、`0028_story_image_switch.sql`、`0029_studio_hd_points.sql`、`0030_remove_colab.sql`、`0031_drop_queue_jump_points.sql`（`changes=5`）。**此后 `wrangler d1 migrations apply` 可以正常跑，不会再卡在 0027 重复 INSERT。**

**Pages 环境变量（API 直接改项目配置）**

- 已删除：`IMAGE_COLAB_KEY`、`IMAGE_TRANSLATE_API_KEY`；`IMAGE_COLAB_URL` 本就不存在。
- 保留：`IMAGE_QWEN_API_KEY`、`IMAGE_SILICONFLOW_API_KEY`（对应适配器仍在代码里，只是供应商行 `enabled=0`，将来重新启用可直接用；如确定不再使用可另行清理）。
- 其余变量（`BETTER_AUTH_SECRET` / `COMMENT_ADMIN_USER_IDS` / `EMAIL_FROM` / `GITHUB_CLIENT_*` / `RESEND_API_KEY` / `STORY_AI_*`）未动。
- 操作方式：`PATCH /accounts/{account_id}/pages/projects/yuqing-blog`，`deployment_configs.production.env_vars` 里把目标键置 `null` 即删除（account_id `7403063f14f3cd4b75b4e28bce4db57e`）。

**探活 Worker**

- `GET /accounts/{account_id}/workers/scripts` 返回空数组 —— 账号下**已没有任何 Worker**，`yuqing-probe` 早已不存在，无需删除；其 cron 也随脚本一并消失。

**线上验证（2026-11-29 09:2x）**

```
curl -sL https://xhz6.com/ai-image/ | grep -c ai-layout      → 1（新版工作台）
curl -s  https://xhz6.com/api/ai-image/generate              → 200
  {"ok":true,"enabled":true,"points":450,"pointsHd":850,"cooldownSeconds":0,
   "models":[{"id":"ark-seedream",...},{"id":"glm-image",...}]}
   → 只剩方舟 / GLM，无 queueJumpPoints / failures
curl -sX POST https://xhz6.com/api/admin/image/test -d '{...}' → 401 {"error":"请先登录。"}（端点存在且已带新逻辑）
```

|  |  |  |  |
| --- | --- | --- | --- |
- 代码层复查：`grep -ri "queue_jump_points|IMAGE_COLAB|IMAGE_TRANSLATE|colab_url"` 在 `src/`、`functions/` 中已无引用（仅 `functions/api/admin/image/index.ts` 一句注释提到 `colab-sdxl` 被过滤）。

**仍需人工点一次（无站长会话，脚本无法代替）**

1. 登录后台 `/admin/image/` 保存一次设置 → 确认不再因 `queue_jump_points` 报 500（代码已无该列引用，理论安全）。
2. 登录后台 `/admin/ai-config/` 用「模型测试」分别测方舟与 GLM → 确认结果里 `providerName` 就是所选项（修复前恒为优先级最高的方舟）。
3. 前台真实出图一张（1K）确认扣 450 积分、R2 落图正常。

## 7.6 2026-11-29 09:4x 生图页画布改版（commit `cd813f8`）

**背景（两个用户可见问题）**

1. 右侧结果区原来是 `repeat(auto-fill, minmax(200px, 1fr))` 的卡片网格，单张图被 `auto-fill` 塞进约 200px 的格子里，看起来「图太小」；且 `.slot-image-wrap { aspect-ratio:1 }` + `object-fit:cover` 会把 16:9 / 9:16 裁成方图。
2. 「生成后上传到站内图库（公开可见）」勾选框错位：`.ai-form label { display: grid }` 与 `.ai-gallery-check { flex-direction: row !important }` 冲突——grid 容器上 `flex-direction` 不生效，勾选框单独占一行浮在文字上方。

**改动（`src/pages/ai-image.astro`，纯前端，不动 API/积分）**

- 结果区改为「画布 + 缩略图条」两段结构：`#result-canvas`（flex 居中，`min-height:260px`、`max-height:72vh`）+ `#result-strip`（`hidden`，仅批量 >1 张时出现）。
- 图片按原比例完整显示：`max-width:100% / max-height:72vh / width:auto / height:auto / object-fit:contain`，宽度撑满右侧栏、高度由图片决定，不再被裁成方图；点击图片打开原图。竖图（9:16）受 72vh 限制，居中显示、不裁切、不撑破面板。
- 缩略图切换：批量 1-4 张时下方出现 64px 缩略图，点击切换画布显示，当前项 `aria-current="true"` 高亮；生成中显示序号，失败显示 ❌。
- 出图信息与操作下移到画布下方 `#result-meta`（`供应商 · 积分 · note` + 「打开原图 / 上传到图库」），只针对当前显示的那一张。勾了自动上传则逐张后台上传，成功后按钮变「已上传图库 ✓」并禁用（手动上传成功也会记入 `uploadedSlots`，切走再切回仍是已上传态）。
- 生成中状态：画布显示 spinner + 「第 N 张生成中…」；某张先完成且当前画布仍在等待时，自动切到先完成的那张；全部结束后若当前这张失败，自动切到第一张成功的；全失败则画布显示 ❌ 与「本次没有生成成功的图片，积分已退回。」
- 勾选框修复：`.ai-gallery-check { display: flex !important; flex-direction: row !important; }`，勾选框与文字同一行、垂直居中。
- 动态创建的节点（`img` / spinner / `.ai-thumb` / `.ai-canvas-actions`）样式全部写进 `<style is:global>`——JS 创建的元素拿不到 `data-astro-cid`，放作用域样式里等于没写（§9 第一条坑）。

**验证方式**：当时没有站长会话，且按用户要求不真实出图，改为「构建产物 + 无头 Edge 截图」校对：读 `dist/ai-image/index.html`，去掉脚本、解开 `#app` 的 `hidden`，注入 16:9 / 9:16 假图与 3 个缩略图后截图，确认画布贴合图片、竖图不裁切、缩略图与操作条位置正确、勾选框与文字同行。

> 备注：`addToHistory()`（本次会话缩略图）目前是死代码，没有调用点；如需「本次会话」区可直接接上。

## 7.7 2026-11-29 09:4x 生图相关页面去 emoji（commit `9ee147f`）

站长要求 AI 生图相关界面不出现 emoji，已全部换成纯文字（`deals.astro` 的 ★/✓ 属于普通符号，不在生图范围内，未动）：

| 位置 | 原来 | 现在 |
|---|---|---|
| `ai-image.astro` 模型下拉 | `⚡ 火山方舟 Seedream · 在线` | `火山方舟 Seedream · 在线`（`adapterIcon` 映射整段删除） |
| `ai-image.astro` 画布空状态 | `🖼️ 生成的图片会显示在这里` | 只有文字（图标 span 删除） |
| `ai-image.astro` 画布失败 | `❌` + 文案 | 只有文案（如「本次没有生成成功的图片，积分已退回。」） |
| `ai-image.astro` 生成计时 | `🎨 批量生成中…` | `批量生成中…` |
| `ai-image.astro` 完成提示 | `✅ 全部完成（n/m）` | `全部完成（n/m）` |
| `ai-image.astro` 缩略图失败 | `❌` | `失败` |
| `ai-image.astro` 上传成功 | `已上传图库 ✓` | `已上传图库` |
| `my-images.astro` 空列表占位 | `🎨` | 空占位块（文字提示仍在） |
| `my-images.astro` 状态占位 | `❌ / ⏳ / 🕐` | `失败 / 生成中 / 排队中`（占位字号 1.6rem → 0.75rem，否则文字过大） |
| `admin/ai-config.astro` 调用记录状态 | `✅ 成功` / `❌ 错误` | `成功` / 错误原文（行样式 `.ok/.bad` 仍着色） |
| `admin/index.astro` 仪表盘模型列表 | `⚡/🌊/🎨/🌋/✨ + 名称` | 只有名称（`adapterIcon` 映射删除） |

验证：`grep`/脚本扫描 `ai-image.astro`、`my-images.astro`、`admin/ai-config.astro`、`admin/index.astro` 及对应构建产物，emoji 字符数为 0；再用无头 Edge 截图确认下拉框、状态行、空画布、失败缩略图排版正常。

## 7.8 2026-11-29 10:2x 提示词英译（commit `2bdbe48`，已上线）

为将来接 GPT 图像模型准备的翻译能力。决策：Workers AI 双模型降级（走已有 AI 绑定，不新增密钥）、页面上显式翻译且可编辑、一次做完 P1+P2+P3。

**两层链路**

1. **显式**：`POST /api/ai-image/translate`（需登录；6~800 字；每用户 20 次/分钟，进程内计数）返回 `{ english, engine, ms }`。页面把结果填进可编辑的英文框，生成时作为 `english_prompt` 提交——批量 1~4 张只翻一次，用户也能改专有名词。
2. **兜底**：`createAndRunImageJob` 在入库前判断「没有英文 + 目标适配器英文优先 + 含中文 + 开关开启」就翻一次（8s 预算）。后台模型测试、互动小说插画走同一入口，不会把中文发给 GPT。

**引擎**：`@cf/meta/llama-3.3-70b-instruct-fp8-fast` → 失败/超时降级 `@cf/meta/llama-3.1-8b-instruct` → 仍失败返回空串，调用方回退原文，**绝不阻断生图**。总预算 12s（接口侧 15s），只处理含中文的文本。风格默认 `natural`（自然语言，适合 GPT/Seedream/GLM），预留 `keywords`（SD 系）。

> 已过时：模型链在 §7.10 改为 `llama-4-scout-17b-16e-instruct` → `llama-3.3-70b`，8B 因质量更差被移除，`max_tokens` 提到 700。本节其余内容（接口、适配器、开关、存储）仍然有效。

实测（同账号直接调 Workers AI REST）：输入「一只橘白色的猫穿着古代官服，站在雪后的江南石桥上，手里捧着发光的红灯笼」→ `An orange-white cat dressed in ancient official attire stands on a snow-covered Jiangnan stone bridge, holding a glowing red lantern in its paws.`；消耗 8.9 neurons/次（免费额度 1 万/天 ≈ 1100 次）。

|  |  |  |
| --- | --- | --- |
**适配器**：新增 `providerPrefersEnglish(adapter)`（目前只有 `openai-images`），并把它请求体里的 `prompt` 改成 `englishPrompt || prompt`。**不改这一行，翻好的英文根本不会生效**——这是接 GPT 前最容易被漏掉的一步。

**开关**：`image_setting.translate_enabled`（`0032_prompt_translate.sql`，默认 1），后台 `/admin/image/` 勾选框。关闭后翻译接口返回 503、页面不自动翻译、服务端也不兜底。

**存储**：`image_job.english_prompt` 是 11-28 就有的列，直接复用，无迁移；只有真正拿到译文才写入，不会拿中文冒充。

**未做**：历史页不展示英文（中文更适合阅读）；不做持久翻译缓存（重试频繁再补）；不翻负面提示词（GPT 图像接口没有这个参数）；翻译不扣积分、不单独计费。

**发布与验证（2026-11-29 10:2x）**

- 代码提交 `2bdbe48 feat(ai-image): 提示词英译…`，随后是文档提交 `c2e0811` / `b6629b3`；`main` 推送即自动部署，本批首发部署为 `166faa9c`（source `2bdbe48`）。文档类提交也会各自触发一次构建，最新生产部署请用 `wrangler pages deployment list --project-name yuqing-blog` 查，本文不逐条追记。
- 迁移 `0032` 在部署**之前**执行（新代码会 SELECT `translate_enabled`），并 `INSERT OR IGNORE` 登记到 `d1_migrations`；复核 `translate_enabled=1`、`image_setting` 共 13 列。
- 线上核对：`/ai-image/` 含 `translate-btn` / `english-prompt` / `translate-panel`；`POST /api/ai-image/translate` 未登录返回 **401**（端点已生效）；`GET /api/ai-image/generate` 的 `models` 新增 `prefersEnglish:false`（方舟 / GLM 读中文，符合预期）；`/admin/image/` 含 `data-image-translate-enabled`；`/ai-image/`、`/admin/image/`、`/admin/ai-config/` 均 200。
- **未验证（需站长会话）**：点一次「翻译成英文」看英文框结果；真实出图后查 `image_job.english_prompt` 是否有值（`SELECT prompt, english_prompt FROM image_job ORDER BY created_at DESC LIMIT 3`）。目前生产只有方舟 / GLM，两者都不走英文优先，所以正常出图时 `english_prompt` 可能为 NULL——要验证兜底必须等 GPT 供应商启用。

**接 GPT 时怎么配（无需改代码）**

1. `/admin/ai-config/` 新增供应商：adapter 选 `openai-images`，`base_url` 填 `https://api.openai.com/v1`（适配器会自动补 `/images/generations`），`model` 填 `gpt-image-1`，密钥填 OpenAI key。
2. features 勾上 `image_studio`（想让后台测试面板能选它，再加 `admin_test`），然后 `enabled=1`。
|  |  |  |
| --- | --- | --- |
3. 保存后即生效：`providerPrefersEnglish("openai-images")=true` → 前台模型标注「英文提示词优先」、切换模型自动翻译、生成前若无译文再兜底翻一次，请求体发 `englishPrompt || prompt`。
4. 若翻译配额吃紧，去 `/admin/image/` 取消「提示词英译」，翻译接口立即返回 503，出图回退为直接发原文（GPT 对中文理解还行，但质量会降）。


## 7.9 2026-11-29 10:3x 模型下拉去状态后缀，状态统一到服务灯

站长要求：模型名后面不再跟「· 在线」，模型是否在线、是否配置正确、接口是否报错，全部由页面顶部的服务状态灯表达。

**状态灯三态（`#service-badge`）——跟随「当前选中的模型」**

> 重要口径：**不是整体聚合**。下拉里已不显示状态，如果灯按“只要有一个模型正常就亮绿”来算，用户选中一个坏模型也会看到绿灯。所以灯 = `selectedModelId` 对应模型的 `status`；其他模型的情况只在 `title` 里附带（「另有 N 个模型可用」/「其他 N 个模型也异常」）。切换模型会立即重算灯与提示语。

| 灯 | 当前模型状态 | 颜色 | 依据 |
|---|---|---|---|
| `● 服务在线` | `ready` | 绿 | 配置齐全且最近一次调用没有接口错误 |
| `● 服务异常` | `unconfigured`，或没有任何可用模型 | 琥珀 | `isProviderConfigured()` 为假（缺 API key / base_url），或 `image_studio` 下没有启用供应商 |
| `● 服务离线` | `error` 或 `cooldown` | 红 | `image_attempt.error_code` ∈ `quota-exhausted`（余额/额度）、`rate-limited`（线路堵塞）、`provider-unavailable`、`timeout`、`invalid-response`；或该模型 `cooldown_until` 未到 |

**实现**

- 新增 `src/lib/image-health.ts`：`loadRecentAttemptOutcomes(db)` 取**近 30 分钟**每个供应商**最近一次** `image_attempt` 结果（按时间倒序去重，成功会覆盖失败，故障自愈不用手工清）；`isApiFailure()` 判定是否属于接口侧错误。
- `GET /api/ai-image/generate` 的每个 model 状态优先级为 **未配置 > 接口报错(`error`) > 冷却 > 正常**，新增 `error` 状态值，并下发 `cooldownUntil` 供页面算该模型的剩余冷却分钟；`listImageProviders` 与 attempt 查询用 `Promise.all` 并行，不增加串行延迟。
- 前端 `renderModels()` 只输出 `m.name`，删掉 `statusLabel` 映射；`updateServiceBadge()` 按**当前选中模型**给灯（`title` 里带其他模型概况），`currentStatusMessage()` 给状态行文案；`modelSelect` 的 `change` 会调用两者，切模型立刻看到该模型的真实状态。
- `refreshService()` 每 30 秒刷新一次模型状态（生成结束也会刷一次），但**生成中不覆盖**「已等待 N 秒」的进度文案。
- 当前模型接口异常时，`modelHint` 追加「 · 接口异常，建议先换模型」；冷却时提示「冷却中，稍后可生成」。
- 迁移 `0033_attempt_created_index.sql` 给 `image_attempt(created_at DESC)` 建索引——状态灯每次进页面都要查这个时间窗，避免随记录增长变全表扫描（已执行并登记）。

**验证**：`npm run build` 通过；用构建产物注入当前模型的三种状态截图核对——绿色「服务在线」、琥珀「服务异常」（下拉隐藏）、红色「服务离线」（含「另有 1 个模型可用」的 title），模型下拉均只显示名字。线上 `GET /api/ai-image/generate` 返回 `ark-seedream` / `glm-image` 均 `ready` 且带 `cooldownUntil`。**线上真实故障态未人为制造**（不往生产 `image_attempt` 插假失败记录），逻辑依据是 `error_code`，等下次接口真报错时可在页面直接观察。

> 演进备注：本功能第一版（`89a9a0d`）是**整体聚合**（任一模型 ready 即绿灯），站长追问后改为**跟随当前选中模型**（同一提交链的后续提交），别再按旧口径理解。

## 7.10 2026-11-29 11:1x 翻译质量复核：换主模型 + 修 system prompt + 否定项兜底（commit `734e56e`）

站长追问「你确定 Workers AI 能翻译准确中文吗」，于是用**生产同一套 system prompt、同参数**（`max_tokens 420`、`temperature 0.25`）直接打 Workers AI REST，拿 6 条难句做对照。结论：llama-3.3-70b **能翻但不准**，有可复现的系统性错误，所以本节不是“调参”，是修 bug。

**实测发现的四类错**（llama-3.3-70b，改前）

| 原文 | 错误输出 | 性质 |
|---|---|---|
| 水墨远山 | **watercolor** painting | 画种错（水墨≠水彩） |
| 三个穿JK制服的**女孩** | Three **anthropomorphic** girls | 把拟人化套到真人，最严重的出图事故 |
| 45度**俯拍** | lit by a softbox with a 45-degree angle | 机位理解成布光角度 |
| 画面不要出现文字、水印 | the image **should not include** any text… | 否定项写成散文句，被模型当正向描述 |
| 赛博朋克雨夜… | 追加 The scene is set in a **futuristic**… | 自行脑补，违背“不加原文没有的元素” |

anthropomorphic 那一半责任在我们自己：旧规则写「如果主体是穿着衣物或拟人化的动物」，模型泛化成“穿衣服的都加”。

**模型横向对比（同一批用例）**

- `@cf/meta/llama-3.3-70b-instruct-fp8-fast`：2~6s，中文语感偏弱，上面四类错全中。**降为备选。**
- `@cf/qwen/qwen3.8-27b`：**中文理解最准**（水墨=ink wash、留白=negative space、工笔=gongbi、真人不会误加 anthropomorphic），但它是 reasoning 模型，耗时 6~44s 抖动大，且 `max_tokens 420` 会被思维链吃光导致译文截断（「题字」那句断在 Du Diao Han）。预算 12s 下会频繁超时，暂不用作默认，留作长文本/高精度场景的候选（需预算 ≥25s、`max_tokens ≥700`）。
- `@cf/meta/llama-4-scout-17b-16e-instruct`：3~7s，质量接近 Qwen，水墨/工笔/留白/俯拍都对，真人不会被加 anthropomorphic。**选为主模型。**
- `@cf/meta/llama-3.1-8b-instruct`：比 70B 更差（水墨→watercolor、真人加 anthropomorphic），**从降级链删除**，留着只会用更差的结果覆盖失败。
- `@cf/zai-org/glm-4.7-flash`：REST 返回结构不同（`content: null`，正文在思维链里），要额外适配，本轮不接。

**改动（`src/lib/prompt-translate.ts`）**

1. `PRIMARY_MODEL` = `@cf/meta/llama-4-scout-17b-16e-instruct`，`FALLBACK_MODEL` = llama-3.3-70b；`engine` 取值改为 `workers-ai-scout` / `workers-ai-70b` / `none`（前端已改成只显示「已翻译 · 用时 N 秒」，不再暴露模型 id）。
2. `max_tokens` 420 → **700**，防思维链/长译文截断；`temperature` 保持 0.25。
3. system prompt 重写：anthropomorphic **只准用于动物**、人类角色明确禁止；加固定译法（水墨/工笔/写意/留白/逆光）；强调“只翻译原文已有信息，不加氛围词、评价句、否定项”；画面里的文字要给英文意译或音译。
4. 新增 `stripUnrequestedNegatives()`：原文**没有**否定词（`不要/不能/避免/禁止/无…`）时，把译文里的 `no …` / `without …` 片段剪掉。原因很直接——prompt 里写了“原文没提就别加”，实测 scout 仍会给纯风景图补 `no text, no watermark`，这类指令遵循不稳，只能上确定性兜底；原文确有否定要求时（如“无阴影”）一律放行，不动。

**改后实测（scout + 新 prompt + 兜底，7 条全过）**

- 水墨远山…题字“独钓寒江雪” → `Ink wash painting of distant mountains with vast negative space, a lone boat on the river, and the calligraphy "A Lone Angler on the Cold River, with Snow" inscribed within the scene.`（多余的 `no extra elements` 被兜底剪掉）
- 三个穿JK制服的女孩 → `Three girls wearing JK uniforms looking back at Shibuya Crossing, film grain, candid shot.`（不再 anthropomorphic，也没乱加 no text）
- 汉服橘猫 → `An orange cat wearing traditional Chinese Hanfu sits in front of a moon gate in a Suzhou garden, holding a folding fan, backlit, in a detailed gongbi painting style.`
- 产品图 45 度俯拍无阴影 → `…photographed at a 45-degree angle from above with softbox lighting, no shadows.`（原文有“无阴影”，保留否定项）
- 纯否定句 → `no text, no watermark, no extra fingers`
- keywords 模式（老人抽旱烟）→ `old man, sitting on bamboo chair, smoking, afternoon sunlight, documentary style, film photography`（“旱烟”细节丢失，可接受）

**仍然存在的局限（别以为是完美翻译）**

- scout 偶尔仍会轻微润色（把“回头”写成 looking back at the camera），长句、多主体、画面内中文长句仍是弱项；
- 译文只保证“可用”，**专有名词与画面文字必须人工过一眼**，所以英文框永远是可见可编辑的，不做后台静默替换；
- 生产侧无法自动验证：`/api/ai-image/translate` 要登录会话，改后只验证了构建通过 + 部署成功，**真实点击效果需站长登录取一次**（顺带确认 `image_job.english_prompt` 落库）。

**验证**：`npm run build` 通过（99 页）；提交 `734e56e` 推送 main 自动部署。回归口径：只要出现“真人被加 anthropomorphic”“水墨变 watercolor”“风景图凭空多出 no text”，就是又回退到旧模型/旧 prompt 了。

## 7.11 2026-11-29 11:3x 健壮性与滥用面加固（commit `e78a432`）

站长要求把「缺的设置 / bug / 漏洞」一次做完。四块：超时扫地、限额、翻译配额、删除与解绑。

**一、超时任务扫地退款（P0）**

- 问题：生图是同步请求，被边缘掐断、浏览器提前断开、或供应商超过超时时间时，`catch` 根本不会执行，任务永远停在 `processing`——积分已扣、图没有、也没有任何 cron 来收尸（Pages Functions 不支持 scheduled）。
- 改法：`sweepStaleJobs()` 在每次 `createAndRunImageJob` 入口扫本用户 `pending/processing` 且 `updated_at` 超 **10 分钟**的任务，标 `failed`（`error_code='stale-timeout'`）并走退款。状态更新带 `WHERE status IN ('pending','processing')` 抢占，谁抢到谁退，避免重复加钱。
- 供应商超时 `300s → PROVIDER_TIMEOUT_MS = 120s`：5 分钟比边缘和浏览器的耐心都长，超时只会把任务留成僵尸；120 秒够 2K 出图，超时还能正常走退款。
- 成功与失败的收尾都改成条件更新（`AND status='processing'`）：扫地已判超时并退款后，迟到的请求既不能把状态改回 `succeeded` 白送一张图，也不能再退一次款。

**二、限额与计费（P0/P1）**

- 新增 `image_setting.user_daily_limit`（迁移 `0034`，默认 **30**，`0` = 不限制）：单用户每天计数，**失败任务同样计数**——否则「失败退款 → 立刻重试」可以无限占用全站额度。
- 单用户在途任务上限 **4**（批量最多 4 张，再多视为异常并发，直接 429）。
- 全站每日计数与单用户计数都排除 `admin_test`。
- 后台「测试生图」改为**不扣积分**（`points_cost=0`，只读余额用于展示）。此前每测一次扣 20/32，还占全站每日限额。
- 新建供应商的 `allow_paid_overage` 从硬编码 **1** 改为 **0**：之前新建一个模型就等于「无视月度预算」，是真实的漏钱口。后台预算说明补上「0 = 不限制，不是关闭生图」（`assertGlobalBudget` 遇到 0 会直接 return）。

**三、翻译日限额（P1）**

- 新增表 `image_translate_usage(user_id, day, calls, updated_at)`，每用户每天 **200 次**，用 `INSERT ... ON CONFLICT DO UPDATE ... WHERE calls < N RETURNING` 原子扣次；原来的 isolate 内存限流保留，只挡瞬时爆发。理由：每次翻译约 9 neurons，之前多开几个实例就多几份额度。

**四、删除与解绑（P1/P2）**

- 新增 `DELETE /api/ai-image/mine/:jobId`：校验归属（管理员可代删）→ 删 R2 对象 → 删 `image_asset` → 任务标 `deleted`。**不退款**，生成成本已经发生。`/api/ai-image/mine` 过滤 `deleted`，页面加「删除」按钮并明确提示「已上传到图库的副本不会被删除」。
- 供应商解绑：PATCH 支持 `clearApiKey` / `clearBaseUrl`，`/admin/ai-config/` 加了两个勾选框；留空仍然表示「保持不变」，所以解绑必须显式勾。
- `image_config_audit` 的 `before_json/after_json` 里 `apiKey` 改存掩码，之前等于把密钥明文存了第二份。
- `/api/admin/image/models` 补上 `Origin` 校验，与其它管理接口一致。
- 图库上传的成功提示从「已上传到站内图库」改成「已提交到站内图库，审核通过后公开」——普通用户上传是 `pending`，原文案会让人以为已经公开。

**迁移与顺序**：`0034_user_limits.sql` 在部署**之前**执行（新代码会 SELECT `user_daily_limit`），已 `INSERT OR IGNORE` 登记到 `d1_migrations`；复核 `user_daily_limit=30`、`image_translate_usage` 已建。

**验证**：`npm run build` 99 页通过；线上 `/ai-image/`、`/my-images/` 均 200；未登录 `DELETE /api/ai-image/mine/:id` 401、`POST /api/ai-image/translate` 401；部署 `a410f3e4`（源 `e78a432`）build success。**真实删除、单用户限额、后台测试不扣分需登录态人工点一次**。

**这轮没做**：内容安全过滤（仍靠供应商侧拒绝 + 图库 `pending` 审核兜底）；真正的定时清扫（仍是无 cron 的懒清扫，站点访问量极低时僵尸任务可能多躺一会儿）；图库图片与生图记录的联动删除。

## 7.12 2026-11-29 12:1x 提示词语言：英文框改为显式覆盖（修静默丢弃）

**问题（真实缺陷，不是设计取舍）**：`english_prompt` 一直只被 `workers-ai` / `openai-images` 两个适配器读取，`ark-images`、`bigmodel-image`、`dashscope-images` 里写的是 `request.prompt`。而线上启用的恰好是方舟 Seedream 和 GLM 两个中文模型，所以用户在英文框里填的英文会正常入库 `image_job.english_prompt`、正常展示，但**发出去的是中文原文**——界面没有任何提示，用户会以为英文生效了。

**为什么最终不做语言开关**（站长先前提过「跟随 / 仅中文 / 仅英文 / 双语」四档，评估后否决）：

1. 自动判断已经能覆盖全部真实需求：用户填了英文 = 他就是要英文；不填 = 跟随模型。再叠一层开关，用户调完仍然不知道实际发了什么语言，出图差了也无法归因。
2. 现有两个模型都是中文原生，给它们选「仅英文」等于主动放弃优势；而「中文 vs 英文」哪个更出片，目前**没有任何对照数据**。在没有证据时提供方向不明的开关，等于让用户去瞎试。
3. 将来接 GPT 这类英文优先模型时，默认逻辑自动正确，开关要解决的问题被代码解掉，不需要留给界面。
4. 双语对 CLIP 系（SD/SDXL/Flux）是负收益（中文 token 接近噪声，会稀释英文权重），对 Seedream/GLM 是否有增益也没实测过，不敢默认开。

**改动**：

- `image-providers.ts` 五处适配器统一为 `request.englishPrompt?.trim() || request.prompt`（`workers-ai` / `dashscope-images` / `openai-images` / `ark-images` / `bigmodel-image`）；GLM 仍 `slice(0, 1000)`。语义变成：**英文框有内容就是显式意图，任何模型都按英文发；空的才回退原文**。
- `image-service.ts` 服务端兜底翻译**不变**：仍只在目标适配器英文优先且用户没提供英文时才自动翻，不给中文模型偷偷翻译（避免把「水墨」翻成 watercolor 那类失真）。
- 前端 `ai-image.astro`：
  - 描述框下面新增一行状态 `#send-lang`，实时显示「将发送：英文（英文框内容优先）」/「将发送：中文原文」/「将发送：英文原文」，英文态用主题色；随描述输入、英文框输入、翻译完成、清空、切模型更新。
  - 抽出 `effectiveEnglish()` 统一判定「实际会发出去的英文」（手改过一直有效；没手改则原文一变译文作废），提交逻辑与状态行共用同一份判断，避免显示与实际不一致。
  - 文案改为「英文框有内容就优先发给模型（中文模型同样生效）；不填则发送原文」，不再暗示「只有英文模型才需要翻译」。

**验证**：`npm run build` 99 页通过；无登录态下用产物 `dist/ai-image/index.html` 去脚本、解 `hidden`、注入假提示词截图，中英两种状态均正常（灰色「中文原文」/ 主题色「英文」），无重叠挤压。

**仍未解决**：服务端不校验英文框内容是否真的是英文（用户填中文进英文框也会原样发出去）；`my-images` 历史与图库上传仍用 `prompt` 原文（这是对的，展示应用原文）；「中文 vs 英文」出图质量对照仍缺数据。

## 7.13 章节插画（story）两处无效传参清理

站长问「负面词需要设置吗」时顺手查出，`functions/api/story/illustration.ts` 有两个问题，且都会被 7.12 的改动放大：

**一、`negativePrompt` 从未生效**
调用 `createAndRunImageJob` 时传了 `"文字，字幕，水印，标志，低清晰度，肢体畸形，真实公众人物，现实商标"`，但章节插画不指定 `providerId`，走优先级路由落到方舟 Seedream 或 GLM——这两个适配器**没有** `negative_prompt` 参数，等于静默丢弃。而 `buildIllustrationPrompt` 正文里本来就写了「只绘制场景、人物和氛围，不生成任何文字、字幕、水印、标志或排版」「避免真实公众人物、现实商标、畸形肢体、低清晰度和过度血腥」。所以这串词是**重复且无效**的，已删除，不做替代（不把负面词硬拼进正文，避免和「要画有招牌的街景」这类需求打架）。

**二、`englishPrompt: sceneBriefs.en` 是残缺的英文提示词**
7.12 之前它被中文模型忽略，等于没发；7.12 改成「有英文就发英文」之后，它会真的发出去。但 `sceneBriefs.en` 只是 **场景 brief**，缺 `buildIllustrationPrompt` 补齐的模板画风、人物固定设定、上下文摘要和那两句负面约束，等于用一段残缺英文替换完整中文。已删除该传参。

同时精简 `createSceneBrief`：LLM 不再被要求输出中英双份，只产中文（要求从 6 条降到 5 条，输出模板去掉 `@@SCENE_EN@@` 段）。这既省 token，也降低 `max_tokens 420` 被英文挤占导致中文 brief 截断的风险。解析侧保留旧格式兼容：若模型仍吐出 `@@SCENE_EN@@`，在该标记处截断，不会把英文混进中文 brief；无标记时仍走 `fallbackSceneBrief`。

**影响面**：`story_enabled=0`，线上无实际影响；将来开启后，行为与 7.12 改动**之前**一致（发完整中文 prompt）。三处分支（无 API Key / 响应失败 / 异常）的返回值同步改成只含 `zh`。

**遗留**：若将来章节插画被路由到英文优先适配器（当前无此类供应商启用），服务端的兜底翻译会把这段**多行结构化** prompt 交给「1~2 句自然语言」的翻译系统提示词，结构可能被压扁。接英文模型时需要为 `story_chapter` 单独设计英文 prompt，而不是复用通用翻译。

## 7.14 站长反馈：历史页看不到图 / 传不进图库（两个真 bug）

**一、`/my-images/` 永远加载失败**
`/api/ai-image/mine` 的 SQL 写的是 `j.width, j.height`，但 `image_job` 根本没有这两列，尺寸存在 `image_asset`。SQLite 直接抛 `no such column: j.width`，接口 500，前端只会显示「加载失败，请刷新重试」或一直停在「正在加载…」。这个页面从 `f486a94` 上线起就没工作过，不是数据丢失。

修复：改成 `a.width, a.height`（`LEFT JOIN image_asset` 本来就有）；并给查询包上 `try/catch` + `console.error`，以后再出错能在 Functions 日志里看到，前端显示可读错误而不是靠猜。生产用同一条 SQL 验证：返回 6 行（5 成功 1 失败），`hasAsset` 与 `image_asset` 一致。

**二、站长的图传不进图库**
`uploadGalleryImage()` 里原来有一条：`if (mode === "public" && identity.isAdmin) → 409「站长请使用专用图库上传入口」`。但生图页「上传到图库」调的**正是**前台 public 入口，所以站长每点一次都被 409 拒绝，错误只落在状态行一闪而过，表现为「怎么都传不进去」。数据可作证：`gallery_upload` 最新记录停在 **2026-11-06**，之后一条都没有。

修复：前台入口识别到站长身份时按 admin 处理（新增 `effectiveMode`），直接 `status=approved`、`source=admin`、不占每日 5 张配额；普通用户与匿名仍是 `pending`、走配额、需要审核。前端按返回的 `item.status` 分成两种提示：「已上传到站内图库，已公开。」/「已提交到站内图库，审核通过后公开。」

**遗留（未修，会影响观感）**：`/my-images/` 是 `<img src="/api/image/asset/{id}">` 直接加载**原图**，实测单张 PNG 6.6MB，5 张就是 33MB，移动端会长时间空白——即使接口修好，用户仍可能觉得「看不到图」。缩略图需要 Cloudflare Images 绑定或在生成时另存小图，本轮未做；临时缓解只能靠浏览器的 `loading="lazy"`。

## 7.15 2026-11-29 12:4x 历史页去掉失败记录 + 新增「上传图库」（commit 见 git log）

站长要求：「生成失败的记录直接丢弃，生图历史里增加一个上传图库的功能。」

**一、失败记录不再出现在历史里**
`/api/ai-image/mine` 的 WHERE 从 `status <> 'deleted'` 改成 `status NOT IN ('deleted', 'failed')`。历史页只保留成功、生成中、排队中三类。

**没有物理删除**，这是有意的：失败行是排查供应商故障、核对退款（`refundImageJob` 是否执行）的唯一凭据，删掉就再也查不到「这张为什么扣了又退」。如果将来要清理，建议按 `status='failed' AND created_at < 某时间` 定期归档，而不是让接口顺手 DELETE。

前端 `failed` 的渲染分支与 `[data-status="failed"]` 样式保留但已不会被触发，属于兜底（防止将来新增状态时误显示成「排队中」）。

**二、历史卡片新增「上传图库」**
`/my-images/` 每张成功图片下方，原来的「删除」按钮旁增加「上传图库」，两者放进 `.mi-actions`（flex，自动换行）。点击流程：`fetch` 取原图 → canvas 裁 480/960/1920 三档 WebP（质量 0.86）→ `POST /api/gallery/upload`。

- 站长上传：`status=approved`、`source=admin`、不占配额，提示「已上传到站内图库，已公开。」
- 普通用户：`status=pending`、占用每日 5 张配额，提示「已提交，审核通过后公开。」
- 成功后按钮禁用并变「已上传图库 / 已提交审核」，防止同一张被连点重复入库。

**三、上传逻辑抽成公共模块**
新增 `src/lib/gallery-upload-client.ts`（浏览器端），导出 `uploadImageUrlToGallery(url, title)`。生图页 `ai-image.astro` 的 `uploadToGallery()` 与历史页都改为调用它——之前这套「取图 + 三档 WebP + FormData」的逻辑只写在生图页里，若照抄一份到历史页，以后改宽度或质量就要改两处、必然漂移。

**已知局限（未做）**：历史页不记录「这张已经上传过」，刷新页面后按钮复位，再点一次会在图库生成一条新记录（图库按 `baseName` 存，不会覆盖，但会出现重复图）。要做需要给 `gallery_upload` 增加来源 `job_id` 并在 `mine` 接口里 LEFT JOIN 回传，属于表结构改动，等真正有人反馈重复再动。

## 7.16 2026-11-29 13:0x 游客免费生图（迁移 `0035`）

> **已被 §7.17 取代（同日 13:1x）**：游客通道整体下线，免费试用改为只发给登录用户。以下内容仅作历史记录，代码里的 `guest-*` 模块已删除。

站长要求：在生图控制里增加「游客免费生图」控制器，可控制未登录用户（新访客）的生成次数，防刷规则自行设计。

**默认关闭**（`guest_enabled=0`）。这是直接产生供应商成本的功能，不能默认开；后台勾选后才对未登录访客展示入口。

### 后台可配四项

| 字段 | 默认 | 作用 |
|---|---|---|
| `guest_enabled` | 0 | 总开关 |
| `guest_daily_limit` | 1 | 每位游客每天次数。**IP 层与指纹层各算一次，任一达到就拒** |
| `guest_total_daily_limit` | 20 | 全站游客每天总张数，挡住换 IP 分布式刷 |
| `guest_cooldown_seconds` | 60 | 同一访客两次生成的最小间隔；0 表示不冷却 |

成本上限 = `guest_total_daily_limit × 1K 单价`（当前 450 积分），默认即每天最多 20 张。

### 防刷设计（三层 + 冷却）

1. **IP 层**：`CF-Connecting-IP`。IPv6 按 **/64 前缀**归一化后再计数——一个用户通常掌握整个 /64，只按完整地址计会被「换地址」直接绕过。
2. **指纹层**：前端采集 UA、语言、时区、屏幕、DPR、CPU 核数、内存、Canvas 与 WebGL 渲染特征，本地 SHA-256 后上报。它天然可伪造，只作为「同一台设备换 IP」的辅助维度，**不承担主要防线**。
3. **全站层**：`image_job WHERE user_id LIKE 'guest:%'` 当天计数，这是唯一能挡住「代理池 + 随机指纹」的闸门。
4. **冷却**：同一访客 60 秒内只能提交一次，挡脚本连点。
5. **原子占位**：占用额度用带守卫的条件自增（`ON CONFLICT ... WHERE count < limit`），并发提交不会同时穿透额度；第二层（指纹）失败会把第一层（IP）减回去。全站游客并发仍受 `MAX_CONCURRENT_JOBS=4` 约束。
6. **失败退还**：生成失败会把 IP 与指纹的计数各减 1，避免供应商抖动白吃游客额度。注意 `sweepStaleJobs` 判超时时**不退还**（那条路径只处理积分），属于已知取舍。

IP 与指纹都不落明文：统一 HMAC-SHA256（密钥用 `BETTER_AUTH_SECRET`）后只存前 32 位十六进制，表 `image_guest_usage(day, subject, count, last_at)`，`subject` 形如 `ip:<hash>` / `fp:<hash>`。

### 游客能做什么、不能做什么

- 只能 **1K 标准、单张**：2K 单价约翻倍，批量会瞬间吃光额度；
- **不支持参考图**：单次请求体可达十几 MB，是刷带宽的入口；
- **不支持提示词翻译**（该接口要登录），页面直接隐藏翻译区；
- **不能上传图库**（需要账号），勾选框隐藏；
- 看不到积分余额、价格与「我的生图历史」。

游客任务统一挂在系统账号 `guest-image` 下（`migrations/0036`），`points_cost=0`，`feature` 仍是 `image_studio` 以便复用模型白名单。

**这里踩过一个坑**：最早用 `guest:<ip前12位>-<指纹前8位>` 当 `user_id`，实测直接报 `FOREIGN KEY constraint failed` —— `image_job.user_id` 有外键指向 `user(id)`（`ON DELETE CASCADE`），不是随便什么字符串都能写。改成固定系统账号后，该账号没有 `account` 记录（无密码、无第三方绑定），不存在登录路径；`user` 表里会多一个名字为「游客」的账号，属正常现象，不要删。

副作用：所有游客共用一个 `user_id`，所以没法按任务行区分访客（要看配额表 `image_guest_usage`）；同时 `userDailyLimit` 对游客**不生效**（代码里显式跳过），否则全站游客会被「单用户 30 次/天」一起卡死。

**图片落公开桶**：游客没有登录态，私有桶走 `/api/image/asset` 会 401，等于生成完自己都看不到。公开桶的 key 是 UUID，不可枚举；代价是这些图不会随任务删除而清理，属于可接受的存储成本（每天上限 20 张）。

### 接口变化

- `GET /api/ai-image/generate` 增加 `guest: { enabled, dailyLimit }`（不下发全站剩余额度等运营数据）。
- `POST` 未登录时不再一律 401：`guest_enabled=0` 仍返回 401；开启后校验 `guest_fp`（16~64 位十六进制），经三层配额后才调用供应商。成功响应多一个 `guestRemaining`。
- 游客请求 `quality=hd` → 400 `guest_quality`；带 `init_image` → 400 `guest_init_image`；缺指纹 → 400 `guest_fp`；额度/冷却/在途 → 429。

### 前端

登录卡新增「先免费试用」（仅在 `guest.enabled` 时出现，副标题写明每天次数与登录后的差异）。点击后进入游客模式：顶部出现「游客体验 · 今日剩 N 次」，清晰度/张数锁定并灰化，参考图、翻译、图库勾选、余额、价格、历史入口全部隐藏。生成完成后用响应里的 `guestRemaining` 更新剩余次数。

### 已知限制

- 指纹可伪造、代理池可换 IP：**只有「全站每日总量」是可靠闸门**，前两层只是提高成本；
- 无图形验证码（Turnstile）：若实际被刷，下一步应加 Turnstile，而不是继续调低次数；
- 游客图不参与「我的生图历史」，也就没有删除入口；
- 游客任务同样占用全站 `daily_job_limit`（默认 100），极端情况下会挤占登录用户的额度。

## 7.17 2026-11-29 13:1x 免费试用从游客改为登录用户（迁移 `0037`，commit `05bd0ec`）

站长决定：**「游客还是算了，太危险」，把游客免费试用换成登录用户免费试用。**

### 为什么废弃游客通道

游客通道的三层限流（IP / 浏览器指纹 / 全站总量）里，前两层都是「提高成本」而不是「确定性约束」：指纹是前端算的，改一行 JS 就是新访客；IP 换代理池即可。真正兜底的只有全站每日总量，那等于「谁先来谁把全站免费额度吃光」，对正常用户不公平，对刷子只是一天换一批号/一批 IP 的事。更关键的是**没有账号就没有追责对象**。

登录用户没有这些问题：一个账号一天 N 次，注册成本由站长控制（邮箱/第三方绑定），计数天然按人。

### 数据库（迁移 `0037_login_free_trial.sql`）

```sql
ALTER TABLE image_setting RENAME COLUMN guest_enabled TO free_trial_enabled;
ALTER TABLE image_setting RENAME COLUMN guest_daily_limit TO free_trial_daily_limit;
ALTER TABLE image_setting RENAME COLUMN guest_total_daily_limit TO free_trial_total_daily_limit;
ALTER TABLE image_setting DROP COLUMN guest_cooldown_seconds;   -- 每人每天次数已是硬上限，冷却没意义
ALTER TABLE image_guest_usage RENAME TO image_free_trial_usage; -- subject 改为 'user:<id>'
DELETE FROM image_free_trial_usage;                             -- 旧数据是游客维度，与 user id 不通用
ALTER TABLE image_job ADD COLUMN is_free_trial INTEGER NOT NULL DEFAULT 0;
```

`is_free_trial` 是必需的：免费单 `points_cost=0`，退款路径只看金额就分不清「免费单」和「后台测试单」，失败/超时必须据此把**次数**退回去，而不是退 0 积分。

> ⚠️ **顺序踩坑**：本轮是先执行迁移再部署（改列名后线上旧代码 SELECT 旧列会 500，窗口约 3 分钟）。正确顺序应是**先部署不再引用旧列的代码，再改列名**——与 §9「迁移顺序与记录」里 DROP 的规则一致，RENAME 同样适用。

### 后台可配三项

| 字段 | 默认 | 作用 |
|---|---|---|
| `free_trial_enabled` | 0 | 总开关，**只对登录用户生效** |
| `free_trial_daily_limit` | 1 | 每个账号每天几张（1~50，不允许 0=无限） |
| `free_trial_total_daily_limit` | 1~5000，默认 20 | 全站每天免费总量，兜住批量注册账号 |

成本上限 = `free_trial_total_daily_limit × 1K 单价`，默认即每天最多 20 张。冷却项已删除。

### 判定流程（`src/lib/free-trial.ts` + `image-service.ts`）

1. 未登录：`POST /api/ai-image/generate` 直接 401（不再有游客分支，`guest-image.ts` / `guest-fingerprint.ts` 已删）。
2. 登录后，**只有 `feature=image_studio` 且 `quality=standard`** 才会尝试占用免费额度；`admin_test`、`story_chapter`、2K 一律按原价。
3. 占额度用带守卫的条件自增（`ON CONFLICT(day,subject) DO UPDATE ... WHERE count < limit`），并发批量提交只有额度内的张数能拿到免费，其余自然走积分。
4. **额度用完不报错**：`takeFreeTrialQuota` 返回 `ok:false`，调用方当作没有免费额度、正常算积分。这是和游客通道最关键的行为差异——游客额度用完直接 429，登录用户不该被免费额度挡住付费使用。
5. 全站总量用 `SUM(count)` 粗查（非原子，窗口极小）；单账号那层是原子的。
6. 失败退次数：生成失败（catch）与超时懒清扫（`sweepStaleJobs`）都按 `is_free_trial` 退，且都只在抢到收尾权时退一次。

### 接口与前端

- `GET /api/ai-image/generate` 的 `guest` 字段改成 `freeTrial: { enabled, dailyLimit, remaining }`；`remaining` 对未登录返回 `null`（没有个人可言），登录后按 `readFreeTrialStatus()` 实算。
- 未登录：只显示登录卡，提示「登录后每天可免费生成 N 张 1K 标准图」；**页面不再放开任何生图控件**，「先免费试用」按钮删除。
- 登录：顶部「免费试用 · 今日剩 N 次」；价格位在整批都能覆盖时显示「免费」，部分覆盖时显示「（本次 N 张免费）」。
- 生成结果按 `pointsCost === 0` 标「免费试用」，不再依赖响应里的剩余次数（生成完统一 `refreshService()` 拉最新）。

### 保留与遗留

- 迁移 `0036` 的系统账号 `guest-image`（`user` 表一行）**保留**，历史游客任务仍引用它；它没有 `account` 记录，无法登录，不要删。
- 游客时代已生成的图仍在公开桶，不追溯删除。
- 免费额度不吃 `image_provider_usage` 的预算？会吃——免费单同样走供应商、同样记成本，这正是必须设全站每日总量的原因。

## 7.18 2026-11-29 13:2x 生图链路体检：修掉一个鉴权绕过（commit `77dbd08` + `a985bce`）

站长要求「修复 AI 生图产生的 bug，保持最佳状态」，于是把整条链路重新过了一遍。生产近 7 天 13 条 failed 全是 11-28 的 Colab 遗留（`Colab GPU 服务无法连接`），不是新问题；11-29 的 `glm-image` / `ark-seedream` / `gpt-image` 都成功。

### 严重：新增/删除供应商接口没有鉴权

`functions/api/admin/image/index.ts` 里 `authorize()` 返回 `{ response }`（失败）或 `{ session }`（成功），但 `onRequestPost`（新增供应商）与 `onRequestDelete` 写成了：

```ts
if ("error" in authorized) return authorized.error;  // 永远为假
```

`"error" in {response}` 恒为 `false`，于是**未登录、非管理员都能新增/删除供应商**。危害不是「读不到数据」，而是可以插入一条 `adapter=openai-images`、`base_url=攻击者服务器`、`priority` 最小的供应商——一旦路由选中它，用户的提示词与出图请求会被发到第三方。已改为 `"response" in authorized`，并给这两个方法补上 Origin 校验（`authorize` 内部本来也有，双保险）。

> 根因是两个 `authorize` 契约并存：`admin/image/models.ts` 自己的 `authorize` 返回 `{ error }`，`index.ts` 的返回 `{ response }`。**以后改管理接口先看该文件里 authorize 的返回结构**，别照抄隔壁文件的判断。

线上验证：无 cookie `POST /api/admin/image` → 401「请先登录。」，`DELETE` 同样 401（修复前 POST 会一路执行到参数校验并返回 400）。

### 免费额度占用挪到兜底翻译之后

原先 `takeFreeTrialQuota` 在「限额检查之后、兜底翻译之前」调用。翻译最长要等 8 秒，这期间任何异常（虽然 `translateImagePrompt` 内部已吞错，但 DB、超时、实例中断仍可能）都会让用户白掉一次免费次数——失败退款只覆盖「任务已写入 `image_job`」之后的路径。现已移到翻译之后、`pointsCost` 计算之前。

### 历史页免费单显示「0 积分」

`/api/ai-image/mine` 现在返回 `isFreeTrial`，`/my-images/` 的卡片显示「免费试用」而不是「0 积分」（`points_cost=0` 只在免费试用时出现，但直接看数字容易被当成计费错误）。

### 两张计数表的膨胀

`image_free_trial_usage`、`image_translate_usage` 都是「每人每天一行」，没有 cron，只增不减。现在用 2% 的请求顺手 `DELETE ... WHERE day < date('now','-14 days')`，失败不影响主流程。按 1000 活跃用户估算每年多 36 万行，删旧行后稳定在当前活跃量级。

### 顺带核对过、确认没问题的点

- `image_job` 的 17 列 / 15 个占位符 / 15 个 bind 一一对应（历史坑：加列漏 `?` 会全站 500）；
- `is_free_trial` 全表无 NULL（`NOT NULL DEFAULT 0` 加列生效），今日用量查询返回 0；
- 原子占位再测一次：同一条 UPSERT 首次 `changes=1`、第二次 `changes=0`（额度守住）；
- 前端三个页面的 DOM id 与 `data-*` 选择器全部存在，无「删了变量没删引用」的 null 风险；
- 构建产物里已无 `guestMode` / `getGuestFingerprint` 残留，`freeTrial` 逻辑正常打包。

## 7.19 2026-11-29 13:4x 1K/2K 是否真的生效：实测 + 三处修正（commit `1268124`）

站长问「选 1K/2K 到底影响画质吗，还是选了不生效」。结论：**生效**，但有三处在特定组合下会失败或静默失效，已修。

### 实测（生产密钥、生产 base_url，各一张，读返回图的文件头）

| 供应商 | 请求 1024×1024 | 请求 1536×1536 |
| --- | --- | --- |
| 火山方舟 `doubao-seedream-5-5` | PNG 1024×1024，1.54 MB | PNG 1536×1536，3.41 MB |
| 智谱 `glm-image` | JPEG 1024×1024，134 KB | JPEG 1536×1536，323 KB |
| `gpt-image-2.6`（zero.cat 中转） | PNG 1024×1024 | PNG 1536×1536 |

文件体积大致翻倍，说明是真出高分辨率图，不是把 1024 的图放大。**页面上看着一样大是因为 `<img>` 被 CSS 缩放**（画布容器宽度固定），要判断是否生效只能看下载后的像素。

### 修掉的三个问题

**① 1K + 21:9 在方舟上直接 400（真失败，不是不生效）**

`seedreamSize()` 把低于 921600 像素的尺寸按面积放大，但用了 `Math.round`：1344×576（1K 21:9，774144 像素）放大成 1466×628 = 920648，比下限少 952 像素，方舟报 `image area must be at least 921600 pixels`。改为**放大用 `Math.ceil`、缩小用 `Math.floor`**，得到 1467×629，实测通过。这类「按面积缩放后取整」的写法在边界上必翻车，不能四舍五入。

**② 「自动」比例下 2K 不生效（静默退化）**

`dimensions()` 对 `auto` 返回 null，方舟/GLM 有 `fallbackSize = hd ? 1536 : 1024`，但 `openai-images`（gpt-image 中转）和 `dashscope-images` 两个适配器直接写死 `1024`。已统一成 `fallbackSize`。选「自动 + 2K」现在也是 1536。

**③ 历史页像素与实际文件不符**

`normalizeBinary()` 只有在未传宽高时才读 PNG 头，其余情况直接把**请求值**当结果写进 `image_asset`。而供应商会改尺寸：GLM 把 1560 取整成 1568、方舟把 21:9 放大成 1467×629。现在**始终**从 PNG IHDR / JPEG SOF / WebP VP8X 读真实像素，读不到才回退请求值。

### 顺带

- `openai-images` / `dashscope-images` 的超时 55s → `PROVIDER_TIMEOUT_MS`（120s）：2K 图体积翻倍，gpt-image 类模型 55s 不够，会被误判超时（用户以为是 2K 不可用）。
- 生图页信息行显示真实像素：`1536×1536 · 火山方舟 Seedream · 850 积分`。

### 各供应商的 2K 能力边界

- 方舟 Seedream / 智谱 GLM：支持自定义尺寸，2K 真实生效（方舟面积上限 8294400，GLM 边长 512–2880 且 32 的倍数、像素 ≤ 2^22）。
- `gpt-image-*`：走 OpenAI 兼容中转，实测认 `size` 与 `image_size` 两种写法。**如果以后换成官方 OpenAI 接口**，`openai-images` 适配器目前发的是 `image_size`（硅基流动字段），官方只认 `size` 且只接受 1024×1024 / 1536×1024 / 1024×1536 / auto，届时需要改适配器并按档位映射，否则会静默回到 1024。
- `workers-ai` 的 `flux-1-schnell`：模型本身只支持 1024，选 2K 也只会出 1024（当前已停用）。如果重新启用，应在后台标注该模型不支持 2K。

### 比例取整的实际值（UI 可选 7 种）

| 档 | 1:1 | 4:3 | 3:4 | 16:9 | 9:16 | 21:9 |
| --- | --- | --- | --- | --- | --- | --- |
| 方舟 1K | 1024² | 1152×864 | 864×1152 | 1280×720 | 720×1280 | 1467×629 |
| 方舟 2K | 1536² | 1536×1152 | 1152×1536 | 1920×1088 | 1088×1920 | 1920×832 |
| GLM 1K | 1024² | 1152×864 | 864×1152 | 1280×736 | 736×1280 | 1344×576 |
| GLM 2K | 1536² | 1536×1152 | 1152×1536 | 1920×1088 | 1088×1920 | 1920×832 |

GLM 的 16:9/9:16 因为 720 不是 32 的倍数（`Math.round(720/32)*32 = 736`），会被垫到 736，比例 1.739 而非 1.778，肉眼几乎无感。

## 7.20 2026-11-29 14:5x 免费试用：补「每人累计上限」+ 后台显示今日用量（迁移 `0038`，commit `57e27de`）

站长反馈：「免费试用怎么是每天一次，而且自定义次数也没加。」拆开是两个问题：

**为什么是每天一次**：`image_setting.free_trial_daily_limit` 的默认值就是 1（迁移 `0037` 从游客列改名而来，游客时期默认 1 是合理的，登录用户试用沿用没调）。后台能改，但改完要保存；生产上 `image_setting.updated_at` 与审计表最后一条都停在 12:39，说明之后没有成功保存过。现已把生产值调到 **每天 3 次、全站 50 张**（开关仍是关的，等站长自己打开）。

**为什么感觉「没有自定义」**：原先只有「每人每天 N 次」一个维度，没法表达「每人整个试用期只送 1 次」——批量注册的账号每天都能再领，累计口径才是真正的成本闸门。

### 做了什么

- **迁移 `0038`**：`image_setting` 加 `free_trial_user_total_limit`（0 = 不限，默认 0 不影响现有配置）。
- **新增表 `image_free_trial_total(subject, count, updated_at)`**：累计次数单独存，不能从 `image_free_trial_usage` 现算——那张表有「14 天前的行」懒清理，累加会被削掉，用户过一阵又能白拿。退款时两张表一起减。
- **占用顺序**：全站总量 → 每人累计 → 每日原子占位 → 记累计。每日守卫失败（并发抢额度）时不会把累计数抬高。
- **后台新增**：「每位用户累计上限（0 = 不限）」输入，以及一行实时状态「今日已用 X / 上限 Y 张、Z 个账号参与、当前规则：每人每天 N 次，累计最多 M 次」。改完立刻能确认有没有生效。
- **生图页徽标**：显示 `min(每日剩余, 累计剩余)`，累计受限时 tooltip 同时写清两个数，避免「今天还剩 3 次」但累计只剩 1 次的误导。
- **PATCH 改为以库里现值为底合并入参**：`sanitizeImageSettings({ ...beforeSettings, ...input.settings })`。历史上前端漏传 `pointValueCents`，每次保存都会把它静默重置成默认值；这个写法以后加字段也不会再被旧表单覆盖。

### 现在的语义

| 配置 | 效果 |
| --- | --- |
| 每天 3 次 + 累计 0 | 每人每天 3 张，跨天继续送，只受全站每日总量约束（当前生产） |
| 每天 3 次 + 累计 5 | 每人每天最多 3 张，但一个账号总共只能拿 5 张 |
| 每天 1 次 + 累计 1 | 「新用户只送一张」 |

## 7.21 2026-11-30 06:4x 删除供应商被外键永久锁死 → 改为归档（迁移 `0039`，commit `14d993b`）

站长反馈：「AI 配置无法删除供应商」。根因不是权限也不是前端，是建表时的外键声明：

```sql
-- migrations/0014
FOREIGN KEY (provider_id) REFERENCES image_provider(id) ON DELETE restrict   -- image_attempt
FOREIGN KEY (provider_id) REFERENCES image_provider(id) ON DELETE set null   -- image_job
```

`image_attempt` 是 **restrict**：供应商只要被调用过一次（成功或失败都算），物理删除就撞外键，`onRequestDelete` 的 `catch` 吞掉异常返回 409「该模型存在关联的生成记录，无法删除；建议改为停用」。而「改为停用」在后台只有 enabled 勾选，供应商仍然留在列表里——等于删不掉。生产 7 个供应商中 6 个跑过图，只有刚新建、还没调用过的那个能删。`image_job` 是 SET NULL，硬删还会把历史任务的供应商溯源抹成 NULL。

### 改法

- **迁移 `0039`**：`image_provider` 加 `deleted_at`（NULL = 正常）。加列向后兼容，旧代码不受影响——这也是「先迁移后部署」这次安全的原因（与 `0037` 的 RENAME 相反）。
- **`listImageProviders` 加 `WHERE deleted_at IS NULL`**：这是唯一的供应商查询入口，后台列表、`routeImageGeneration` 路由、模型可用性校验、冷却重置全部自动排除归档项。
- **DELETE 分两条路**：先查该 id 的 `image_attempt` / `image_job` 引用数——0 条走物理删除（刚建的、没跑过的直接消失）；有引用则 `deleted_at=now, enabled=0, name=name||'（已删除）'` 归档，返回 `mode:"archived"`。
- **归档幂等**：UPDATE 带 `AND deleted_at IS NULL`，重复点不会重复追加后缀；实测 `changes` 1 → 0。
- **物理删除失败的兜底**：并发下若删除瞬间刚产生 attempt，外键仍会拦住，`catch` 改为归档而不是报 409。
- **前端**：确认框文案改为「调用过的供应商会从列表移除并停用，历史生成记录保留」；成功提示按 `mode` 区分。用量条里归档项显示「原名（已删除）」，因为 `image_provider_usage` 是 CASCADE 但归档不删它。

### 为什么不直接改外键

把 `image_attempt.provider_id` 改成 `ON DELETE set null` 需要重建表（SQLite 改不了列上的外键），而 `provider_id` 是 `NOT NULL`，还要连带改列约束——为了「删一条供应商」冒整表重建的风险不划算。归档既满足「从列表消失」，又保住 `image_attempt` 的审计价值（失败率、成本核对都靠它）。

**验证**：生产临时行实测归档 `changes=1`、重复执行 `changes=0`、名称只加一次后缀、`deleted_at IS NULL` 过滤后不可见；测试行已删除。线上 `/admin/ai-config/` 与 `/api/ai-image/generate` 部署后均 200。

## 8. 文件地图（全部相对仓库根）

```
src/pages/ai-image.astro          生图页（左右布局工作台，右侧「画布 + 缩略图条」+ 英文提示词区，~1180 行）
src/pages/my-images.astro         我的生图历史
src/pages/notifications.astro     站内信
src/pages/admin/index.astro       后台首页仪表盘（站点/生图/小说状态 + 最近调用，60s 自动刷新）
src/pages/admin/ai-config.astro   AI 配置面板（绑定/新增/拉模型/监控/测试）
src/pages/admin/image.astro       生图管理（分组：开关 / AI 生图 1K·2K 定价 / 插画定价 / 限额预算）
src/components/AdminNav.astro     后台统一导航
src/lib/image-service.ts          任务编排：扣费/尺寸/落库/退款
src/lib/image-router.ts           features 白名单路由 + 指定模型精确报错 + 下线适配器跳过
src/lib/image-providers.ts        5 个适配器（workers-ai / dashscope / openai-images / ark / bigmodel）
src/lib/image-settings.ts         运营参数默认值与读写（IMAGE_STUDIO_POINTS=40 仅为兜底，实际以 D1 为准）
src/lib/prompt-translate.ts       中文提示词→英文（llama-4-scout→70B 降级、700 tokens、否定项兜底，见 §7.10）
src/lib/image-health.ts          供应商接口健康度：近 30 分钟最近一次 attempt → 服务灯三态（§7.9）
src/lib/gallery-upload-client.ts 浏览器端图库上传：取图 → 480/960/1920 三档 WebP → POST /api/gallery/upload（生图页与历史页共用，§7.15）
src/lib/free-trial.ts           登录用户免费试用：按 user_id 原子占位、全站每日总量、失败退还（§7.17）
src/types/worker-env.d.ts         functions 用的全局 Env（无 astro 类型依赖）
functions/api/ai-image/*.ts       generate（GET 配置+模型 / POST 出图）/ translate（提示词英译）/ mine
functions/api/admin/image/*.ts    index（CRUD）/ models（拉列表）/ cooldown（清零）/ test（指定供应商测试，已读 providerId）
functions/tsconfig.json           functions 独立类型检查（ES2022 + workers-types，无 DOM）
migrations/0023-0039*.sql         notification、english_prompt、api_key/base_url/features、ark/GLM 行、story_enabled + story_chapter、studio_hd_points、0030 停用 colab-sdxl、0031 删 queue_jump_points、0032 加 translate_enabled、0033 给 image_attempt.created_at 加索引、0034 加 user_daily_limit + image_translate_usage、0035 游客额度 4 列 + image_guest_usage、0036 系统游客账号、0037 免费试用改按用户 + image_job.is_free_trial、0038 free_trial_user_total_limit + image_free_trial_total、0039 image_provider.deleted_at（删供应商改归档）
public/_headers                   安全响应头（X-Frame-Options 等）
C:\Users\14055\.zcode\workspace\default\generate.py            本地生图客户端（调 /api/ai-image/generate）
```

## 9. 已踩过的坑（改代码前必读）

- **Astro 作用域样式**：JS 动态创建的元素拿不到 `data-astro-cid`，样式必须放 `<style is:global>`；`global.css` 顶部已有 `[hidden] { display:none !important }`（状态行隐藏靠它）。生图页的画布图片、spinner、缩略图、操作按钮全部依赖这条（§7.6）。
- **别在 grid 上改 `flex-direction`**：`.ai-form label` 是 `display:grid`，给某个 label 加 `flex-direction: row !important` 不会生效，只会让子元素继续按行堆叠——图库勾选框曾因此浮在文字上方。要横排就整条改成 `display:flex`。
- **后台脚本选择器**：用 `data-*` 属性 + `querySelector`，别混用 `getElementById`（公告管理页曾因此「正在验证权限…」卡死）。
- **管理接口的 authorize 契约**：`functions/api/admin/image/index.ts` 的 `authorize` 返回 `{ response }`（失败用 `authorized.response`），而 `admin/image/models.ts` 的返回 `{ error }`（失败用 `authorized.error`）。判断写错不会报错，只会**静默放行**——`index.ts` 的 POST/DELETE 曾因此允许匿名新增/删除供应商（§7.18）。新增管理接口前，先看本文件 `authorize` 的 `return` 到底返回什么。
- **火山方舟**：原生中文 prompt 直传、`response_format:"b64_json"`、`watermark:false`；错误详情读取必须 `(await response.text().catch(()=>"")).slice(0,100)`（括号别丢）。
- **已下线的 Colab 坑**（Monaco 改格子、ngrok 头、SDXL 拟人词）随 2026-11-29 移除，仅需在 git 历史中查阅。
- **前后端字段脱节**：页面新增字段（`init_image`、新比例）必须同步改 `functions/api/ai-image/generate.ts` 的白名单/解析，脚本层 `image-service.ts` 支持不代表 API 层会转发——曾因此让参考图和 6 种比例静默失效。改页面表单时先看 API 的入参白名单。
- **SQL 占位符与列数**：给 `INSERT` 加列时务必同步补 `?`（`015a2b5` 加 `english_prompt` 漏了一个，导致全站生图 500 且无任何日志行）。现象：前端「生图任务创建失败。」、D1 无 job/attempt——先数 VALUES 个数，别怀疑供应商。
- **排障入口**：D1 `image_job`/`image_attempt` 无记录 = 请求没走到路由（常见于入库失败、参数 400、401/403）；有 attempt 无 asset = 供应商侧失败。`console.error` 已加在入库 catch 里。
- **迁移顺序与记录**：新代码若 SELECT 了新列，必须**先应用迁移再部署**（老代码忽略新列，反序会 500）；删除列则相反，**先部署不再引用该列的代码，再执行 DROP**（`0031` 即如此）。`d1_migrations` 原本只登记到 `0026`（0027-0029 是手工执行未登记的），2026-11-29 已把 0027-0031 全部 `INSERT OR IGNORE` 补登记，现在 `wrangler d1 migrations apply` 可以正常跑。若再手工执行迁移，记得同步补登记，否则下次 apply 会重复执行。
- **部署分支与 main 同步**：线上只认 `main`（GitHub 集成 → Pages 自动构建）。特性分支 `refactor/remove-colab` 只出 Preview 环境。`main` 上有定时任务（deals 巡检）会自动提交，push 前先 `git fetch origin`，被拒就用 `git merge origin/main` 合一次再推，别 `--force`。
- **Pages 环境变量只能走 API**：`wrangler pages secret` 只管 secret，普通 vars 没有 CLI 删除命令；用 `PATCH /accounts/{account_id}/pages/projects/yuqing-blog`，在 `deployment_configs.production.env_vars` 里把键置 `null` 即删除（只写要删的键，不会影响其他变量）。account_id `7403063f14f3cd4b75b4e28bce4db57e`，OAuth token 在 `%APPDATA%\xdg.config\.wrangler\config\default.toml`。
- **后台「模型测试」指定供应商**：`providerId` 必须校验 `enabled` + 适配器受支持 + features 含 `admin_test`，再交给 `createAndRunImageJob`；否则前端选了模型也会被静默换成优先级最高的供应商（该 bug 于 `3da5dad` 修复）。
- **云端供应商 base_url**：后台可能填基础地址，也可能填完整 `/images/generations`（方舟行就是完整地址）；适配器统一走 `imagesEndpoint()` 拼接，别再手写 `${base}/images/generations`。
- **Workers AI 返回结构不统一**：`env.AI.run()` 对纯文本模型返回 `{ response }`，对 chat 模板可能返回 OpenAI 结构 `choices[0].message.content`；两种都要解析，否则拿到空串会被误判成翻译失败。实测 REST 调 `llama-3.3-70b-instruct-fp8-fast` 返回的是 OpenAI 结构（`model` 字段还会显示成 `...-sd` 别名），模型名仍按原 id 传。
- **翻译只是增强，不能阻断生图**：任何失败/超时都回退原文并照常生成；超时预算要按「总时长」算，别让 70B 和 8B 各等一个完整超时。`english_prompt` 只在真拿到译文时写入，别把中文塞进去冒充。
- **服务灯看的是真实调用结果，不是配置**：`GET /api/ai-image/generate` 的 `status` 现在有 `ready / cooldown / unconfigured / error` 四值，`error` 来自近 30 分钟 `image_attempt` 里最近一次的 `error_code`（`quota-exhausted` 余额、`rate-limited` 限流、`provider-unavailable` 连不上、`timeout`、`invalid-response`）。一个成功调用会立刻覆盖故障，不用人工清；不要用 `enabled` 或有无密钥来判断“在线”，那只是配置层。**灯跟随当前选中模型，不要改回“任一模型可用就亮绿”的整体聚合**——那样选中坏模型仍显示绿灯；其他模型情况放 `title`。新增状态值记得同步前端 `ModelInfo` 联合类型与 `updateServiceBadge()` 分支。


## 10. 常用验证命令

```bash
# 线上生图页是否为新版（应有 ai-layout 标记）
curl -sL https://xhz6.com/ai-image/ | grep -c ai-layout

# 线上模型列表（应只剩 ark-seedream / glm-image，且无 queueJumpPoints；含 prefersEnglish 与 status: ready/cooldown/unconfigured/error）
curl -s https://xhz6.com/api/ai-image/generate

# 提示词翻译接口（未登录应 401；登录后应返回 english）
curl -s -X POST https://xhz6.com/api/ai-image/translate \
  -H "Content-Type: application/json" -d '{"prompt":"一只橘白色的猫"}'

# 直接调 Workers AI 验证模型与译文中转（替换 token 后可用）
curl -s -X POST "https://api.cloudflare.com/client/v4/accounts/7403063f14f3cd4b75b4e28bce4db57e/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"一只橘白色的猫"}]}'

# Colab 移除迁移（已执行完毕，仅备查；务必先部署代码，0031 在 0030 之后）
npx wrangler d1 execute yuqing-auth --remote --file migrations/0030_remove_colab.sql
npx wrangler d1 execute yuqing-auth --remote --file migrations/0031_drop_queue_jump_points.sql

# 本地构建
npm run build

# 查远程 D1 供应商状态（colab-sdxl 应为 enabled=0）
npx wrangler d1 execute yuqing-auth --remote --json --command "SELECT id,adapter,enabled,features FROM image_provider"

# 确认插队积分列已删除（应报 no such column，wrangler 会以错误码退出）
npx wrangler d1 execute yuqing-auth --remote --command "PRAGMA table_info(image_setting)"

# 确认迁移登记完整（应能看到 0027-0031）
npx wrangler d1 execute yuqing-auth --remote --json --command "SELECT name FROM d1_migrations ORDER BY id"

# Pages 部署状态（生产 Source 应为最新 main 提交且 success）
npx wrangler pages deployment list --project-name yuqing-blog
```

> 后台操作类的验证（保存生图设置、模型测试、真实出图）需要站长会话，无法用脚本代劳，见 §7.5 末尾「仍需人工点一次」。

## 7.22 2026-11-30 14:2x 游客可预览生图页（生成仍需登录）

站长要求：**「大模型 AI 和 AI 绘图在不登录的时候也可以显示，如果使用的话需要登录」**。此前未登录只能看到一张登录卡，页面的工作台、模型、参数、画布全部不渲染，等于把产品藏起来了。

**改动（只动可见性，接口鉴权一行未松）：**

- `init()` 的游客分支不再提前 return 后只留登录卡：
  - `app.hidden = false`，模型下拉、提示词、输出参数、参考图、画布全部照常展示；`refreshService()` 也照跑（`GET /api/ai-image/generate` 本来就是公开的），所以游客能看到真实模型列表、服务灯与单价。
  - 加 `let guest = false` 状态位；`currentStatusMessage()` 在游客态返回「当前为预览模式：模型与参数可以先看，开始生成需要登录。」
  - `#submit` 文案改为「登录后开始生成」，点击走 `goLogin()` → `/login/?next=%2Fai-image%2F`。
  - 提示词翻译是花钱接口：游客点「翻译成英文」也走 `goLogin()`；切换模型时的**自动英译**加 `!guest` 判断，避免游客只是换模型就被弹去登录。
  - 余额 / 免费额度胶囊仍只对登录用户放开（游客拿到的 `freeTrial.remaining` 是 null）。
- `#login-card` 从「大卡片」改为页头下方**一条横向提示**（`2px` 琥珀左边框，标题「未登录 · 预览模式」），因为它现在和 app 同屏出现，再占一大块会压过工作台。
- 登录后行为与之前完全一致（免费额度、积分、历史、图库上传都不变）。

**没有动的：**`POST /api/ai-image/generate`、`POST /api/ai-image/translate`、`GET /api/ai-image/mine` 的登录校验；免费试用只发登录用户的规则（§7.17）。游客只能看，不能画。

**验证：**`npx astro build` 102 页通过；本地 `wrangler pages dev` 截图确认游客可见完整工作台与「登录后开始生成」，服务灯/单价正常；点生成与翻译都会带 `next` 跳登录。注意本地 D1 没配供应商时模型下拉为空、`image_setting.enabled=0` 时状态行显示「站长暂时关闭了生图功能」，都属本地环境差异，不是这轮的 bug。
