import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";
import {
  createAndRunImageJob,
  ImageServiceError,
} from "../../../src/lib/image-service";
import { isSupportedImageAdapter } from "../../../src/lib/image-settings";
import { providerSupportsInitImage, providerPrefersEnglish } from "../../../src/lib/image-providers";
import {
  buildAnnotationEditPrompt,
  buildAnnotationEditPromptEn,
} from "../../../src/lib/image-edit";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const MAX_IMAGE_CHARS = 12_000_000;
const DATA_URL = /^data:image\/(png|jpeg|webp);base64,/i;

const parseImage = (value: unknown) => {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (raw.length < 64 || raw.length > MAX_IMAGE_CHARS) return null;
  if (!DATA_URL.test(raw)) return null;
  return raw;
};

/**
 * 标注重绘：校验来源图归属与模型能力，把客户端合成好的「原图 + 标注」
 * 作为 init_image 提交。积分、退款、历史、配方全部复用生图链路。
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return json({ error: "请先登录。", code: "auth" }, 401);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "请求内容格式无效。" }, 400);
  }
  const body =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};

  const sourceJobId =
    typeof body.sourceJobId === "string" ? body.sourceJobId.trim() : "";
  const requestId =
    typeof body.requestId === "string" ? body.requestId.trim() : "";
  const model = typeof body.model === "string" ? body.model.trim() : "";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const annotationImage = parseImage(body.annotationImage);
  const annotationTexts = Array.isArray(body.annotationTexts)
    ? body.annotationTexts
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().slice(0, 200))
        .filter(Boolean)
        .slice(0, 16)
    : [];

  if (!/^[a-zA-Z0-9-]{8,80}$/.test(sourceJobId)) {
    return json({ error: "来源图片标识无效。" }, 400);
  }
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(requestId)) {
    return json({ error: "生图请求标识无效。" }, 400);
  }
  if (!annotationImage) {
    return json(
      { error: "标注图格式无效（仅支持 12M 字符以内的 PNG/JPG/WebP）。" },
      400,
    );
  }
  if (!model) return json({ error: "先选择一个支持图生图的模型。" }, 400);
  if (!prompt && !annotationTexts.length) {
    return json({ error: "写一句修改要求，或在画布上添加文字标注。" }, 400);
  }

  const source = await env.DB.prepare(
    `SELECT j.user_id AS userId, j.status, j.feature,
            j.aspect_ratio AS aspectRatio, j.quality
     FROM image_job j
     WHERE j.id = ?`,
  )
    .bind(sourceJobId)
    .first<{
      userId: string;
      status: string;
      feature: string;
      aspectRatio: string;
      quality: "standard" | "hd";
    }>();
  if (!source) return json({ error: "来源图片不存在。" }, 404);
  if (source.userId !== session.user.id) {
    return json({ error: "只能编辑自己的图片。" }, 403);
  }
  if (source.status !== "succeeded" || source.feature !== "image_studio") {
    return json({ error: "来源图片尚未生成完成。" }, 409);
  }

  const provider = await env.DB.prepare(
    `SELECT id, adapter, enabled, features FROM image_provider WHERE id = ?`,
  )
    .bind(model)
    .first<{
      id: string;
      adapter: string;
      enabled: number;
      features: string;
    }>();
  if (
    !provider ||
    !Number(provider.enabled) ||
    !isSupportedImageAdapter(provider.adapter) ||
    !provider.features
      .split(",")
      .map((item) => item.trim())
      .includes("image_studio")
  ) {
    return json({ error: "所选模型不存在或未开放。" }, 400);
  }
  if (!providerSupportsInitImage(provider.adapter)) {
    return json(
      {
        error: "当前模型不支持图生图，请换用支持参考图的模型（如 GPT Image / Seedream）。",
        code: "bad_model",
      },
      400,
    );
  }

  const quality: "standard" | "hd" =
    body.quality === "hd" || (body.quality === undefined && source.quality === "hd")
      ? "hd"
      : "standard";
  const english = providerPrefersEnglish(provider.adapter);
  const composedPrompt = english
    ? buildAnnotationEditPromptEn({
        request: prompt.slice(0, 600),
        annotationTexts,
      })
    : buildAnnotationEditPrompt({
        request: prompt.slice(0, 600),
        annotationTexts,
      });

  try {
    const result = await createAndRunImageJob(env, {
      userId: session.user.id,
      requestId,
      feature: "image_studio",
      providerId: model,
      prompt: prompt || "按标注修改画面",
      providerPrompt: composedPrompt,
      englishPrompt: english ? composedPrompt : undefined,
      sourceJobId,
      editMode: "annotation",
      annotationText: annotationTexts.join("\n"),
      initImage: annotationImage,
      quality,
      aspectRatio: source.aspectRatio || "1:1",
      permission: "private",
    });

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
        editMode: "annotation",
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
    console.error("annotation edit failed", error);
    return json({ error: "标注重绘失败，请稍后重试。" }, 500);
  }
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
};
