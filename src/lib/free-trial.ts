/**
 * 登录用户的免费试用额度。
 *
 * 只有「AI 生图」的 1K 标准图参与免费：2K 单价约为 1K 的两倍，是成本的主要入口。
 * 每人每天的次数是硬上限；全站每日总量用于兜住「批量注册账号」这种刷法。
 * 计数按 user id，天然一账号一份，不需要 IP / 指纹这类可伪造的辅助维度。
 */

import type { ImageSettings } from "./image-settings";
import { chinaDateKey } from "./points";

export interface FreeTrialGate {
  /** 计数所属的中国时区日期，退款时要用同一天 */
  day: string;
  userId: string;
}

export type FreeTrialQuota =
  | { ok: true; remaining: number; totalRemaining: number | null }
  | { ok: false; reason: "disabled" | "exhausted" };

export interface FreeTrialStatus {
  enabled: boolean;
  dailyLimit: number;
  remaining: number;
  /** 累计还剩几次；null 表示站长没设累计上限 */
  totalRemaining: number | null;
}

const subject = (userId: string) => `user:${userId}`;

/**
 * 条件自增：count 已达上限时 WHERE 不成立，changes=0。
 * 「检查 + 占用」是一条原子 SQL，并发提交不会同时穿透额度。
 */
const UPSERT_GUARDED = `INSERT INTO image_free_trial_usage (day, subject, count, last_at)
VALUES (?, ?, 1, ?)
ON CONFLICT(day, subject) DO UPDATE SET
  count = count + 1,
  last_at = excluded.last_at
WHERE count < ?`;

const DECREMENT = `UPDATE image_free_trial_usage
SET count = MAX(count - 1, 0)
WHERE day = ? AND subject = ?`;

// 累计计数与每日计数分开存：每日表有 14 天懒清理，累计不能跟着被削掉
const TOTAL_INCREASE = `INSERT INTO image_free_trial_total (subject, count, updated_at)
VALUES (?, 1, ?)
ON CONFLICT(subject) DO UPDATE SET
  count = count + 1,
  updated_at = excluded.updated_at`;

const TOTAL_DECREMENT = `UPDATE image_free_trial_total
SET count = MAX(count - 1, 0), updated_at = ?
WHERE subject = ?`;

async function usedToday(db: D1Database, day: string, userId: string) {
  const row = await db
    .prepare(
      "SELECT count FROM image_free_trial_usage WHERE day = ? AND subject = ?",
    )
    .bind(day, subject(userId))
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

/** 该用户从开始试用至今用掉的次数（跨天累加，不受每日表清理影响） */
async function usedTotal(db: D1Database, userId: string) {
  const row = await db
    .prepare("SELECT count FROM image_free_trial_total WHERE subject = ?")
    .bind(subject(userId))
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

/** 只读：给页面显示「今日还剩几次」，不占额度 */
export async function readFreeTrialStatus(
  db: D1Database,
  settings: ImageSettings,
  userId: string,
): Promise<FreeTrialStatus> {
  const dailyLimit = settings.freeTrialDailyLimit;
  if (!settings.freeTrialEnabled || dailyLimit <= 0) {
    return { enabled: false, dailyLimit: 0, remaining: 0, totalRemaining: 0 };
  }
  const totalLimit = settings.freeTrialUserTotalLimit;
  const used = await usedToday(db, chinaDateKey(), userId);
  return {
    enabled: true,
    dailyLimit,
    remaining: Math.max(0, dailyLimit - used),
    totalRemaining:
      totalLimit > 0
        ? Math.max(0, totalLimit - (await usedTotal(db, userId)))
        : null,
  };
}

/**
 * 占用一次免费额度。
 * 返回 ok:false 不是错误：额度用完或功能关闭时，调用方应当回落到积分计费，
 * 而不是拒绝请求——这是「登录用户试用」和「游客白嫖通道」的关键区别。
 */
export async function takeFreeTrialQuota(
  db: D1Database,
  settings: ImageSettings,
  userId: string,
): Promise<FreeTrialQuota> {
  const dailyLimit = settings.freeTrialDailyLimit;
  if (!settings.freeTrialEnabled || dailyLimit <= 0) {
    return { ok: false, reason: "disabled" };
  }
  const day = chinaDateKey();
  // 全站总量先粗查一次：这里不是原子操作，但单次请求窗口极小，
  // 即使并发多放出一两张，也远小于「被刷爆」的量级。
  const total = await db
    .prepare(
      "SELECT COALESCE(SUM(count), 0) AS total FROM image_free_trial_usage WHERE day = ?",
    )
    .bind(day)
    .first<{ total: number }>();
  if (Number(total?.total ?? 0) >= settings.freeTrialTotalDailyLimit) {
    return { ok: false, reason: "exhausted" };
  }

  // 累计口径：一个账号在试用期内总共只能拿 N 张，跨天不清零。
  // 这里是先查后占，并发下最多多放出一张，量级与上面的全站总量判断相同。
  const totalLimit = settings.freeTrialUserTotalLimit;
  if (totalLimit > 0 && (await usedTotal(db, userId)) >= totalLimit) {
    return { ok: false, reason: "exhausted" };
  }

  const taken = await db
    .prepare(UPSERT_GUARDED)
    .bind(day, subject(userId), Date.now(), dailyLimit)
    .run();
  if (!taken.meta.changes) return { ok: false, reason: "exhausted" };

  // 每日额度拿到后再记累计：先记累计的话，每日守卫失败会把累计永久抬高
  await db.prepare(TOTAL_INCREASE).bind(subject(userId), Date.now()).run();

  // 表按「每人每天一行」增长，不清理会无限膨胀。这里做概率性懒清理
  // （没有 cron，2% 的请求顺手删 14 天前的行，成本只多一条 DELETE）。
  if (Math.random() < 0.02) {
    try {
      await db
        .prepare(
          "DELETE FROM image_free_trial_usage WHERE day < date('now', '-14 days')",
        )
        .run();
    } catch {
      // 清理失败不影响本次占用
    }
  }

  const used = await usedToday(db, day, userId);
  return {
    ok: true,
    remaining: Math.max(0, dailyLimit - used),
    totalRemaining:
      totalLimit > 0
        ? Math.max(0, totalLimit - (await usedTotal(db, userId)))
        : null,
  };
}

/** 生成失败时把次数退回去：否则供应商一抖动，用户的免费额度就被白吃掉 */
export async function refundFreeTrialQuota(
  db: D1Database,
  gate: FreeTrialGate,
) {
  await db.prepare(DECREMENT).bind(gate.day, subject(gate.userId)).run();
  await db.prepare(TOTAL_DECREMENT).bind(Date.now(), subject(gate.userId)).run();
}
