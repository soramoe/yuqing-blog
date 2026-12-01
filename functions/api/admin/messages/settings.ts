import type { PagesFunction } from "@cloudflare/workers-types";
import { loadMessageSetting, type MessageSetting } from "../../../../src/lib/message";
import { json, methodNotAllowed, readJson, requireAdmin } from "../../messages/_shared";

const LIMITS = {
  maxPerMinute: [1, 30],
  maxPerDay: [1, 200],
  maxOpenThreads: [1, 50],
  autoCloseDays: [1, 90],
} as const;

const clampInt = (value: unknown, min: number, max: number) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(max, Math.max(min, Math.trunc(number)));
};

const todayStats = async (db: D1Database) => {
  const since = Date.now() - 86_400_000;
  const [created, replied, firstReply] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS total FROM message_thread WHERE created_at > ?`)
      .bind(since)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT COUNT(DISTINCT thread_id) AS total FROM message
         WHERE sender_role = 'admin' AND created_at > ?`,
      )
      .bind(since)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT AVG(first_admin_reply_at - created_at) AS avg
         FROM message_thread
         WHERE first_admin_reply_at IS NOT NULL AND created_at > ?`,
      )
      .bind(since)
      .first<{ avg: number | null }>(),
  ]);
  return {
    created: Number(created?.total ?? 0),
    replied: Number(replied?.total ?? 0),
    avgFirstReplyMs:
      firstReply?.avg === null || firstReply?.avg === undefined
        ? null
        : Math.round(Number(firstReply.avg)),
  };
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const setting = await loadMessageSetting(env.DB);
  return json({ setting, stats: await todayStats(env.DB) });
};

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const input = await readJson(request);
  if (!input) return json({ error: "参数格式无效。" }, 400);

  const current = await loadMessageSetting(env.DB);
  const next: MessageSetting = { ...current };

  if (input.enabled !== undefined) next.enabled = input.enabled === true;
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    if (input[key] === undefined) continue;
    const value = clampInt(input[key], min, max);
    if (value === null) {
      return json({ error: `${key} 需要是 ${min}–${max} 之间的整数。` }, 400);
    }
    next[key as keyof typeof LIMITS] = value;
  }
  if (input.notice !== undefined) {
    next.notice = String(input.notice ?? "").slice(0, 500);
  }

  await env.DB.prepare(
    `UPDATE message_setting SET
       enabled = ?, max_per_minute = ?, max_per_day = ?,
       max_open_threads = ?, auto_close_days = ?, notice = ?,
       updated_by_user_id = ?, updated_at = ?
     WHERE id = 1`,
  )
    .bind(
      next.enabled ? 1 : 0,
      next.maxPerMinute,
      next.maxPerDay,
      next.maxOpenThreads,
      next.autoCloseDays,
      next.notice,
      gate.userId,
      Date.now(),
    )
    .run();

  return json({ ok: true, setting: await loadMessageSetting(env.DB) });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "PUT") return onRequestPut(context);
  return methodNotAllowed("GET, PUT");
};
