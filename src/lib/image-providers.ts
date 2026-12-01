import type {
  ImageProviderAdapter,
  ImageProviderConfig,
  ImageQuality,
} from "./image-settings";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
// 单次供应商调用的等待上限。原来 ark / GLM 设 5 分钟，比边缘和浏览器的耐心都长，
// 超时后只会把任务永久留在 processing；120 秒足够 2K 出图，超时还能走退款路径。
const PROVIDER_TIMEOUT_MS = 120_000;

interface WorkersAiBinding {
  run(
    model: string,
    inputs: Record<string, unknown>,
    options?: { returnRawResponse?: boolean },
  ): Promise<unknown>;
}

export interface ImageProviderEnv {
  AI?: WorkersAiBinding;
  IMAGE_QWEN_API_KEY?: string;
  IMAGE_QWEN_BASE_URL?: string;
  IMAGE_SILICONFLOW_API_KEY?: string;
  IMAGE_SILICONFLOW_BASE_URL?: string;
  IMAGE_BIGMODEL_API_KEY?: string;
  STORY_AI_API_KEY?: string;
  STORY_AI_BASE_URL?: string;
  STORY_AI_MODEL?: string;
}

export interface ImageGenerationRequest {
  feature: string;
  /** 用户自选的模型（provider id）；指定时路由只调用该模型 */
  providerId?: string;
  prompt: string;
  /** 参考图（data URL，旧字段，单张）；仅支持 img2img 的适配器使用 */
  initImage?: string;
  /**
   * 参考图槽位（data URL 或 null 占位）；下标 0 对应提示词里的 `@图1`。
   * 优先于 initImage；空槽位保留位次，适配器只发送非空项。
   */
  initImages?: (string | null)[];
  englishPrompt?: string;
  negativePrompt: string;
  /** 未指定尺寸（auto）时为 undefined，适配器按各自默认处理 */
  width?: number;
  height?: number;
  quality: ImageQuality;
}

export interface ImageBinaryResult {
  bytes: Uint8Array;
  contentType: string;
  width: number;
  height: number;
}

export class ImageProviderError extends Error {
  constructor(
    message: string,
    readonly code:
      | "not-configured"
      | "quota-exhausted"
      | "rate-limited"
      | "invalid-response"
      | "provider-unavailable"
      | "timeout",
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ImageProviderError";
  }
}

export function isProviderConfigured(
  env: ImageProviderEnv,
  provider: ImageProviderConfig,
) {
  if (provider.adapter === "workers-ai") return Boolean(env.AI);
  if (provider.adapter === "dashscope-images") {
    return Boolean(
      provider.apiKey?.trim() || env.IMAGE_QWEN_API_KEY?.trim(),
    );
  }
  if (provider.adapter === "ark-images") {
    return Boolean(provider.apiKey?.trim());
  }
  if (provider.adapter === "openai-images") {
    return Boolean(
      provider.apiKey?.trim() || env.IMAGE_SILICONFLOW_API_KEY?.trim(),
    );
  }
  if (provider.adapter === "bigmodel-image") {
    return Boolean(
      provider.apiKey?.trim() || env.IMAGE_BIGMODEL_API_KEY?.trim(),
    );
  }
  return false;
}

const arrayBufferBytes = (value: ArrayBuffer | ArrayBufferView) => {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(
    value.buffer,
    value.byteOffset,
    value.byteLength,
  );
};

const base64Bytes = (value: string) => {
  const encoded = value.includes(",") ? value.slice(value.indexOf(",") + 1) : value;
  const decoded = atob(encoded);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return bytes;
};

/** data URL → Blob，供 multipart 的 images/edits 使用 */
const dataUrlBlob = (value: string) => {
  const match = /^data:([^;,]+)[^,]*,(.*)$/s.exec(value);
  if (!match) return new Blob([base64Bytes(value)], { type: "image/png" });
  return new Blob([base64Bytes(match[2])], { type: match[1] || "image/png" });
};

/** generations 地址换成 edits；基础地址则补 /images/edits */
const openAiEditsEndpoint = (baseUrl: string) => {
  const clean = baseUrl.replace(/\/+$/, "");
  if (/\/images\/generations$/.test(clean)) {
    return clean.replace(/\/images\/generations$/, "/images/edits");
  }
  if (/\/images\/edits$/.test(clean)) return clean;
  return `${clean}/images/edits`;
};

