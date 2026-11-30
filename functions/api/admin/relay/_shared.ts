import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import { json } from "../../../../src/lib/relay";

export type AdminAuthResult =
  | { ok: true; userId: string }
  | { ok: false; response: Response };

/** 中转站后台的公共鉴权：与生图后台一致，复用 COMMENT_ADMIN_USER_IDS 白名单 */
export async function authorizeAdmin(
  request: Request,
  env: Env,
): Promise<AdminAuthResult> {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return { ok: false, response: json({ error: "请先登录。" }, 401) };
  }
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return { ok: false, response: json({ error: "你没有中转站管理权限。" }, 403) };
  }
  return { ok: true, userId: session.user.id };
}

/** 与站内其它写接口保持一致：拒绝跨站来源 */
export function checkOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }
  return null;
}

export async function readJsonObject(request: Request) {
  try {
    const payload = (await request.json()) as unknown;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return null;
    }
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

export const numberOr = (value: unknown, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const nonNegative = (value: unknown, fallback: number) => {
  const parsed = numberOr(value, fallback);
  return parsed < 0 ? fallback : parsed;
};

export type AdminContext = Parameters<PagesFunction<Env>>[0];
