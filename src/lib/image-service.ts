import { chinaDateKey } from "./points";
import { notifyUser } from "./notify";
import { refundFreeTrialQuota, takeFreeTrialQuota, type FreeTrialGate } from "./free-trial";
import {
  getImageSettings,
  listImageProviders,
  type ImageFeature,
  type ImagePermission,
  type ImageQuality,
} from "./image-settings";
import { providerPrefersEnglish } from "./image-providers";
import { mergeNegativePrompt, MAX_ENGLISH_PROMPT_CHARS } from "./image-limits";
import { hasCjk, translateImagePrompt } from "./prompt-translate";
import {
  routeImageGeneration,
  type ImageRouterEnv,
  ImageRoutingError,
} from "./image-router";

export interface CreateImageJobInput {
  userId: string;
  requestId: string;
  feature: ImageFeature;
  sourceId?: string;
  /** 用户自选的模型（provider id） */
  providerId?: string;
  prompt: string;
  /** 实际发给模型的提示词（标注重绘的模板文本）；缺省用 prompt */
  providerPrompt?: string;
  /** 编辑来源任务 */
  sourceJobId?: string;
  editMode?: string;
  annotationText?: string;
  /** 参考图（data URL，旧字段，单张），仅支持 img2img 的适配器使用 */
  initImage?: string;
  /** 参考图槽位（可为 null 占位，下标 0 对应 `@图1`）；优先于 initImage */
  initImages?: (string | null)[];
  englishPrompt?: string;
  negativePrompt?: string;
  quality: ImageQuality;
  aspectRatio?: string;
  permission?: ImagePermission;
}

export interface ImageJobResult {
  id: string;
  status: "succeeded";
  providerId: string;
  providerName: string;
  /** 实际出图的适配器；旧任务（无记录）时为 undefined */
  adapter?: string;
  model: string;
  r2Key: string;
  contentType: string;
  width: number;
  height: number;
  pointsCost: number;
  balance: number;
  attempts: number;
}

interface ImageServiceEnv extends ImageRouterEnv {
  MEDIA_BUCKET: R2Bucket;
  MEDIA_PRIVATE_BUCKET: R2Bucket;
}

export class ImageServiceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly balance?: number,
  ) {
    super(message);
    this.name = "ImageServiceError";
  }
}

const allowedFeatures: ImageFeature[] = [
  "story_chapter",
  "image_studio",
  "admin_test",
];
const allowedRatios = [
  "1:1",
  "4:5",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "21:9",
  "auto",
] as const;

export type ImageAspectRatio = (typeof allowedRatios)[number];

// 供 API 层复用同一份比例白名单，避免前后端各存一份导致漂移
export const isImageAspectRatio = (
  value: unknown,
): value is ImageAspectRatio =>
  typeof value === "string" &&
  (allowedRatios as readonly string[]).includes(value);

const dimensions = (
  quality: ImageQuality,
  aspectRatio: (typeof allowedRatios)[number],
): { width: number; height: number } | null => {
  // auto：不传尺寸，交给模型/适配器按其默认处理
  if (aspectRatio === "auto") return null;
  const table = {
    standard: {
      "1:1": [1024, 1024],
      "4:5": [864, 1080],
      "16:9": [1280, 720],
      "9:16": [720, 1280],
      "4:3": [1152, 864],
      "3:4": [864, 1152],
      "21:9": [1344, 576],
    },
    hd: {
      "1:1": [1536, 1536],
      "4:5": [1248, 1560],
      "16:9": [1920, 1088],
      "9:16": [1088, 1920],
      "4:3": [1536, 1152],
      "3:4": [1152, 1536],
      "21:9": [1920, 832],
    },
  } as const;
  const [width, height] = table[quality][aspectRatio];
  return { width, height };
};

const extensionFor = (contentType: string) => {
  if (contentType === "image/jpeg") return "jpg";
  if (contentType === "image/webp") return "webp";
  return "png";
};

