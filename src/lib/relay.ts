/**
 * AI 中转站内核：密钥、定价、扣费、上游模型目录。
 *
 * 计费单位说明（这是整个模块最重要的一段）：
 *   - 积分（point_account.balance）是站内通用货币，1 积分 = 1 分钱 = 0.01 元。
 *   - 微积分（relay_account.micro_balance）只在中转站内部流通，1 积分 = 10000 微积分。
 *     引入它是为了能做「1 积分 = 0.01 元」这个粒度以下的小额扣费，
 *     否则一次 2000 tokens 的对话折算下来不到 1 积分，整数记账会直接归零、白送。
 *   - 单价统一填「元 / 百万 tokens」。于是成本（微积分）恰好等于 tokens × 单价，
 *     因为 1 微积分 = 0.000001 元，与 100 万 tokens 的分母正好抵消，不用来回换算。
 *
 * 资金链路：积分 --划转(1:10000)--> 微积分 --预扣--> 结算(多退少补)。
 */

export const MICRO_PER_POINT = 10_000;
/** 1 元 = 100 分 = 1_000_000 微积分 */
export const MICRO_PER_YUAN = 1_000_000;
/** 单次预扣不足时，一次至少划转这么多积分，避免每请求都去动积分账户 */
export const MIN_TOPUP_POINTS = 1;
/** 估算 1 token 大致对应几个字符（中英混排取中间值） */
const CHARS_PER_TOKEN = 3;
/** 上游在途请求超过这个时长还没结算，视为中断并退回预扣 */
const STALE_RUNNING_MS = 15 * 60 * 1000;

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

export const safeText = (value: unknown, maximum: number) =>
  typeof value === "string" ? value.trim().slice(0, maximum) : "";

/** 北京时间当天零点，按毫秒时间戳返回（D1 里 created_at 是毫秒） */
export function chinaDayStart(now = Date.now()) {
  const offset = 8 * 60 * 60 * 1000;
  return Math.floor((now + offset) / 86_400_000) * 86_400_000 - offset;
}

export async function sha256Hex(input: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** 生成 sk- 开头的密钥：只在这一刻能看到明文，库里只留 hash */
export function generateRelayKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const body = Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sk-${body}`;
}

export function maskKey(key: string) {
  if (key.length <= 12) return `${key.slice(0, 4)}****`;
  return `${key.slice(0, 7)}...${key.slice(-4)}`;
}

const toBase64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes));

const fromBase64 = (value: string) =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function deriveAesKey(secret: string) {
  const material = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`relay-station:${secret}`),
  );
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * 上游密钥落库前加密。格式 `v1.<iv>.<密文>`；
 * 没有配置 BETTER_AUTH_SECRET 时退化为明文（本地开发），读取端两种都能认。
 */
export async function encryptSecret(secret: string | undefined, plain: string) {
  if (!plain) return "";
  if (!secret) return plain;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(secret);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plain),
  );
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(cipher))}`;
}

export async function decryptSecret(secret: string | undefined, stored: string) {
  if (!stored) return "";
  if (!stored.startsWith("v1.")) return stored;
  if (!secret) return "";
  const [, ivPart, cipherPart] = stored.split(".");
  if (!ivPart || !cipherPart) return "";
  try {
    const key = await deriveAesKey(secret);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(ivPart) },
      key,
      fromBase64(cipherPart),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return "";
  }
}

export interface RelayChannel {
  id: string;
  name: string;
  baseUrl: string;
  apiKeyEnc: string;
  priority: number;
  enabled: boolean;
  timeoutMs: number;
  note: string;
  lastOkAt: number | null;
  lastError: string;
}

export interface RelayModelRow {
  id: string;
  channelId: string;
  modelId: string;
  publicName: string;
  inputPrice: number;
  outputPrice: number;
  modelRatio: number;
  enabled: boolean;
  contextLength: number;
  capabilities: string;
  sortOrder: number;
  /** 缓存价：留 0 表示按输入价结算 */
  cacheReadPrice?: number;
  cacheWritePrice?: number;
}