// 火山 Seedream 尺寸约束：总像素需在 [921600(1280x720), 8294400(2880x2880)] 区间内
const seedreamSize = (width?: number, height?: number) => {
  const MIN = 921_600;
  const MAX = 8_294_400;
  const w = Math.max(1, Math.round(width ?? 1024));
  const h = Math.max(1, Math.round(height ?? 1024));
  const area = w * h;
  // 超界要缩放，且必须朝「安全方向」取整：放大用 ceil、缩小用 floor。
  // 用四舍五入会在边界上翻车——1K 的 21:9（1344x576）放大后是 1466.6x628.5，
  // 各自 round 得到 1466x628=920648，比下限少 952 像素，方舟直接 400。
  if (area < MIN) {
    const scale = Math.sqrt(MIN / area);
    return `${Math.ceil(w * scale)}x${Math.ceil(h * scale)}`;
  }
  if (area > MAX) {
    const scale = Math.sqrt(MAX / area);
    return `${Math.floor(w * scale)}x${Math.floor(h * scale)}`;
  }
  return `${w}x${h}`;
};

// 智谱 GLM-Image 尺寸约束：512–2048 且为 32 的整数倍
const glmSize = (width?: number, height?: number) => {
  const fix = (v?: number) =>
    Math.min(2048, Math.max(512, Math.round((v ?? 1024) / 32) * 32));
  return `${fix(width)}x${fix(height)}`;
};

const stripDataUrl = (value: string) =>
  value.includes(",") ? value.slice(value.indexOf(",") + 1) : value;

// 生成完整接口地址：后台填的可能是基础地址，也可能是带 /images/generations 的完整地址
const imagesEndpoint = (baseUrl: string | undefined, fallbackBase: string) => {
  const base = (baseUrl?.trim() || fallbackBase).replace(/\/+$/, "");
  return base.endsWith("/images/generations")
    ? base
    : `${base}/images/generations`;
};

// 支持参考图（img2img）的适配器；其余适配器会忽略参考图按纯文字生成
const IMG2IMG_ADAPTERS = new Set(["ark-images", "openai-images"]);
export const providerSupportsInitImage = (adapter: string) =>
  IMG2IMG_ADAPTERS.has(adapter);

/**
 * 各适配器单次能接收的参考图上限。
 * Seedream 5.x 的 image 是 Base64[]，GPT 图像系 images/edits 支持多张输入；
 * 页面按 MAX_INIT_IMAGES 开槽位，服务端按适配器上限截断。
 */
const INIT_IMAGE_LIMITS: Record<string, number> = {
  "ark-images": 2,
  "openai-images": 2,
};
export const MAX_INIT_IMAGES = Math.max(
  1,
  ...Object.values(INIT_IMAGE_LIMITS),
);
export const providerMaxInitImages = (adapter: string) =>
  IMG2IMG_ADAPTERS.has(adapter) ? (INIT_IMAGE_LIMITS[adapter] ?? 1) : 0;

/**
 * 参考图槽位（带空位）：`@图N` 的 N 就是这里的 1 起槽位号。
 * 新字段 initImages 是允许 null 的数组；旧字段 initImage 按单张槽位兼容。
 */
export function initImageSlots(
  request: ImageGenerationRequest,
): (string | null)[] {
  const list = request.initImages;
  if (Array.isArray(list) && list.length) {
    const slots = list
      .slice(0, MAX_INIT_IMAGES)
      .map((item) => (typeof item === "string" ? item.trim() || null : null));
    while (slots.length && !slots[slots.length - 1]) slots.pop();
    return slots;
  }
  const single = request.initImage?.trim();
  return single ? [single] : [];
}

/** 实际要发给供应商的参考图，按槽位顺序压缩掉空位 */
export const attachedInitImages = (
  request: ImageGenerationRequest,
): string[] =>
  initImageSlots(request).filter((item): item is string => Boolean(item));

// @图1 / 图1 / @image 2 / image 2 —— 兼容翻译后丢掉 @ 的情况，数字限 1~2 槽位
const REFERENCE_TOKEN = /@?\s*(?:图|image)\s*([12])(?![0-9])/gi;

/**
 * 没有 negative_prompt 参数的适配器（GPT images/edits、Seedream、GLM）
 * 把负面词作为「避免」从句拼到提示词末尾。
 * 给了 maxChars 时优先保留用户正文，从句过长也只截从句之前的内容。
 */
export function appendAvoidClause(
  prompt: string,
  negative: string,
  lang: "zh" | "en",
  maxChars?: number,
): string {
  const neg = negative.trim();
  if (!neg) return prompt;
  const clause = lang === "en" ? `\nAvoid: ${neg}` : `\n避免：${neg}`;
  if (!maxChars || prompt.length + clause.length <= maxChars) {
    return `${prompt}${clause}`;
  }
  const room = Math.max(0, maxChars - clause.length);
  return `${prompt.slice(0, room)}${clause}`.slice(0, maxChars);
}


