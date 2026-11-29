import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import { chinaDateKey } from "../../../../src/lib/points";
import {
  getImageSettings,
  isSupportedImageAdapter,
  listImageProviders,
  sanitizeImageSettings,
  type ImageProviderConfig,
} from "../../../../src/lib/image-settings";
import { isProviderConfigured } from "../../../../src/lib/image-providers";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const authorize = async (request: Request, env: Env) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return { response: json({ error: "请求来源不受信任。" }, 403) };
  }
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return { response: json({ error: "请先登录。" }, 401) };
  }
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return { response: json({ error: "你没有生图管理权限。" }, 403) };
  }
  return { session };
};

const maskKey = (value: string) =>
  value ? `${value.slice(0, 4)}***（${value.length} 字符）` : "";

// 审计表只留掩码：密钥原文不该在 image_config_audit 里再存一份
const auditSnapshot = (provider: ImageProviderConfig) => ({
  ...provider,
  apiKey: provider.apiKey ? `${provider.apiKey.slice(0, 4)}***` : "",
});

// 适配器已下线的供应商（如 colab-sdxl）不在后台展示，避免被重新启用
const activeProviders = (providers: ImageProviderConfig[]) =>
  providers.filter((provider) => isSupportedImageAdapter(provider.adapter));

const providerStatus = (
  env: Env,
  provider: ImageProviderConfig,
) => {
  const { apiKey, ...rest } = provider;
  return {
    ...rest,
    configured: isProviderConfigured(env, provider),
    cooldownActive: Boolean(
      provider.cooldownUntil && provider.cooldownUntil > Date.now(),
    ),
    hasApiKey: Boolean(apiKey?.trim()),
    apiKeyMasked: maskKey(apiKey ?? ""),
  };
};

const listUsage = async (db: D1Database) => {
  const result = await db
    .prepare(
      `SELECT
        provider_id AS providerId,
        period,
        jobs,
        successes,
        failures,
        reserved_cents AS reservedCents,
        spent_cents AS spentCents,
        updated_at AS updatedAt
       FROM image_provider_usage
       ORDER BY period DESC, provider_id ASC
       LIMIT 30`,
    )
    .all();
  return result.results.map((row) => ({
    ...row,
    jobs: Number(row.jobs),
    successes: Number(row.successes),
    failures: Number(row.failures),
    reservedCents: Number(row.reservedCents),
    spentCents: Number(row.spentCents),
    updatedAt: Number(row.updatedAt),
  }));
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const authorized = await authorize(request, env);
  if ("response" in authorized) return authorized.response;
  const [settings, providers, usage, todayStats, recentAttempts] = await Promise.all([
    getImageSettings(env.DB),
    listImageProviders(env.DB),
    listUsage(env.DB),
    (async () => {
      const today = chinaDateKey();
      const jobs = await env.DB.prepare(
        `SELECT
           COUNT(*) AS jobs,
           SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
           SUM(CASE WHEN is_free_trial = 1 THEN 1 ELSE 0 END) AS freeTrial
         FROM image_job
         WHERE date(created_at / 1000, 'unixepoch', '+8 hours') = ?`,
      )
        .bind(today)
        .first();
      // 免费试用今日用量：次数按 usage 表（失败已退回，不会虚高），人数按 subject 去重
      const freeTrialUsage = await env.DB.prepare(
        `SELECT COALESCE(SUM(count), 0) AS used, COUNT(*) AS users
         FROM image_free_trial_usage WHERE day = ?`,
      )
        .bind(today)
        .first();
      const attempts = await env.DB.prepare(
        `SELECT provider_id AS providerId,
           COUNT(*) AS attempts,
           SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM image_attempt
         WHERE date(created_at / 1000, 'unixepoch', '+8 hours') = ?
         GROUP BY provider_id`,
      )
        .bind(today)
        .all();
      return {
        jobs: Number(jobs?.jobs ?? 0),
        succeeded: Number(jobs?.succeeded ?? 0),
        failed: Number(jobs?.failed ?? 0),
        freeTrial: Number(jobs?.freeTrial ?? 0),
        freeTrialUsed: Number(freeTrialUsage?.used ?? 0),
        freeTrialUsers: Number(freeTrialUsage?.users ?? 0),
        byProvider: attempts.results.map((row) => ({
          ...row,
          attempts: Number(row.attempts),
          succeeded: Number(row.succeeded),
          failed: Number(row.failed),
        })),
      };
    })(),
    (async () => {
      const rows = await env.DB.prepare(
        `SELECT a.provider_id AS providerId, p.name AS providerName,
           a.model, a.status, a.error_code AS errorCode,
           substr(a.error_message, 1, 120) AS errorMessage,
           a.duration_ms AS durationMs, a.created_at AS createdAt
         FROM image_attempt a
         LEFT JOIN image_provider p ON p.id = a.provider_id
         ORDER BY a.created_at DESC
         LIMIT 12`,
      ).all();
      return rows.results.map((row) => ({
        ...row,
        durationMs: Number(row.durationMs),
        createdAt: Number(row.createdAt),
      }));
    })(),
  ]);
  return json({
    settings,
    providers: activeProviders(providers).map((provider) =>
      providerStatus(env, provider),
    ),
    usage,
    today: todayStats,
    recentAttempts,
  });
};