const CHANNEL_SELECT = `SELECT id, name, base_url AS baseUrl, api_key AS apiKeyEnc,
  priority, enabled, timeout_ms AS timeoutMs, note,
  last_ok_at AS lastOkAt, last_error AS lastError
  FROM relay_channel`;

const MODEL_SELECT = `SELECT id, channel_id AS channelId, model_id AS modelId,
  public_name AS publicName, input_price AS inputPrice, output_price AS outputPrice,
  model_ratio AS modelRatio, enabled, context_length AS contextLength,
  capabilities, sort_order AS sortOrder
  FROM relay_model`;

export async function listChannels(db: D1Database) {
  const { results } = await db
    .prepare(`${CHANNEL_SELECT} ORDER BY priority ASC, created_at ASC`)
    .all<RelayChannel>();
  return results ?? [];
}

export async function getChannel(db: D1Database, id: string) {
  return db
    .prepare(`${CHANNEL_SELECT} WHERE id = ?`)
    .bind(id)
    .first<RelayChannel>();
}

/**
 * 按对外模型名找模型 + 渠道。对外名优先用 public_name，留空时退回上游 model_id。
 * 只认启用的模型与启用的渠道。
 */
export async function resolveRelayModel(db: D1Database, name: string) {
  const row = await db
    .prepare(
      `SELECT m.id, m.channel_id AS channelId, m.model_id AS modelId,
              m.public_name AS publicName, m.input_price AS inputPrice,
              m.output_price AS outputPrice, m.model_ratio AS modelRatio,
              m.enabled, m.context_length AS contextLength,
              m.capabilities, m.sort_order AS sortOrder,
              m.price_cache_read AS cacheReadPrice,
              m.price_cache_write AS cacheWritePrice
       FROM relay_model m
       JOIN relay_channel c ON c.id = m.channel_id
       WHERE (m.public_name = ? OR (m.public_name = '' AND m.model_id = ?))
         AND m.enabled = 1 AND c.enabled = 1
       ORDER BY c.priority ASC
       LIMIT 1`,
    )
    .bind(name, name)
    .first<RelayModelRow>();
  if (!row) return null;
  const channel = await getChannel(db, row.channelId);
  if (!channel) return null;
  return { model: row, channel };
}