/**
 * 把提示词里的 `@图N`（也接受翻译后丢了 @ 的 `图N` / `image N`）换成模型能对应的
 * 指代（中文「图N」/ 英文「image N」），并补一行编号说明，避免多张参考图时模型分不清主次。
 * - 没有任何参考图：原样返回；
 * - 没有 `@` 记号且只有 1 张：原样返回（保持既有单图行为）；
 * - 有记号，或带 2 张：替换记号并加说明。
 */
export function applyReferencePrompt(
  prompt: string,
  slots: (string | null)[],
  lang: "zh" | "en",
): string {
  const attachedSlots = slots
    .map((item, index) => (item ? index + 1 : 0))
    .filter((value) => value > 0);
  if (!attachedSlots.length) return prompt;
  let usedToken = false;
  const replaced = prompt.replace(REFERENCE_TOKEN, (_match, num: string) => {
    usedToken = true;
    return lang === "en" ? `image ${num}` : `图${num}`;
  });
  if (!usedToken && attachedSlots.length < 2) return prompt;
  const legend =
    lang === "en"
      ? `Reference images: ${attachedSlots
          .map((slot, order) => `image ${slot} = attachment ${order + 1}`)
          .join(", ")}.`
      : `参考图说明：${attachedSlots
          .map((slot, order) => `图${slot}=第${order + 1}张参考图`)
          .join("，")}。`;
  return `${legend}\n${replaced}`;
}

/** 走云端 API 的适配器（Workers AI 走绑定，不算）；用于模型列表的「云端」标签 */
export const providerUsesCloudApi = (adapter: string) =>
  adapter !== "workers-ai";

// 英文优先的适配器：这些服务上用英文提示词更贴描述（尤其 GPT 图像模型）。
// 注意这只影响「有英文就用英文」，没翻译成功时仍回退原文，不会阻断生图。
const ENGLISH_FIRST_ADAPTERS = new Set(["openai-images"]);
export const providerPrefersEnglish = (adapter: string) =>
  ENGLISH_FIRST_ADAPTERS.has(adapter);

const detectContentType = (bytes: Uint8Array, fallback = "") => {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) {
    return "image/webp";
  }
  return fallback.startsWith("image/") ? fallback : "image/png";
};

// 从返回的图片字节里读出真实像素。只覆盖供应商实际会返回的三种格式，
// 读不出来时返回 null，由调用方回退到请求尺寸。
const readImageSize = (
  bytes: Uint8Array,
): { width: number; height: number } | null => {
  // PNG：IHDR 的宽高固定在第 16/20 字节
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width && height ? { width, height } : null;
  }
  // JPEG：逐段跳到 SOF，段内依次是 长度(2) 精度(1) 高(2) 宽(2)
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let index = 2;
    while (index + 9 < bytes.length) {
      if (bytes[index] !== 0xff) {
        index += 1;
        continue;
      }
      const marker = bytes[index + 1];
      // 无长度字段的标记：SOI、TEM、RST0-RST7
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        index += 2;
        continue;
      }
      const length = (bytes[index + 2] << 8) | bytes[index + 3];
      if (length < 2) break;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        const height = (bytes[index + 5] << 8) | bytes[index + 6];
        const width = (bytes[index + 7] << 8) | bytes[index + 8];
        return width && height ? { width, height } : null;
      }
      index += 2 + length;
    }
  }
  // WebP：VP8X 扩展头里是 canvas 宽高（各 3 字节小端，存的是 实际值-1）
  if (
    bytes.length >= 30 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP" &&
    String.fromCharCode(...bytes.slice(12, 16)) === "VP8X"
  ) {
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return { width, height };
  }
  return null;
};