const parseBody = async (request: Request) => {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
};

const integer = (
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
) => {
  const parsed = Number(value);
  return Number.isInteger(parsed)
    ? Math.min(maximum, Math.max(minimum, parsed))
    : fallback;
};

export const onRequestPatch: PagesFunction<Env> = async ({
  request,
  env,
}) => {
  const authorized = await authorize(request, env);
  if ("response" in authorized) return authorized.response;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "生图设置格式无效。" }, 400);
  }
  const input =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  // 拆分更新：settings（生图运营参数）与 providers（模型绑定）可分别提交
  const statements: D1PreparedStatement[] = [];
  const hasSettings = input.settings !== undefined;
  const beforeSettings = await getImageSettings(env.DB);
  const beforeProviders = await listImageProviders(env.DB);
  const now = Date.now();

  if (hasSettings) {
    // 以库里的现值为底再合并入参：表单漏传某个字段（历史上漏过 pointValueCents）
    // 时保持原值，而不是静默回落到默认值把运营参数改掉。
    const nextSettings = sanitizeImageSettings({
      ...beforeSettings,
      ...(input.settings as Record<string, unknown>),
    });
    statements.push(
      env.DB.prepare(
        `INSERT INTO image_setting
          (id, enabled, story_enabled, translate_enabled, point_value_cents,
           standard_points, hd_points, studio_points, studio_hd_points,
           daily_job_limit, user_daily_limit,
           free_trial_enabled, free_trial_daily_limit,
           free_trial_user_total_limit, free_trial_total_daily_limit,
           monthly_budget_cents,
           updated_by, updated_at)
         VALUES ('global', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           enabled = excluded.enabled,
           story_enabled = excluded.story_enabled,
           translate_enabled = excluded.translate_enabled,
           point_value_cents = excluded.point_value_cents,
           standard_points = excluded.standard_points,
           hd_points = excluded.hd_points,
           studio_points = excluded.studio_points,
           studio_hd_points = excluded.studio_hd_points,
           daily_job_limit = excluded.daily_job_limit,
           user_daily_limit = excluded.user_daily_limit,
           free_trial_enabled = excluded.free_trial_enabled,
           free_trial_daily_limit = excluded.free_trial_daily_limit,
           free_trial_user_total_limit = excluded.free_trial_user_total_limit,
           free_trial_total_daily_limit = excluded.free_trial_total_daily_limit,
           monthly_budget_cents = excluded.monthly_budget_cents,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      ).bind(
        nextSettings.enabled ? 1 : 0,
        nextSettings.storyEnabled ? 1 : 0,
        nextSettings.translateEnabled ? 1 : 0,
        nextSettings.pointValueCents,
        nextSettings.standardPoints,
        nextSettings.hdPoints,
        nextSettings.studioPoints,
        nextSettings.studioHdPoints,
        nextSettings.dailyJobLimit,
        nextSettings.userDailyLimit,
        nextSettings.freeTrialEnabled ? 1 : 0,
        nextSettings.freeTrialDailyLimit,
        nextSettings.freeTrialUserTotalLimit,
        nextSettings.freeTrialTotalDailyLimit,
        nextSettings.monthlyBudgetCents,
        authorized.session.user.id,
        now,
      ),
      env.DB.prepare(
        `INSERT INTO image_config_audit
          (id, user_id, config_type, config_id, before_json,
           after_json, created_at)
         VALUES (?, ?, 'settings', 'global', ?, ?, ?)`,
      ).bind(
        crypto.randomUUID(),
        authorized.session.user.id,
        JSON.stringify(beforeSettings),
        JSON.stringify(nextSettings),
        now,
      ),
    );
  }

  const providerInputs = Array.isArray(input.providers)
    ? input.providers
    : [];
  for (const rawProvider of providerInputs) {
    if (!rawProvider || typeof rawProvider !== "object") continue;
    const incoming = rawProvider as Record<string, unknown>;
    const id = typeof incoming.id === "string" ? incoming.id : "";
    const before = beforeProviders.find((provider) => provider.id === id);
    // 适配器已下线的遗留供应商不允许通过 PATCH 重新启用
    if (!before || !isSupportedImageAdapter(before.adapter)) continue;
    const next = {
      name:
        typeof incoming.name === "string"
          ? incoming.name.trim().slice(0, 60)
          : before.name,
      model:
        typeof incoming.model === "string"
          ? incoming.model.trim().slice(0, 120)
          : before.model,
      enabled:
        typeof incoming.enabled === "boolean"
          ? incoming.enabled
          : before.enabled,
      priority: integer(incoming.priority, 0, 10000, before.priority),
      dailyJobLimit: integer(
        incoming.dailyJobLimit,
        0,
        100000,
        before.dailyJobLimit,
      ),
      monthlyBudgetCents: integer(
        incoming.monthlyBudgetCents,
        0,
        100_000_000,
        before.monthlyBudgetCents,
      ),
      reserveCostCents: integer(
        incoming.reserveCostCents,
        0,
        100_000,
        before.reserveCostCents,
      ),
      actualCostCents: integer(
        incoming.actualCostCents,
        0,
        100_000,
        before.actualCostCents,
      ),
      allowPaidOverage:
        typeof incoming.allowPaidOverage === "boolean"
          ? incoming.allowPaidOverage
          : before.allowPaidOverage,
      failureThreshold: integer(
        incoming.failureThreshold,
        1,
        100,
        before.failureThreshold,
      ),
      cooldownSeconds: integer(
        incoming.cooldownSeconds,
        0,
        86400,
        before.cooldownSeconds,
      ),
      // 绑定信息：留空 = 保持当前绑定不变；clearApiKey / clearBaseUrl 显式解绑
      apiKey:
        incoming.clearApiKey === true
          ? ""
          : typeof incoming.apiKey === "string" && incoming.apiKey.trim()
            ? incoming.apiKey.trim().slice(0, 300)
            : before.apiKey,
      baseUrl:
        incoming.clearBaseUrl === true
          ? ""
          : typeof incoming.baseUrl === "string" && incoming.baseUrl.trim()
            ? incoming.baseUrl.trim().slice(0, 300)
            : before.baseUrl,
    };
    statements.push(
      env.DB.prepare(
        `UPDATE image_provider
         SET name = ?, model = ?, enabled = ?, priority = ?,
             daily_job_limit = ?, monthly_budget_cents = ?,
             reserve_cost_cents = ?, actual_cost_cents = ?,
             allow_paid_overage = ?, failure_threshold = ?,
             cooldown_seconds = ?, api_key = ?, base_url = ?,
             updated_at = ?
         WHERE id = ?`,
      ).bind(
        next.name || before.name,
        next.model || before.model,
        next.enabled ? 1 : 0,
        next.priority,
        next.dailyJobLimit,
        next.monthlyBudgetCents,
        next.reserveCostCents,
        next.actualCostCents,
        next.allowPaidOverage ? 1 : 0,
        next.failureThreshold,
        next.cooldownSeconds,
        next.apiKey,
        next.baseUrl,
        now,
        id,
      ),
      env.DB.prepare(
        `INSERT INTO image_config_audit
          (id, user_id, config_type, config_id, before_json,
           after_json, created_at)
         VALUES (?, ?, 'provider', ?, ?, ?, ?)`,
      ).bind(
        crypto.randomUUID(),
        authorized.session.user.id,
        id,
        JSON.stringify(auditSnapshot(before)),
        JSON.stringify(auditSnapshot({ ...before, ...next })),
        now,
      ),
    );
  }

  if (statements.length === 0) {
    return json({ error: "没有需要保存的变更。" }, 400);
  }

  try {
    await env.DB.batch(statements);
  } catch {
    return json({ error: "生图设置保存失败，请稍后重试。" }, 500);
  }
  const [settings, providers, usage, todayStats, recentAttempts] =
    await Promise.all([
      getImageSettings(env.DB),
      listImageProviders(env.DB),
      listUsage(env.DB),
      (async () => {
        const today = chinaDateKey();
        const jobs = await env.DB.prepare(
          `SELECT
             COUNT(*) AS jobs,
             SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
             SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
           FROM image_job
           WHERE date(created_at / 1000, 'unixepoch', '+8 hours') = ?`,
        )
          .bind(today)
          .first();
        const attempts = await env.DB.prepare(
          `SELECT provider_id AS providerId, COUNT(*) AS attempts,
             SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
             SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
           FROM image_attempt
           WHERE date(created_at / 1000, 'unixepoch', '+8 hours') = ?
           GROUP BY provider_id`,
        )
          .bind(today)
          .all();
        return {
          jobs: Number(jobs?.jobs ?? 0),
          succeeded: Number(jobs?.succeeded ?? 0),
          failed: Number(jobs?.failed ?? 0),
          byProvider: attempts.results.map((row) => ({
            ...row,
            attempts: Number(row.attempts),
            succeeded: Number(row.succeeded),
            failed: Number(row.failed),
          })),
        };
      })(),
      (async () => {
        const rows = await env.DB.prepare(
          `SELECT a.provider_id AS providerId, p.name AS providerName,
             a.model, a.status, a.error_code AS errorCode,
             substr(a.error_message, 1, 120) AS errorMessage,
             a.duration_ms AS durationMs, a.created_at AS createdAt
           FROM image_attempt a
           LEFT JOIN image_provider p ON p.id = a.provider_id
           ORDER BY a.created_at DESC
           LIMIT 12`,
        ).all();
        return rows.results.map((row) => ({
          ...row,
          durationMs: Number(row.durationMs),
          createdAt: Number(row.createdAt),
        }));
      })(),
    ]);
  return json({
    ok: true,
    settings,
    providers: activeProviders(providers).map((provider) =>
      providerStatus(env, provider),
    ),
    usage,
    today: todayStats,
    recentAttempts,
  });
};

// 新增供应商：写入一行 provider 配置，后台与前台自动出现
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  // 与其它管理接口一致：先拒跨站来源，再验管理员
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }
  const authorized = await authorize(request, env);
  // authorize 返回的是 { response }，写成 "error" in authorized 会让判断恒为假，
  // 等于把「新增供应商」这条写接口对整个互联网开放（2026-11-29 修复）
  if ("response" in authorized) return authorized.response;

  const input = await parseBody(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);

  const name = typeof input.name === "string" ? input.name.trim() : "";
  const adapter = typeof input.adapter === "string" ? input.adapter.trim() : "";
  const model = typeof input.model === "string" ? input.model.trim() : "";
  const features = typeof input.features === "string" ? input.features.trim() : "image_studio,admin_test";
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim().slice(0, 300) : "";
  const baseUrl = typeof input.baseUrl === "string" ? input.baseUrl.trim().slice(0, 300) : "";
  const priority = integer(input.priority, 0, 10000, 100);

  if (name.length < 2 || name.length > 60) {
    return json({ error: "供应商名称需要 2 到 60 个字符。" }, 400);
  }
  if (!isSupportedImageAdapter(adapter)) {
    return json({ error: "适配器类型无效。" }, 400);
  }
  if (model.length < 1 || model.length > 160) {
    return json({ error: "模型名需要 1 到 160 个字符。" }, 400);
  }

  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO image_provider
        (id, name, adapter, model, features, api_key, base_url,
         enabled, priority, daily_job_limit, monthly_budget_cents,
         reserve_cost_cents, actual_cost_cents, allow_paid_overage,
         failure_threshold, cooldown_seconds, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 100, 5000, 0, 0, 0, 3, 600, ?)`,
    )
      .bind(id, name, adapter, model, features, apiKey, baseUrl, priority, now)
      .run();
  } catch {
    return json({ error: "供应商创建失败，请稍后重试。" }, 500);
  }
  const providers = await listImageProviders(env.DB);
  return json({
    ok: true,
    providers: activeProviders(providers).map((provider) =>
      providerStatus(env, provider),
    ),
  }, 201);
};

