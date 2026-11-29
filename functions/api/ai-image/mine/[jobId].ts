import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

// 删除自己的一张生成图：同时删 R2 对象与 image_asset 记录，任务行保留但标记 deleted。
// 不退款——生成已经消耗了供应商成本；这里只解决「用户想撤掉自己的图」。
export const onRequestDelete: PagesFunction<
  Env,
  string,
  { jobId: string }
> = async ({ request, env, params }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return json({ error: "请先登录。" }, 401);

  const jobId = String(params.jobId ?? "");
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(jobId)) {
    return json({ error: "图片标识无效。" }, 400);
  }

  const row = await env.DB.prepare(
    `SELECT j.user_id AS userId, j.status, j.permission,
            a.id AS assetId, a.r2_key AS r2Key
     FROM image_job j
     LEFT JOIN image_asset a ON a.job_id = j.id
     WHERE j.id = ?`,
  )
    .bind(jobId)
    .first<{
      userId: string;
      status: string;
      permission: string;
      assetId: string | null;
      r2Key: string | null;
    }>();
  if (!row) return json({ error: "记录不存在。" }, 404);

  const admin = isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id);
  if (!admin && row.userId !== session.user.id) {
    return json({ error: "你没有删除这张图片的权限。" }, 403);
  }
  if (row.status !== "succeeded") {
    return json({ error: "这张图还没有生成完成，无法删除。" }, 409);
  }

  if (row.r2Key) {
    const bucket =
      row.permission === "public"
        ? env.MEDIA_BUCKET
        : env.MEDIA_PRIVATE_BUCKET;
    try {
      await bucket.delete(row.r2Key);
    } catch {
      // R2 删除失败不阻塞元数据清理，否则记录会永远卡在「有图但删不掉」
    }
  }

  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM image_asset WHERE job_id = ?").bind(jobId),
      env.DB.prepare(
        `UPDATE image_job
         SET status = 'deleted', updated_at = ?
         WHERE id = ?`,
      ).bind(now, jobId),
    ]);
  } catch {
    return json({ error: "删除失败，请稍后重试。" }, 500);
  }

  return json({ ok: true });
};

export const onRequest: PagesFunction<
  Env,
  string,
  { jobId: string }
> = (context) => {
  if (context.request.method === "DELETE") return onRequestDelete(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "DELETE" },
  });
};
