/**
 * 邀请制注册：注册码、门禁 ticket、UID 分配。
 *
 * 设计要点：
 * 1. 注册码是唯一注册门槛。邮箱和 GitHub 两条路都要先拿到 ticket 才能建号，
 *    拦截点在 auth.ts 的 databaseHooks.user.create.before。
 * 2. ticket 是 HMAC 签名的短时凭证，存在独立 cookie 里。
 *    它只代表「这个浏览器验过码」，不代表码已被消耗 —— 真正的消耗发生在
 *    建号成功的那一刻（user.create.after），这样老 GitHub 用户填了码也不会白白用掉。
 * 3. UID 与 better-auth 的 user 表解耦，单独放 user_profile，避免改动 auth schema。
 *    站长 1，老用户 2 起，新用户从 201 起。
 * 4. 「限时开放注册」是邀请制的例外：open_until 未过期时临时免码，
 *    过期即自动恢复验码，不需要定时任务。
 */

export const INVITE_TICKET_COOKIE = "yq-invite-pass";

/** ticket 有效期：GitHub 授权往返 + 用户操作，30 分钟足够 */
export const TICKET_TTL_MS = 30 * 60 * 1000;

/** 管理员默认 UID */
export const UID_OWNER = 1;

/** 老用户可分配的 UID 上限，超过后顺延到 201 之后 */
export const UID_RESERVED_END = 200;

/** 新注册用户的 UID 起点 */
export const UID_FIRST_NEW = 201;

/** 限时开放注册最多可设置的天数 */
export const OPEN_REGISTRATION_MAX_DAYS = 365;

/** 一天的毫秒数 */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** 生成注册码用的字母表，去掉 0/O/1/I/L 等易混淆字符 */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

const CODE_LENGTH = 8;

export interface InviteSetting {
  enabled: boolean;
  defaultPoints: number;
  noticeTitle: string;
  noticeBody: string;
  /**
   * 登录页「获取注册码」按钮的跳转地址。空串 = 不显示按钮。
   * 只接受 http(s) 绝对地址或站内 / 开头路径，见 normalizeGetCodeUrl()。
   */
  getCodeUrl: string;
  /**
   * 限时开放注册的截止时间戳（毫秒）。
   * 0 表示没有开启；大于 0 时只有还在未来才算「开放中」。
   */
  openUntil: number;
  updatedAt: number;
}

