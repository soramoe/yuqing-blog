import type { PagesFunction } from "@cloudflare/workers-types";
import {
  isOpenRegistration,
  readInviteSetting,
  readInviteTicket,
} from "../../../src/lib/invite";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/**
 * 给登录页做前置判断：这个邮箱是否已经注册过。
 *
 * 只用于「老用户不因为邀请制被拦」的体验优化，不是安全边界。
 * 真正拦人的是 auth.ts 里 user.create.before，判断依据是 ticket。
 *
 * 副作用：能间接探测某个邮箱是否是本站用户。站点本来就有 OTP 登录，
 * 发码接口对任意邮箱都返回同样提示，这里的泄露面仅限「是否注册过」，
 * 且受 better-auth 的 OTP 频率限制约束，可以接受。
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const setting = await readInviteSetting(env.DB);
  if (!setting.enabled) {
    return json({ registered: true, gateRequired: false });
  }
  if (isOpenRegistration(setting)) {
    return json({
      registered: false,
      gateRequired: false,
      openRegistration: true,
    });
  }

  const codeId = await readInviteTicket(
    request.headers,
    env.BETTER_AUTH_SECRET,
  );
  if (codeId) {
    return json({ registered: false, gateRequired: false, verified: true });
  }

  const email = (new URL(request.url).searchParams.get("email") ?? "")
    .trim()
    .toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "邮箱格式不正确。" }, 400);
  }

  const row = await env.DB.prepare(
    "SELECT id FROM user WHERE LOWER(email) = ? LIMIT 1",
  )
    .bind(email)
    .first<{ id: string }>();

  return json({
    registered: Boolean(row),
    gateRequired: !row,
  });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET" },
  });
};
