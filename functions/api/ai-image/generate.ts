import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";
import {
  createAndRunImageJob,
  ImageServiceError,
  isImageAspectRatio,
} from "../../../src/lib/image-service";
import {
  getImageSettings,
  isSupportedImageAdapter,
  listImageProviders,
} from "../../../src/lib/image-settings";
import {
  isProviderConfigured,
  MAX_INIT_IMAGES,
  providerMaxInitImages,
  providerPrefersEnglish,
  providerSupportsInitImage,
  providerUsesCloudApi,
} from "../../../src/lib/image-providers";
import {
  isApiFailure,
  loadRecentAttemptOutcomes,
} from "../../../src/lib/image-health";
import {
  readFreeTrialStatus,
  type FreeTrialStatus,
} from "../../../src/lib/free-trial";
import {
  MAX_ENGLISH_PROMPT_CHARS,
  MAX_NEGATIVE_PROMPT_CHARS,
  MAX_PROMPT_CHARS,
} from "../../../src/lib/image-limits";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const safeText = (value: unknown, maximum: number) =>
  typeof value === "string" ? value.trim().slice(0, maximum) : "";

// 参考图走 JSON body 传 data URL：页面限制每张 8MB 原图，base64 后约 10.7MB 字符
const MAX_INIT_IMAGE_CHARS = 12_000_000;
const INIT_IMAGE_PATTERN = /^data:image\/(png|jpeg|webp);base64,/i;

/**
 * 解析参考图槽位：新字段 init_images 是允许 null 占位的数组（下标 0 = `@图1`），
 * 旧字段 init_image 按单张兼容。返回 null 表示格式非法，空数组表示没传。
 */
const parseInitImages = (
  input: Record<string, unknown>,
): (string | null)[] | null => {
  let list: unknown[];
  if (input.init_images !== undefined && input.init_images !== null) {
    if (!Array.isArray(input.init_images)) return null;
    list = input.init_images;
  } else if (
    input.init_image !== undefined &&
    input.init_image !== null &&
    input.init_image !== ""
  ) {
    list = [input.init_image];
  } else {
    return [];
  }
  if (list.length > MAX_INIT_IMAGES) return null;
  const slots: (string | null)[] = [];
  let total = 0;
  for (const item of list) {
    if (item === undefined || item === null || item === "") {
      slots.push(null);
      continue;
    }
    if (typeof item !== "string") return null;
    const raw = item.trim();
    if (
      raw.length < 64 ||
      raw.length > MAX_INIT_IMAGE_CHARS ||
      !INIT_IMAGE_PATTERN.test(raw)
    ) {
      return null;
    }
    total += raw.length;
    if (total > MAX_INIT_IMAGE_CHARS * MAX_INIT_IMAGES) return null;
    slots.push(raw);
  }
  // 去掉尾部空槽位；中间的空槽位保留，保证 `@图N` 的编号不串位
  while (slots.length && !slots[slots.length - 1]) slots.pop();
  return slots;
};

// 配置 + 模型列表：供生图页渲染模型下拉框（当前仅火山方舟 / 智谱 GLM）
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  const settings = await getImageSettings(env.DB);
  const now = Date.now();
  const [providers, recentAttempts] = await Promise.all([
    listImageProviders(env.DB),
    // 最近一次真实调用结果：用来把「余额不足 / 限流 / 连不上」这类接口错误反映到状态灯
    loadRecentAttemptOutcomes(env.DB, now),
  ]);
  const models = providers
    .filter((p) => {
      if (!p.enabled || !isSupportedImageAdapter(p.adapter)) return false;
      const list = p.features.split(",").map((s) => s.trim());
      return list.includes("image_studio");
    })
    .map((p) => {
      // 优先级：未配置 > 接口报错 > 冷却 > 正常
      let status = "ready";
      if (!isProviderConfigured(env, p)) {
        status = "unconfigured";
      } else if (isApiFailure(recentAttempts.get(p.id))) {
        status = "error";
      } else if (p.cooldownUntil && p.cooldownUntil > now) {
        status = "cooldown";
      }
      return {
        id: p.id,
        name: p.name,
        model: p.model,
        adapter: p.adapter,
        status,
        // 单个模型的冷却截止时间：页面据此显示「当前模型冷却约 N 分钟」
        cooldownUntil: p.cooldownUntil ?? null,
        supportsInitImage: providerSupportsInitImage(p.adapter),
        maxInitImages: providerMaxInitImages(p.adapter),
        prefersEnglish: providerPrefersEnglish(p.adapter),
        cloud: providerUsesCloudApi(p.adapter),
      };
    });
  const cooldownSeconds = Math.max(
    0,
    ...models.map((m) => {
      const provider = providers.find((p) => p.id === m.id);
      const until = provider?.cooldownUntil ?? 0;
      return until > now ? Math.ceil((until - now) / 1000) : 0;
    }),
  );
  // 免费试用只对登录用户生效：未登录只下发「开没开、每天几次」，
  // 不发个人剩余次数（也没有个人可言），页面据此提示登录后能领几次。
  let freeTrial: {
    enabled: boolean;
    dailyLimit: number;
    remaining: number | null;
    /** 累计还剩几次；null 表示没设累计上限 */
    totalRemaining: number | null;
  };
  if (!settings.enabled || !settings.freeTrialEnabled) {
    freeTrial = { enabled: false, dailyLimit: 0, remaining: 0, totalRemaining: 0 };
  } else if (session?.user) {
    const status: FreeTrialStatus = await readFreeTrialStatus(
      env.DB,
      settings,
      session.user.id,
    );
    freeTrial = {
      enabled: status.enabled,
      dailyLimit: status.dailyLimit,
      remaining: status.remaining,
      totalRemaining: status.totalRemaining,
    };
  } else {
    freeTrial = {
      enabled: true,
      dailyLimit: settings.freeTrialDailyLimit,
      remaining: null,
      totalRemaining: null,
    };
  }
  return json({
    ok: true,
    enabled: settings.enabled,
    points: settings.studioPoints,
    pointsHd: settings.studioHdPoints,
    cooldownSeconds,
    freeTrial,
    models,
  });
};