export interface InviteCodeRecord {
  id: string;
  codeKey: string;
  note: string;
  points: number;
  maxUses: number;
  usedCount: number;
  active: boolean;
  ownerUserId: string | null;
  expiresAt: number | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface InviteRedemptionItem {
  id: string;
  codeId: string;
  codeKey: string;
  note: string;
  userId: string;
  uid: number | null;
  userName: string;
  userEmail: string;
  amount: number;
  channel: string;
  usedAt: number;
}

export type InviteVerifyFailure =
  | "not_found"
  | "inactive"
  | "expired"
  | "exhausted";

const DEFAULT_SETTING: InviteSetting = {
  enabled: false,
  defaultPoints: 0,
  noticeTitle: "",
  noticeBody: "",
  getCodeUrl: "",
  openUntil: 0,
  updatedAt: 0,
};

/** 归一化：全角转半角、去掉所有非字母数字、转大写。允许用户带空格和连字符 */
export function normalizeInviteCode(raw: string) {
  return raw
    .normalize("NFKC")
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase();
}

/** 展示用：按 4 位分组，如 ABCD-EFGH */
export function formatInviteCode(codeKey: string) {
  const chunks = codeKey.match(/.{1,4}/g) ?? [codeKey];
  return chunks.join("-");
}

export function isValidInviteCodeShape(raw: string) {
  const normalized = normalizeInviteCode(raw);
  return normalized.length >= 6 && normalized.length <= 32;
}

/** 生成一枚新的注册码（不含连字符，由 formatInviteCode 负责展示） */
export function generateInviteCode() {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) {
    out += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return out;
}

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importHmacKey(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/**
 * 签发门禁 ticket。payload 为 `<codeId>.<expiresAt>`。
 */
export async function signInviteTicket(
  secret: string,
  codeId: string,
  now = Date.now(),
) {
  const expiresAt = now + TICKET_TTL_MS;
  const payload = `${codeId}.${expiresAt}`;
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return {
    ticket: `${toBase64Url(new TextEncoder().encode(payload))}.${toBase64Url(new Uint8Array(signature))}`,
    expiresAt,
  };
}

/**
 * 校验 ticket。返回 codeId，无效或过期返回 null。
 */
export async function verifyInviteTicket(
  secret: string,
  ticket: string,
  now = Date.now(),
) {
  if (!secret || !ticket) return null;
  const parts = ticket.split(".");
  if (parts.length !== 2) return null;

  let payload: string;
  try {
    payload = new TextDecoder().decode(fromBase64Url(parts[0]));
  } catch {
    return null;
  }

  const [codeId, expText] = payload.split(".");
  const expiresAt = Number(expText);
  if (!codeId || !Number.isFinite(expiresAt) || expiresAt <= now) return null;

  try {
    const key = await importHmacKey(secret);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(parts[1]),
      new TextEncoder().encode(payload),
    );
    return valid ? codeId : null;
  } catch {
    return null;
  }
}

/** 从 cookie 头里取指定 cookie 的原始值 */
export function readCookie(headers: Headers, name: string) {
  const raw = headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

/** 直接取出并校验 ticket，返回 codeId 或 null */
export async function readInviteTicket(
  headers: Headers,
  secret: string | undefined,
  now = Date.now(),
) {
  if (!secret) return null;
  const ticket = readCookie(headers, INVITE_TICKET_COOKIE);
  if (!ticket) return null;
  return verifyInviteTicket(secret, ticket, now);
}

/**
 * 规范化「获取注册码」的跳转地址。
 *
 * 这个值会直接写进登录页的 href，所以只放行两种形态：
 * 站内路径（`/` 开头，且不是 `//` 协议相对地址）和 http(s) 绝对地址。
 * 其他协议（javascript:、data:、ftp: 等）一律丢弃，返回空串表示不显示按钮。
 * 没写协议的裸域名按 https 补全，方便站长直接粘 `example.com/code`。
 */
export function normalizeGetCodeUrl(raw: string) {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (value.startsWith("/") && !value.startsWith("//")) return value;

  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.toString();
    }
    return "";
  } catch {
    if (/\s/.test(value)) return "";
    try {
      const url = new URL(`https://${value}`);
      return url.hostname.includes(".") ? url.toString() : "";
    } catch {
      return "";
    }
  }
}

/**
 * 读取邀请配置。表还没建（新代码先于迁移上线）时回落到关闭状态，
 * 保证登录流程不会因为缺表整体报错。
 *
 * 这里按加的列逐级回退：0045 加了 open_registration_until，0052 加了 get_code_url。
 * 生产上万一代码先于迁移部署，带新列的查询会报错，此时丢掉那一列继续，
 * 结果等同「开放注册未开启」「没有获取注册码按钮」——门禁依然有效，
 * 不会因为少一列就把门打开。任何一步失败都只丢字段，绝不整体退化成 DEFAULT_SETTING。
 */
