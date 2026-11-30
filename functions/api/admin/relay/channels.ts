import type { PagesFunction } from "@cloudflare/workers-types";
import {
  chinaDayStart,
  encryptSecret,
  json,
  maskKey,
  safeText,
} from "../../../../src/lib/relay";
import {
  authorizeAdmin,
  checkOrigin,
  nonNegative,
  numberOr,
  readJsonObject,
} from "./_shared";

/**
 * 中转渠道（上游中转站）管理。
 * 一个渠道 = 一个 base_url + 一个密钥，模型由「拉取模型」写进 relay_model。
 */

const CHANNEL_COLUMNS = `c.id, c.name, c.base_url AS baseUrl, c.api_key AS apiKeyEnc,
  c.priority, c.enabled, c.timeout_ms AS timeoutMs, c.note,
  c.last_ok_at AS lastOkAt, c.last_error AS lastError, c.created_at AS createdAt`;

type ChannelRow = {
  id: string;
  name: string;
  baseUrl: string;
  apiKeyEnc: string;
  priority: number;
  enabled: number;
  timeoutMs: number;
  note: string;
  lastOkAt: number | null;
  lastError: string;
  createdAt: number;
  modelCount?: number;
  enabledModelCount?: number;
};

const maskStored = (stored: string) => {
  if (!stored) return "";
  // 加密后的值没有展示意义，统一显示成「已配置」
  return stored.startsWith("v1.") ? "已配置（加密存储）" : maskKey(stored);
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;

  const { results } = await env.DB.prepare(
    `SELECT ${CHANNEL_COLUMNS},
            (SELECT COUNT(*) FROM relay_model m WHERE m.channel_id = c.id) AS modelCount,
            (SELECT COUNT(*) FROM relay_model m WHERE m.channel_id = c.id AND m.enabled = 1) AS enabledModelCount
     FROM relay_channel c
     ORDER BY c.priority ASC, c.created_at ASC`,
  ).all<ChannelRow>();

  const channels = (results ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    apiKeyMasked: maskStored(row.apiKeyEnc ?? ""),
    hasKey: Boolean(row.apiKeyEnc),
    priority: row.priority,
    enabled: Boolean(row.enabled),
    timeoutMs: row.timeoutMs,
    note: row.note ?? "",
    lastOkAt: row.lastOkAt ?? null,
    lastError: row.lastError ?? "",
    createdAt: row.createdAt,
    modelCount: Number(row.modelCount ?? 0),
    enabledModelCount: Number(row.enabledModelCount ?? 0),
  }));

  const stats = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'ok' THEN micro_cost ELSE 0 END), 0) AS spentMicro,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN micro_cost ELSE 0 END), 0) AS todaySpentMicro
     FROM relay_usage_log`,
  )
    .bind(chinaDayStart())
    .first<{ total: number; spentMicro: number; todaySpentMicro: number }>();

  return json({
    channels,
    stats: {
      requests: Number(stats?.total ?? 0),
      spentPoints: Number(stats?.spentMicro ?? 0) / 10_000,
      todaySpentPoints: Number(stats?.todaySpentMicro ?? 0) / 10_000,
    },
  });
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const originError = checkOrigin(request);
  if (originError) return originError;
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;

  const input = await readJsonObject(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);

  const name = safeText(input.name, 60);
  const baseUrl = safeText(input.baseUrl, 300).replace(/\/+$/, "");
  const apiKey = safeText(input.apiKey, 400);
  const note = safeText(input.note, 300);

  if (!name) return json({ error: "请填写渠道名称。" }, 400);
  if (!/^https?:\/\/.+/i.test(baseUrl)) {
    return json({ error: "接入地址需要以 http(s):// 开头。" }, 400);
  }
  if (!apiKey) return json({ error: "请填写上游密钥。" }, 400);

  const id = crypto.randomUUID();
  const now = Date.now();
  const encrypted = await encryptSecret(env.BETTER_AUTH_SECRET, apiKey);

  await env.DB.prepare(
    `INSERT INTO relay_channel
      (id, name, base_url, api_key, priority, enabled, timeout_ms, note,
       last_ok_at, last_error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, NULL, '', ?, ?)`,
  )
    .bind(
      id,
      name,
      baseUrl,
      encrypted,
      Math.round(nonNegative(input.priority, 100)),
      Math.round(numberOr(input.timeoutMs, 120_000)),
      note,
      now,
      now,
    )
    .run();

  // 建完立刻探一次，密钥填错能当场发现（失败不阻塞创建）
  let probe = "";
  try {
    const response = await fetch(
      baseUrl.endsWith("/v1") ? `${baseUrl}/models` : `${baseUrl}/v1/models`,
      {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) probe = `密钥校验返回 HTTP ${response.status}`;
  } catch {
    probe = "暂时连不上上游，请检查地址与网络";
  }
  if (probe) {
    await env.DB.prepare("UPDATE relay_channel SET last_error = ? WHERE id = ?")
      .bind(probe, id)
      .run();
  }

  return json({ ok: true, id, probe }, 201);
};

export const onRequestPatch: PagesFunction<Env> = async ({ request, env }) => {
  const originError = checkOrigin(request);
  if (originError) return originError;
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;

  const input = await readJsonObject(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);
  const id = safeText(input.id, 80);
  if (!id) return json({ error: "缺少渠道 ID。" }, 400);

  const existing = await env.DB.prepare(
    "SELECT id FROM relay_channel WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string }>();
  if (!existing) return json({ error: "渠道不存在。" }, 404);

  const sets: string[] = [];
  const values: unknown[] = [];
  const push = (clause: string, value: unknown) => {
    sets.push(clause);
    values.push(value);
  };

  if (input.name !== undefined) {
    const name = safeText(input.name, 60);
    if (!name) return json({ error: "渠道名称不能为空。" }, 400);
    push("name = ?", name);
  }
  if (input.baseUrl !== undefined) {
    const baseUrl = safeText(input.baseUrl, 300).replace(/\/+$/, "");
    if (!/^https?:\/\/.+/i.test(baseUrl)) {
      return json({ error: "接入地址需要以 http(s):// 开头。" }, 400);
    }
    push("base_url = ?", baseUrl);
  }
  if (input.apiKey !== undefined) {
    const apiKey = safeText(input.apiKey, 400);
    // 留空表示保持原密钥不变，和生图后台的交互一致
    if (apiKey) {
      push("api_key = ?", await encryptSecret(env.BETTER_AUTH_SECRET, apiKey));
      push("last_error = ?", "");
    }
  }
  if (input.enabled !== undefined) push("enabled = ?", input.enabled ? 1 : 0);
  if (input.priority !== undefined) {
    push("priority = ?", Math.round(nonNegative(input.priority, 100)));
  }
  if (input.timeoutMs !== undefined) {
    push("timeout_ms = ?", Math.round(numberOr(input.timeoutMs, 120_000)));
  }
  if (input.note !== undefined) push("note = ?", safeText(input.note, 300));

  if (!sets.length) return json({ error: "没有需要更新的字段。" }, 400);

  push("updated_at = ?", Date.now());
  values.push(id);
  await env.DB.prepare(
    `UPDATE relay_channel SET ${sets.join(", ")} WHERE id = ?`,
  )
    .bind(...values)
    .run();

  return json({ ok: true });
};

export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const originError = checkOrigin(request);
  if (originError) return originError;
  const authorized = await authorizeAdmin(request, env);
  if (!authorized.ok) return authorized.response;

  const url = new URL(request.url);
  const input = await readJsonObject(request);
  const id = safeText(url.searchParams.get("id") ?? input?.id, 80);
  if (!id) return json({ error: "缺少渠道 ID。" }, 400);

  // 级联会连带删掉模型，正在被调用的渠道不要直接删，先停用
  await env.DB.prepare("DELETE FROM relay_channel WHERE id = ?").bind(id).run();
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
