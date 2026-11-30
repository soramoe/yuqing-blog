import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import {
  RECIPE_SELECT_COLUMNS,
  toRecipeItem,
  type RecipeRow,
} from "../../../../src/lib/image-recipe";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const validId = (id: string) => /^[a-zA-Z0-9-]{8,80}$/.test(id);

/** 配方详情：公开配方任何人可看；隐藏配方只有作者/站长可看 */
export const onRequestGet: PagesFunction<
  Env,
  string,
  { id: string }
> = async ({ request, env, params }) => {
  const recipeId = String(params.id ?? "");
  if (!validId(recipeId)) return json({ error: "配方标识无效。" }, 400);

  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  const row = await env.DB.prepare(
    `SELECT ${RECIPE_SELECT_COLUMNS}
     FROM image_recipe r
     INNER JOIN user u ON u.id = r.user_id
     WHERE r.id = ?`,
  )
    .bind(recipeId)
    .first<RecipeRow>();
  if (!row || row.status === "deleted") {
    return json({ error: "配方不存在。" }, 404);
  }

  const isAdmin = Boolean(
    session?.user &&
      isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id),
  );
  if (row.status !== "published") {
    const allowed = session?.user.id === row.userId || isAdmin;
    if (!allowed) return json({ error: "配方不存在。" }, 404);
  }

  return json({
    item: toRecipeItem(row, session?.user.id ?? null, isAdmin),
  });
};

/** 删除自己的配方（站长可删任意）：物理删除行与公开图片副本 */
export const onRequestDelete: PagesFunction<
  Env,
  string,
  { id: string }
> = async ({ request, env, params }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return json({ error: "请先登录。", code: "auth" }, 401);

  const recipeId = String(params.id ?? "");
  if (!validId(recipeId)) return json({ error: "配方标识无效。" }, 400);

  const row = await env.DB.prepare(
    "SELECT user_id AS userId, image_key AS imageKey FROM image_recipe WHERE id = ?",
  )
    .bind(recipeId)
    .first<{ userId: string; imageKey: string }>();
  if (!row) return json({ error: "配方不存在。" }, 404);

  const isAdmin = isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id);
  if (!isAdmin && row.userId !== session.user.id) {
    return json({ error: "你没有删除这个配方的权限。" }, 403);
  }

  try {
    await env.DB.prepare("DELETE FROM image_recipe WHERE id = ?")
      .bind(recipeId)
      .run();
  } catch {
    return json({ error: "删除失败，请稍后重试。" }, 500);
  }

  // 图片删除失败不阻塞：行已经没了，残留对象只是占空间
  await env.MEDIA_BUCKET.delete(row.imageKey).catch(() => undefined);
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
};

export const onRequest: PagesFunction<Env, string, { id: string }> = (
  context,
) => {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "DELETE") return onRequestDelete(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, DELETE" },
  });
};
