/**
 * 游客（未登录）免费生图的配额与身份计算。
 *
 * 防刷分三层，任何一层超限都拒绝：
 *   1. 单个 IP 每天 N 次；
 *   2. 单个浏览器指纹每天 N 次；
 *   3. 全站游客每天总量上限（换 IP 分布式刷的最后一道闸）。
 * 另外同一访客两次生成之间有最小间隔，挡住脚本连点。
 *
 * IP 与指纹都不落明文：统一 HMAC-SHA256 后只存前 32 位十六进制。
 * 指纹由前端采集、天然可伪造，因此只作为「同一台设备换 IP」的辅助维度，
 * 主维度始终是 CF-Connecting-IP。
 */

import type { ImageSettings } from "./image-settings";
import { chinaDateKey } from "./points";

const FINGERPRINT_PATTERN = /^[a-f0-9]{16,64}$/i;
/** 游客任务的 user_id 前缀；image_job.user_id 是 NOT NULL，用一个不可登录的虚拟 ID */
export const GUEST_USER_PREFIX = "guest:";

export interface GuestGate {
  ipHash: string;
  fpHash: string;
  /** 计数所属的中国时区日期，退款时要用同一天 */
  day: string;
}

export type GuestQuotaResult =
  | { ok: true; remaining: number }
  | { ok: false; status: number; error: string; retryAfterSeconds?: number };

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

export function guestClientIp(request: Request) {
  const raw =
    request.headers.get("CF-Connecting-IP")?.trim() ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    request.headers.get("X-Real-IP")?.trim() ||
    "unknown";
  // IPv6 按 /64 前缀计数：一个用户通常掌握整个 /64，逐个换地址就能绕过 IP 限额。
  // IPv4 保持完整地址（IPv4-mapped 形式的前四段正好是完整地址本身）。
  if (!raw.includes(":")) return raw;
  return `${raw.split(":").slice(0, 4).join(":")}::/64`;
}

/** 前端上报的指纹只做格式校验；非法值返回空串，由调用方拒绝 */
export function readGuestFingerprint(value: unknown) {
  if (typeof value !== "string") return "";
  const normalized = value.trim().toLowerCase();
  return FINGERPRINT_PATTERN.test(normalized) ? normalized : "";
}

async function hashSubject(secret: string, kind: string, value: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${kind}:${value}`),
  );
  return toHex(signature).slice(0, 32);
}

export async function createGuestGate(
  env: { BETTER_AUTH_SECRET?: string },
  request: Request,
  fingerprint: string,
): Promise<GuestGate> {
  const secret = env.BETTER_AUTH_SECRET || "yuqing-guest-image";
  const [ipHash, fpHash] = await Promise.all([
    hashSubject(secret, "ip", guestClientIp(request)),
    hashSubject(secret, "fp", fingerprint),
  ]);
  return { ipHash, fpHash, day: chinaDateKey() };
}

export const guestUserId = (gate: GuestGate) =>
  `${GUEST_USER_PREFIX}${gate.ipHash.slice(0, 12)}-${gate.fpHash.slice(0, 8)}`;

const ipSubject = (gate: GuestGate) => `ip:${gate.ipHash}`;
const fpSubject = (gate: GuestGate) => `fp:${gate.fpHash}`;

export async function takeGuestQuota(
  db: D1Database,
  settings: ImageSettings,
  gate: GuestGate,
): Promise<GuestQuotaResult> {
  const now = Date.now();
  const [usage, guestToday] = await Promise.all([
    db
      .prepare(
        `SELECT subject, count, last_at AS lastAt
         FROM image_guest_usage
         WHERE day = ? AND subject IN (?, ?)`,
      )
      .bind(gate.day, ipSubject(gate), fpSubject(gate))
      .all<{ subject: string; count: number; lastAt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS total
         FROM image_job
         WHERE user_id LIKE 'guest:%'
           AND date(created_at / 1000, 'unixepoch', '+8 hours') = ?`,
      )
      .bind(gate.day)
      .first<{ total: number }>(),
  ]);

  if (Number(guestToday?.total ?? 0) >= settings.guestTotalDailyLimit) {
    return {
      ok: false,
      status: 429,
      error: "今天的免费体验名额已经用完，登录后可用积分继续生成。",
    };
  }

  const ipRow = usage.results.find((row) => row.subject === ipSubject(gate));
  const fpRow = usage.results.find((row) => row.subject === fpSubject(gate));
  const ipCount = Number(ipRow?.count ?? 0);
  const fpCount = Number(fpRow?.count ?? 0);
  if (
    ipCount >= settings.guestDailyLimit ||
    fpCount >= settings.guestDailyLimit
  ) {
    return {
      ok: false,
      status: 429,
      error: `免费体验每天 ${settings.guestDailyLimit} 次，今天的次数已经用完。`,
    };
  }

  const lastAt = Math.max(
    Number(ipRow?.lastAt ?? 0),
    Number(fpRow?.lastAt ?? 0),
  );
  const cooldownMs = settings.guestCooldownSeconds * 1000;
  if (cooldownMs > 0 && lastAt > 0 && now - lastAt < cooldownMs) {
    const retryAfterSeconds = Math.ceil((cooldownMs - (now - lastAt)) / 1000);
    return {
      ok: false,
      status: 429,
      error: `刚生成过，请 ${retryAfterSeconds} 秒后再试。`,
      retryAfterSeconds,
    };
  }

  // 两行分别自增；D1 batch 是事务性的，不会出现只加了一半
  await db.batch([
    db
      .prepare(
        `INSERT INTO image_guest_usage (day, subject, count, last_at)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(day, subject) DO UPDATE SET
           count = count + 1,
           last_at = excluded.last_at`,
      )
      .bind(gate.day, ipSubject(gate), now),
    db
      .prepare(
        `INSERT INTO image_guest_usage (day, subject, count, last_at)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(day, subject) DO UPDATE SET
           count = count + 1,
           last_at = excluded.last_at`,
      )
      .bind(gate.day, fpSubject(gate), now),
  ]);

  // 两个维度取剩余更少的那个展示，避免「IP 还有次数但指纹已用完」时给出错误预期
  const remaining = Math.max(
    0,
    settings.guestDailyLimit - Math.max(ipCount, fpCount) - 1,
  );
  return { ok: true, remaining };
}

/** 生图失败时把次数退回去：否则供应商一抖动，游客的免费额度就被白吃掉 */
export async function refundGuestQuota(db: D1Database, gate: GuestGate) {
  await db.batch([
    db
      .prepare(
        `UPDATE image_guest_usage
         SET count = MAX(count - 1, 0)
         WHERE day = ? AND subject = ?`,
      )
      .bind(gate.day, ipSubject(gate)),
    db
      .prepare(
        `UPDATE image_guest_usage
         SET count = MAX(count - 1, 0)
         WHERE day = ? AND subject = ?`,
      )
      .bind(gate.day, fpSubject(gate)),
  ]);
}

/** 同一游客在途任务数：游客只能一张一张来，防止并发刷。
 *  只统计最近 10 分钟仍在更新的任务——否则一次平台中断留下的 processing 会
 *  永久挡住这个访客（入口处的在途检查发生在懒清扫之前）。 */
export async function guestActiveJobs(db: D1Database, userId: string) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM image_job
       WHERE user_id = ? AND status IN ('pending', 'processing')
         AND updated_at >= ?`,
    )
    .bind(userId, Date.now() - 10 * 60 * 1000)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}