export const onRequestPost: PagesFunction<Env> = async ({
  request,
  env,
}) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  // 游客通道已下线：免费试用只发给登录用户，未登录一律先登录
  if (!session?.user) {
    return json({ error: "请先登录后再生图。", code: "auth" }, 401);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "生图参数格式无效。" }, 400);
  }
  const input =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};

  const requestId = safeText(input.requestId, 80);
  const prompt = safeText(input.prompt, MAX_PROMPT_CHARS);
  const negativePrompt = safeText(
    input.negative_prompt,
    MAX_NEGATIVE_PROMPT_CHARS,
  );
  // 前端翻译好的英文提示词；字段名与页面提交保持一致（历史坑：漏加白名单会静默失效）
  const englishPrompt = safeText(input.english_prompt, MAX_ENGLISH_PROMPT_CHARS);
  const quality = input.quality === "hd" ? "hd" : "standard";
  // 与 image-service 共用同一份比例白名单（含 auto：不传宽高，走模型默认）
  const ratio = isImageAspectRatio(input.aspectRatio)
    ? input.aspectRatio
    : "1:1";
  const initSlots = parseInitImages(input);

  if (!/^[a-zA-Z0-9-]{8,80}$/.test(requestId)) {
    return json({ error: "生图请求标识无效。" }, 400);
  }
  if (prompt.length < 6) {
    return json({ error: "主体描述至少 6 个字。" }, 400);
  }
  if (initSlots === null) {
    return json(
      { error: "参考图格式无效（仅支持 8MB 以内的 PNG/JPG/WebP）。" },
      400,
    );
  }

  // 用户自选模型：校验其存在且对生图开放
  const model = safeText(input.model, 80);
  let chosenAdapter = "";
  if (model) {
    const providers = await listImageProviders(env.DB);
    const chosen = providers.find(
      (p) =>
        p.id === model &&
        p.enabled &&
        isSupportedImageAdapter(p.adapter) &&
        p.features.split(",").map((s) => s.trim()).includes("image_studio"),
    );
    if (!chosen) {
      return json(
        { error: "所选模型不存在或未开放。", code: "bad_model" },
        400,
      );
    }
    chosenAdapter = chosen.adapter;
  }

  // 参考图只发给支持 img2img 的适配器；其余模型按纯文生图处理并在结果里提示
  const initSupported =
    !chosenAdapter || providerSupportsInitImage(chosenAdapter);
  const maxInitImages = chosenAdapter
    ? providerMaxInitImages(chosenAdapter)
    : MAX_INIT_IMAGES;
  const uploadedCount = initSlots.filter(Boolean).length;
  // 不支持参考图的适配器一张都不发；支持的按各自上限截断
  const effectiveInitSlots = initSupported
    ? initSlots.slice(0, maxInitImages || MAX_INIT_IMAGES)
    : [];
  const effectiveCount = effectiveInitSlots.filter(Boolean).length;
  const initNotes: string[] = [];
  if (uploadedCount && !initSupported) {
    initNotes.push("参考图已忽略：当前模型不支持图生图。");
  } else if (maxInitImages > 0 && uploadedCount > maxInitImages) {
    initNotes.push(`当前模型最多接收 ${maxInitImages} 张参考图，多出的已忽略。`);
  }

  // 火山方舟 Seedream / 智谱 GLM 原生理解中文，有英文提示词就带上（适配器自行决定用不用），
  // 未带时由 image-service 在「英文优先的适配器」上兜底翻译。
  try {
    const result = await createAndRunImageJob(env, {
      userId: session.user.id,
      requestId,
      feature: "image_studio",
      providerId: model || undefined,
      prompt,
      englishPrompt: englishPrompt || undefined,
      initImages: effectiveInitSlots.length ? effectiveInitSlots : undefined,
      negativePrompt,
      quality,
      aspectRatio: ratio,
      permission: "private",
    });
    // 未指定模型时由路由器选模型：若最终选到不支持图生图的适配器，同样给出提示
    const note = [
      ...initNotes,
      effectiveCount &&
      result.adapter &&
      !providerSupportsInitImage(result.adapter)
        ? "参考图已忽略：当前模型不支持图生图。"
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    return json(
      {
        jobId: result.id,
        url: `/api/image/asset/${result.id}`,
        pointsCost: result.pointsCost,
        balance: result.balance,
        width: result.width,
        height: result.height,
        providerId: result.providerId,
        providerName: result.providerName,
        note: note || undefined,
      },
      201,
    );
  } catch (error) {
    if (error instanceof ImageServiceError) {
      return json(
        {
          error: error.message,
          balance: error.balance,
          code:
            error.status === 402
              ? "insufficient"
              : error.status === 503
                ? "unavailable"
                : undefined,
        },
        error.status,
      );
    }
    return json({ error: "生图失败，请稍后重试。" }, 500);
  }
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, POST" },
  });
};
