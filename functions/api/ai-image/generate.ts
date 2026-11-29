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
  providerPrefersEnglish,
  providerSupportsInitImage,
} from "../../../src/lib/image-providers";
import {
  isApiFailure,
  loadRecentAttemptOutcomes,
} from "../../../src/lib/image-health";
import {
  createGuestGate,
  guestActiveJobs,
  guestUserId,
  readGuestFingerprint,
  takeGuestQuota,
  type GuestGate,
} from "../../../src/lib/guest-image";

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

// 参考图走 JSON body 传 data URL：页面限制 8MB 原图，base64 后约 10.7MB 字符
const MAX_INIT_IMAGE_CHARS = 12_000_000;
const INIT_IMAGE_PATTERN = /^data:image\/(png|jpeg|webp);base64,/i;

const parseInitImage = (value: unknown) => {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (
    raw.length < 64 ||
    raw.length > MAX_INIT_IMAGE_CHARS ||
    !INIT_IMAGE_PATTERN.test(raw)
  ) {
    return null;
  }
  return raw;
};

// 配置 + 模型列表：供生图页渲染模型下拉框（当前仅火山方舟 / 智谱 GLM）
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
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
        prefersEnglish: providerPrefersEnglish(p.adapter),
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
  return json({
    ok: true,
    enabled: settings.enabled,
    points: settings.studioPoints,
    pointsHd: settings.studioHdPoints,
    cooldownSeconds,
    // 游客免费体验：只下发开关与每日次数，不下发全站剩余额度等运营数据
    guest: {
      enabled: settings.enabled && settings.guestEnabled,
      dailyLimit: settings.guestDailyLimit,
    },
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
  // 未登录不再一律 401：站长开了游客免费体验时，走独立的配额与防刷通道
  const guestSettings = session?.user ? null : await getImageSettings(env.DB);
  if (!session?.user) {
    if (!guestSettings?.guestEnabled) {
      return json({ error: "请先登录后再生图。", code: "auth" }, 401);
    }
    if (!guestSettings.enabled) {
      return json({ error: "生图功能当前未开放。", code: "disabled" }, 503);
    }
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
  const prompt = safeText(input.prompt, 800);
  const negativePrompt = safeText(input.negative_prompt, 500);
  // 前端翻译好的英文提示词；字段名与页面提交保持一致（历史坑：漏加白名单会静默失效）
  const englishPrompt = safeText(input.english_prompt, 2000);
  const quality = input.quality === "hd" ? "hd" : "standard";
  // 与 image-service 共用同一份比例白名单（含 auto：不传宽高，走模型默认）
  const ratio = isImageAspectRatio(input.aspectRatio)
    ? input.aspectRatio
    : "1:1";
  const initImage = parseInitImage(input.init_image);

  if (!/^[a-zA-Z0-9-]{8,80}$/.test(requestId)) {
    return json({ error: "生图请求标识无效。" }, 400);
  }
  if (prompt.length < 6) {
    return json({ error: "主体描述至少 6 个字。" }, 400);
  }
  if (initImage === null) {
    return json(
      { error: "参考图格式无效（仅支持 8MB 以内的 PNG/JPG/WebP）。" },
      400,
    );
  }

  const isGuest = !session?.user;
  // 游客只放开最低成本档：2K 单价约为 1K 的两倍，参考图会带来十几 MB 的请求体，
  // 这两个都是刷成本/刷带宽的入口，登录后才开放。
  if (isGuest) {
    if (input.quality === "hd") {
      return json(
        { error: "免费体验仅支持 1K 标准画质，登录后可使用 2K。", code: "guest_quality" },
        400,
      );
    }
    if (initImage) {
      return json(
        { error: "免费体验不支持参考图，登录后可使用。", code: "guest_init_image" },
        400,
      );
    }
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
  const initSupported = !chosenAdapter || providerSupportsInitImage(chosenAdapter);
  const effectiveInitImage = initSupported ? initImage : "";
  const initNote =
    initImage && !initSupported
      ? "参考图已忽略：当前模型不支持图生图。"
      : "";

  // 游客：先确认身份（IP + 浏览器指纹），再原子占用一次免费额度。
  // 顺序很关键——指纹缺失、在途任务、额度耗尽都要在调供应商之前挡掉。
  let guestGate: GuestGate | undefined;
  let guestRemaining: number | undefined;
  if (isGuest && guestSettings) {
    const fingerprint = readGuestFingerprint(input.guest_fp);
    if (!fingerprint) {
      return json(
        { error: "浏览器标识缺失，请刷新页面后重试。", code: "guest_fp" },
        400,
      );
    }
    const gate = await createGuestGate(env, request, fingerprint);
    const guestId = guestUserId(gate);
    if ((await guestActiveJobs(env.DB, guestId)) > 0) {
      return json(
        { error: "上一张还在生成中，请等它出来再继续。", code: "guest_busy" },
        429,
      );
    }
    const quota = await takeGuestQuota(env.DB, guestSettings, gate);
    if (!quota.ok) {
      return json(
        {
          error: quota.error,
          code: "guest_limit",
          retryAfter: quota.retryAfterSeconds,
        },
        quota.status,
      );
    }
    guestGate = gate;
    guestRemaining = quota.remaining;
  }

  // 火山方舟 Seedream / 智谱 GLM 原生理解中文，有英文提示词就带上（适配器自行决定用不用），
  // 未带时由 image-service 在「英文优先的适配器」上兜底翻译。
  try {
    const result = await createAndRunImageJob(env, {
      userId: session?.user.id ?? guestUserId(guestGate as GuestGate),
      requestId,
      feature: "image_studio",
      providerId: model || undefined,
      prompt,
      englishPrompt: englishPrompt || undefined,
      initImage: effectiveInitImage || undefined,
      negativePrompt,
      quality,
      aspectRatio: ratio,
      permission: "private",
      guest: guestGate,
    });
    // 未指定模型时由路由器选模型：若最终选到不支持图生图的适配器，同样给出提示
    const note = [
      initNote,
      effectiveInitImage &&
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
        // 游客：这张之后今天还能免费生成几次（登录用户不下发该字段）
        guestRemaining,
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