export async function listPublicModels(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT m.model_id AS modelId, m.public_name AS publicName,
              m.context_length AS contextLength, m.capabilities, m.sort_order AS sortOrder
       FROM relay_model m
       JOIN relay_channel c ON c.id = m.channel_id
       WHERE m.enabled = 1 AND c.enabled = 1
       ORDER BY m.sort_order ASC, m.model_id ASC`,
    )
    .all<{
      modelId: string;
      publicName: string;
      contextLength: number;
      capabilities: string;
      sortOrder: number;
    }>();
  return results ?? [];
}

export interface RelayAuth {
  keyId: string;
  userId: string;
  userName: string;
  groupRatio: number;
  dailyLimitMicro: number;
  keyPrefix: string;
}

/** 从 Authorization: Bearer sk-xxx 解析出密钥归属，同时校验状态与过期 */
export async function authenticateRelayKey(
  db: D1Database,
  request: Request,
): Promise<{ auth: RelayAuth } | { error: string; status: number }> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    return { error: "缺少 API 密钥（Authorization: Bearer sk-...）", status: 401 };
  }
  const raw = match[1].trim();
  if (!raw.startsWith("sk-") || raw.length < 20) {
    return { error: "API 密钥格式无效。", status: 401 };
  }
  const hash = await sha256Hex(raw);
  const row = await db
    .prepare(
      `SELECT k.id AS keyId, k.user_id AS userId, k.group_ratio AS groupRatio,
              k.daily_limit_micro AS dailyLimitMicro, k.status AS status,
              k.expires_at AS expiresAt, k.key_prefix AS keyPrefix,
              u.name AS userName
       FROM relay_api_key k
       JOIN user u ON u.id = k.user_id
       WHERE k.key_hash = ?`,
    )
    .bind(hash)
    .first<{
      keyId: string;
      userId: string;
      groupRatio: number;
      dailyLimitMicro: number;
      status: string;
      expiresAt: number | null;
      keyPrefix: string;
      userName: string;
    }>();

  if (!row) return { error: "API 密钥无效。", status: 401 };
  if (row.status !== "active") {
    return { error: "该 API 密钥已被停用。", status: 403 };
  }
  if (row.expiresAt && row.expiresAt <= Date.now()) {
    return { error: "该 API 密钥已过期。", status: 403 };
  }
  return {
    auth: {
      keyId: row.keyId,
      userId: row.userId,
      userName: row.userName ?? "",
      groupRatio: Number(row.groupRatio ?? 1) || 1,
      dailyLimitMicro: Number(row.dailyLimitMicro ?? 0),
      keyPrefix: row.keyPrefix,
    },
  };
}

export async function readRelayBalance(db: D1Database, userId: string) {
  const row = await db
    .prepare(
      "SELECT micro_balance AS microBalance, total_spent_micro AS totalSpent FROM relay_account WHERE user_id = ?",
    )
    .bind(userId)
    .first<{ microBalance: number; totalSpent: number }>();
  return {
    microBalance: Number(row?.microBalance ?? 0),
    totalSpent: Number(row?.totalSpent ?? 0),
  };
}

export async function dailySpentMicro(db: D1Database, keyId: string) {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(micro_cost), 0) AS spent
       FROM relay_usage_log
       WHERE key_id = ? AND created_at >= ? AND status IN ('ok', 'running')`,
    )
    .bind(keyId, chinaDayStart())
    .first<{ spent: number }>();
  return Number(row?.spent ?? 0);
}

/**
 * 把积分划成微积分，直到够付 needMicro。返回划转后的余额。
 * 扣积分与加微积分分两步做，任一步失败都会回滚，和生图模块保持同一套写法。
 */
