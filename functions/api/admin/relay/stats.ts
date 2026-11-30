import type { PagesFunction } from "@cloudflare/workers-types";
import { chinaDayStart, json, readRelaySetting } from "../../../../src/lib/relay";
import { authorizeAdmin, checkOrigin } from "./_shared";

/**
 * 中转站运营统计：给后台总览与首页简报用。
 *
 * 统计口径：
 * 1. 「今天」按北京时间零点切，与日志里的 created_at（毫秒）比较。
 * 2. 金额一律以微积分入库，出参统一换算成积分（1 积分 = 10000 微积分）。
 * 3. 趋势按 date(created_at/1000,'unixepoch','+8 hours') 分组，避免跨时区串天。
 * 4. 成功率只统计 status='ok'；running 说明还在跑或中途断开，不参与成功率。
 */

const DAY = 86_400_000;
const TREND_DAYS = 14;
const TOP_LIMIT = 8;

const micro = (value: unknown) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
};

const points = (value: unknown) => micro(value) / 10_000;

interface TotalsRow {
  requests: number;
  okRequests: number;
  todayRequests: number;
  todayMicro: number;
  todayTokens: number;
  yesterdayRequests: number;
  yesterdayMicro: number;
  weekRequests: number;
  weekMicro: number;
  weekError: number;
  totalMicro: number;
  totalTokens: number;
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;

  const now = Date.now();
  const todayStart = chinaDayStart(now);
  const yesterdayStart = todayStart - DAY;
  const weekStart = todayStart - 6 * DAY;
  const trendStart = todayStart - (TREND_DAYS - 1) * DAY;

  const totals = await env.DB.prepare(
    `SELECT COUNT(*) AS requests,
            COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS okRequests,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS todayRequests,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN micro_cost ELSE 0 END), 0) AS todayMicro,
            COALESCE(SUM(CASE WHEN created_at >= ?
              THEN prompt_tokens + completion_tokens ELSE 0 END), 0) AS todayTokens,
            COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ?
              THEN 1 ELSE 0 END), 0) AS yesterdayRequests,
            COALESCE(SUM(CASE WHEN created_at >= ? AND created_at < ?
              THEN micro_cost ELSE 0 END), 0) AS yesterdayMicro,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS weekRequests,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN micro_cost ELSE 0 END), 0) AS weekMicro,
            COALESCE(SUM(CASE WHEN created_at >= ? AND status <> 'ok'
              THEN 1 ELSE 0 END), 0) AS weekError,
            COALESCE(SUM(micro_cost), 0) AS totalMicro,
            COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS totalTokens
     FROM relay_usage_log`,
  )
    .bind(
      todayStart,
      todayStart,
      todayStart,
      yesterdayStart,
      todayStart,
      yesterdayStart,
      todayStart,
      weekStart,
      weekStart,
      weekStart,
    )
    .first<TotalsRow>();

  const accounts = await env.DB.prepare(
    `SELECT COUNT(*) AS users,
            COALESCE(SUM(micro_balance), 0) AS balanceMicro,
            COALESCE(SUM(total_spent_micro), 0) AS spentMicro
     FROM relay_account`,
  ).first<{ users: number; balanceMicro: number; spentMicro: number }>();

