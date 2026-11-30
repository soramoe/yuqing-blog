import type { PagesFunction } from "@cloudflare/workers-types";
import {
  actualMicroCost,
  authenticateRelayKey,
  chinaDayStart,
  dailySpentMicro,
  decryptSecret,
  estimateMicroCost,
  json,
  keyAllowsModel,
  listPublicModels,
  MICRO_PER_POINT,
  readRelayBalance,
  readRelaySetting,
  RelayBalanceError,
  reserveMicro,
  resolveRelayModel,
  settleUsage,
  splitRules,
  sweepInterrupted,
} from "../../src/lib/relay";

/**
 * OpenAI 兼容中转入口。
 *
 * 设计要点：
 * 1. 只放行白名单端点，不把任意路径裸转发给上游，避免被当成开放代理刷爆。
 * 2. 先按 max_tokens 预扣，拿到真实 usage 后多退少补；流式必须注入
 *    stream_options.include_usage，否则上游不回 usage，这次调用就等于白送。
 * 3. SSE 透传时要剔掉 content-encoding / content-length 等逐跳头，
 *    原样抄回去浏览器会解不出来。
 */

const ALLOWED_PATHS = new Set([
  "/chat/completions",
  "/completions",
  "/embeddings",
]);

/** 预扣用的输出上限：用户写 100 万也只按这个数先冻结，结算按真实用量来 */
const RESERVE_MAX_OUTPUT = 16_384;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

const withCors = (response: Response) => {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    headers,
  });
};

/** OpenAI 风格的错误体，方便各种 SDK 直接抛出可读信息 */
const oaiError = (
  message: string,
  status: number,
  type = "invalid_request_error",
  code?: string,
) =>
  withCors(
    json(
      {
        error: {
          message,
          type,
          code: code ?? null,
        },
      },
      status,
    ),
  );

const normalizeBase = (baseUrl: string) => baseUrl.replace(/\/+$/, "");

const buildUpstreamUrl = (baseUrl: string, path: string) => {
  const base = normalizeBase(baseUrl);
  return base.endsWith("/v1") ? `${base}${path}` : `${base}/v1${path}`;
};

/** 从 SSE 文本里取最后一个 usage 对象（允许里面有嵌套的大括号） */
function findLastUsage(text: string): Record<string, number> | null {
  let index = text.lastIndexOf('"usage"');
  while (index !== -1) {
    const braceStart = text.indexOf("{", index);
    if (braceStart === -1) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = braceStart; i < text.length; i += 1) {
      const char = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        continue;
      }
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(text.slice(braceStart, i + 1)) as Record<
              string,
              number
            >;
            if (typeof parsed.prompt_tokens === "number") return parsed;
          } catch {
            // 片段不完整就继续找前一个
          }
          break;
        }
      }
    }
    index = text.lastIndexOf('"usage"', index - 1);
  }
  return null;
}

const readTokens = (
  usage: Record<string, number> | null,
  fallbackPrompt: number,
  fallbackCompletion: number,
) => ({
  promptTokens: Math.max(0, Math.round(Number(usage?.prompt_tokens ?? fallbackPrompt))),
  completionTokens: Math.max(
    0,
    Math.round(Number(usage?.completion_tokens ?? fallbackCompletion)),
  ),
});

/**
 * 缓存命中/写入的 token 数。OpenAI 放在 prompt_tokens_details.cached_tokens，
 * Anthropic 系走 cache_read_input_tokens / cache_creation_input_tokens，两个都认。
 */
const readCacheTokens = (usage: Record<string, unknown> | null) => {
  const details = (usage?.prompt_tokens_details ?? null) as Record<string, unknown> | null;
  const num = (value: unknown) => {
    const parsed = Number(value ?? 0);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
  };
  return {
    cachedReadTokens: Math.max(
      num(details?.cached_tokens),
      num(usage?.cache_read_input_tokens),
    ),
    cacheWriteTokens: num(usage?.cache_creation_input_tokens),
  };
};

type RelayContext = Parameters<PagesFunction<Env, "path">>[0];