export async function ensureRelayBalance(
  db: D1Database,
  userId: string,
  needMicro: number,
) {
  const now = Date.now();
  await db
    .prepare(
      `INSERT OR IGNORE INTO relay_account (user_id, micro_balance, total_spent_micro, updated_at)
       VALUES (?, 0, 0, ?)`,
    )
    .bind(userId, now)
    .run();

  const account = await db
    .prepare("SELECT micro_balance AS microBalance FROM relay_account WHERE user_id = ?")
    .bind(userId)
    .first<{ microBalance: number }>();
  const current = Number(account?.microBalance ?? 0);
  if (current >= needMicro) return current;

  const points = Math.max(
    MIN_TOPUP_POINTS,
    Math.ceil((needMicro - current) / MICRO_PER_POINT),
  );
  const deducted = await db
    .prepare(
      `UPDATE point_account
       SET balance = balance - ?, updated_at = ?
       WHERE user_id = ? AND balance >= ?
       RETURNING balance`,
    )
    .bind(points, now, userId, points)
    .first<{ balance: number }>();

  if (!deducted) {
    throw new RelayBalanceError(
      `余额不足：本次需要约 ${(needMicro / MICRO_PER_POINT).toFixed(2)} 积分，请先充值。`,
      current,
    );
  }

  const added = points * MICRO_PER_POINT;
  const updated = await db
    .prepare(
      `UPDATE relay_account
       SET micro_balance = micro_balance + ?, updated_at = ?
       WHERE user_id = ?
       RETURNING micro_balance`,
    )
    .bind(added, now, userId)
    .first<{ micro_balance: number }>();

  if (!updated) {
    await db
      .prepare("UPDATE point_account SET balance = balance + ?, updated_at = ? WHERE user_id = ?")
      .bind(points, Date.now(), userId)
      .run();
    throw new RelayBalanceError("余额划转失败，请稍后重试。", current);
  }

  try {
    await db
      .prepare(
        `INSERT INTO point_transaction
          (id, user_id, amount, type, description, reference_id, balance_after, created_at)
         VALUES (?, ?, ?, 'relay_topup', ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        userId,
        -points,
        `划转至 AI 接口余额（${points} 积分）`,
        `relay:topup:${crypto.randomUUID()}`,
        deducted.balance,
        now,
      )
      .run();
  } catch {
    // 流水写入失败不影响余额本身，账目仍以两个余额表为准
  }

  return Number(updated.micro_balance);
}

export class RelayBalanceError extends Error {
  status = 402;
  balance: number;
  constructor(message: string, balance: number) {
    super(message);
    this.balance = balance;
  }
}

/** 预扣：先按上限冻结，结算时多退少补 */
export async function reserveMicro(
  db: D1Database,
  userId: string,
  micro: number,
) {
  await ensureRelayBalance(db, userId, micro);
  const now = Date.now();
  const row = await db
    .prepare(
      `UPDATE relay_account
       SET micro_balance = micro_balance - ?, updated_at = ?
       WHERE user_id = ? AND micro_balance >= ?
       RETURNING micro_balance`,
    )
    .bind(micro, now, userId, micro)
    .first<{ micro_balance: number }>();
  if (!row) {
    throw new RelayBalanceError("余额不足，请先充值。", 0);
  }
  return Number(row.micro_balance);
}

async function addMicro(db: D1Database, userId: string, delta: number) {
  if (!delta) return;
  await db
    .prepare(
      `UPDATE relay_account
       SET micro_balance = micro_balance + ?, updated_at = ?
       WHERE user_id = ?`,
    )
    .bind(delta, Date.now(), userId)
    .run();
}

export interface SettleInput {
  logId: string;
  userId: string;
  reservedMicro: number;
  actualMicro: number;
  promptTokens: number;
  completionTokens: number;
  status: "ok" | "error";
  httpStatus: number;
  latencyMs: number;
  isStream: boolean;
  errorMessage?: string;
}

/**
 * 结算：按实际用量把多扣的退回去，超出的再补扣（补扣失败不阻断响应）。
 * 同时把预扣时插入的 running 日志改成终态。
 */
export async function settleUsage(db: D1Database, input: SettleInput) {
  const now = Date.now();
  const delta = input.reservedMicro - input.actualMicro;
  const updated = await db
    .prepare(
      `UPDATE relay_usage_log
       SET status = ?, prompt_tokens = ?, completion_tokens = ?, micro_cost = ?,
           http_status = ?, latency_ms = ?, is_stream = ?, error_message = ?
       WHERE id = ? AND status = 'running'`,
    )
    .bind(
      input.status,
      input.promptTokens,
      input.completionTokens,
      Math.max(0, input.actualMicro),
      input.httpStatus,
      input.latencyMs,
      input.isStream ? 1 : 0,
      input.errorMessage ?? "",
      input.logId,
    )
    .run();
  // 已经被别的路径结算过（例如中断清扫），不要再动余额
  if (!updated.meta.changes) return;

  if (delta > 0) {
    await addMicro(db, input.userId, delta);
  } else if (delta < 0) {
    const extra = -delta;
    const row = await db
      .prepare(
        `UPDATE relay_account
         SET micro_balance = micro_balance - ?, updated_at = ?
         WHERE user_id = ? AND micro_balance >= ?
         RETURNING micro_balance`,
      )
      .bind(extra, now, input.userId, extra)
      .first<{ micro_balance: number }>();
    if (!row) {
      // 余额不够补扣：把这条记为欠费，方便后台对账
      await db
        .prepare(
          `UPDATE relay_usage_log
           SET error_message = CASE WHEN error_message = '' THEN '超额部分未能扣费' ELSE error_message END
           WHERE id = ?`,
        )
        .bind(input.logId)
        .run();
    }
  }

  if (input.actualMicro > 0) {
    await db
      .prepare(
        `UPDATE relay_account
         SET total_spent_micro = total_spent_micro + ?, updated_at = ?
         WHERE user_id = ?`,
      )
      .bind(input.actualMicro, now, input.userId)
      .run();
  }
}

/**
 * 中断清扫：客户端中途断开时流式回调不会再执行，预扣的钱会永久卡住。
 * Pages Functions 没有 cron，只能在每次请求入口顺手扫一遍自己的旧记录。
 */
export async function sweepInterrupted(
  db: D1Database,
  userId: string,
) {
  const deadline = Date.now() - STALE_RUNNING_MS;
  const { results } = await db
    .prepare(
      `SELECT id, micro_cost AS microCost FROM relay_usage_log
       WHERE user_id = ? AND status = 'running' AND created_at < ?
       LIMIT 20`,
    )
    .bind(userId, deadline)
    .all<{ id: string; microCost: number }>();
  if (!results?.length) return;

  for (const row of results) {
    const updated = await db
      .prepare(
        `UPDATE relay_usage_log
         SET status = 'interrupted', error_message = '连接中断，未取得用量'
         WHERE id = ? AND status = 'running'`,
      )
      .bind(row.id)
      .run();
    if (!updated.meta.changes) continue;
    await addMicro(db, userId, Number(row.microCost ?? 0));
  }
}

/** 预估一次调用的最高花费（微积分），用于预扣 */
export function estimateMicroCost(args: {
  promptChars: number;
  maxTokens: number;
  inputPrice: number;
  outputPrice: number;
  modelRatio: number;
  groupRatio: number;
}) {
  const promptTokens = Math.max(1, Math.ceil(args.promptChars / CHARS_PER_TOKEN));
  const raw =
    (promptTokens * args.inputPrice + args.maxTokens * args.outputPrice) *
    args.modelRatio *
    args.groupRatio;
  return Math.max(1, Math.ceil(raw));
}

/**
 * 实际花费（微积分）：单价是元/百万 tokens，所以 tokens × 单价 就是微积分。
 * 缓存命中部分按缓存价结算（未配置缓存价时回退输入价），
 * cachedReadTokens / cacheWriteTokens 都必须落在 promptTokens 之内，超出部分忽略。
 */
export function actualMicroCost(args: {
  promptTokens: number;
  completionTokens: number;
  inputPrice: number;
  outputPrice: number;
  modelRatio: number;
  groupRatio: number;
  cachedReadTokens?: number;
  cacheWriteTokens?: number;
  cacheReadPrice?: number;
  cacheWritePrice?: number;
}) {
  const promptTokens = Math.max(0, args.promptTokens);
  const cachedRead = Math.min(promptTokens, Math.max(0, args.cachedReadTokens ?? 0));
  const cacheWrite = Math.min(
    promptTokens - cachedRead,
    Math.max(0, args.cacheWriteTokens ?? 0),
  );
  const plainPrompt = promptTokens - cachedRead - cacheWrite;

  const readPrice =
    args.cacheReadPrice && args.cacheReadPrice > 0 ? args.cacheReadPrice : args.inputPrice;
  const writePrice =
    args.cacheWritePrice && args.cacheWritePrice > 0 ? args.cacheWritePrice : args.inputPrice;

  const raw =
    (plainPrompt * args.inputPrice +
      cachedRead * readPrice +
      cacheWrite * writePrice +
      Math.max(0, args.completionTokens) * args.outputPrice) *
    args.modelRatio *
    args.groupRatio;
  return Math.max(0, Math.ceil(raw));
}

export function formatMicro(micro: number) {
  return (micro / MICRO_PER_POINT).toFixed(4);
}