// 删除供应商：无引用时物理删除，跑过图则归档（外键 restrict 不允许真删）
export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }
  const authorized = await authorize(request, env);
  if ("response" in authorized) return authorized.response;

  const input = await parseBody(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) {
    return json({ error: "供应商编号无效。" }, 400);
  }
  const now = Date.now();
  const existing = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM image_attempt WHERE provider_id = ?) AS attempts,
       (SELECT COUNT(*) FROM image_job WHERE provider_id = ?) AS jobs
     FROM image_provider WHERE id = ? AND deleted_at IS NULL`,
  )
    .bind(id, id, id)
    .first<{ attempts: number; jobs: number }>();
  if (!existing) return json({ error: "供应商不存在。" }, 404);

  // image_attempt.provider_id 是 ON DELETE restrict，image_job.provider_id 是 SET NULL：
  // 只要跑过一次，物理删除要么直接撞外键、要么把历史任务的供应商抹成 NULL。
  // 所以有引用时改为归档——后台列表与路由都不再返回它，历史仍可追溯。
  const referenced =
    Number(existing.attempts ?? 0) > 0 || Number(existing.jobs ?? 0) > 0;
  if (referenced) {
    await env.DB.prepare(
      `UPDATE image_provider
       SET deleted_at = ?, enabled = 0, name = name || '（已删除）', updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    )
      .bind(now, now, id)
      .run();
    return json({
      ok: true,
      mode: "archived",
      providers: await listImageProviders(env.DB),
    });
  }

  try {
    const result = await env.DB.prepare(
      "DELETE FROM image_provider WHERE id = ?",
    )
      .bind(id)
      .run();
    if (!result.meta.changes) {
      return json({ error: "供应商不存在。" }, 404);
    }
  } catch {
    // 兜底：并发下刚产生引用时，外键仍会拦住物理删除，退回归档
    await env.DB.prepare(
      `UPDATE image_provider
       SET deleted_at = ?, enabled = 0, name = name || '（已删除）', updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    )
      .bind(now, now, id)
      .run();
    return json({
      ok: true,
      mode: "archived",
      providers: await listImageProviders(env.DB),
    });
  }
  return json({ ok: true, mode: "deleted", providers: await listImageProviders(env.DB) });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "PATCH") return onRequestPatch(context);
  if (context.request.method === "POST") return onRequestPost(context);
  if (context.request.method === "DELETE") return onRequestDelete(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, PATCH, POST, DELETE" },
  });
};
