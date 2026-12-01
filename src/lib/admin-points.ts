import type { PointTransactionItem } from "./points";

export interface AdminPointUser {
  id: string;
  name: string;
  email: string;
  image: string | null;
  balance: number;
  totalEarned: number;
  createdAt: number;
}

export interface AdminPointAction extends PointTransactionItem {
  targetName: string;
  operatorName: string | null;
}

export interface AdminRedemptionCode {
  id: string;
  codeHint: string;
  amount: number;
  batchId: string;
  createdAt: number;
  expiresAt: number | null;
  redeemedAt: number | null;
  redeemedByName: string | null;
}

export interface AdminCodeFacet {
  amount: number;
  total: number;
  unused: number;
}

export interface AdminCodeSummary {
  total: number;
  unused: number;
  used: number;
}

/** 兑换码库一页。`summary` 是当前积分数下的状态统计，`total` 是当前筛选下的条数。 */
export interface AdminRedemptionCodesResponse {
  facets: AdminCodeFacet[];
  summary: AdminCodeSummary;
  total: number;
  page: number;
  perPage: number;
  pages: number;
  codes: AdminRedemptionCode[];
}

export interface AdminPointsResponse {
  users: AdminPointUser[];
  recentActions: AdminPointAction[];
}

/** 积分管理页的全局配置：签到随机区间 + 三项加成 */
export interface AdminPointsSetting {
  checkinMin: number;
  checkinMax: number;
  bonusSaturday: number;
  bonusSunday: number;
  bonusHoliday: number;
  updatedAt: number;
}

/** 签到日历里的一天 */
export interface AdminCheckinCalendarDay {
  day: string;
  kind: "holiday" | "workday";
  label: string;
  bonusOverride: number | null;
}
