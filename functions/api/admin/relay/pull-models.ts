import type { PagesFunction } from "@cloudflare/workers-types";
import { decryptSecret, json, safeText } from "../../../../src/lib/relay";
import { authorizeAdmin, checkOrigin, readJsonObject } from "./_shared";

/**
 * 从上游中转站拉取模型清单。
 * 只做「发现 + 入库」，新模型一律 enabled=0，价格留给管理员逐个确认，
 * 避免拉一次就把没定价的模型直接放出去卖，扣成 0 元。
 */

type UpstreamModel = { id: string; owned_by?: string };

async function fetchModelIds(baseUrl: string, apiKey: string) {
  const base = baseUrl.replace(/\/+$/, "");
  const endpoint = base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`模型列表拉取失败（HTTP ${response.status}）`);
  }
  const payload = (await response.json()) as {
    data?: UpstreamModel[];
    models?: UpstreamModel[];
  };
  const rows = payload.data ?? payload.models ?? [];
  const ids = rows
    .map((row) => (typeof row?.id === "string" ? row.id.trim() : ""))
    .filter(Boolean);
  if (!ids.length) throw new Error("上游没有返回任何模型");
  return Array.from(new Set(ids));
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const originError = checkOrigin(request);
  if (originError) return originError;
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;

  const input = await readJsonObject(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);
  const channelId = safeText(input.channelId, 80);
  if (!channelId) return json({ error: "缺少渠道 ID。" }, 400);

  const channel = await env.DB.prepare(
    "SELECT id, base_url AS baseUrl, api_key AS apiKeyEnc FROM relay_channel WHERE id = ?",
  )
    .bind(channelId)
    .first<{ id: string; baseUrl: string; apiKeyEnc: string }>();
  if (!channel) return json({ error: "渠道不存在。" }, 404);

  const apiKey = await decryptSecret(env.BETTER_AUTH_SECRET, channel.apiKeyEnc ?? "");
  if (!apiKey) return json({ error: "该渠道没有可用的上游密钥。" }, 400);

  let ids: string[];
  try {
    ids = await fetchModelIds(channel.baseUrl, apiKey);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "拉取失败，请检查地址与密钥。";
    await env.DB.prepare("UPDATE relay_channel SET last_error = ? WHERE id = ?")
      .bind(message.slice(0, 200), channelId)
      .run();
    return json({ error: message }, 502);
  }

  const now = Date.now();
  const existing = await env.DB.prepare(
    "SELECT model_id AS modelId FROM relay_model WHERE channel_id = ?",
  )
    .bind(channelId)
    .all<{ modelId: string }>();
  const known = new Set((existing.results ?? []).map((row) => row.modelId));

  const fresh = ids.filter((id) => !known.has(id));
  for (let i = 0; i < fresh.length; i += 40) {
    const slice = fresh.slice(i, i + 40);
    await env.DB.batch(
      slice.map((modelId) =>
        env.DB.prepare(
          `INSERT INTO relay_model
            (id, channel_id, model_id, public_name, input_price, output_price,
             model_ratio, enabled, context_length, capabilities, sort_order,
             created_at, updated_at)
           VALUES (?, ?, ?, '', 0, 0, 1, 0, 0, 'chat', 100, ?, ?)
           ON CONFLICT (channel_id, model_id) DO NOTHING`,
        ).bind(crypto.randomUUID(), channelId, modelId, now, now),
      ),
    );
  }

  await env.DB.prepare(
    "UPDATE relay_channel SET last_ok_at = ?, last_error = '', updated_at = ? WHERE id = ?",
  )
    .bind(now, now, channelId)
    .run();

  return json({
    ok: true,
    total: ids.length,
    added: fresh.length,
    skipped: ids.length - fresh.length,
  });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method.toUpperCase() === "POST") return onRequestPost(context);
  return json({ error: "Method Not Allowed" }, 405);
};
