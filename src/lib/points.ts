export const POINTS_NAME = "积分";

/** 旧版固定奖励。列 checkin_reward 还在，仅用于兼容与对照，发放已改走区间 */
export const CHECKIN_REWARD = 5;

/** 单个字段的可配置上限（基础区间端点、任一项加成） */
export const CHECKIN_AWARD_MAX = 100_000;
/** 单次签到的合计硬上限：等于三项各自上限之和，配置再野也超不过它。
 *  正常情况下 clamp 不会真正触发，它是给「有人绕过字段校验写库」兜底的。 */
export const CHECKIN_AWARD_HARD_CAP = CHECKIN_AWARD_MAX * 3;

/** 区间默认值：迁移里的初始值，也是表不可用时的兜底 */
export const CHECKIN_RANGE_DEFAULT = { min: 1, max: 999 } as const;

export interface PointsSetting {
  checkinMin: number;
  checkinMax: number;
  bonusSaturday: number;
  bonusSunday: number;
  bonusHoliday: number;
  updatedAt: number;
}

export const POINTS_SETTING_DEFAULT: PointsSetting = {
  checkinMin: CHECKIN_RANGE_DEFAULT.min,
  checkinMax: CHECKIN_RANGE_DEFAULT.max,
  bonusSaturday: 0,
  bonusSunday: 0,
  bonusHoliday: 0,
  updatedAt: 0,
};

export type CheckinCalendarKind = "holiday" | "workday";

export interface CheckinCalendarEntry {
  kind: CheckinCalendarKind;
  label: string;
  bonusOverride: number | null;
}

export interface CheckinAward {
  base: number;
  weekend: number;
  holiday: number;
  total: number;
  /** 日历备注，写进流水，例如「春节」「调休上班」 */
  label: string;
}

/** 把任意输入夹到 [0, CHECKIN_AWARD_MAX]，非法值退回 fallback */
export function clampAwardField(value: unknown, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(CHECKIN_AWARD_MAX, Math.max(0, Math.trunc(number)));
}

/** 区间两端：先各自夹取，再保证 min ≤ max（反了就交换，不报错的地方用它） */
export function clampCheckinRange(min: unknown, max: unknown) {
  const low = clampAwardField(min, CHECKIN_RANGE_DEFAULT.min);
  const high = clampAwardField(max, CHECKIN_RANGE_DEFAULT.max);
  return low <= high ? { min: low, max: high } : { min: high, max: low };
}

/**
 * 均匀随机整数，闭区间。
 *
 * 直接 `% span` 会让低位偏多，这里先丢掉落不进整数倍的那一段（拒绝采样）。
 * 只在服务端调用，一次签到只摇一次。
 */
export function randomInt(min: number, max: number) {
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  const span = high - low + 1;
  if (span <= 1) return low;
  const limit = Math.floor(0x1_0000_0000 / span) * span;
  const buffer = new Uint32Array(1);
  do {
    crypto.getRandomValues(buffer);
  } while (buffer[0] >= limit);
  return low + (buffer[0] % span);
}

/** 'YYYY-MM-DD' → 0(周日)…6(周六)，按 UTC 正午取，避开时区边界 */
export function weekdayOf(dateKey: string) {
  return new Date(`${dateKey}T12:00:00Z`).getUTCDay();
}

/**
 * 当天的两项加成。签名页、签到页、签到本身都走这一个判定，
 * 避免「预览说 +50、实际按 0 发」这种两套规则的问题。
 */
export function checkinBonuses(
  setting: PointsSetting,
  dateKey: string,
  entry: CheckinCalendarEntry | null,
) {
  const weekday = weekdayOf(dateKey);
  const isWorkday = entry?.kind === "workday";
  const weekend = isWorkday
    ? 0
    : weekday === 6
      ? clampAwardField(setting.bonusSaturday)
      : weekday === 0
        ? clampAwardField(setting.bonusSunday)
        : 0;
  const holiday =
    entry?.kind === "holiday"
      ? clampAwardField(entry.bonusOverride ?? setting.bonusHoliday)
      : 0;
  return {
    weekend,
    holiday,
    total: weekend + holiday,
    label: entry?.label ?? "",
    isWorkday,
  };
}

