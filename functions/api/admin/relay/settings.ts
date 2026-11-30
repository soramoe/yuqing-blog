import type { PagesFunction } from "@cloudflare/workers-types";
import {
  json,
  readRelaySetting,
  writeRelaySetting,
  DEFAULT_RELAY_NOTICE,
  type RelaySetting,
} from "../../../../src/lib/relay";
import { authorizeAdmin, checkOrigin, readJsonObject } from "./_shared";

/**
 * 中转站功能总开关（GET 读取 / PATCH 修改）。
 *
 * 关闭后的行为写在 v1 入口与用户侧建钥接口里：
 *   1. 用户不能再创建密钥（403 relay_disabled）；
 *   2. /v1 全部端点返回 503，已发出的密钥暂时失效，重新开启即可恢复；
 *   3. 页面显示后台可编辑的提示语（默认「功能暂未开启，请留意公告。」）。
 */

const NOTICE_MAX = 100;

const payload = (setting: RelaySetting) => ({
  enabled: setting.enabled,
  notice: setting.notice,
  updatedAt: setting.updatedAt,
  updatedBy: setting.updatedBy,
  defaultNotice: DEFAULT_RELAY_NOTICE,
});

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;
  return json(payload(await readRelaySetting(env.DB)));
};

export const onRequestPatch: PagesFunction<Env> = async ({ request, env }) => {
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;
  const originError = checkOrigin(request);
  if (originError) return originError;

  const input = await readJsonObject(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);

  if (typeof input.enabled !== "boolean") {
    return json({ error: "缺少开关状态（enabled 需为布尔值）。" }, 400);
  }
  const rawNotice = typeof input.notice === "string" ? input.notice.trim() : "";
  if (rawNotice.length > NOTICE_MAX) {
    return json({ error: `提示语不能超过 ${NOTICE_MAX} 个字符。` }, 400);
  }

  const setting = await writeRelaySetting(env.DB, {
    enabled: input.enabled,
    notice: rawNotice || DEFAULT_RELAY_NOTICE,
    updatedBy: authorized.userId,
  });
  return json({ ok: true, ...payload(setting) });
};

export const onRequest: PagesFunction<Env> = (context) => {
  const method = context.request.method.toUpperCase();
  if (method === "GET") return onRequestGet(context);
  if (method === "PATCH") return onRequestPatch(context);
  return json({ error: "Method Not Allowed" }, 405);
};
