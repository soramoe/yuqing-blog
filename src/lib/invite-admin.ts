/** 后台注册码管理的共享类型（API 与页面共用） */

export interface AdminInviteCode {
  id: string;
  codeKey: string;
  display: string;
  note: string;
  /** -1 表示跟随全局默认积分 */
  points: number;
  maxUses: number;
  usedCount: number;
  active: boolean;
  ownerUserId: string | null;
  ownerUid: number | null;
  ownerName: string | null;
  expiresAt: number | null;
  createdAt: number;
  /** 已使用者的简要描述，用于列表里直接看出「谁用了」 */
  redeemers: string;
}

export interface AdminInviteRedemption {
  id: string;
  codeKey: string;
  display: string;
  note: string;
  userId: string;
  uid: number | null;
  userName: string;
  userEmail: string;
  amount: number;
  channel: string;
  usedAt: number;
}

export interface AdminInviteOverview {
  setting: {
    enabled: boolean;
    defaultPoints: number;
    noticeTitle: string;
    noticeBody: string;
    /** 登录页「获取注册码」按钮的跳转地址；空串 = 不显示按钮 */
    getCodeUrl: string;
    /** 限时开放注册截止时间戳；0 或未过期之外都视为未开放 */
    openUntil: number;
    updatedAt: number;
  };
  stats: {
    totalCodes: number;
    activeCodes: number;
    totalUsers: number;
    usersWithProfile: number;
    redemptions: number;
    pointsIssued: number;
  };
  redemptions: AdminInviteRedemption[];
}

/** 注册码列表的一页；summary 是全量统计，不随筛选变 */
export interface AdminInviteCodesResponse {
  codes: AdminInviteCode[];
  total: number;
  page: number;
  perPage: number;
  pages: number;
  summary: {
    total: number;
    unused: number;
    used: number;
  };
}

export interface AdminInviteResponse {
  overview: AdminInviteOverview;
}

export interface GeneratedInviteCode {
  id: string;
  codeKey: string;
  display: string;
}

/** 用户管理页列表里的一行 */
export interface AdminUserRow {
  id: string;
  uid: number | null;
  name: string;
  email: string;
  /** email / github / legacy；未分配档案时为空 */
  channel: string;
  createdAt: number;
  /** 注册时使用的码，开放注册或老用户未绑定时为空 */
  codeKey: string | null;
  display: string | null;
  /** 积分余额，积分账户缺失时为 0 */
  balance: number;
}

export interface AdminUsersResponse {
  users: AdminUserRow[];
  total: number;
  query: string;
}

export const INVITE_CHANNEL_LABEL: Record<string, string> = {
  email: "邮箱",
  github: "GitHub",
  legacy: "老用户补发",
  web: "未知",
};
