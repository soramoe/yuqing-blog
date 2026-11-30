import type { PagesFunction } from "@cloudflare/workers-types";
import { json, MICRO_PER_POINT } from "../../../src/lib/relay";

/**
 * 公开的模型价目表：给用户页与接口文档用，不含上游渠道与成本信息。
 * 对用户售价 = 单价 × 模型倍率（分组倍率默认 1，实际以下单时的密钥倍率为准）。
 *
 * 除了价格，还带近 7 天的成功率与生成速度，用于卡片上的「模型状态」。
 */

const STATS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

interface StatRow {
  model: string;
  total: number;
  okCount: number;
  outTokens: number;
  latencySum: number;
}

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT m.model_id AS modelId, m.public_name AS publicName,
            m.input_price AS inputPrice, m.output_price AS outputPrice,
            m.model_ratio AS modelRatio, m.context_length AS contextLength,
            m.capabilities, m.sort_order AS sortOrder,
            m.price_input_ref AS inputRef, m.price_output_ref AS outputRef,
            m.price_cache_read AS cacheRead, m.price_cache_write AS cacheWrite,
            m.price_cache_write_1h AS cacheWrite1h,
            m.badge, m.price_note AS priceNote
     FROM relay_model m
     JOIN relay_channel c ON c.id = m.channel_id
     WHERE m.enabled = 1 AND c.enabled = 1
     ORDER BY m.sort_order ASC, m.model_id ASC`,
  ).all<Record<string, unknown>>();

  const since = Date.now() - STATS_WINDOW_MS;
  const { results: statRows } = await env.DB.prepare(
    `SELECT model,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS okCount,
            SUM(CASE WHEN status = 'ok' THEN completion_tokens ELSE 0 END) AS outTokens,
            SUM(CASE WHEN status = 'ok' THEN latency_ms ELSE 0 END) AS latencySum
     FROM relay_usage_log
     WHERE created_at >= ?
     GROUP BY model`,
  )
    .bind(since)
    .all<StatRow>();

  const stats = new Map<string, StatRow>();
  for (const row of statRows ?? []) stats.set(String(row.model), row);

  const models = (results ?? []).map((row) => {
    const ratio = Number(row.modelRatio ?? 1) || 1;
    const name = String(row.publicName || row.modelId);
    const stat = stats.get(name);
    const total = Number(stat?.total ?? 0);
    const okCount = Number(stat?.okCount ?? 0);
    const outTokens = Number(stat?.outTokens ?? 0);
    const latencySum = Number(stat?.latencySum ?? 0);

    // 样本太少时成功率没意义，宁可显示「—」也不给一个 0% 吓人
    const successRate =
      total >= 3 ? Math.round((okCount / total) * 1000) / 10 : null;
    // 只有真正产出过 token 的样本才算速度，避免空响应把均值拉偏
    const speed =
      latencySum > 0 && outTokens > 0
        ? Math.round((outTokens / (latencySum / 1000)) * 10) / 10
        : null;

    const status =
      successRate !== null && total >= 5 && successRate < 90 ? "degraded" : "online";

    return {
      id: name,
      inputPrice: Number(row.inputPrice ?? 0) * ratio,
      outputPrice: Number(row.outputPrice ?? 0) * ratio,
      inputRef: Number(row.inputRef ?? 0),
      outputRef: Number(row.outputRef ?? 0),
      cacheRead: Number(row.cacheRead ?? 0) * ratio,
      cacheWrite: Number(row.cacheWrite ?? 0) * ratio,
      cacheWrite1h: Number(row.cacheWrite1h ?? 0) * ratio,
      contextLength: Number(row.contextLength ?? 0),
      capabilities: row.capabilities ?? "chat",
      badge: row.badge ?? "",
      priceNote: row.priceNote ?? "",
      ratio,
      requests: total,
      successRate,
      speed,
      status,
    };
  });

  return new Response(
    JSON.stringify({
      models,
      // 展示用的换算说明：1 积分 = 0.01 元，微积分不对外出现
      pointValueCents: 1,
      microPerPoint: MICRO_PER_POINT,
    }),
    {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=60",
      },
    },
  );
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method.toUpperCase() === "GET") return onRequestGet(context);
  return json({ error: "Method Not Allowed" }, 405);
};
