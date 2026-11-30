import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";
import {
  chinaDayStart,
  generateRelayKey,
  isValidIpRule,
  json,
  maskKey,
  MICRO_PER_POINT,
  readRelayBalance,
  readRelaySetting,
  safeText,
  sha256Hex,
  splitRules,
} from "../../../src/lib/relay";

/**
 * 用户自助管理 API 密钥。
 * 明文只在创建时返回一次，库里只留 SHA-256，泄库也拿不到可用密钥。
 *
 * 密钥粒度（都可在创建时设置，也可事后修改）：
 *   - expires_at        过期时间，空表示长期有效
 *   - allowed_models    模型白名单，空表示全部上架模型；存 public_name
 *   - ip_whitelist      IP 白名单，支持单 IP 与 CIDR（v4 / v6）
 *   - allow_quota_query 是否允许用这枚密钥查询余额与已用额度
 */

const MAX_KEYS_PER_USER = 10;
const MAX_MODEL_RULES = 50;
const MAX_IP_RULES = 20;
const MAX_EXPIRE_DAYS = 365 * 5;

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

type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

/** 过期时间：优先 expiresInDays（0 = 永不过期），其次 expiresAt 毫秒时间戳 */
const readExpiry = (input: Record<string, unknown>): Checked<number | null> => {
  const now = Date.now();
  if (input.expiresInDays !== undefined) {
    const days = Number(input.expiresInDays ?? 0);
    if (!Number.isFinite(days) || days < 0 || days > MAX_EXPIRE_DAYS) {
      return { ok: false, message: `有效期需在 0 - ${MAX_EXPIRE_DAYS} 天之间。` };
    }
    return { ok: true, value: days > 0 ? now + Math.round(days * 86_400_000) : null };
  }
  if (input.expiresAt === null) return { ok: true, value: null };
  const raw = Number(input.expiresAt ?? 0);
  if (!raw) return { ok: true, value: null };
  if (!Number.isFinite(raw) || raw <= now) {
    return { ok: false, message: "过期时间必须晚于当前时间。" };
  }
  if (raw > now + MAX_EXPIRE_DAYS * 86_400_000) {
    return { ok: false, message: `过期时间不能超过 ${MAX_EXPIRE_DAYS} 天。` };
  }
  return { ok: true, value: Math.round(raw) };
};

/** 模型白名单：只接受当前已上架的对外名称，避免存进一条永远匹配不上的规则 */
const readAllowedModels = async (
  db: D1Database,
  value: unknown,
): Promise<Checked<string>> => {
  if (value === undefined) return { ok: true, value: "" };
  const raw = Array.isArray(value) ? value : [];
  const names = Array.from(
    new Set(raw.map((item) => safeText(item, 100)).filter(Boolean)),
  );
  if (!names.length) return { ok: true, value: "" };
  if (names.length > MAX_MODEL_RULES) {
    return { ok: false, message: `最多只能限制 ${MAX_MODEL_RULES} 个模型。` };
  }
  const rows = await db
    .prepare(
      `SELECT CASE WHEN public_name <> '' THEN public_name ELSE model_id END AS name
       FROM relay_model WHERE enabled = 1`,
    )
    .all<{ name: string }>();
  const available = new Set((rows.results ?? []).map((row) => String(row.name)));
  const unknown = names.filter((name) => !available.has(name));
  if (unknown.length) {
    return {
      ok: false,
      message: `以下模型未上架或名称有误：${unknown.slice(0, 5).join("、")}`,
    };
  }
  return { ok: true, value: names.join(",") };
};

