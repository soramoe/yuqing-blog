import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";
import { getImageSettings } from "../../../src/lib/image-settings";
import {
  translateImagePrompt,
  type PromptStyle,
} from "../../../src/lib/prompt-translate";
import { chinaDateKey } from "../../../src/lib/points";
import { MAX_PROMPT_CHARS } from "../../../src/lib/image-limits";

/** 每用户每天的翻译次数上限（跨实例、落 D1） */
const DAILY_TRANSLATE_LIMIT = 200;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

// 单实例内存限流：够挡住脚本刷接口，跨实例不精确但不需要建表
const WINDOW_MS = 60_000;
const MAX_CALLS = 20;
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

// 提示词翻译：只服务生图页，不在服务端做持久缓存
export const onRequestPost: PagesFunction<Env> = async ({
  request,
  env,
}) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return json({ error: "请先登录后再翻译提示词。" }, 401);
  }

  if (!allow(session.user.id)) {
    return json({ error: "翻译太频繁，请等一分钟再试。" }, 429);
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
  if (prompt.length < 6) {
    return json({ error: "提示词至少 6 个字。" }, 400);
  }
  const style: PromptStyle = input.style === "keywords" ? "keywords" : "natural";

  const settings = await getImageSettings(env.DB);
  if (!settings.translateEnabled) {
    return json({ error: "站长暂时关闭了提示词翻译。", code: "disabled" }, 503);
  }

  // 跨实例日限额：内存限流只挡瞬时爆发，多实例就是多份额度，
  // 而每次翻译都是真实的 neurons 成本，必须落表计数。
  const quota = await env.DB.prepare(
    `INSERT INTO image_translate_usage (user_id, day, calls, updated_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(user_id, day) DO UPDATE SET
       calls = image_translate_usage.calls + 1,
       updated_at = excluded.updated_at
     WHERE image_translate_usage.calls < ?
     RETURNING calls`,
  )
    .bind(session.user.id, chinaDateKey(), Date.now(), DAILY_TRANSLATE_LIMIT)
    .first<{ calls: number }>();
  if (!quota) {
    return json(
      { error: `今天的翻译次数已用完（每天 ${DAILY_TRANSLATE_LIMIT} 次），可直接用原文生成。` },
      429,
    );
  }

  // 这张表按「每人每天一行」增长，没有 cron，用 2% 的请求顺手清 14 天前的行
  if (Math.random() < 0.02) {
    try {
      await env.DB.prepare(
        "DELETE FROM image_translate_usage WHERE day < date('now', '-14 days')",
      ).run();
    } catch {
      // 清理失败不影响本次翻译
    }
  }

  const result = await translateImagePrompt(env, prompt, {
    style,
    timeoutMs: 15_000,
  });

  if (!result.english) {
    return json(
      {
        english: "",
        engine: result.engine,
        reason: result.reason,
        ms: result.elapsedMs,
        error:
          result.reason === "not-cjk"
            ? "提示词已经是英文，无需翻译。"
            : "翻译服务暂时不可用，可以直接使用原文生成。",
      },
      200,
    );
  }

  return json({
    english: result.english,
    engine: result.engine,
    style,
    ms: result.elapsedMs,
  });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
};
