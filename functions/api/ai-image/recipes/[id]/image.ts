import type { PagesFunction } from "@cloudflare/workers-types";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/** 配方效果图：公开桶里的副本，按配方 id 取 */
export const onRequestGet: PagesFunction<
  Env,
  string,
  { id: string }
> = async ({ env, params }) => {
  const recipeId = String(params.id ?? "");
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(recipeId)) {
    return json({ error: "配方标识无效。" }, 400);
  }

  const row = await env.DB.prepare(
    "SELECT image_key AS imageKey, image_content_type AS contentType FROM image_recipe WHERE id = ? AND status = 'published'",
  )
    .bind(recipeId)
    .first<{ imageKey: string; contentType: string }>();
  if (!row) return json({ error: "配方不存在。" }, 404);
  if (!row.imageKey) {
    return json({ error: "这条精选提示词没有效果图。" }, 404);
  }

  const object = await env.MEDIA_BUCKET.get(row.imageKey);
  if (!object) return json({ error: "图片文件不存在。" }, 404);

  return new Response(object.body, {
    headers: {
      "Content-Type": row.contentType || "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
    },
  });
};

export const onRequest: PagesFunction<Env, string, { id: string }> = (
  context,
) => {
  if (context.request.method === "GET") return onRequestGet(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET" },
  });
};
