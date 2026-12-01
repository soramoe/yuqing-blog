export interface ProgressConfig {
  enabled: boolean;
  currency: string;
  targetCents: number;
  manualCents: number;
  pointsPerYuan: number;
  purpose: string;
  /** 统计区间（闭区间），null = 不限 */
  countFrom: number | null;
  countTo: number | null;
  detailTitle: string;
  detailBody: string;
  detailImages: string[];
  updatedAt: number;
}

export interface ProgressSnapshot {
  config: ProgressConfig | null;
  /** 排除名单之外、统计区间内已兑换积分码的积分总数 */
  redeemedPoints: number;
  /** redeemedPoints 折算成的金额（分） */
  automaticCents: number;
  /** 当前金额（分）= 手动调整 + 自动累计，展示时再截断到 0 以上 */
  currentCents: number;
}

interface ProgressRow
  extends Omit<ProgressConfig, "enabled" | "detailImages" | "countFrom" | "countTo"> {
  enabled: number;
  countFrom: number | null;
  countTo: number | null;
  detailImages: string;
}

const MAX_DETAIL_IMAGES = 12;

/** 只接受站内路径和 https 图片，坏数据不会把 <img> 带偏 */
export const isAllowedImageUrl = (value: string) =>
  /^(https:\/\/|\/)/i.test(value) && value.length <= 500;

export function parseDetailImages(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item && isAllowedImageUrl(item))
      .slice(0, MAX_DETAIL_IMAGES);
  }
  if (typeof raw !== "string" || !raw) return [];
  try {
    return parseDetailImages(JSON.parse(raw));
  } catch {
    return [];
  }
}

const mapConfig = (row: ProgressRow): ProgressConfig => ({
  enabled: Boolean(row.enabled),
  currency: row.currency,
  targetCents: Number(row.targetCents),
  manualCents: Number(row.manualCents),
  pointsPerYuan: Number(row.pointsPerYuan) || 1,
  purpose: row.purpose,
  countFrom: row.countFrom === null ? null : Number(row.countFrom),
  countTo: row.countTo === null ? null : Number(row.countTo),
  detailTitle: row.detailTitle,
  detailBody: row.detailBody,
  detailImages: parseDetailImages(row.detailImages),
  updatedAt: Number(row.updatedAt),
});

export async function loadProgressConfig(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT enabled, currency, target_cents AS targetCents,
              manual_cents AS manualCents, points_per_yuan AS pointsPerYuan,
              purpose, count_from AS countFrom, count_to AS countTo,
              detail_title AS detailTitle, detail_body AS detailBody,
              detail_images AS detailImages, updated_at AS updatedAt
       FROM site_progress WHERE id = 1`,
    )
    .first<ProgressRow>();
  return row ? mapConfig(row) : null;
}

/**
 * 只统计积分兑换码在统计区间内的兑换，排除名单里的用户；
 * 活动兑换码不参与。
 */
export async function sumRedeemedPoints(
  db: D1Database,
  countFrom: number | null,
  countTo: number | null,
) {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(c.amount), 0) AS points
       FROM point_redemption_code c
       WHERE c.redeemed_at IS NOT NULL
         AND (? IS NULL OR c.redeemed_at >= ?)
         AND (? IS NULL OR c.redeemed_at <= ?)
         AND NOT EXISTS (
           SELECT 1 FROM site_progress_excluded_user e
           WHERE e.user_id = c.redeemed_by_user_id
         )`,
    )
    .bind(countFrom, countFrom, countTo, countTo)
    .first<{ points: number }>();
  return Number(row?.points ?? 0);
}

export async function loadProgressSnapshot(
  db: D1Database,
): Promise<ProgressSnapshot> {
  const config = await loadProgressConfig(db);
  const redeemedPoints = config
    ? await sumRedeemedPoints(db, config.countFrom, config.countTo)
    : 0;
  const automaticCents = config
    ? Math.round((redeemedPoints * 100) / config.pointsPerYuan)
    : 0;
  return {
    config,
    redeemedPoints,
    automaticCents,
    currentCents: (config?.manualCents ?? 0) + automaticCents,
  };
}

export function progressPercent(currentCents: number, targetCents: number) {
  if (targetCents <= 0) return 0;
  const percent = (currentCents / targetCents) * 100;
  return Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
}