const normalizeBinary = async (
  value: unknown,
  width?: number,
  height?: number,
): Promise<ImageBinaryResult> => {
  let bytes: Uint8Array;
  let contentType = "";

  if (value instanceof Response) {
    if (!value.ok) {
      throw new ImageProviderError(
        `图片服务返回 HTTP ${value.status}。`,
        value.status === 429 ? "rate-limited" : "provider-unavailable",
        value.status === 429 || value.status >= 500,
      );
    }
    contentType = value.headers.get("Content-Type") ?? "";
    if (contentType.includes("application/json")) {
      const payload = (await value.json()) as unknown;
      return normalizeBinary(payload, width, height);
    }
    bytes = new Uint8Array(await value.arrayBuffer());
  } else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    bytes = arrayBufferBytes(value);
  } else if (value instanceof ReadableStream) {
    bytes = new Uint8Array(await new Response(value).arrayBuffer());
  } else if (value && typeof value === "object") {
    const output = value as Record<string, unknown>;
    const candidate =
      output.image ??
      output.imageBase64 ??
      output.b64_json ??
      (Array.isArray(output.images) ? output.images[0] : undefined);
    if (typeof candidate === "string") {
      bytes = base64Bytes(candidate);
    } else if (candidate instanceof ArrayBuffer || ArrayBuffer.isView(candidate)) {
      bytes = arrayBufferBytes(candidate);
    } else {
      throw new ImageProviderError(
        "图片服务没有返回可识别的图片数据。",
        "invalid-response",
        true,
      );
    }
  } else {
    throw new ImageProviderError(
      "图片服务返回格式无效。",
      "invalid-response",
      true,
    );
  }

  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new ImageProviderError(
      "图片文件为空或超过 15 MB 限制。",
      "invalid-response",
      true,
    );
  }
  // 真实尺寸优先：供应商会按自己的取整规则/最小像素约束调整尺寸
  // （GLM 会把 1560 取到 1568，Seedream 会把低于 921600 像素的 21:9 放大），
  // 直接把请求值写进 image_asset 会让历史页显示一个不存在的分辨率。
  const real = readImageSize(bytes);
  return {
    bytes,
    contentType: detectContentType(bytes, contentType),
    width: real?.width || width || 1024,
    height: real?.height || height || 1024,
  };
};

async function generateWithWorkersAi(
  env: ImageProviderEnv,
  provider: ImageProviderConfig,
  request: ImageGenerationRequest,
) {
  if (!env.AI) {
    throw new ImageProviderError(
      "Cloudflare Workers AI 尚未绑定。",
      "not-configured",
      false,
    );
  }
  try {
    const isFluxSchnell = provider.model.includes("flux-1-schnell");
    const basePrompt =
      request.englishPrompt?.trim() || request.prompt;
    const negativePrompt = request.englishPrompt
      ? "text, subtitles, captions, watermark, logo, low resolution, deformed anatomy, extra limbs, real celebrities, trademarks"
      : request.negativePrompt;
    const prompt = negativePrompt
      ? `${basePrompt}\nAvoid: ${negativePrompt}`.slice(
          0,
          isFluxSchnell ? 2048 : 3000,
        )
      : basePrompt.slice(0, isFluxSchnell ? 2048 : 3000);
    const result = await env.AI.run(
      provider.model,
      isFluxSchnell
        ? {
            prompt,
            steps: request.quality === "hd" ? 8 : 4,
          }
        : {
            prompt,
            negative_prompt: request.negativePrompt || undefined,
            width: request.width,
            height: request.height,
            num_steps: request.quality === "hd" ? 20 : 12,
          },
      { returnRawResponse: true },
    );
    return await normalizeBinary(
      result,
      isFluxSchnell ? 1024 : request.width,
      isFluxSchnell ? 1024 : request.height,
    );
  } catch (error) {
    if (error instanceof ImageProviderError) throw error;
    const message = error instanceof Error ? error.message : "";
    const quota = /quota|limit|neurons|exceeded/i.test(message);
    throw new ImageProviderError(
      quota
        ? "Cloudflare Workers AI 免费额度已用完。"
        : "Cloudflare Workers AI 暂时无法生成图片。",
      quota ? "quota-exhausted" : "provider-unavailable",
      !quota,
    );
  }
}

