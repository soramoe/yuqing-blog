export const POINTS_NAME = "积分";

/** 签到奖励的默认值：point_setting 表不可用时的兜底，也是迁移里的初始值 */
export const CHECKIN_REWARD = 5;

/** 签到奖励可配置区间，0 = 签到但不发积分 */
export const CHECKIN_REWARD_MIN = 0;
export const CHECKIN_REWARD_MAX = 100000;

export interface PointsSetting {
  checkinReward: number;
  updatedAt: number;
}

export const POINTS_SETTING_DEFAULT: PointsSetting = {
  checkinReward: CHECKIN_REWARD,
  updatedAt: 0,
};

/** 把任意输入夹到合法区间，非法值退回默认奖励 */
export function clampCheckinReward(value: unknown) {
  const number = Number(value);
  if (!Number.isFinite(number)) return CHECKIN_REWARD;
  return Math.min(
    CHECKIN_REWARD_MAX,
    Math.max(CHECKIN_REWARD_MIN, Math.trunc(number)),
  );
}

/**
 * 读取积分配置。
 *
 * 表没建（代码先于迁移上线）时回退默认值，签到流程不能因为缺表整体挂掉；
 * 这也和旧行为一致（旧版本恒定发 CHECKIN_REWARD）。
 */
export async function readPointsSetting(db: D1Database): Promise<PointsSetting> {
  try {
    const row = await db
      .prepare(
        `SELECT checkin_reward AS checkinReward, updated_at AS updatedAt
         FROM point_setting WHERE id = 1`,
      )
      .first<{ checkinReward: number; updatedAt: number }>();
    if (!row) return POINTS_SETTING_DEFAULT;
    return {
      checkinReward: clampCheckinReward(row.checkinReward),
      updatedAt: Number(row.updatedAt ?? 0),
    };
  } catch {
    return POINTS_SETTING_DEFAULT;
  }
}

export interface PointTransactionItem {
  id: string;
  amount: number;
  type: string;
  description: string;
  balanceAfter: number;
  createdAt: number;
}

export interface PointsSummary {
  balance: number;
  totalEarned: number;
  streak: number;
  checkedInToday: boolean;
  checkinReward: number;
  transactions: PointTransactionItem[];
}

export function chinaDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day}`;
}

export function shiftDateKey(dateKey: string, offset: number) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + offset));
  return shifted.toISOString().slice(0, 10);
}

export function calculateCheckinStreak(
  checkinDates: string[],
  today = chinaDateKey(),
) {
  const dates = new Set(checkinDates);
  let cursor = dates.has(today) ? today : shiftDateKey(today, -1);
  let streak = 0;

  while (dates.has(cursor)) {
    streak += 1;
    cursor = shiftDateKey(cursor, -1);
  }
  return streak;
}
