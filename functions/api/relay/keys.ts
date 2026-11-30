import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";
import {
  chinaDayStart,
  generateRelayKey,
  json,
  maskKey,
  MICRO_PER_POINT,
  readRelayBalance,
  safeText,
  sha256Hex,
} from "../../../src/lib/relay";

/**
 * 用户自助管理 API 密钥。
 * 明文只在创建时返回一次，库里只留 SHA-256，泄库也拿不到可用密钥。
 */

const MAX_KEYS_PER_USER = 10;

const readInput = async (request: Request) => {
  try {
    const payload = (await request.json()) as unknown;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return null;
    }
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
};

const requireUser = async (
  request: Request,
  env: Env,
): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return { ok: false, response: json({ error: "请求来源不受信任。" }, 403) };
  }
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return { ok: false, response: json({ error: "请先登录。" }, 401) };
  }
  return { ok: true, userId: session.user.id };
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const user = await requireUser(request, env);
  if (!user.ok) return user.response;

  const since = chinaDayStart();
  const [balance, account, keys, usage, summary] = await Promise.all([
    readRelayBalance(env.DB, user.userId),
    env.DB.prepare("SELECT balance FROM point_account WHERE user_id = ?")
      .bind(user.userId)
      .first<{ balance: number }>(),
    env.DB.prepare(
      `SELECT id, name, key_prefix AS keyPrefix, group_ratio AS groupRatio,
              daily_limit_micro AS dailyLimitMicro, status, last_used_at AS lastUsedAt,
              expires_at AS expiresAt, created_at AS createdAt
       FROM relay_api_key WHERE user_id = ? ORDER BY created_at DESC`,
    )
      .bind(user.userId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT id, model, prompt_tokens AS promptTokens, completion_tokens AS completionTokens,
              micro_cost AS microCost, status, http_status AS httpStatus,
              latency_ms AS latencyMs, is_stream AS isStream, created_at AS createdAt
       FROM relay_usage_log WHERE user_id = ?
       ORDER BY created_at DESC LIMIT 50`,
    )
      .bind(user.userId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN created_at >= ? THEN micro_cost ELSE 0 END), 0) AS todayMicro,
              COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS okCount
       FROM relay_usage_log WHERE user_id = ?`,
    )
      .bind(since, user.userId)
      .first<{ requests: number; todayMicro: number; okCount: number }>(),
  ]);

  return json({
    points: Number(account?.balance ?? 0),
    microBalance: balance.microBalance,
    balancePoints: balance.microBalance / MICRO_PER_POINT,
    totalSpentPoints: balance.totalSpent / MICRO_PER_POINT,
    todaySpentPoints: Number(summary?.todayMicro ?? 0) / MICRO_PER_POINT,
    totalRequests: Number(summary?.requests ?? 0),
    keys: (keys.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      keyPrefix: row.keyPrefix,
      groupRatio: Number(row.groupRatio ?? 1),
      dailyLimitPoints: Number(row.dailyLimitMicro ?? 0) / MICRO_PER_POINT,
      status: row.status,
      lastUsedAt: row.lastUsedAt ?? null,
      expiresAt: row.expiresAt ?? null,
      createdAt: row.createdAt,
    })),
    usage: (usage.results ?? []).map((row) => ({
      id: row.id,
      model: row.model,
      promptTokens: Number(row.promptTokens ?? 0),
      completionTokens: Number(row.completionTokens ?? 0),
      points: Number(row.microCost ?? 0) / MICRO_PER_POINT,
      status: row.status,
      httpStatus: Number(row.httpStatus ?? 0),
      latencyMs: Number(row.latencyMs ?? 0),
      isStream: Boolean(row.isStream),
      createdAt: row.createdAt,
    })),
  });
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const user = await requireUser(request, env);
  if (!user.ok) return user.response;
  const input = await readInput(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);

  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM relay_api_key WHERE user_id = ? AND status <> 'revoked'",
  )
    .bind(user.userId)
    .first<{ total: number }>();
  if (Number(count?.total ?? 0) >= MAX_KEYS_PER_USER) {
    return json({ error: `最多只能保留 ${MAX_KEYS_PER_USER} 个密钥，请先删除不用的。` }, 400);
  }

  const name = safeText(input.name, 40) || "默认密钥";
  const dailyLimitPoints = Math.max(0, Number(input.dailyLimitPoints ?? 0) || 0);
  const plaintext = generateRelayKey();
  const id = crypto.randomUUID();
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO relay_api_key
      (id, user_id, name, key_hash, key_prefix, group_ratio, daily_limit_micro,
       status, last_used_at, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, 'active', NULL, NULL, ?)`,
  )
    .bind(
      id,
      user.userId,
      name,
      await sha256Hex(plaintext),
      maskKey(plaintext),
      Math.round(dailyLimitPoints * MICRO_PER_POINT),
      now,
    )
    .run();

  return json({ ok: true, id, key: plaintext, name }, 201);
};

export const onRequestPatch: PagesFunction<Env> = async ({ request, env }) => {
  const user = await requireUser(request, env);
  if (!user.ok) return user.response;
  const input = await readInput(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);
  const id = safeText(input.id, 80);
  if (!id) return json({ error: "缺少密钥 ID。" }, 400);

  const sets: string[] = [];
  const values: unknown[] = [];
  if (input.name !== undefined) {
    const name = safeText(input.name, 40);
    if (!name) return json({ error: "密钥名称不能为空。" }, 400);
    sets.push("name = ?");
    values.push(name);
  }
  if (input.status !== undefined) {
    const status = input.status === "active" ? "active" : "disabled";
    sets.push("status = ?");
    values.push(status);
  }
  if (input.dailyLimitPoints !== undefined) {
    const limit = Math.max(0, Number(input.dailyLimitPoints) || 0);
    sets.push("daily_limit_micro = ?");
    values.push(Math.round(limit * MICRO_PER_POINT));
  }
  if (!sets.length) return json({ error: "没有需要更新的字段。" }, 400);

  values.push(id, user.userId);
  const result = await env.DB.prepare(
    `UPDATE relay_api_key SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`,
  )
    .bind(...values)
    .run();
  if (!result.meta.changes) return json({ error: "密钥不存在。" }, 404);
  return json({ ok: true });
};

export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const user = await requireUser(request, env);
  if (!user.ok) return user.response;
  const url = new URL(request.url);
  const input = await readInput(request);
  const id = safeText(url.searchParams.get("id") ?? input?.id, 80);
  if (!id) return json({ error: "缺少密钥 ID。" }, 400);

  // 直接作废而不是物理删除：历史用量还要能对上账
  const result = await env.DB.prepare(
    "UPDATE relay_api_key SET status = 'revoked' WHERE id = ? AND user_id = ?",
  )
    .bind(id, user.userId)
    .run();
  if (!result.meta.changes) return json({ error: "密钥不存在。" }, 404);
  return json({ ok: true });
};

export const onRequest: PagesFunction<Env> = (context) => {
  const method = context.request.method.toUpperCase();
  if (method === "GET") return onRequestGet(context);
  if (method === "POST") return onRequestPost(context);
  if (method === "PATCH") return onRequestPatch(context);
  if (method === "DELETE") return onRequestDelete(context);
  return json({ error: "Method Not Allowed" }, 405);
};
