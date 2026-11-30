import type { PagesFunction } from "@cloudflare/workers-types";
import { chinaDayStart, json, safeText } from "../../../../src/lib/relay";
import {
  authorizeAdmin,
  checkOrigin,
  nonNegative,
  numberOr,
  readJsonObject,
} from "./_shared";

/**
 * 模型定价管理。
 * 单价填「元 / 百万 tokens」，对用户的售价 = 单价 × 模型倍率 × 用户分组倍率。
 */

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;

  const since = chinaDayStart();
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.channel_id AS channelId, m.model_id AS modelId,
            m.public_name AS publicName, m.input_price AS inputPrice,
            m.output_price AS outputPrice, m.model_ratio AS modelRatio,
            m.enabled, m.context_length AS contextLength, m.capabilities,
            m.sort_order AS sortOrder, m.updated_at AS updatedAt,
            c.name AS channelName, c.enabled AS channelEnabled,
            (SELECT COUNT(*) FROM relay_usage_log l
              WHERE l.model = CASE WHEN m.public_name = '' THEN m.model_id ELSE m.public_name END
                AND l.created_at >= ?) AS todayRequests,
            (SELECT COALESCE(SUM(l.micro_cost), 0) FROM relay_usage_log l
              WHERE l.model = CASE WHEN m.public_name = '' THEN m.model_id ELSE m.public_name END
                AND l.created_at >= ?) AS todayMicro
     FROM relay_model m
     JOIN relay_channel c ON c.id = m.channel_id
     ORDER BY c.priority ASC, m.sort_order ASC, m.model_id ASC`,
  )
    .bind(since, since)
    .all<Record<string, unknown>>();

  const models = (results ?? []).map((row) => ({
    id: row.id,
    channelId: row.channelId,
    channelName: row.channelName,
    channelEnabled: Boolean(row.channelEnabled),
    modelId: row.modelId,
    publicName: row.publicName,
    inputPrice: Number(row.inputPrice ?? 0),
    outputPrice: Number(row.outputPrice ?? 0),
    modelRatio: Number(row.modelRatio ?? 1),
    enabled: Boolean(row.enabled),
    contextLength: Number(row.contextLength ?? 0),
    capabilities: row.capabilities ?? "chat",
    sortOrder: Number(row.sortOrder ?? 100),
    todayRequests: Number(row.todayRequests ?? 0),
    todayPoints: Number(row.todayMicro ?? 0) / 10_000,
  }));

  return json({ models });
};

export const onRequestPatch: PagesFunction<Env> = async ({ request, env }) => {
  const originError = checkOrigin(request);
  if (originError) return originError;
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;

  const input = await readJsonObject(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);
  const id = safeText(input.id, 80);
  if (!id) return json({ error: "缺少模型 ID。" }, 400);

  const existing = await env.DB.prepare(
    "SELECT id FROM relay_model WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string }>();
  if (!existing) return json({ error: "模型不存在。" }, 404);

  const sets: string[] = [];
  const values: unknown[] = [];
  const push = (clause: string, value: unknown) => {
    sets.push(clause);
    values.push(value);
  };

  if (input.inputPrice !== undefined) {
    push("input_price = ?", nonNegative(input.inputPrice, 0));
  }
  if (input.outputPrice !== undefined) {
    push("output_price = ?", nonNegative(input.outputPrice, 0));
  }
  if (input.modelRatio !== undefined) {
    const ratio = numberOr(input.modelRatio, 1);
    if (ratio <= 0) return json({ error: "模型倍率必须大于 0。" }, 400);
    push("model_ratio = ?", ratio);
  }
  if (input.publicName !== undefined) {
    const publicName = safeText(input.publicName, 120);
    if (publicName) {
      const clash = await env.DB.prepare(
        "SELECT id FROM relay_model WHERE public_name = ? AND id <> ? LIMIT 1",
      )
        .bind(publicName, id)
        .first<{ id: string }>();
      if (clash) {
        return json({ error: `对外名称 ${publicName} 已被其它模型占用。` }, 409);
      }
    }
    push("public_name = ?", publicName);
  }
  if (input.enabled !== undefined) {
    push("enabled = ?", input.enabled ? 1 : 0);
  }
  if (input.contextLength !== undefined) {
    push("context_length = ?", Math.round(nonNegative(input.contextLength, 0)));
  }
  if (input.capabilities !== undefined) {
    push("capabilities = ?", safeText(input.capabilities, 60) || "chat");
  }
  if (input.sortOrder !== undefined) {
    push("sort_order = ?", Math.round(nonNegative(input.sortOrder, 100)));
  }

  if (!sets.length) return json({ error: "没有需要更新的字段。" }, 400);

  push("updated_at = ?", Date.now());
  values.push(id);
  await env.DB.prepare(
    `UPDATE relay_model SET ${sets.join(", ")} WHERE id = ?`,
  )
    .bind(...values)
    .run();

  return json({ ok: true });
};

export const onRequest: PagesFunction<Env> = async (context) => {
  const method = context.request.method.toUpperCase();
  if (method === "GET") return onRequestGet(context);
  if (method === "PATCH") return onRequestPatch(context);
  return json({ error: "Method Not Allowed" }, 405);
};