/** GET /v1/models */
async function handleModels(env: Env, context: RelayContext) {
  const auth = await authenticateRelayKey(env.DB, context.request);
  if ("error" in auth)
    return oaiError(auth.error, auth.status, "authentication_error", auth.code);
  const models = await listPublicModels(env.DB);
  const created = Math.floor(Date.now() / 1000);
  return withCors(
    json({
      object: "list",
      data: models
        .filter((m) =>
          keyAllowsModel(auth.auth.allowedModels, [m.publicName, m.modelId]),
        )
        .map((m) => ({
          id: m.publicName || m.modelId,
          object: "model",
          created,
          owned_by: "yuqing",
          context_length: m.contextLength || undefined,
          capabilities: m.capabilities || undefined,
        })),
    }),
  );
}

/**
 * GET /v1/quota
 * 用密钥自查额度。默认关闭——开了才允许，避免一枚只读脚本的 key 也能看到余额。
 */
async function handleQuota(env: Env, context: RelayContext) {
  const auth = await authenticateRelayKey(env.DB, context.request);
  if ("error" in auth)
    return oaiError(auth.error, auth.status, "authentication_error", auth.code);
  const { userId, keyPrefix, allowQuotaQuery, allowedModels, expiresAt } = auth.auth;
  if (!allowQuotaQuery) {
    return oaiError(
      "该密钥未开启额度查询权限。",
      403,
      "permission_error",
      "quota_query_disabled",
    );
  }

  const [balance, summary] = await Promise.all([
    readRelayBalance(env.DB, userId),
    env.DB.prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN created_at >= ? THEN micro_cost ELSE 0 END), 0) AS todayMicro
       FROM relay_usage_log WHERE user_id = ?`,
    )
      .bind(chinaDayStart(), userId)
      .first<{ requests: number; todayMicro: number }>(),
  ]);

  const round = (value: number) => Math.round(value * 10_000) / 10_000;
  return withCors(
    json({
      object: "quota",
      key_prefix: keyPrefix,
      balance_points: round(balance.microBalance / MICRO_PER_POINT),
      used_points: round(balance.totalSpent / MICRO_PER_POINT),
      today_points: round(Number(summary?.todayMicro ?? 0) / MICRO_PER_POINT),
      total_requests: Number(summary?.requests ?? 0),
      allowed_models: splitRules(allowedModels),
      expires_at: expiresAt,
    }),
  );
}

/** POST /v1/chat/completions | /v1/completions | /v1/embeddings */
async function handleCompletion(
  env: Env,
  context: RelayContext,
  path: string,
) {
  const { request } = context;
  const startedAt = Date.now();

  const auth = await authenticateRelayKey(env.DB, request);
  if ("error" in auth) {
    return oaiError(auth.error, auth.status, "authentication_error", auth.code);
  }
  const { keyId, userId, groupRatio, dailyLimitMicro } = auth.auth;

  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return oaiError("请求体必须是 JSON 对象。", 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return oaiError("请求体不是合法 JSON。", 400);
  }

  const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
  if (!requestedModel) return oaiError("缺少 model 参数。", 400);

  const resolved = await resolveRelayModel(env.DB, requestedModel);
  if (!resolved) {
    return oaiError(
      `模型 ${requestedModel} 不存在或未开放。`,
      404,
      "invalid_request_error",
      "model_not_found",
    );
  }
  const { model, channel } = resolved;

  // 密钥级模型白名单：限定用途的 key 拿到别的模型名也调不动
  if (!keyAllowsModel(auth.auth.allowedModels, [model.publicName, model.modelId])) {
    return oaiError(
      `该密钥不允许调用 ${requestedModel}。`,
      403,
      "permission_error",
      "model_not_allowed",
    );
  }

  const upstreamKey = await decryptSecret(env.BETTER_AUTH_SECRET, channel.apiKeyEnc);
  if (!upstreamKey) {
    return oaiError("该模型的上游渠道未配置密钥。", 503, "api_error", "channel_unavailable");
  }

  // 顺手清掉自己上次被掐断的预扣，避免钱一直卡住
  await sweepInterrupted(env.DB, userId).catch(() => undefined);

  const isStream = Boolean(body.stream) && path !== "/embeddings";

  // 估算输入规模：整段 messages / input / prompt 的序列化长度最接近真实 token 量级
  const promptSource = body.messages ?? body.input ?? body.prompt ?? "";
  const promptChars =
    typeof promptSource === "string"
      ? promptSource.length
      : JSON.stringify(promptSource).length;

  const declaredMax = Number(
    body.max_completion_tokens ?? body.max_tokens ?? 1024,
  );
  const reserveOutput = Math.min(
    Number.isFinite(declaredMax) && declaredMax > 0 ? declaredMax : 1024,
    RESERVE_MAX_OUTPUT,
  );

  const reserve = estimateMicroCost({
    promptChars,
    maxTokens: reserveOutput,
    inputPrice: Number(model.inputPrice ?? 0),
    outputPrice: Number(model.outputPrice ?? 0),
    modelRatio: Number(model.modelRatio ?? 1) || 1,
    groupRatio,
  });

  if (dailyLimitMicro > 0) {
    const spent = await dailySpentMicro(env.DB, keyId);
    if (spent + reserve > dailyLimitMicro) {
      return oaiError(
        "该密钥今日额度已用完，请明天再试或申请提升额度。",
        429,
        "insufficient_quota",
        "daily_limit_exceeded",
      );
    }
  }

  let logId = "";
  try {
    await reserveMicro(env.DB, userId, reserve);
    logId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO relay_usage_log
        (id, user_id, key_id, channel_id, model, micro_cost, status, is_stream, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
    )
      .bind(
        logId,
        userId,
        keyId,
        channel.id,
        model.publicName || model.modelId,
        reserve,
        isStream ? 1 : 0,
        startedAt,
      )
      .run();
  } catch (error) {
    if (error instanceof RelayBalanceError) {
      return oaiError(error.message, 402, "insufficient_quota", "insufficient_balance");
    }
    return oaiError("计费失败，请稍后重试。", 500, "api_error");
  }

  // 流式必须让上游把 usage 一起回传
  if (isStream && path === "/chat/completions") {
    body.stream_options = {
      ...(typeof body.stream_options === "object" && body.stream_options
        ? (body.stream_options as Record<string, unknown>)
        : {}),
      include_usage: true,
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(5_000, Number(channel.timeoutMs) || 120_000),
  );
  const onClientGone = () => controller.abort();
  request.signal?.addEventListener?.("abort", onClientGone);

  let upstream: Response;
  try {
    upstream = await fetch(buildUpstreamUrl(channel.baseUrl, path), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstreamKey}`,
        "Content-Type": "application/json",
        Accept: isStream ? "text/event-stream" : "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timeout);
    request.signal?.removeEventListener?.("abort", onClientGone);
    await settleUsage(env.DB, {
      logId,
      userId,
      reservedMicro: reserve,
      actualMicro: 0,
      promptTokens: 0,
      completionTokens: 0,
      status: "error",
      httpStatus: 0,
      latencyMs: Date.now() - startedAt,
      isStream,
      errorMessage: "上游连接失败",
    }).catch(() => undefined);
    return oaiError("上游接口连接失败，请稍后重试。", 502, "api_error", "upstream_unreachable");
  }
  // 连上了就把超时撤掉，剩下的时间交给流式响应
  clearTimeout(timeout);

  const finish = async (args: {
    promptTokens: number;
    completionTokens: number;
    status: "ok" | "error";
    httpStatus: number;
    errorMessage?: string;
    cachedReadTokens?: number;
    cacheWriteTokens?: number;
  }) => {
    request.signal?.removeEventListener?.("abort", onClientGone);
    const actual = actualMicroCost({
      promptTokens: args.promptTokens,
      completionTokens: args.completionTokens,
      inputPrice: Number(model.inputPrice ?? 0),
      outputPrice: Number(model.outputPrice ?? 0),
      modelRatio: Number(model.modelRatio ?? 1) || 1,
      groupRatio,
      cachedReadTokens: args.cachedReadTokens ?? 0,
      cacheWriteTokens: args.cacheWriteTokens ?? 0,
      cacheReadPrice: Number(model.cacheReadPrice ?? 0),
      cacheWritePrice: Number(model.cacheWritePrice ?? 0),
    });
    await settleUsage(env.DB, {
      logId,
      userId,
      reservedMicro: reserve,
      actualMicro: actual,
      promptTokens: args.promptTokens,
      completionTokens: args.completionTokens,
      status: args.status,
      httpStatus: args.httpStatus,
      latencyMs: Date.now() - startedAt,
      isStream,
      errorMessage: args.errorMessage,
    }).catch(() => undefined);
    await env.DB.prepare(
      "UPDATE relay_api_key SET last_used_at = ? WHERE id = ?",
    )
      .bind(Date.now(), keyId)
      .run()
      .catch(() => undefined);
    if (args.status === "ok") {
      await env.DB.prepare(
        "UPDATE relay_channel SET last_ok_at = ?, last_error = '' WHERE id = ?",
      )
        .bind(Date.now(), channel.id)
        .run()
        .catch(() => undefined);
    } else if (args.errorMessage) {
      await env.DB.prepare(
        "UPDATE relay_channel SET last_error = ? WHERE id = ?",
      )
        .bind(args.errorMessage.slice(0, 200), channel.id)
        .run()
        .catch(() => undefined);
    }
  };

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => "");
    await finish({
      promptTokens: 0,
      completionTokens: 0,
      status: "error",
      httpStatus: upstream.status,
      errorMessage: `上游 HTTP ${upstream.status}`,
    });
    // 上游的错误体原样透出，保留它自己的 error.code
    const headers = new Headers(CORS_HEADERS);
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(detail || JSON.stringify({ error: { message: "上游调用失败" } }), {
      status: upstream.status,
      headers,
    });
  }

  if (!isStream) {
    const payload = (await upstream.json().catch(() => null)) as
      | (Record<string, unknown> & { usage?: Record<string, number> })
      | null;
    const usage = payload?.usage ?? null;
    const fallbackCompletion = Math.ceil(
      JSON.stringify(payload?.choices ?? payload?.data ?? "").length / 3,
    );
    const tokens = readTokens(
      usage as Record<string, number> | null,
      Math.ceil(promptChars / 3),
      fallbackCompletion,
    );
    await finish({
      promptTokens: tokens.promptTokens,
      completionTokens: tokens.completionTokens,
      status: "ok",
      httpStatus: upstream.status,
      ...readCacheTokens(usage as Record<string, unknown> | null),
    });
    const headers = new Headers(CORS_HEADERS);
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify(payload ?? {}), {
      status: upstream.status,
      headers,
    });
  }

  // 流式：原样转发，旁路嗅探最后一帧 usage
  const decoder = new TextDecoder();
  let scanned = "";
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      try {
        scanned += decoder.decode(chunk, { stream: true });
        // 只保留尾部，长回答不至于把内存吃满
        if (scanned.length > 262_144) scanned = scanned.slice(-131_072);
      } catch {
        // 解码失败不影响转发
      }
    },
    async flush() {
      const usage = findLastUsage(scanned);
      const tokens = readTokens(usage, Math.ceil(promptChars / 3), 0);
      const incomplete = !usage;
      await finish({
        promptTokens: tokens.promptTokens,
        completionTokens: tokens.completionTokens,
        status: "ok",
        httpStatus: upstream.status,
        errorMessage: incomplete ? "上游未返回 usage，按估算计费" : undefined,
        ...readCacheTokens(usage as Record<string, unknown> | null),
      });
    },
  });

  const headers = new Headers(CORS_HEADERS);
  headers.set("Content-Type", "text/event-stream; charset=utf-8");
  headers.set("Cache-Control", "no-cache, no-transform");
  headers.set("Connection", "keep-alive");
  headers.set("X-Accel-Buffering", "no");

  return new Response(upstream.body ? upstream.body.pipeThrough(transform) : null, {
    status: upstream.status,
    headers,
  });
}

