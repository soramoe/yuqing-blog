import type { PagesFunction } from "@cloudflare/workers-types";
import { json, methodNotAllowed, requireOwnerThread } from "../_shared";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireOwnerThread(request, env);
  if ("response" in gate) return gate.response;

  if (gate.thread.status === "closed") {
    return json({ ok: true, status: "closed" });
  }

  const now = Date.now();
  await env.DB.prepare(
    `UPDATE message_thread
     SET status = 'closed', closed_at = ?, closed_by_user_id = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(now, gate.userId, now, gate.thread.id)
    .run();

  return json({ ok: true, status: "closed" });
};

export const onRequest: PagesFunction<Env> = (context) =>
  context.request.method === "POST"
    ? onRequestPost(context)
    : methodNotAllowed("POST");
