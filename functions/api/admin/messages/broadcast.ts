import type { PagesFunction } from "@cloudflare/workers-types";
import {
  isBroadcastType,
  normalizeMessagePath,
  sanitizeBody,
  sanitizeSubject,
} from "../../../../src/lib/message";
import { notifyMany } from "../../../../src/lib/notify";
import { json, methodNotAllowed, readJson, requireAdmin } from "../../messages/_shared";

const list: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const rows = await env.DB.prepare(
    `SELECT b.id, b.type, b.title, b.body, b.link, b.target_count AS targetCount,
            b.created_at AS createdAt, b.revoked_at AS revokedAt,
            (SELECT COUNT(*) FROM notification n WHERE n.batch_id = b.id) AS delivered
     FROM message_broadcast b
     ORDER BY b.created_at DESC
     LIMIT 50`,
  ).all<Record<string, unknown>>();

  return json({
    broadcasts: (rows.results ?? []).map((row) => ({
      id: String(row.id),
      type: String(row.type),
      title: String(row.title),
      body: String(row.body),
      link: row.link === null ? null : String(row.link),
      targetCount: Number(row.targetCount ?? 0),
      delivered: Number(row.delivered ?? 0),
      createdAt: Number(row.createdAt),
      revokedAt: row.revokedAt ? Number(row.revokedAt) : null,
    })),
  });
};

const send: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const input = await readJson(request);
  const title = sanitizeSubject(input?.title);
  if (!title) return json({ error: "标题需要 1–80 个字。" }, 400);
  const body = sanitizeBody(input?.body);
  if (!body) return json({ error: "内容需要 1–2000 个字。" }, 400);
  const type = isBroadcastType(input?.type) ? input.type : "info";
  const link = normalizeMessagePath(input?.link);

  // 系统游客账号不收群发
  const users = await env.DB.prepare(
    `SELECT id FROM user WHERE email NOT LIKE '%@internal.invalid'`,
  ).all<{ id: string }>();
  const ids = (users.results ?? []).map((row) => row.id);
  if (!ids.length) return json({ error: "没有可发送的用户。" }, 409);

  const now = Date.now();
  const id = crypto.randomUUID();

  await env.DB.prepare(
    `INSERT INTO message_broadcast
       (id, type, title, body, link, target_count, created_by_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(id, type, title, body, link, gate.userId, now)
    .run();

  const delivered = await notifyMany(
    env.DB,
    ids,
    { type, title, body, link, batchId: id },
    now,
  );

  await env.DB.prepare(
    `UPDATE message_broadcast SET target_count = ? WHERE id = ?`,
  )
    .bind(delivered, id)
    .run();

  return json({ ok: true, id, delivered }, 201);
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return list(context);
  if (context.request.method === "POST") return send(context);
  return methodNotAllowed("GET, POST");
};
