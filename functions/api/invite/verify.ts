import type { PagesFunction } from "@cloudflare/workers-types";
import {
  INVITE_FAILURE_MESSAGE,
  INVITE_TICKET_COOKIE,
  TICKET_TTL_MS,
  checkInviteCode,
  isOpenRegistration,
  isValidInviteCodeShape,
  normalizeInviteCode,
  readInviteSetting,
  signInviteTicket,
} from "../../../src/lib/invite";

const json = (body: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(headers as Record<string, string> | undefined),
    },
  });

function buildTicketCookie(requestUrl: string, ticket: string) {
  const secure = new URL(requestUrl).protocol === "https:";
  const parts = [
    `${INVITE_TICKET_COOKIE}=${encodeURIComponent(ticket)}`,
    "Path=/",
    `Max-Age=${Math.floor(TICKET_TTL_MS / 1000)}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/**
 * 验证注册码，通过后签发门禁 ticket（HttpOnly cookie）。
 *
 * 注意：这一步只发「通行证」，不消耗注册码。
 * 真正的占用发生在建号成功后（auth.ts 的 user.create.after），
 * 这样已注册用户用 GitHub 登录时填了码也不会白白用掉一枚。
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const setting = await readInviteSetting(env.DB);
  if (!setting.enabled) {
    return json({ error: "当前没有开启邀请注册，可以直接登录。" }, 409);
  }
  if (isOpenRegistration(setting)) {
    return json(
      { error: "当前是开放注册期，不需要注册码，直接注册即可。" },
      409,
    );
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "请求内容格式无效。" }, 400);
  }

  const input = payload as { code?: unknown };
  const submitted = typeof input.code === "string" ? input.code : "";
  if (!isValidInviteCodeShape(submitted)) {
    return json({ error: "注册码格式不正确，请检查后再试。" }, 400);
  }

  if (!env.BETTER_AUTH_SECRET) {
    return json({ error: "服务端未配置签名密钥，请联系站长。" }, 500);
  }

  const result = await checkInviteCode(env.DB, normalizeInviteCode(submitted));
  if (!result.ok) {
    return json({ error: INVITE_FAILURE_MESSAGE[result.reason] }, 400);
  }

  const { ticket } = await signInviteTicket(
    env.BETTER_AUTH_SECRET,
    result.code.id,
  );

  return json(
    { ok: true, verified: true },
    200,
    { "Set-Cookie": buildTicketCookie(request.url, ticket) },
  );
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
};
