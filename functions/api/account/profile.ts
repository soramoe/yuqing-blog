import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/**
 * 当前登录用户的对外资料（目前只有 UID 和注册渠道）。
 *
 * UID 存在独立的 user_profile 表，不在 better-auth 的 session.user 里，
 * 所以账户页需要单独拉一次。迁移 0044 还没执行时表不存在，返回 uid:null，
 * 不能让账户页整体报错。
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return json({ error: "请先登录。" }, 401);

  let uid: number | null = null;
  let channel = "";
  try {
    const row = await env.DB.prepare(
      "SELECT uid, channel FROM user_profile WHERE user_id = ?",
    )
      .bind(session.user.id)
      .first<{ uid: number; channel: string }>();
    if (row) {
      uid = Number(row.uid);
      channel = row.channel ?? "";
    }
  } catch {
    // user_profile 表还没建：按「尚未分配」处理
  }

  return json({ uid, channel });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET" },
  });
};