async function fetchProviderImage(url: string) {
  const response = await fetch(url, { method: "GET" });
  if (!response.ok) {
    throw new ImageProviderError(
      `生成图片下载失败（HTTP ${response.status}）。`,
      response.status === 429 ? "rate-limited" : "provider-unavailable",
      response.status === 429 || response.status >= 500,
    );
  }
  const length = Number(response.headers.get("Content-Length") ?? 0);
  if (length > MAX_IMAGE_BYTES) {
    throw new ImageProviderError(
      "生成图片超过 15 MB 限制。",
      "invalid-response",
      false,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function generateWithDashScope(
  env: ImageProviderEnv,
  provider: ImageProviderConfig,
  request: ImageGenerationRequest,
) {
  // 密钥与接入地址：优先用后台绑定的供应商配置，留空回退环境变量
  const apiKey =
    provider.apiKey?.trim() || env.IMAGE_QWEN_API_KEY?.trim();
  if (!apiKey) {
    throw new ImageProviderError(
      "千问图片 API Key 尚未配置。",
      "not-configured",
      false,
    );
  }
  const baseUrl =
    provider.baseUrl?.trim() ||
    env.IMAGE_QWEN_BASE_URL?.trim() ||
    "https://dashscope.aliyuncs.com";
  const endpoint = baseUrl.endsWith("/multimodal-generation/generation")
    ? baseUrl
    : `${baseUrl.replace(/\/+$/, "")}/api/v1/services/aigc/multimodal-generation/generation`;
  // 比例选「自动」时没有宽高，按清晰度补默认值，否则 2K 会静默退回 1024
  const fallbackSize = request.quality === "hd" ? 1536 : 1024;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: provider.model,
        input: {
          messages: [
            {
              role: "user",
              // 英文框有内容就用英文（用户显式意图），没有才发原文
              content: [{ text: request.englishPrompt?.trim() || request.prompt }],
            },
          ],
        },
        parameters: {
          negative_prompt: request.negativePrompt || undefined,
          n: 1,
          size: `${request.width ?? fallbackSize}*${request.height ?? fallbackSize}`,
          prompt_extend: false,
          watermark: false,
        },
      }),
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new ImageProviderError(
        "图片服务响应超时。",
        "timeout",
        true,
      );
    }
    throw new ImageProviderError(
      "图片服务暂时无法连接。",
      "provider-unavailable",
      true,
    );
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    if (response.status === 429) {
      throw new ImageProviderError(
        "图片服务请求过于频繁或额度不足。",
        "rate-limited",
        true,
      );
    }
    throw new ImageProviderError(
      `图片服务返回 HTTP ${response.status}。`,
      response.status === 402 ? "quota-exhausted" : "provider-unavailable",
      response.status >= 500,
    );
  }

  const payload = (await response.json()) as {
    code?: string;
    message?: string;
    output?: {
      choices?: Array<{
        message?: {
          content?: Array<{ image?: string }>;
        };
      }>;
      task_id?: string;
    };
  };
  if (payload.code || payload.message) {
    throw new ImageProviderError(
      payload.message || `图片服务错误 ${payload.code}`,
      payload.code === "Throttling" ? "rate-limited" : "provider-unavailable",
      false,
    );
  }
  if (payload.output?.task_id) {
    throw new ImageProviderError(
      "图片服务返回了异步任务，当前适配器尚未启用任务轮询。",
      "invalid-response",
      false,
    );
  }
  const url =
    payload.output?.choices?.[0]?.message?.content?.find(
      (item) => typeof item.image === "string" && item.image,
    )?.image;
  if (!url) {
    throw new ImageProviderError(
      "图片服务没有返回图片。",
      "invalid-response",
      true,
    );
  }
  const bytes = await fetchProviderImage(url);
  return normalizeBinary(bytes, request.width, request.height);
}

