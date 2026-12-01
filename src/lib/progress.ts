export interface ProgressConfig {
  enabled: boolean;
  currency: string;
  targetCents: number;
  manualCents: number;
  pointsPerYuan: number;
  purpose: string;
  updatedAt: number;
}

export interface ProgressSnapshot {
  config: ProgressConfig | null;
  /** 排除名单之外、已兑换积分码的积分总数 */
  redeemedPoints: number;
  /** redeemedPoints 折算成的金额（分） */
  automaticCents: number;
  /** 当前金额（分）= 手动调整 + 自动累计，展示时再截断到 0 以上 */
  currentCents: number;
}

interface ProgressRow extends Omit<ProgressConfig, "enabled"> {
  enabled: number;
}

const mapConfig = (row: ProgressRow): ProgressConfig => ({
  enabled: Boolean(row.enabled),
  currency: row.currency,
  targetCents: Number(row.targetCents),
  manualCents: Number(row.manualCents),
  pointsPerYuan: Number(row.pointsPerYuan) || 1,
  purpose: row.purpose,
  updatedAt: Number(row.updatedAt),
});

export async function loadProgressConfig(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT enabled, currency, target_cents AS targetCents,
              manual_cents AS manualCents, points_per_yuan AS pointsPerYuan,
              purpose, updated_at AS updatedAt
       FROM site_progress WHERE id = 1`,
    )
    .first<ProgressRow>();
  return row ? mapConfig(row) : null;
}

/** 只统计积分兑换码的兑换，排除名单里的用户；活动兑换码不参与 */
export async function sumRedeemedPoints(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(c.amount), 0) AS points
       FROM point_redemption_code c
       WHERE c.redeemed_at IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM site_progress_excluded_user e
           WHERE e.user_id = c.redeemed_by_user_id
         )`,
    )
    .first<{ points: number }>();
  return Number(row?.points ?? 0);
}

export async function loadProgressSnapshot(
  db: D1Database,
): Promise<ProgressSnapshot> {
  const config = await loadProgressConfig(db);
  const redeemedPoints = config ? await sumRedeemedPoints(db) : 0;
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