  const keys = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active
     FROM relay_api_key`,
  ).first<{ total: number; active: number }>();

  const trendRows = await env.DB.prepare(
    `SELECT date(created_at / 1000, 'unixepoch', '+8 hours') AS day,
            COUNT(*) AS requests,
            COALESCE(SUM(micro_cost), 0) AS micro
     FROM relay_usage_log
     WHERE created_at >= ?
     GROUP BY day
     ORDER BY day ASC`,
  )
    .bind(trendStart)
    .all<{ day: string; requests: number; micro: number }>();

  const byDay = new Map<string, { requests: number; micro: number }>();
  for (const row of trendRows.results ?? []) {
    byDay.set(String(row.day), {
      requests: Number(row.requests ?? 0),
      micro: micro(row.micro),
    });
  }

  // 补齐没有请求的日子，前端画图不用再补空档
  const trend: Array<{ day: string; requests: number; points: number }> = [];
  for (let index = 0; index < TREND_DAYS; index += 1) {
    const stamp = trendStart + index * DAY;
    const day = new Date(stamp + 8 * 3_600_000).toISOString().slice(0, 10);
    const hit = byDay.get(day);
    trend.push({
      day,
      requests: hit?.requests ?? 0,
      points: points(hit?.micro ?? 0),
    });
  }

  const channels = await env.DB.prepare(
    `SELECT c.id, c.name, c.base_url AS baseUrl, c.priority, c.enabled,
            c.timeout_ms AS timeoutMs, c.note,
            c.last_ok_at AS lastOkAt, c.last_error AS lastError,
            (SELECT COUNT(*) FROM relay_model m WHERE m.channel_id = c.id) AS modelCount,
            (SELECT COUNT(*) FROM relay_model m WHERE m.channel_id = c.id AND m.enabled = 1)
              AS enabledModels,
            (SELECT COUNT(*) FROM relay_usage_log l
              WHERE l.channel_id = c.id AND l.created_at >= ?) AS todayRequests,
            (SELECT COALESCE(SUM(l.micro_cost), 0) FROM relay_usage_log l
              WHERE l.channel_id = c.id AND l.created_at >= ?) AS todayMicro,
            (SELECT COUNT(*) FROM relay_usage_log l
              WHERE l.channel_id = c.id AND l.created_at >= ?) AS weekRequests,
            (SELECT COALESCE(SUM(CASE WHEN l.status = 'ok' THEN 1 ELSE 0 END), 0)
              FROM relay_usage_log l
              WHERE l.channel_id = c.id AND l.created_at >= ?) AS weekOk
     FROM relay_channel c
     ORDER BY c.priority ASC, c.name ASC`,
  )
    .bind(todayStart, todayStart, weekStart, weekStart)
    .all<Record<string, unknown>>();

  const channelList = (channels.results ?? []).map((row) => {
    const weekRequests = Number(row.weekRequests ?? 0);
    const weekOk = Number(row.weekOk ?? 0);
    return {
      id: row.id,
      name: row.name,
      baseUrl: row.baseUrl,
      priority: Number(row.priority ?? 100),
      enabled: Boolean(row.enabled),
      timeoutMs: Number(row.timeoutMs ?? 0),
      note: row.note ?? "",
      modelCount: Number(row.modelCount ?? 0),
      enabledModels: Number(row.enabledModels ?? 0),
      todayRequests: Number(row.todayRequests ?? 0),
      todayPoints: points(row.todayMicro),
      weekRequests,
      successRate: weekRequests > 0 ? Math.round((weekOk / weekRequests) * 1000) / 10 : null,
      lastOkAt: row.lastOkAt === null ? null : Number(row.lastOkAt),
      lastError: row.lastError ?? "",
    };
  });

  const users = await env.DB.prepare(
    `SELECT l.user_id AS userId, COALESCE(u.name, '') AS name,
            COALESCE(u.email, '') AS email,
            COUNT(*) AS requests,
            COALESCE(SUM(l.micro_cost), 0) AS micro
     FROM relay_usage_log l
     LEFT JOIN user u ON u.id = l.user_id
     WHERE l.created_at >= ?
     GROUP BY l.user_id
     ORDER BY micro DESC
     LIMIT ?`,
  )
    .bind(weekStart, TOP_LIMIT)
    .all<Record<string, unknown>>();

  const models = await env.DB.prepare(
    `SELECT model, COUNT(*) AS requests,
            COALESCE(SUM(micro_cost), 0) AS micro,
            COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
            COALESCE(SUM(completion_tokens), 0) AS completionTokens
     FROM relay_usage_log
     WHERE created_at >= ?
     GROUP BY model
     ORDER BY micro DESC
     LIMIT ?`,
  )
    .bind(weekStart, TOP_LIMIT)
    .all<Record<string, unknown>>();

  const todayRequests = Number(totals?.todayRequests ?? 0);
  const setting = await readRelaySetting(env.DB);

  return json(
    {
      updatedAt: now,
      setting: { enabled: setting.enabled, notice: setting.notice },
      today: {
        requests: todayRequests,
        points: points(totals?.todayMicro),
        tokens: micro(totals?.todayTokens),
      },
      yesterday: {
        requests: Number(totals?.yesterdayRequests ?? 0),
        points: points(totals?.yesterdayMicro),
      },
      week: {
        requests: Number(totals?.weekRequests ?? 0),
        points: points(totals?.weekMicro),
        errors: Number(totals?.weekError ?? 0),
        successRate:
          Number(totals?.weekRequests ?? 0) > 0
            ? Math.round(
                (1 - Number(totals?.weekError ?? 0) / Number(totals?.weekRequests ?? 1)) *
                  1000,
              ) / 10
            : null,
      },
      total: {
        requests: Number(totals?.requests ?? 0),
        points: points(totals?.totalMicro),
        tokens: micro(totals?.totalTokens),
      },
      balance: {
        users: Number(accounts?.users ?? 0),
        points: points(accounts?.balanceMicro),
        spentPoints: points(accounts?.spentMicro),
      },
      keys: {
        total: Number(keys?.total ?? 0),
        active: Number(keys?.active ?? 0),
      },
      trend,
      channels: channelList,
      users: (users.results ?? []).map((row) => ({
        userId: row.userId,
        name: row.name || "",
        email: row.email || "",
        requests: Number(row.requests ?? 0),
        points: points(row.micro),
      })),
      models: (models.results ?? []).map((row) => ({
        model: row.model,
        requests: Number(row.requests ?? 0),
        points: points(row.micro),
        tokens:
          Number(row.promptTokens ?? 0) + Number(row.completionTokens ?? 0),
      })),
    },
    200,
  );
};

export const onRequest: PagesFunction<Env> = (context) => {
  const method = context.request.method.toUpperCase();
  if (method === "GET") return onRequestGet(context);
  const originError = checkOrigin(context.request);
  if (originError) return originError;
  return json({ error: "Method Not Allowed" }, 405);
};
