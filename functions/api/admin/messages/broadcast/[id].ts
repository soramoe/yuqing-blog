import type { PagesFunction } from "@cloudflare/workers-types";
import {
  json,
  lastSegment,
  methodNotAllowed,
  requireAdmin,
} from "../../../messages/_shared";

/** 撤回一批群发：标记批次并把对应的通知行删掉，不修改已读状态 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const id = lastSegment(request);
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(id)) {
    return json({ error: "批次编号无效。" }, 400);
  }

  const batch = await env.DB.prepare(
    `SELECT id, revoked_at AS revokedAt FROM message_broadcast WHERE id = ?`,
  )
    .bind(id)
    .first<{ id: string; revokedAt: number | null }>();
  if (!batch) return json({ error: "批次不存在。" }, 404);
  if (batch.revokedAt) return json({ ok: true, already: true });

  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE message_broadcast SET revoked_at = ? WHERE id = ?`,
    ).bind(now, id),
    env.DB.prepare(`DELETE FROM notification WHERE batch_id = ?`).bind(id),
  ]);

  return json({ ok: true });
};

export const onRequest: PagesFunction<Env> = (context) =>
  context.request.method === "POST"
    ? onRequestPost(context)
    : methodNotAllowed("POST");
