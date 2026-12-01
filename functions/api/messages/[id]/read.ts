import type { PagesFunction } from "@cloudflare/workers-types";
import { json, methodNotAllowed, requireOwnerThread } from "../_shared";

/** 标记本人侧已读。详情接口打开时也会清，这个接口给列表/角标补齐用。 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireOwnerThread(request, env);
  if ("response" in gate) return gate.response;

  await env.DB.prepare(`UPDATE message_thread SET user_unread = 0 WHERE id = ?`)
    .bind(gate.thread.id)
    .run();

  return json({ ok: true });
};

export const onRequest: PagesFunction<Env> = (context) =>
  context.request.method === "POST"
    ? onRequestPost(context)
    : methodNotAllowed("POST");