export const onRequest: PagesFunction<Env, "path"> = async (context) => {
  const { request } = context;
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const raw = context.params.path;
  const segments = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const path = `/${segments.join("/")}`;

  try {
    // 总开关关掉后整站暂停：老密钥保留，重新开启即可继续用
    const setting = await readRelaySetting(context.env.DB);
    if (!setting.enabled) {
      return oaiError(setting.notice, 503, "service_unavailable", "relay_disabled");
    }

    if (path === "/models") {
      if (method !== "GET") {
        return oaiError("该端点只支持 GET。", 405, "invalid_request_error", "method_not_allowed");
      }
      return await handleModels(context.env, context);
    }

    if (path === "/quota") {
      if (method !== "GET") {
        return oaiError("该端点只支持 GET。", 405, "invalid_request_error", "method_not_allowed");
      }
      return await handleQuota(context.env, context);
    }

    if (ALLOWED_PATHS.has(path)) {
      if (method !== "POST") {
        return oaiError("该端点只支持 POST。", 405, "invalid_request_error", "method_not_allowed");
      }
      return await handleCompletion(context.env, context, path);
    }

    return oaiError(`不支持的端点：/v1${path}`, 404, "invalid_request_error", "unknown_endpoint");
  } catch (error) {
    console.error("relay error", error);
    return oaiError("中转服务内部异常。", 500, "api_error");
  }
};
