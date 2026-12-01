import type { PagesFunction } from "@cloudflare/workers-types";
import {
  json,
  lastSegment,
  methodNotAllowed,
  requireAdmin,
} from "../../../messages/_shared";

export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const userId = lastSegment(request);
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(userId)) {
    return json({ error: "用户编号无效。" }, 400);
  }

  await env.DB.prepare(`DELETE FROM message_ban WHERE user_id = ?`)
    .bind(userId)
    .run();

  return json({ ok: true });
};

export const onRequest: PagesFunction<Env> = (context) =>
  context.request.method === "DELETE"
    ? onRequestDelete(context)
    : methodNotAllowed("DELETE");