export async function readInviteSetting(db: D1Database): Promise<InviteSetting> {
  const base = `SELECT enabled, default_points AS defaultPoints,
                       notice_title AS noticeTitle, notice_body AS noticeBody,
                       updated_at AS updatedAt`;
  type Row = {
    enabled: number;
    defaultPoints: number;
    noticeTitle: string;
    noticeBody: string;
    updatedAt: number;
    openUntil?: number;
    getCodeUrl?: string;
  };

  let row: Row | null = null;
  try {
    row = await db
      .prepare(
        `${base}, open_registration_until AS openUntil, get_code_url AS getCodeUrl
         FROM invite_setting WHERE id = 1`,
      )
      .first<Row>();
  } catch {
    try {
      row = await db
        .prepare(
          `${base}, open_registration_until AS openUntil FROM invite_setting WHERE id = 1`,
        )
        .first<Row>();
    } catch {
      try {
        row = await db
          .prepare(`${base} FROM invite_setting WHERE id = 1`)
          .first<Row>();
      } catch {
        return DEFAULT_SETTING;
      }
    }
  }

  if (!row) return DEFAULT_SETTING;
  return {
    enabled: Boolean(row.enabled),
    defaultPoints: Number(row.defaultPoints ?? 0),
    noticeTitle: row.noticeTitle ?? "",
    noticeBody: row.noticeBody ?? "",
    getCodeUrl: normalizeGetCodeUrl(row.getCodeUrl ?? ""),
    openUntil: Number(row.openUntil ?? 0),
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

/**
 * 是否处于「限时开放注册」窗口内。
 *
 * 只有邀请制本身开着时才有意义：邀请制整个关掉的时候本来就是随便注册，
 * 谈不上开放不开放。
 */
export function isOpenRegistration(setting: InviteSetting, now = Date.now()) {
  return setting.enabled && setting.openUntil > 0 && setting.openUntil > now;
}

/** 开放注册剩余毫秒数，未开启或已过期返回 0 */
export function openRegistrationRemainingMs(
  setting: InviteSetting,
  now = Date.now(),
) {
  if (!isOpenRegistration(setting, now)) return 0;
  return setting.openUntil - now;
}

export async function readInviteCode(
  db: D1Database,
  codeKey: string,
): Promise<InviteCodeRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, code_key AS codeKey, note, points,
              max_uses AS maxUses, used_count AS usedCount, active,
              owner_user_id AS ownerUserId, expires_at AS expiresAt,
              created_by AS createdBy, created_at AS createdAt,
              updated_at AS updatedAt
       FROM invite_code WHERE code_key = ?`,
    )
    .bind(codeKey)
    .first<{
      id: string;
      codeKey: string;
      note: string;
      points: number;
      maxUses: number;
      usedCount: number;
      active: number;
      ownerUserId: string | null;
      expiresAt: number | null;
      createdBy: string;
      createdAt: number;
      updatedAt: number;
    }>();
  if (!row) return null;
  return {
    ...row,
    points: Number(row.points),
    maxUses: Number(row.maxUses),
    usedCount: Number(row.usedCount),
    active: Boolean(row.active),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

export async function readInviteCodeById(db: D1Database, codeId: string) {
  const row = await db
    .prepare("SELECT code_key AS codeKey FROM invite_code WHERE id = ?")
    .bind(codeId)
    .first<{ codeKey: string }>();
  if (!row) return null;
  return readInviteCode(db, row.codeKey);
}

/** 校验注册码是否可用，返回失败原因或码记录 */
export async function checkInviteCode(
  db: D1Database,
  raw: string,
  now = Date.now(),
): Promise<{ ok: true; code: InviteCodeRecord } | { ok: false; reason: InviteVerifyFailure }> {
  const codeKey = normalizeInviteCode(raw);
  if (!codeKey) return { ok: false, reason: "not_found" };
  const code = await readInviteCode(db, codeKey);
  if (!code) return { ok: false, reason: "not_found" };
  if (!code.active) return { ok: false, reason: "inactive" };
  if (code.expiresAt !== null && Number(code.expiresAt) <= now) {
    return { ok: false, reason: "expired" };
  }
  if (code.usedCount >= code.maxUses) {
    return { ok: false, reason: "exhausted" };
  }
  return { ok: true, code };
}

export const INVITE_FAILURE_MESSAGE: Record<InviteVerifyFailure, string> = {
  not_found: "注册码不存在，请检查是否输错。",
  inactive: "这枚注册码已经停用。",
  expired: "这枚注册码已经过期。",
  exhausted: "这枚注册码已经被用完。",
};

/**
 * 分配 UID 并写入 user_profile。
 *
 * - 已有 profile 直接返回原 UID（幂等）
 * - preferredUid 用于初始化老用户（站长 1、其余按注册时间递增）
 * - 新用户取 max(201, 当前最大 UID + 1)，冲突时顺延重试
 */
export async function ensureUserProfile(
  db: D1Database,
  userId: string,
  options: {
    preferredUid?: number;
    inviteCodeId?: string | null;
    channel?: string;
    now?: number;
  } = {},
): Promise<{ uid: number; created: boolean }> {
  const now = options.now ?? Date.now();

  const existing = await db
    .prepare("SELECT uid FROM user_profile WHERE user_id = ?")
    .bind(userId)
    .first<{ uid: number }>();
  if (existing) return { uid: Number(existing.uid), created: false };

  let preferred = options.preferredUid ?? null;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    let candidate: number;
    if (preferred) {
      candidate = preferred;
    } else {
      const row = await db
        .prepare("SELECT COALESCE(MAX(uid), 0) AS maxUid FROM user_profile")
        .first<{ maxUid: number }>();
      candidate = Math.max(UID_FIRST_NEW, Number(row?.maxUid ?? 0) + 1) + attempt;
    }

    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO user_profile
          (user_id, uid, invite_code_id, channel, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        userId,
        candidate,
        options.inviteCodeId ?? null,
        options.channel ?? "",
        now,
        now,
      )
      .run();

    if (Number(result.meta.changes ?? 0) > 0) {
      return { uid: candidate, created: true };
    }

    const raced = await db
      .prepare("SELECT uid FROM user_profile WHERE user_id = ?")
      .bind(userId)
      .first<{ uid: number }>();
    if (raced) return { uid: Number(raced.uid), created: false };

    // 走到这里说明 UID 撞了，放弃首选值改走自增
    preferred = null;
  }

  throw new Error("UID 分配失败，请稍后重试。");
}

/**
 * 建号成功后：占用注册码名额、写使用记录、发注册积分。
 *
 * 全部放在一个 D1 batch（事务）里，靠 invite_redemption 的
 * UNIQUE(code_id, user_id) 和条件更新保证不超发、不重复发分。
 */
export async function consumeInviteCode(
  db: D1Database,
  input: {
    codeId: string;
    userId: string;
    amount: number;
    channel: string;
    description?: string;
    now?: number;
  },
) {
  const now = input.now ?? Date.now();
  const redemptionId = crypto.randomUUID();
  const transactionId = crypto.randomUUID();
  const amount = Math.max(0, Math.trunc(input.amount));
  const description = input.description ?? "注册奖励";

  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO point_account (user_id, balance, updated_at)
         VALUES (?, 0, ?)`,
      )
      .bind(input.userId, now),

    // 只有在码仍有效且还有余量时才写使用记录；并发下由 batch 事务串行化保证
    db
      .prepare(
        `INSERT OR IGNORE INTO invite_redemption
          (id, code_id, user_id, amount, channel, used_at)
         SELECT ?, c.id, ?, ?, ?, ?
         FROM invite_code c
         WHERE c.id = ?
           AND c.active = 1
           AND (c.expires_at IS NULL OR c.expires_at > ?)
           AND c.used_count < c.max_uses
           AND NOT EXISTS (
             SELECT 1 FROM invite_redemption r
             WHERE r.code_id = c.id AND r.user_id = ?
           )`,
      )
      .bind(
        redemptionId,
        input.userId,
        amount,
        input.channel,
        now,
        input.codeId,
        now,
        input.userId,
      ),

    db
      .prepare(
        `UPDATE invite_code
         SET used_count = used_count + 1, updated_at = ?
         WHERE id = ?
           AND EXISTS (
             SELECT 1 FROM invite_redemption
             WHERE code_id = ? AND user_id = ?
           )`,
      )
      .bind(now, input.codeId, input.codeId, input.userId),

    db
      .prepare(
        `INSERT INTO point_transaction
          (id, user_id, amount, type, description, reference_id,
           balance_after, created_at)
         SELECT ?, r.user_id, r.amount, 'invite_register', ?, 'invite:' || r.id,
           COALESCE(a.balance, 0) + r.amount, ?
         FROM invite_redemption r
         LEFT JOIN point_account a ON a.user_id = r.user_id
         WHERE r.id = ? AND r.user_id = ? AND r.amount > 0`,
      )
      .bind(transactionId, description, now, redemptionId, input.userId),

    db
      .prepare(
        `UPDATE point_account
         SET balance = balance + ?, updated_at = ?
         WHERE user_id = ?
           AND EXISTS (
             SELECT 1 FROM point_transaction
             WHERE id = ? AND user_id = ?
           )`,
      )
      .bind(amount, now, input.userId, transactionId, input.userId),

    // 注册来源回填到 user_profile
    db
      .prepare(
        `UPDATE user_profile
         SET invite_code_id = ?, channel = ?, updated_at = ?
         WHERE user_id = ? AND invite_code_id IS NULL`,
      )
      .bind(input.codeId, input.channel, now, input.userId),
  ]);
}

/** 注册码在「未指定 points」时跟随全局默认值；-1 表示跟随 */
export function resolveInvitePoints(code: InviteCodeRecord, setting: InviteSetting) {
  if (code.points >= 0) return code.points;
  return setting.defaultPoints;
}
