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
  redeemedAt: number | null;
  redeemedByName: string | null;
}

export interface AdminPointsResponse {
  users: AdminPointUser[];
  recentActions: AdminPointAction[];
  codes: AdminRedemptionCode[];
}