async function generateWithOpenAiImages(
  env: ImageProviderEnv,
  provider: ImageProviderConfig,
  request: ImageGenerationRequest,
) {
  // 密钥与接入地址：优先用后台绑定的供应商配置，留空回退环境变量
  const apiKey =
    provider.apiKey?.trim() || env.IMAGE_SILICONFLOW_API_KEY?.trim();
  if (!apiKey) {
    throw new ImageProviderError(
      "硅基流动 API Key 尚未配置。",
      "not-configured",
      false,
    );
  }
  const baseUrl =
    provider.baseUrl?.trim() ||
    env.IMAGE_SILICONFLOW_BASE_URL?.trim() ||
    "https://api.siliconflow.cn/v1";
  // GPT 图像系走官方 edits 语义：multipart 上传原图 + prompt，能真正保留主体
  if (attachedInitImages(request).length) {
    return generateWithOpenAiEdits(apiKey, baseUrl, provider, request);
  }
  const endpoint = baseUrl.endsWith("/images/generations")
    ? baseUrl
    : `${baseUrl.replace(/\/+$/, "")}/images/generations`;
  // 比例选「自动」时没有宽高，按清晰度补默认值，否则 2K 会静默退回 1024
  const fallbackSize = request.quality === "hd" ? 1536 : 1024;
  const english = request.englishPrompt?.trim();
  const promptText = english || request.prompt;
  // GPT 图像系没有 negative_prompt 参数，负面词改成提示词里的避免从句；
  // SD 系中转（SiliconFlow 等）仍走原生 negative_prompt
  const supportsNegativeParam = !/gpt|dall-e/i.test(provider.model);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Enable-Watermark": "0",
      },
      body: JSON.stringify({
        model: provider.model,
        // 英文优先的适配器（含将来的 GPT 图像模型）：有译文就用译文，没有就回退原文
        prompt: supportsNegativeParam
          ? promptText
          : appendAvoidClause(
              promptText,
              request.negativePrompt,
              english ? "en" : "zh",
            ),
        negative_prompt: supportsNegativeParam
          ? request.negativePrompt || undefined
          : undefined,
        image_size: `${request.width ?? fallbackSize}x${request.height ?? fallbackSize}`,
        batch_size: 1,
        num_inference_steps: request.quality === "hd" ? 35 : 20,
      }),
    });
  } catch {
    throw new ImageProviderError(
      controller.signal.aborted
        ? "硅基流动图片服务响应超时。"
        : "硅基流动图片服务暂时无法连接。",
      controller.signal.aborted ? "timeout" : "provider-unavailable",
      true,
    );
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    await openAiFailure(response, "图片服务返回错误");
  }
  const payload = (await response.json()) as {
    images?: Array<{ url?: string }>;
    data?: Array<{ url?: string; b64_json?: string }>;
    image?: string;
  };
  const image =
    payload.images?.find((item) => item.url)?.url ??
    payload.data?.find((item) => item.url)?.url;
  if (image) {
    const bytes = await fetchProviderImage(image);
    return normalizeBinary(bytes, request.width, request.height);
  }
  const base64 =
    payload.image ?? payload.data?.find((item) => item.b64_json)?.b64_json;
  if (base64) {
    return normalizeBinary(
      { b64_json: base64 },
      request.width,
      request.height,
    );
  }
  throw new ImageProviderError(
    "硅基流动没有返回图片。",
    "invalid-response",
    true,
  );
}

/**
 * OpenAI 兼容的图片编辑（images/edits）。
 * GPT 图像模型用它做图生图/标注重绘：multipart 上传原图，prompt 负责描述修改。
 * 只有带参考图（initImages / initImage）时才会走到这里。
 */
async function generateWithOpenAiEdits(
  apiKey: string,
  baseUrl: string,
  provider: ImageProviderConfig,
  request: ImageGenerationRequest,
) {
  const endpoint = openAiEditsEndpoint(baseUrl);
  const slots = initImageSlots(request);
  const attached = attachedInitImages(request);
  const fallbackSize = request.quality === "hd" ? 1536 : 1024;
  const width = Math.max(256, Math.round(request.width ?? fallbackSize));
  const height = Math.max(256, Math.round(request.height ?? fallbackSize));
  // GPT 图像编辑只稳定接受三档尺寸，按朝向吸附，避免 4:5 之类被 400
  const ratio = width / height;
  const [editWidth, editHeight] =
    ratio > 1.15 ? [1536, 1024] : ratio < 0.87 ? [1024, 1536] : [1024, 1024];
  const english = request.englishPrompt?.trim();
  const promptText = english || request.prompt;
  const resolvedPrompt = request.initImages
    ? applyReferencePrompt(promptText, slots, english ? "en" : "zh")
    : promptText;
  const form = new FormData();
  form.append("model", provider.model);
  form.append(
    "prompt",
    // GPT 图像编辑没有 negative_prompt 参数，负面词拼进提示词末尾
    appendAvoidClause(
      resolvedPrompt,
      request.negativePrompt,
      english ? "en" : "zh",
    ),
  );
  // 官方 multipart 约定：单张用 image，多张用 image[] 重复字段
  const imageField = attached.length > 1 ? "image[]" : "image";
  attached.forEach((dataUrl, index) => {
    form.append(imageField, dataUrlBlob(dataUrl), `source-${index + 1}.png`);
  });
  form.append("n", "1");
  form.append("size", `${editWidth}x${editHeight}`);
  form.append("response_format", "b64_json");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      body: form,
    });
  } catch {
    throw new ImageProviderError(
      controller.signal.aborted
        ? "图片编辑服务响应超时。"
        : "图片编辑服务暂时无法连接。",
      controller.signal.aborted ? "timeout" : "provider-unavailable",
      true,
    );
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    await openAiFailure(response, "图片编辑失败");
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: Array<{ url?: string; b64_json?: string }>;
  } | null;
  const item = payload?.data?.[0];
  if (item?.b64_json) {
    return normalizeBinary({ b64_json: item.b64_json }, editWidth, editHeight);
  }
  if (item?.url) {
    const bytes = await fetchProviderImage(item.url);
    return normalizeBinary(bytes, editWidth, editHeight);
  }
  throw new ImageProviderError("图片编辑没有返回图片。", "invalid-response", true);
}