async function chargeImageJob(
  db: D1Database,
  userId: string,
  requestId: string,
  points: number,
) {
  const now = Date.now();
  await db
    .prepare(
      `INSERT OR IGNORE INTO point_account (user_id, balance, updated_at)
       VALUES (?, 0, ?)`,
    )
    .bind(userId, now)
    .run();
  const deducted = await db
    .prepare(
      `UPDATE point_account
       SET balance = balance - ?, updated_at = ?
       WHERE user_id = ? AND balance >= ?
       RETURNING balance`,
    )
    .bind(points, now, userId, points)
    .first<{ balance: number }>();
  if (!deducted) {
    const account = await db
      .prepare("SELECT balance FROM point_account WHERE user_id = ?")
      .bind(userId)
      .first<{ balance: number }>();
    throw new ImageServiceError(
      `积分不足，本次生图需要 ${points} 积分。`,
      402,
      Number(account?.balance ?? 0),
    );
  }
  try {
    await db
      .prepare(
        `INSERT INTO point_transaction
          (id, user_id, amount, type, description, reference_id,
           balance_after, created_at)
         VALUES (?, ?, ?, 'image_generation', ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        userId,
        -points,
        `AI 图片生成（${points} 积分）`,
        `image:job:${requestId}`,
        deducted.balance,
        now,
      )
      .run();
  } catch {
    await db
      .prepare(
        `UPDATE point_account
         SET balance = balance + ?, updated_at = ?
         WHERE user_id = ?`,
      )
      .bind(points, Date.now(), userId)
      .run();
    throw new ImageServiceError("生图积分扣费失败，请稍后重试。", 500);
  }
  return Number(deducted.balance);
}

async function refundImageJob(
  db: D1Database,
  userId: string,
  requestId: string,
  points: number,
) {
  const now = Date.now();
  const updated = await db
    .prepare(
      `UPDATE point_account
       SET balance = balance + ?, updated_at = ?
       WHERE user_id = ?
       RETURNING balance`,
    )
    .bind(points, now, userId)
    .first<{ balance: number }>();
  if (!updated) return 0;
  try {
    await db
      .prepare(
        `INSERT INTO point_transaction
          (id, user_id, amount, type, description, reference_id,
           balance_after, created_at)
         VALUES (?, ?, ?, 'image_refund', ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        userId,
        points,
        "AI 图片生成失败退款",
        `image:refund:${requestId}`,
        updated.balance,
        now,
      )
      .run();
  } catch {
    // The balance is already restored. A duplicate reference must not cause
    // another refund.
  }
  return Number(updated.balance);
}

// 同步生图请求被平台掐断、浏览器提前断开时，任务会永远停在 pending/processing，
// 积分已经扣了却没有任何入账路径。Pages Functions 没有 cron，只能靠入口懒清扫。
const STALE_JOB_MS = 10 * 60 * 1000;
/** 单用户同时在途任务上限：批量最多 4 张，超过就是异常并发 */
const MAX_CONCURRENT_JOBS = 4;

async function sweepStaleJobs(db: D1Database, userId: string) {
  const now = Date.now();
  const stale = await db
    .prepare(
      `SELECT id, request_id AS requestId, points_cost AS pointsCost,
              is_free_trial AS isFreeTrial,
              date(created_at / 1000, 'unixepoch', '+8 hours') AS day
       FROM image_job
       WHERE user_id = ? AND status IN ('pending', 'processing')
         AND updated_at < ?
       LIMIT 20`,
    )
    .bind(userId, now - STALE_JOB_MS)
    .all<{
      id: string;
      requestId: string;
      pointsCost: number;
      isFreeTrial: number;
      day: string;
    }>();
  for (const row of stale.results) {
    const marked = await db
      .prepare(
        `UPDATE image_job
         SET status = 'failed', error_code = 'stale-timeout',
             error_message = ?, completed_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('pending', 'processing')`,
      )
      .bind(
        Number(row.isFreeTrial)
          ? "生成超时中断，免费次数已退回。"
          : "生成超时中断，积分已退回。",
        now,
        now,
        row.id,
      )
      .run();
    if (!marked.meta.changes) continue;
    const cost = Number(row.pointsCost ?? 0);
    if (Number(row.isFreeTrial)) {
      // 免费单退的是「次数」，按任务创建当天记回，避免跨天计数错位
      await refundFreeTrialQuota(db, { day: row.day, userId });
    } else if (cost > 0) {
      await refundImageJob(db, userId, row.requestId, cost);
    }
  }
}

async function existingJob(
  db: D1Database,
  userId: string,
  requestId: string,
) {
  return db
    .prepare(
      `SELECT
        j.id,
        j.status,
        j.error_message AS errorMessage,
        a.provider_id AS providerId,
        a.model,
        a.r2_key AS r2Key,
        a.content_type AS contentType,
        a.width,
        a.height,
        j.points_cost AS pointsCost,
        j.balance_after AS balance,
        p.name AS providerName,
        p.adapter AS adapter
       FROM image_job j
       LEFT JOIN image_asset a ON a.job_id = j.id
       LEFT JOIN image_provider p ON p.id = a.provider_id
       WHERE j.user_id = ? AND j.request_id = ?`,
    )
    .bind(userId, requestId)
    .first<{
      id: string;
      status: string;
      errorMessage: string | null;
      providerId: string | null;
      model: string | null;
      r2Key: string | null;
      contentType: string | null;
      width: number | null;
      height: number | null;
      pointsCost: number;
      balance: number | null;
      providerName: string | null;
      adapter: string | null;
    }>();
}

export async function createAndRunImageJob(
  env: ImageServiceEnv,
  input: CreateImageJobInput,
) {
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(input.requestId)) {
    throw new ImageServiceError("生图请求标识无效。", 400);
  }
  if (!allowedFeatures.includes(input.feature)) {
    throw new ImageServiceError("生图功能类型无效。", 400);
  }
  if (input.feature === "story_chapter" && !input.sourceId?.trim()) {
    throw new ImageServiceError("章节生图缺少章节标识。", 400);
  }
  const prompt = input.prompt.trim().slice(0, 3000);
  let englishPrompt =
    input.englishPrompt?.trim().slice(0, MAX_ENGLISH_PROMPT_CHARS) || null;
  // 内置负面词总是带上，调用方只能追加，不能覆盖
  const negativePrompt = mergeNegativePrompt(input.negativePrompt);
  if (prompt.length < 6) {
    throw new ImageServiceError("图片描述过短。", 400);
  }
  const quality: ImageQuality =
    input.quality === "hd" ? "hd" : "standard";
  const ratio = allowedRatios.includes(
    (input.aspectRatio ?? "1:1") as (typeof allowedRatios)[number],
  )
    ? ((input.aspectRatio ?? "1:1") as (typeof allowedRatios)[number])
    : "1:1";
  // 免费试用任务也属于登录用户，图照旧落私有桶
  const permission: ImagePermission =
    input.permission === "public" ? "public" : "private";
  const settings = await getImageSettings(env.DB);
  if (!settings.enabled) {
    throw new ImageServiceError("生图功能当前未开放。", 503);
  }
  // 互动小说章节插画有独立开关（总开关关闭时上面已拦截）
  if (input.feature === "story_chapter" && !settings.storyEnabled) {
    throw new ImageServiceError("互动小说的生图功能当前已关闭。", 503);
  }

  // 先清掉本用户超时未完成的历史任务（含退款），免得它们既占并发名额又吞积分
  await sweepStaleJobs(env.DB, input.userId);

  const previous = await existingJob(env.DB, input.userId, input.requestId);
  if (previous) {
    if (previous.status === "succeeded" && previous.r2Key) {
      return {
        id: previous.id,
        status: "succeeded",
        providerId: previous.providerId ?? "",
        providerName: previous.providerName || previous.providerId || "",
        adapter: previous.adapter ?? undefined,
        model: previous.model ?? "",
        r2Key: previous.r2Key,
        contentType: previous.contentType ?? "image/png",
        width: Number(previous.width ?? 0),
        height: Number(previous.height ?? 0),
        pointsCost: Number(previous.pointsCost),
        balance: Number(previous.balance ?? 0),
        attempts: 0,
      } satisfies ImageJobResult;
    }
    if (previous.status === "pending" || previous.status === "processing") {
      throw new ImageServiceError("该生图请求正在处理中。", 409);
    }
    throw new ImageServiceError(
      previous.errorMessage || "该生图请求已经结束，请重新发起。",
      409,
      previous.balance ?? undefined,
    );
  }

  if (input.sourceId) {
    const activeSource = await env.DB.prepare(
      `SELECT id, status
       FROM image_job
       WHERE user_id = ? AND feature = ? AND source_id = ?
         AND status IN ('pending', 'processing', 'succeeded')
       LIMIT 1`,
    )
      .bind(input.userId, input.feature, input.sourceId)
      .first<{ id: string; status: string }>();
    if (activeSource) {
      throw new ImageServiceError(
        activeSource.status === "succeeded"
          ? "这个章节已经生成过图片。"
          : "这个章节的图片正在生成中。",
        409,
      );
    }
  }

  // 后台测试是站长诊断用，不该消耗用户额度，也不该挤占全站每日限额
  const isAdminTest = input.feature === "admin_test";

  if (!isAdminTest) {
    const day = chinaDateKey();
    const [userActive, userToday, todayJobs] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM image_job
         WHERE user_id = ? AND feature <> 'admin_test'
           AND status IN ('pending', 'processing')`,
      )
        .bind(input.userId)
        .first<{ total: number }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM image_job
         WHERE user_id = ? AND feature <> 'admin_test'
           AND date(created_at / 1000, 'unixepoch', '+8 hours') = ?`,
      )
        .bind(input.userId, day)
        .first<{ total: number }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM image_job
         WHERE feature <> 'admin_test'
           AND date(created_at / 1000, 'unixepoch', '+8 hours') = ?`,
      )
        .bind(day)
        .first<{ total: number }>(),
    ]);
    const active = Number(userActive?.total ?? 0);
    if (active >= MAX_CONCURRENT_JOBS) {
      throw new ImageServiceError(
        `还有 ${active} 张图在生成中（最多同时 ${MAX_CONCURRENT_JOBS} 张），请等它们完成再继续。`,
        429,
      );
    }
    // 失败任务同样计数：否则「失败退款 → 立刻重试」就能无限占用全站额度。
    // 免费试用任务也计入，免费不等于不限次。
    if (
      settings.userDailyLimit > 0 &&
      Number(userToday?.total ?? 0) >= settings.userDailyLimit
    ) {
      throw new ImageServiceError(
        `你今天的生图次数已达上限（${settings.userDailyLimit} 次），明天再来。`,
        429,
      );
    }
    if (Number(todayJobs?.total ?? 0) >= settings.dailyJobLimit) {
      throw new ImageServiceError("今天的全站生图次数已经用完。", 429);
    }
  }

  const jobId = crypto.randomUUID();
  // 兜底翻译：前端未提供英文、但目标适配器英文优先时，入库前翻一次。
  // 放在重复请求校验之后，重试同一 requestId 不会再花一次翻译。
  if (!englishPrompt && settings.translateEnabled && hasCjk(prompt)) {
    const providers = await listImageProviders(env.DB);
    const inFeature = (features: string) => {
      const list = features.split(",").map((s) => s.trim()).filter(Boolean);
      return !list.length || list.includes(input.feature);
    };
    const chosen = input.providerId
      ? providers.find((p) => p.id === input.providerId)
      : undefined;
    const needsEnglish = chosen
      ? providerPrefersEnglish(chosen.adapter)
      : providers.some(
          (p) => p.enabled && inFeature(p.features) && providerPrefersEnglish(p.adapter),
        );
    if (needsEnglish) {
      const translation = await translateImagePrompt(env, prompt, {
        timeoutMs: 15_000,
      });
      if (translation.english) englishPrompt = translation.english;
    }
  }
  // 登录用户免费试用：只有「AI 生图」的 1K 标准图参与，额度用完自动回落到积分计费。
  // 放在兜底翻译之后、任务落库之前：翻译最多要 8 秒，若先占额度，翻译期间任何异常
  // 都会让用户白白损失一次免费次数（失败退款只覆盖「任务已创建」之后的路径）。
  let freeTrialGate: FreeTrialGate | null = null;
  if (
    !isAdminTest &&
    input.feature === "image_studio" &&
    quality === "standard"
  ) {
    const quota = await takeFreeTrialQuota(env.DB, settings, input.userId);
    if (quota.ok) {
      freeTrialGate = { day: chinaDateKey(), userId: input.userId };
    }
  }
  // image_studio（AI 生图页）单独计价；其余沿用标准/高清价
  // AI 生图按清晰度分别计价（1K/2K）；章节插画沿用标准/高清价
  // admin_test 是站长诊断用，不扣积分；免费试用任务同样不扣（占用的是免费次数）
  const pointsCost =
    isAdminTest || freeTrialGate
      ? 0
      : input.feature === "image_studio"
        ? quality === "hd"
          ? settings.studioHdPoints
          : settings.studioPoints
        : quality === "hd"
          ? settings.hdPoints
          : settings.standardPoints;
  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO image_job
        (id, request_id, user_id, feature, source_id, prompt,
         english_prompt, negative_prompt, quality, aspect_ratio, points_cost,
         status, permission, attempts, is_free_trial, created_at, updated_at,
         source_job_id, edit_mode, annotation_text, composed_prompt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?, ?, ?,
               ?, ?, ?, ?)`,
    )
      .bind(
        jobId,
        input.requestId,
        input.userId,
        input.feature,
        input.sourceId?.slice(0, 200) ?? null,
        prompt,
        englishPrompt,
        negativePrompt,
        quality,
        ratio,
        pointsCost,
        permission,
        freeTrialGate ? 1 : 0,
        now,
        now,
        input.sourceJobId ?? null,
        input.editMode?.slice(0, 32) ?? null,
        input.annotationText?.slice(0, 2000) ?? null,
        input.providerPrompt?.slice(0, 4000) ?? null,
      )
      .run();
  } catch (error) {
    // 任务没建成，占住的免费次数必须还回去，否则用户白掉一次额度
    if (freeTrialGate) await refundFreeTrialQuota(env.DB, freeTrialGate);
    const raced = await existingJob(env.DB, input.userId, input.requestId);
    if (raced) throw new ImageServiceError("该生图请求已经存在。", 409);
    console.error("[image-job] insert failed:", error);
    throw new ImageServiceError("生图任务创建失败。", 500);
  }

  let balance = 0;
  if (pointsCost > 0) {
    try {
      balance = await chargeImageJob(
        env.DB,
        input.userId,
        input.requestId,
        pointsCost,
      );
    } catch (error) {
      await env.DB.prepare(
        `UPDATE image_job
         SET status = 'failed', error_code = 'charge-failed',
             error_message = ?, completed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(
          error instanceof Error ? error.message.slice(0, 500) : "扣费失败",
          Date.now(),
          Date.now(),
          jobId,
        )
        .run();
      throw error;
    }
  } else {
    // 免费任务（后台测试）：只读一次余额用于展示，不动账
    const account = await env.DB.prepare(
      "SELECT balance FROM point_account WHERE user_id = ?",
    )
      .bind(input.userId)
      .first<{ balance: number }>();
    balance = Number(account?.balance ?? 0);
  }

  await env.DB.prepare(
    `UPDATE image_job
     SET status = 'processing', balance_after = ?, started_at = ?,
         updated_at = ?
     WHERE id = ?`,
  )
    .bind(balance, Date.now(), Date.now(), jobId)
    .run();

  const { width, height } = dimensions(quality, ratio) ?? {
    width: 0,
    height: 0,
  };
  try {
    const generated = await routeImageGeneration(env, jobId, {
      feature: input.feature,
      providerId: input.providerId,
      prompt: input.providerPrompt?.trim() || prompt,
      englishPrompt: englishPrompt ?? undefined,
      initImage: input.initImage?.trim() || undefined,
      initImages: input.initImages?.length ? input.initImages : undefined,
      negativePrompt,
      width: width || undefined,
      height: height || undefined,
      quality,
    });
    await env.DB.prepare(
      "UPDATE image_job SET attempts = ? WHERE id = ?",
    )
      .bind(generated.attempts, jobId)
      .run();

    const extension = extensionFor(generated.contentType);
    const date = new Date();
    const r2Key = `ai/images/${date.getUTCFullYear()}/${String(
      date.getUTCMonth() + 1,
    ).padStart(2, "0")}/${jobId}.${extension}`;
    const bucket =
      permission === "public"
        ? env.MEDIA_BUCKET
        : env.MEDIA_PRIVATE_BUCKET;
    await bucket.put(r2Key, generated.bytes, {
      httpMetadata: {
        contentType: generated.contentType,
        cacheControl:
          permission === "public"
            ? "public, max-age=31536000, immutable"
            : "private, no-store",
      },
      customMetadata: {
        jobId,
        userId: input.userId,
        providerId: generated.providerId,
        model: generated.model,
      },
    });

    try {
      const [, jobUpdate] = await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO image_asset
            (id, job_id, user_id, provider_id, model, r2_key,
             content_type, width, height, size_bytes, prompt, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          crypto.randomUUID(),
          jobId,
          input.userId,
          generated.providerId,
          generated.model,
          r2Key,
          generated.contentType,
          generated.width,
          generated.height,
          generated.bytes.byteLength,
          prompt,
          Date.now(),
        ),
        env.DB.prepare(
          `UPDATE image_job
           SET status = 'succeeded', provider_id = ?, model = ?,
               completed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'processing'`,
        ).bind(
          generated.providerId,
          generated.model,
          Date.now(),
          Date.now(),
          jobId,
        ),
      ]);
      // 任务已被懒清扫判超时（或已退款）时不再认领这次结果，避免「退了款又白拿图」
      if (jobUpdate?.meta.changes === 0) {
        await env.DB.prepare("DELETE FROM image_asset WHERE job_id = ?")
          .bind(jobId)
          .run();
        await bucket.delete(r2Key);
        throw new ImageServiceError("任务已被判定超时，本次结果已丢弃。", 503);
      }
    } catch (error) {
      if (error instanceof ImageServiceError) throw error;
      await bucket.delete(r2Key);
      throw new ImageServiceError("图片保存失败，积分已退回。", 500);
    }

    return {
      id: jobId,
      status: "succeeded",
      providerId: generated.providerId,
      providerName: generated.providerName,
      adapter: generated.adapter,
      model: generated.model,
      r2Key,
      contentType: generated.contentType,
      width: generated.width,
      height: generated.height,
      pointsCost,
      balance,
      attempts: generated.attempts,
    } satisfies ImageJobResult;
  } catch (error) {
    const message =
      error instanceof ImageRoutingError
        ? error.message
        : error instanceof Error
          ? error.message
          : "图片生成失败。";
    // 抢占式收尾：只有把 processing 改成 failed 的那一方负责退款。
    // 否则「懒清扫已经判超时退款 → 迟到的 catch 又退一次」会重复加钱。
    const claimed = await env.DB.prepare(
      `UPDATE image_job
       SET status = 'failed', error_code = 'generation-failed',
           error_message = ?, completed_at = ?, updated_at = ?
       WHERE id = ? AND status = 'processing'
       RETURNING id`,
    )
      .bind(message.slice(0, 500), Date.now(), Date.now(), jobId)
      .first<{ id: string }>();
    if (!claimed) {
      throw new ImageServiceError(message, 503, balance);
    }
    const refundedBalance =
      pointsCost > 0
        ? await refundImageJob(
            env.DB,
            input.userId,
            input.requestId,
            pointsCost,
          )
        : balance;
    // 免费试用没有扣积分，退的是「免费次数」；同样只在抢到收尾权时退一次
    if (freeTrialGate) await refundFreeTrialQuota(env.DB, freeTrialGate);
    await env.DB.prepare(
      `UPDATE image_job SET balance_after = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(refundedBalance || balance + pointsCost, Date.now(), jobId)
      .run();
    if (pointsCost > 0) {
      await notifyUser(env.DB, input.userId, {
        type: "warning",
        title: "生图失败，积分已退回",
        body: `${message.slice(0, 150)}（退回 ${pointsCost} 积分）`,
        link: "/my-images/",
        dedupeKey: `image:${jobId}:refund`,
      });
    }
    throw new ImageServiceError(
      `${message}${
        pointsCost > 0
          ? " 本次生图积分已退回。"
          : freeTrialGate
            ? " 本次免费次数已退回。"
            : ""
      }`,
      503,
      refundedBalance || balance + pointsCost,
    );
  }
}
