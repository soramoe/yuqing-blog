import type { PagesFunction } from "@cloudflare/workers-types";
import { json, methodNotAllowed, readJson, requireAdmin } from "../../messages/_shared";

const list: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const now = Date.now();
  const rows = await env.DB.prepare(
    `SELECT b.user_id AS userId, b.reason, b.until_at AS untilAt,
            b.created_at AS createdAt,
            u.name AS userName, u.email AS userEmail, p.uid AS uid
     FROM message_ban b
     JOIN user u ON u.id = b.user_id
     LEFT JOIN user_profile p ON p.user_id = b.user_id
     WHERE b.until_at IS NULL OR b.until_at > ?
     ORDER BY b.created_at DESC
     LIMIT 200`,
  )
    .bind(now)
    .all<Record<string, unknown>>();

  return json({
    bans: (rows.results ?? []).map((row) => ({
      userId: String(row.userId),
      reason: String(row.reason ?? ""),
      untilAt: row.untilAt ? Number(row.untilAt) : null,
      createdAt: Number(row.createdAt),
      user: {
        name: String(row.userName ?? ""),
        email: String(row.userEmail ?? ""),
        uid: row.uid === null || row.uid === undefined ? null : Number(row.uid),
      },
    })),
  });
};

const create: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const input = await readJson(request);
  const userId = typeof input?.userId === "string" ? input.userId : "";
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(userId)) {
    return json({ error: "用户编号无效。" }, 400);
  }

  const target = await env.DB.prepare(`SELECT id FROM user WHERE id = ?`)
    .bind(userId)
    .first<{ id: string }>();
  if (!target) return json({ error: "用户不存在。" }, 404);

  const reason = String(input?.reason ?? "").slice(0, 200);
  let untilAt: number | null = null;
  if (input?.untilAt !== undefined && input?.untilAt !== null) {
    const value = Number(input.untilAt);
    if (!Number.isFinite(value) || value <= Date.now()) {
      return json({ error: "解禁时间必须是将来的时间戳。" }, 400);
    }
    untilAt = Math.trunc(value);
  }

  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO message_ban (user_id, reason, until_at, created_at, created_by_user_id)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       reason = excluded.reason,
       until_at = excluded.until_at,
       created_at = excluded.created_at,
       created_by_user_id = excluded.created_by_user_id`,
  )
    .bind(userId, reason, untilAt, now, gate.userId)
    .run();

  return json({ ok: true }, 201);
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return list(context);
  if (context.request.method === "POST") return create(context);
  return methodNotAllowed("GET, POST");
};
