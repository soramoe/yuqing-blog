import type { PagesFunction } from "@cloudflare/workers-types";
import { json, MICRO_PER_POINT } from "../../../src/lib/relay";

/**
 * 公开的模型价目表：给接口文档页用，不含上游渠道与成本信息。
 * 对用户售价 = 单价 × 模型倍率（分组倍率默认 1）。
 */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT m.model_id AS modelId, m.public_name AS publicName,
            m.input_price AS inputPrice, m.output_price AS outputPrice,
            m.model_ratio AS modelRatio, m.context_length AS contextLength,
            m.capabilities, m.sort_order AS sortOrder
     FROM relay_model m
     JOIN relay_channel c ON c.id = m.channel_id
     WHERE m.enabled = 1 AND c.enabled = 1
     ORDER BY m.sort_order ASC, m.model_id ASC`,
  ).all<Record<string, unknown>>();

  const models = (results ?? []).map((row) => {
    const ratio = Number(row.modelRatio ?? 1) || 1;
    return {
      id: row.publicName || row.modelId,
      inputPrice: Number(row.inputPrice ?? 0) * ratio,
      outputPrice: Number(row.outputPrice ?? 0) * ratio,
      contextLength: Number(row.contextLength ?? 0),
      capabilities: row.capabilities ?? "chat",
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
