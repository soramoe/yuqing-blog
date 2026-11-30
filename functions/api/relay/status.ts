import type { PagesFunction } from "@cloudflare/workers-types";
import { readRelaySetting } from "../../../src/lib/relay";

/**
 * 公开的开关状态：用户页 / 账户中心 / 价目表在渲染前先问一句，
 * 关掉时显示后台写的提示语，而不是让用户点了「创建密钥」才报错。
 * 不缓存，后台一改立刻生效。
 */

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const setting = await readRelaySetting(env.DB);
  return new Response(
    JSON.stringify({
      enabled: setting.enabled,
      notice: setting.notice,
      updatedAt: setting.updatedAt,
    }),
    {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    },
  );
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method.toUpperCase() === "GET") return onRequestGet(context);
  return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
    status: 405,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
