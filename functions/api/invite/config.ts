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
 * 登录页用的公开配置：是否开启邀请制、是否处于限时开放注册、
 * 说明文案、当前浏览器是否已通过验码。
 * 页面是静态构建的，只能在客户端拉这个接口来渲染文案。
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const setting = await readInviteSetting(env.DB);
  const codeId = await readInviteTicket(
    request.headers,
    env.BETTER_AUTH_SECRET,
  );
  const openRegistration = isOpenRegistration(setting);

  return json({
    enabled: setting.enabled,
    // 开放注册窗口内: 新用户免码，登录页据此收起注册码表单
    openRegistration,
    openUntil: openRegistration ? setting.openUntil : 0,
    noticeTitle: setting.noticeTitle,
    noticeBody: setting.noticeBody,
    // 登录页「获取注册码」按钮地址；空串时前端不渲染按钮
    getCodeUrl: setting.getCodeUrl,
    // defaultPoints 不下发，避免泄露运营策略
    verified: Boolean(codeId),
  });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET" },
  });
};