/** 解析 OpenAI 兼容错误体，余额不足单独给明确文案 */
async function openAiFailure(
  response: Response,
  fallback: string,
): Promise<never> {
  const raw = await response.text().catch(() => "");
  let message = "";
  try {
    const parsed = JSON.parse(raw) as {
      error?: { code?: string; message?: string };
    };
    const code = parsed.error?.code ?? "";
    const text = parsed.error?.message ?? "";
    if (code === "insufficient_user_quota" || /insufficient.*quota|剩余额度|quota/i.test(text)) {
      message = "中转账户余额不足，请站长充值后再试。";
    } else if (text) {
      message = `${fallback}：${text.slice(0, 160)}`;
    }
  } catch {
    // 非 JSON 响应走通用文案
  }
  if (!message) {
    message =
      response.status === 429
        ? "图片服务请求过于频繁或额度不足。"
        : `${fallback}（HTTP ${response.status}）。`;
  }
  throw new ImageProviderError(
    message,
    response.status === 429
      ? "rate-limited"
      : response.status === 402 ||
          response.status === 403 ||
          /quota/i.test(message)
        ? "quota-exhausted"
        : "provider-unavailable",
    response.status === 429 || response.status >= 500,
  );
}

// 火山方舟（豆包 Seedream）：原生中文无需翻译；支持参考图（image）；无负面词/seed/guidance 参数
async function generateWithArk(
  env: ImageProviderEnv,
  provider: ImageProviderConfig,
  request: ImageGenerationRequest,
) {
  const apiKey = provider.apiKey?.trim();
  if (!apiKey) {
    throw new ImageProviderError(
      `${provider.name} 的 API 密钥尚未绑定（AI 配置页可绑定）。`,
      "not-configured",
      false,
    );
  }
  // 接入地址既可填基础地址，也可直接粘贴完整的 /images/generations 接口地址
  const endpoint = imagesEndpoint(
    provider.baseUrl,
    "https://ark.cn-beijing.volces.com/api/v3",
  );
  // auto 比例不传宽高：1K 用 1024²，2K 用 1536²，保证清晰度选择真实生效
  const fallbackSize = request.quality === "hd" ? 1536 : 1024;
  const slots = initImageSlots(request);
  const attached = attachedInitImages(request);
  const english = request.englishPrompt?.trim();
  const promptText = english || request.prompt;
  const resolvedPrompt = request.initImages
    ? applyReferencePrompt(promptText, slots, english ? "en" : "zh")
    : promptText;
  // Seedream 没有 negative_prompt 参数，负面词拼成中文避免从句
  const prompt = appendAvoidClause(
    resolvedPrompt,
    request.negativePrompt,
    english ? "en" : "zh",
  );

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: provider.model,
        // Seedream 原生理解中文，默认发原文（比翻译更贴描述）；
        // 但用户在英文框里填了英文就按英文发——显式意图优先于默认策略
        prompt,
        // Seedream 5.x 支持参考图（Base64[]），按槽位顺序发全部已上传的图
        ...(attached.length
          ? { image: attached.map(stripDataUrl) }
          : {}),
        response_format: "b64_json",
        size: seedreamSize(
          request.width ?? fallbackSize,
          request.height ?? fallbackSize,
        ),
        watermark: false,
      }),
    });
    if (!response.ok) {
      const raw = await response.text().catch(() => "");
      let message = "";
      try {
        const parsed = JSON.parse(raw) as {
          error?: { code?: string; message?: string };
        };
        if (parsed?.error?.code === "SetLimitExceeded") {
          message =
            "火山方舟账户额度已达上限（安全体验模式限制），请到方舟控制台「模型激活」页调整或关闭该模式后重试。";
        } else if (parsed?.error?.message) {
          message = `火山方舟生图失败：${parsed.error.message.slice(0, 160)}`;
        }
      } catch {
        // 非 JSON 响应保持通用提示
      }
      if (!message) {
        message =
          response.status === 429
            ? "火山方舟请求过于频繁或额度不足。"
            : `火山方舟生图返回 HTTP ${response.status}（${raw.slice(0, 100)}）。`;
      }
      throw new ImageProviderError(
        message,
        response.status === 429 ? "rate-limited" : "provider-unavailable",
        response.status === 429 || response.status >= 500,
      );
    }
    const payload = (await response.json().catch(() => null)) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    } | null;
    const item = payload?.data?.[0];
    if (item?.b64_json) {
      return normalizeBinary(
        { b64_json: item.b64_json },
        request.width,
        request.height,
      );
    }
    if (item?.url) {
      const bytes = await fetchProviderImage(item.url);
      return normalizeBinary(bytes, request.width, request.height);
    }
    throw new ImageProviderError(
      "火山方舟没有返回图片。",
      "invalid-response",
      true,
    );
  } catch (error) {
    if (error instanceof ImageProviderError) throw error;
    if (controller.signal.aborted) {
      throw new ImageProviderError("火山方舟生图响应超时。", "timeout", true);
    }
    throw new ImageProviderError(
      "火山方舟服务暂时无法连接。",
      "provider-unavailable",
      true,
    );
  } finally {
    clearTimeout(timeout);
  }
}