const readIpWhitelist = (value: unknown): Checked<string> => {
  if (value === undefined) return { ok: true, value: "" };
  const rules = splitRules(typeof value === "string" ? value : "");
  if (!rules.length) return { ok: true, value: "" };
  if (rules.length > MAX_IP_RULES) {
    return { ok: false, message: `IP 白名单最多 ${MAX_IP_RULES} 条。` };
  }
  const invalid = rules.filter((rule) => !isValidIpRule(rule));
  if (invalid.length) {
    return {
      ok: false,
      message: `这些 IP 规则无法解析：${invalid.slice(0, 3).join("、")}（支持 1.2.3.4 或 10.0.0.0/8）`,
    };
  }
  return { ok: true, value: rules.join(",") };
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
    // 已删除（revoked）的密钥不再回传给用户端：删除就该从列表消失。
    // 库里保留这行是为了让 relay_usage_log.key_id 还能对上前缀/名称，做审计用。
    env.DB.prepare(
      `SELECT id, name, key_prefix AS keyPrefix, group_ratio AS groupRatio,
              daily_limit_micro AS dailyLimitMicro, status, last_used_at AS lastUsedAt,
              expires_at AS expiresAt, allowed_models AS allowedModels,
              ip_whitelist AS ipWhitelist, allow_quota_query AS allowQuotaQuery,
              created_at AS createdAt
       FROM relay_api_key
       WHERE user_id = ? AND status <> 'revoked'
       ORDER BY created_at DESC`,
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
      allowedModels: splitRules(row.allowedModels),
      ipWhitelist: String(row.ipWhitelist ?? ""),
      allowQuotaQuery: Number(row.allowQuotaQuery ?? 0) === 1,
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

  // 功能总开关关掉时不允许再签发新密钥；老密钥保留，重开即恢复
  const setting = await readRelaySetting(env.DB);
  if (!setting.enabled) {
    return json({ error: setting.notice, code: "relay_disabled" }, 403);
  }

  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM relay_api_key WHERE user_id = ? AND status <> 'revoked'",
  )
    .bind(user.userId)
    .first<{ total: number }>();
  if (Number(count?.total ?? 0) >= MAX_KEYS_PER_USER) {
    return json({ error: `最多只能保留 ${MAX_KEYS_PER_USER} 个密钥，请先删除不用的。` }, 400);
  }

  const name = safeText(input.name, 40) || "默认密钥";
  if (typeof input.name === "string" && input.name.trim().length > 40) {
    return json({ error: "密钥名称不能超过 40 个字符。" }, 400);
  }
  const dailyLimitPoints = Math.max(0, Number(input.dailyLimitPoints ?? 0) || 0);

  const expiry = readExpiry(input);
  if (!expiry.ok) return json({ error: expiry.message }, 400);
  const models = await readAllowedModels(env.DB, input.allowedModels);
  if (!models.ok) return json({ error: models.message }, 400);
  const ips = readIpWhitelist(input.ipWhitelist);
  if (!ips.ok) return json({ error: ips.message }, 400);
  const allowQuotaQuery = input.allowQuotaQuery ? 1 : 0;

  const plaintext = generateRelayKey();
  const id = crypto.randomUUID();
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO relay_api_key
      (id, user_id, name, key_hash, key_prefix, group_ratio, daily_limit_micro,
       status, last_used_at, expires_at, allowed_models, ip_whitelist,
       allow_quota_query, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, 'active', NULL, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      user.userId,
      name,
      await sha256Hex(plaintext),
      maskKey(plaintext),
      Math.round(dailyLimitPoints * MICRO_PER_POINT),
      expiry.value,
      models.value,
      ips.value,
      allowQuotaQuery,
      now,
    )
    .run();

  return json(
    {
      ok: true,
      id,
      key: plaintext,
      name,
      expiresAt: expiry.value,
      allowedModels: splitRules(models.value),
      ipWhitelist: ips.value,
      allowQuotaQuery: Boolean(allowQuotaQuery),
    },
    201,
  );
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
  if (input.expiresInDays !== undefined || input.expiresAt !== undefined) {
    const expiry = readExpiry(input);
    if (!expiry.ok) return json({ error: expiry.message }, 400);
    sets.push("expires_at = ?");
    values.push(expiry.value);
  }
  if (input.allowedModels !== undefined) {
    const models = await readAllowedModels(env.DB, input.allowedModels);
    if (!models.ok) return json({ error: models.message }, 400);
    sets.push("allowed_models = ?");
    values.push(models.value);
  }
  if (input.ipWhitelist !== undefined) {
    const ips = readIpWhitelist(input.ipWhitelist);
    if (!ips.ok) return json({ error: ips.message }, 400);
    sets.push("ip_whitelist = ?");
    values.push(ips.value);
  }
  if (input.allowQuotaQuery !== undefined) {
    sets.push("allow_quota_query = ?");
    values.push(input.allowQuotaQuery ? 1 : 0);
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

  // 直接作废而不是物理删除：历史用量还要能对上账；用户端列表已过滤 revoked，
  // 删除后立刻从「我的密钥」里消失，而不是留一条灰色的「已删除」。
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
