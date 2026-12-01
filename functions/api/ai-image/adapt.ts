import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";
import { getImageSettings } from "../../../src/lib/image-settings";
import { adaptImagePrompt } from "../../../src/lib/prompt-translate";
import { chinaDateKey } from "../../../src/lib/points";
import { MAX_PROMPT_CHARS } from "../../../src/lib/image-limits";

/** 每用户每天的改写次数上限（与翻译分开计数，落同一张表） */
const DAILY_ADAPT_LIMIT = 100;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const WINDOW_MS = 60_000;
const MAX_CALLS = 12;
const recent = new Map<string, number[]>();

const allow = (userId: string) => {
  const now = Date.now();
  const list = (recent.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= MAX_CALLS) {
    recent.set(userId, list);
    return false;
  }
  list.push(now);
  recent.set(userId, list);
  if (recent.size > 2000) {
    for (const [key, times] of recent) {
      if (!times.some((t) => now - t < WINDOW_MS)) recent.delete(key);
    }
  }
  return true;
};

// 按目标模型改写提示词：只服务生图页，不落持久缓存
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return json({ error: "请先登录后再改写提示词。" }, 401);
  }
  if (!allow(session.user.id)) {
    return json({ error: "改写太频繁，请等一分钟再试。" }, 429);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "参数格式无效。" }, 400);
  }
  const input =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const prompt =
    typeof input.prompt === "string"
      ? input.prompt.trim().slice(0, MAX_PROMPT_CHARS)
      : "";
  const providerId =
    typeof input.model === "string" ? input.model.trim().slice(0, 80) : "";
  if (prompt.length < 6) return json({ error: "提示词至少 6 个字。" }, 400);
  if (!providerId) return json({ error: "先选择一个模型。" }, 400);

  const provider = await env.DB.prepare(
    "SELECT id, adapter FROM image_provider WHERE id = ? AND enabled = 1",
  )
    .bind(providerId)
    .first<{ id: string; adapter: string }>();
  if (!provider) {
    return json({ error: "所选模型不存在或已停用。" }, 400);
  }

  const settings = await getImageSettings(env.DB);
  if (!settings.translateEnabled) {
    return json({ error: "站长暂时关闭了提示词增强。", code: "disabled" }, 503);
  }

  const quota = await env.DB.prepare(
    `INSERT INTO image_translate_usage (user_id, day, calls, updated_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(user_id, day) DO UPDATE SET
       calls = image_translate_usage.calls + 1,
       updated_at = excluded.updated_at
     WHERE image_translate_usage.calls < ?
     RETURNING calls`,
  )
    .bind(session.user.id, chinaDateKey(), Date.now(), DAILY_ADAPT_LIMIT)
    .first<{ calls: number }>();
  if (!quota) {
    return json(
      { error: `今天的改写次数已用完（每天 ${DAILY_ADAPT_LIMIT} 次），可直接用原文生成。` },
      429,
    );
  }

  const started = Date.now();
  const result = await adaptImagePrompt(env, prompt, provider.adapter, {
    timeoutMs: 10_000,
  });
  if (!result.prompt) {
    return json({ error: "改写失败，可直接用原文生成。" }, 502);
  }
  return json({
    prompt: result.prompt,
    engine: result.engine,
    adapter: provider.adapter,
    ms: Math.max(Date.now() - started, result.elapsedMs),
  });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
};
