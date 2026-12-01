import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/** 同源校验 + 站长身份。失败时直接给出可返回的 Response */
export const authorizeAdmin = async (
  request: Request,
  env: Env,
): Promise<{ userId: string } | { error: Response }> => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return { error: json({ error: "请求来源不受信任。" }, 403) };
  }
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return { error: json({ error: "请先登录。" }, 401) };
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return { error: json({ error: "你没有积分管理权限。" }, 403) };
  }
  return { userId: session.user.id };
};

export const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** 'YYYY-MM-DD' 且必须是真实存在的日期（挡住 2026-02-30） */
export const isDateKey = (value: unknown): value is string => {
  if (typeof value !== "string" || !DATE_KEY.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
  );
};

export const methodNotAllowed = (allow: string) =>
  new Response("Method Not Allowed", { status: 405, headers: { Allow: allow } });

export type ApiHandler = PagesFunction<Env>;
