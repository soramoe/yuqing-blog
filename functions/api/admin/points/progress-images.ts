import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import { SITE } from "../../../../src/site.config";

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const authorize = async (request: Request, env: Env) => {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return { error: json({ error: "请先登录。" }, 401) };
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return { error: json({ error: "你没有积分管理权限。" }, 403) };
  }
  return { userId: session.user.id };
};

/** 说明卡片的配图：只存 R2，不建图库记录，避免污染前台图库 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }
  const access = await authorize(request, env);
  if (access.error) return access.error;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "请求内容格式无效。" }, 400);
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return json({ error: "没有收到图片文件。" }, 400);
  }
  const ext = TYPES[file.type];
  if (!ext) {
    return json({ error: "只支持 JPG / PNG / WebP / AVIF 图片。" }, 400);
  }
  if (file.size === 0) {
    return json({ error: "图片是空文件。" }, 400);
  }
  if (file.size > MAX_BYTES) {
    return json(
      { error: `图片不能超过 ${Math.round(MAX_BYTES / 1024 / 1024)} MB。` },
      400,
    );
  }

  const key = `progress/${crypto.randomUUID()}.${ext}`;
  try {
    await env.MEDIA_BUCKET.put(key, await file.arrayBuffer(), {
      httpMetadata: {
        contentType: file.type,
        cacheControl: "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return json({ error: "图片上传失败，请重试。" }, 500);
  }

  return json({ url: `${SITE.mediaBaseUrl}/${key}` }, 201);
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
};
