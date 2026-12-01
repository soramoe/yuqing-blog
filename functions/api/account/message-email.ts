import type { PagesFunction } from "@cloudflare/workers-types";
import { requireUser, json, readJson, methodNotAllowed } from "../messages/_shared";

interface Row {
  email: string;
  enabled: number;
}

const load = async (env: Env, userId: string) =>
  env.DB.prepare(
    `SELECT u.email AS email, COALESCE(p.message_email, 1) AS enabled
     FROM user u LEFT JOIN user_profile p ON p.user_id = u.id
     WHERE u.id = ?`,
  )
    .bind(userId)
    .first<Row>();

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireUser(request, env);
  if ("response" in gate) return gate.response;
  const row = await load(env, gate.userId);
  if (!row) return json({ error: "账号不存在。" }, 404);
  return json({ email: row.email, enabled: Boolean(row.enabled) });
};

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireUser(request, env);
  if ("response" in gate) return gate.response;

  const input = await readJson(request);
  if (typeof input?.enabled !== "boolean") {
    return json({ error: "参数格式无效。" }, 400);
  }

  // 少数老账号没有 user_profile 行，UPSERT 一并兜住；uid 只在这条极端路径上分配
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO user_profile
       (user_id, uid, invite_code_id, channel, message_email, created_at, updated_at)
     VALUES (?, (SELECT COALESCE(MAX(uid), 1) + 1 FROM user_profile), NULL, '', ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       message_email = excluded.message_email,
       updated_at = excluded.updated_at`,
  )
    .bind(gate.userId, input.enabled ? 1 : 0, now, now)
    .run();

  return json({ ok: true, enabled: input.enabled });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "PUT") return onRequestPut(context);
  return methodNotAllowed("GET, PUT");
};