// 智谱 GLM-Image：原生中文；返回图片 URL 需二次下载；文档未提供负面词/参考图参数
async function generateWithBigModel(
  env: ImageProviderEnv,
  provider: ImageProviderConfig,
  request: ImageGenerationRequest,
) {
  const apiKey =
    provider.apiKey?.trim() || env.IMAGE_BIGMODEL_API_KEY?.trim() || "";
  if (!apiKey) {
    throw new ImageProviderError(
      `${provider.name} 的 API 密钥尚未绑定（AI 配置页可绑定）。`,
      "not-configured",
      false,
    );
  }
  const endpoint = imagesEndpoint(
    provider.baseUrl,
    "https://open.bigmodel.cn/api/paas/v4",
  );
  // auto 比例不传宽高：1K 用 1024²，2K 用 1536²
  const fallbackSize = request.quality === "hd" ? 1536 : 1024;
  const english = request.englishPrompt?.trim();
  // GLM-Image 原生中文；官方文档 prompt 上限 1000 字符，负面从句最多占 300 字
  const prompt = appendAvoidClause(
    english || request.prompt,
    request.negativePrompt.slice(0, 300),
    english ? "en" : "zh",
    1000,
  );

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: provider.model,
        // GLM-Image 原生中文；英文框有内容则按英文发，长度截到 1000
        prompt,
        size: glmSize(
          request.width ?? fallbackSize,
          request.height ?? fallbackSize,
        ),
      }),
    });
    if (!response.ok) {
      const detail = (
        await response.text().catch(() => "")
      ).slice(0, 100);
      throw new ImageProviderError(
        response.status === 429
          ? "智谱 GLM 请求过于频繁或额度不足。"
          : `智谱 GLM 生图返回 HTTP ${response.status}（${detail}）。`,
        response.status === 429 ? "rate-limited" : "provider-unavailable",
        response.status === 429 || response.status >= 500,
      );
    }
    const payload = (await response.json().catch(() => null)) as {
      data?: Array<{ url?: string; b64_json?: string }>;
    } | null;
    const item = payload?.data?.[0];
    if (item?.url) {
      const bytes = await fetchProviderImage(item.url);
      return normalizeBinary(bytes, request.width, request.height);
    }
    if (item?.b64_json) {
      return normalizeBinary(
        { b64_json: item.b64_json },
        request.width,
        request.height,
      );
    }
    throw new ImageProviderError(
      "智谱 GLM 没有返回图片。",
      "invalid-response",
      true,
    );
  } catch (error) {
    if (error instanceof ImageProviderError) throw error;
    if (controller.signal.aborted) {
      throw new ImageProviderError("智谱 GLM 生图响应超时。", "timeout", true);
    }
    throw new ImageProviderError(
      "智谱 GLM 服务暂时无法连接。",
      "provider-unavailable",
      true,
    );
  } finally {
    clearTimeout(timeout);
  }
}

export async function generateWithProvider(
  env: ImageProviderEnv,
  provider: ImageProviderConfig,
  request: ImageGenerationRequest,
): Promise<ImageBinaryResult> {
  if (!isProviderConfigured(env, provider)) {
    throw new ImageProviderError(
      `${provider.name} 尚未配置。`,
      "not-configured",
      false,
    );
  }
  switch (provider.adapter as ImageProviderAdapter) {
    case "workers-ai":
      return generateWithWorkersAi(env, provider, request);
    case "dashscope-images":
      return generateWithDashScope(env, provider, request);
    case "openai-images":
      return generateWithOpenAiImages(env, provider, request);
    case "ark-images":
      return generateWithArk(env, provider, request);
    case "bigmodel-image":
      return generateWithBigModel(env, provider, request);
    default:
      throw new ImageProviderError(
        "图片供应商适配器不受支持。",
        "not-configured",
        false,
      );
  }
}
