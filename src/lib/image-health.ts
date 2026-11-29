// 供应商的「接口侧健康状况」：把最近一次真实调用的结果反映到前台状态灯上。
// 只看近 30 分钟的 attempt，成功会自动覆盖失败，避免历史故障让状态灯长期变红。

const LOOKBACK_MS = 30 * 60 * 1000;

/** 这些错误码代表供应商接口不可用：余额/额度耗尽、限流（线路堵塞）、连不上、超时、返回体异常 */
const API_FAILURE_CODES = new Set([
  "quota-exhausted",
  "rate-limited",
  "provider-unavailable",
  "timeout",
  "invalid-response",
]);

export interface AttemptOutcome {
  status: string;
  errorCode: string | null;
}

export async function loadRecentAttemptOutcomes(
  db: D1Database,
  now = Date.now(),
): Promise<Map<string, AttemptOutcome>> {
  const rows = await db
    .prepare(
      `SELECT provider_id AS providerId, status, error_code AS errorCode
       FROM image_attempt
       WHERE created_at >= ?
       ORDER BY created_at DESC`,
    )
    .bind(now - LOOKBACK_MS)
    .all<{ providerId: string; status: string; errorCode: string | null }>();

  // 按时间倒序，每个供应商只留第一条（最近一次）
  const latest = new Map<string, AttemptOutcome>();
  for (const row of rows.results ?? []) {
    if (!latest.has(row.providerId)) {
      latest.set(row.providerId, {
        status: row.status,
        errorCode: row.errorCode,
      });
    }
  }
  return latest;
}

export const isApiFailure = (outcome: AttemptOutcome | null | undefined) =>
  Boolean(
    outcome &&
      outcome.status !== "succeeded" &&
      outcome.errorCode &&
      API_FAILURE_CODES.has(outcome.errorCode),
  );