/**
 * 单次签到的发放计算。纯函数，随机源可注入，方便测边界。
 *
 * 叠加规则见计划：周末加成只在「确实是周六/周日且不是调休上班」时给，
 * 节日加成只在日历标了 holiday 时给，两者可以叠加；
 * 调休上班日（workday）两项都不给。
 */
export function computeCheckinAward(input: {
  setting: PointsSetting;
  dateKey: string;
  entry: CheckinCalendarEntry | null;
  /** 注入点：测试用，默认走真随机 */
  randomInt?: (min: number, max: number) => number;
}): CheckinAward {
  const { setting, dateKey, entry } = input;
  const roll = input.randomInt ?? randomInt;
  const { min, max } = clampCheckinRange(setting.checkinMin, setting.checkinMax);
  const base = roll(min, max);

  const bonuses = checkinBonuses(setting, dateKey, entry);
  const total = Math.min(
    CHECKIN_AWARD_HARD_CAP,
    Math.max(0, base) + bonuses.total,
  );

  return {
    base: Math.min(base, CHECKIN_AWARD_HARD_CAP),
    weekend: bonuses.weekend,
    holiday: bonuses.holiday,
    total,
    // 调休日也给 label，流水里能看出「这天为什么没有周末加成」
    label: bonuses.label,
  };
}

/**
 * 读取积分配置。
 *
 * 表或列还没建（代码先于迁移上线）时回退默认值，签到流程不能因为缺列整体挂掉。
 */
export async function readPointsSetting(db: D1Database): Promise<PointsSetting> {
  try {
    const row = await db
      .prepare(
        `SELECT checkin_min AS checkinMin, checkin_max AS checkinMax,
                bonus_saturday AS bonusSaturday, bonus_sunday AS bonusSunday,
                bonus_holiday AS bonusHoliday, updated_at AS updatedAt
         FROM point_setting WHERE id = 1`,
      )
      .first<{
        checkinMin: number;
        checkinMax: number;
        bonusSaturday: number;
        bonusSunday: number;
        bonusHoliday: number;
        updatedAt: number;
      }>();
    if (!row) return POINTS_SETTING_DEFAULT;
    const range = clampCheckinRange(row.checkinMin, row.checkinMax);
    return {
      checkinMin: range.min,
      checkinMax: range.max,
      bonusSaturday: clampAwardField(row.bonusSaturday),
      bonusSunday: clampAwardField(row.bonusSunday),
      bonusHoliday: clampAwardField(row.bonusHoliday),
      updatedAt: Number(row.updatedAt ?? 0),
    };
  } catch {
    return POINTS_SETTING_DEFAULT;
  }
}

/**
 * 读一段日期的日历覆盖。表还没建时返回空表，调用方按「没有特殊日」处理。
 * from / to 都是 'YYYY-MM-DD'，闭区间。
 */
export async function readCheckinCalendarRange(
  db: D1Database,
  from: string,
  to: string,
): Promise<Map<string, CheckinCalendarEntry>> {
  const map = new Map<string, CheckinCalendarEntry>();
  try {
    const { results } = await db
      .prepare(
        `SELECT day, kind, label, bonus_override AS bonusOverride
         FROM checkin_calendar WHERE day >= ? AND day <= ?`,
      )
      .bind(from, to)
      .all<{
        day: string;
        kind: string;
        label: string;
        bonusOverride: number | null;
      }>();
    for (const row of results ?? []) {
      map.set(row.day, {
        kind: row.kind === "workday" ? "workday" : "holiday",
        label: row.label ?? "",
        bonusOverride:
          row.bonusOverride === null ? null : clampAwardField(row.bonusOverride),
      });
    }
  } catch {
    /* 迁移 0057 之前没有这张表 */
  }
  return map;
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
  /** 今天这一签的区间（含加成），前端只显示区间，不泄露具体随机值 */
  checkinRange: { min: number; max: number };
  /** 今天的加成明细，用于「签到 +51~1049」和七日条标记 */
  todayBonus: {
    weekend: number;
    holiday: number;
    total: number;
    label: string;
    isWorkday: boolean;
  };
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
