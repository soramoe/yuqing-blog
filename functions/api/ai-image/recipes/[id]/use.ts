import type { PagesFunction } from "@cloudflare/workers-types";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/**
 * 标记「用这个配方创作了一次」。
 * 由生图页在真正点开始生成时发送，刷新页面不算；游客也计入。
 */
export const onRequestPost: PagesFunction<
  Env,
  string,
  { id: string }
> = async ({ request, env, params }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }
  const recipeId = String(params.id ?? "");
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(recipeId)) {
    return json({ error: "配方标识无效。" }, 400);
  }

  const updated = await env.DB.prepare(
    `UPDATE image_recipe
     SET use_count = use_count + 1, updated_at = ?
     WHERE id = ? AND status = 'published'`,
  )
    .bind(Date.now(), recipeId)
    .run();
  if (!updated.meta.changes) return json({ error: "配方不存在。" }, 404);

  const row = await env.DB.prepare(
    "SELECT use_count AS useCount FROM image_recipe WHERE id = ?",
  )
    .bind(recipeId)
    .first<{ useCount: number }>();
  return json({ ok: true, useCount: Number(row?.useCount ?? 0) });
};

export const onRequest: PagesFunction<Env, string, { id: string }> = (
  context,
) => {
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
};
