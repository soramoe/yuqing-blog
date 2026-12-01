// 站内信工单：用户 → 站长的来件。
//
// 设计约定（见 站内信工单设计.md）：
//   - 会话固定是「请求者 + 站长」二方，未读数分两侧记在会话行上；
//   - 任何一方重新发消息都会把 closed 的会话重新打开（closed_at 一并清空）；
//   - 正文只收纯文本，前端一律 textContent 渲染，链接只放行站内路径。

export type MessageCategory = "feature" | "bug" | "report" | "account" | "other";
export type MessageStatus = "open" | "replied" | "closed";
export type SenderRole = "user" | "admin";
export type BroadcastType = "info" | "success" | "warning" | "error";
export type NotificationType = BroadcastType;

export const MESSAGE_CATEGORIES: { value: MessageCategory; label: string }[] = [
  { value: "bug", label: "故障" },
  { value: "account", label: "账号" },
  { value: "feature", label: "建议" },
  { value: "report", label: "举报" },
  { value: "other", label: "其他" },
];

export const CATEGORY_LABELS: Record<MessageCategory, string> = {
  bug: "故障",
  account: "账号",
  feature: "建议",
  report: "举报",
  other: "其他",
};

export const STATUS_LABELS: Record<MessageStatus, string> = {
  open: "待回复",
  replied: "已回复",
  closed: "已关闭",
};

export const BROADCAST_TYPE_LABELS: Record<BroadcastType, string> = {
  info: "通知",
  success: "完成",
  warning: "提醒",
  error: "异常",
};

export const SUBJECT_MAX = 80;
export const BODY_MAX = 2000;
export const PAGE_PATH_MAX = 200;

export interface MessageSetting {
  enabled: boolean;
  maxPerMinute: number;
  maxPerDay: number;
  maxOpenThreads: number;
  autoCloseDays: number;
  notice: string;
  updatedAt: number;
}

export interface MessageThreadSummary {
  id: string;
  category: MessageCategory;
  subject: string;
  status: MessageStatus;
  lastSenderRole: SenderRole;
  userUnread: number;
  adminUnread: number;
  lastMessageAt: number;
  createdAt: number;
  closedAt: number | null;
  excerpt: string;
}

export interface MessageItem {
  id: string;
  threadId: string;
  senderId: string;
  senderRole: SenderRole;
  body: string;
  createdAt: number;
  deletedAt: number | null;
}

const CATEGORY_SET = new Set<string>(MESSAGE_CATEGORIES.map((item) => item.value));
const STATUS_SET = new Set<string>(["open", "replied", "closed"]);
const BROADCAST_SET = new Set<string>(["info", "success", "warning", "error"]);

export const isMessageCategory = (value: unknown): value is MessageCategory =>
  typeof value === "string" && CATEGORY_SET.has(value);

export const isMessageStatus = (value: unknown): value is MessageStatus =>
  typeof value === "string" && STATUS_SET.has(value);

export const isBroadcastType = (value: unknown): value is BroadcastType =>
  typeof value === "string" && BROADCAST_SET.has(value);

/** 控制字符（保留换行与制表）不进库 */
const hasControlChars = (value: string) =>
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

/**
 * 站内路径归一化：去掉查询串和锚点，必须以单个 `/` 开头，长度受限。
 * 站外地址一律返回 null —— `javascript:` 与开放重定向都在这里被挡掉。
 */
export function normalizeMessagePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  const path = raw.split(/[?#]/, 1)[0];
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (path.length > PAGE_PATH_MAX) return null;
  if (hasControlChars(path) || /\s/.test(path)) return null;
  if (path === "/") return "/";
  return path.endsWith("/") ? path : `${path}/`;
}

export function sanitizeSubject(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const subject = value.replace(/\s+/g, " ").trim();
  if (!subject || subject.length > SUBJECT_MAX) return null;
  if (hasControlChars(subject)) return null;
  return subject;
}

export function sanitizeBody(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const body = value.replace(/\r\n/g, "\n").trim();
  if (!body || body.length > BODY_MAX) return null;
  if (hasControlChars(body)) return null;
  if (!body.replace(/\s/g, "")) return null;
  return body;
}

export function excerptOf(value: string, limit = 90) {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

const mapSetting = (row: Record<string, unknown>): MessageSetting => ({
  enabled: Boolean(row.enabled),
  maxPerMinute: Number(row.maxPerMinute) || 1,
  maxPerDay: Number(row.maxPerDay) || 20,
  maxOpenThreads: Number(row.maxOpenThreads) || 5,
  autoCloseDays: Number(row.autoCloseDays) || 14,
  notice: String(row.notice ?? ""),
  updatedAt: Number(row.updatedAt ?? 0),
});

const DEFAULT_SETTING: MessageSetting = {
  enabled: true,
  maxPerMinute: 1,
  maxPerDay: 20,
  maxOpenThreads: 5,
  autoCloseDays: 7,
  notice: "",
  updatedAt: 0,
};

export async function loadMessageSetting(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT enabled, max_per_minute AS maxPerMinute, max_per_day AS maxPerDay,
              max_open_threads AS maxOpenThreads, auto_close_days AS autoCloseDays,
              notice, updated_at AS updatedAt
       FROM message_setting WHERE id = 1`,
    )
    .first<Record<string, unknown>>();
  return row ? mapSetting(row) : DEFAULT_SETTING;
}

/** 拉黑：命中且未过期才算。until_at 为空 = 永久。 */
export async function isMessageBanned(
  db: D1Database,
  userId: string,
  now: number,
) {
  const row = await db
    .prepare(`SELECT until_at AS untilAt FROM message_ban WHERE user_id = ?`)
    .bind(userId)
    .first<{ untilAt: number | null }>();
  if (!row) return false;
  if (row.untilAt && Number(row.untilAt) <= now) return false;
  return true;
}

export interface SendLimitResult {
  ok: boolean;
  status?: number;
  error?: string;
  retryAfter?: number;
}

/**
 * 发送前置检查。顺序固定：开关 → 拉黑 → 每分钟 → 每天 → 未关闭工单数。
 * 新建工单与追加回复共用，`isNewThread` 只影响最后一步。
 *
 * `asAdmin` 跳过频率与工单数限制：站长连回几张单不该被「每分钟 1 条」拦住。
 */
export async function checkSendLimit(
  db: D1Database,
  userId: string,
  setting: MessageSetting,
  options: { isNewThread: boolean; asAdmin?: boolean; now?: number } = {
    isNewThread: true,
  },
): Promise<SendLimitResult> {
  if (!setting.enabled) {
    return { ok: false, status: 503, error: "站内信暂时关闭。" };
  }
  if (options.asAdmin) return { ok: true };

  const now = options.now ?? Date.now();

  if (await isMessageBanned(db, userId, now)) {
    return { ok: false, status: 403, error: "你已被暂停发送站内信。" };
  }

  const minute = await db
    .prepare(
      `SELECT COUNT(*) AS total FROM message
       WHERE sender_id = ? AND created_at > ?`,
    )
    .bind(userId, now - 60_000)
    .first<{ total: number }>();
  if (Number(minute?.total ?? 0) >= setting.maxPerMinute) {
    return {
      ok: false,
      status: 429,
      error: "发送太快了，请稍后再试。",
      retryAfter: 60,
    };
  }

  const day = await db
    .prepare(
      `SELECT COUNT(*) AS total FROM message
       WHERE sender_id = ? AND created_at > ?`,
    )
    .bind(userId, now - 86_400_000)
    .first<{ total: number }>();
  if (Number(day?.total ?? 0) >= setting.maxPerDay) {
    return {
      ok: false,
      status: 429,
      error: "今天的站内信条数已用完，明天再来。",
      retryAfter: 3600,
    };
  }

  if (options.isNewThread) {
    const open = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM message_thread
         WHERE requester_id = ? AND status <> 'closed'`,
      )
      .bind(userId)
      .first<{ total: number }>();
    if (Number(open?.total ?? 0) >= setting.maxOpenThreads) {
      return {
        ok: false,
        status: 409,
        error: "你还有未关闭的工单，先去那边继续说。",
      };
    }
  }

  return { ok: true };
}

/**
 * 追加一条消息，并在同一批语句里更新会话。
 *
 * 任何一方发消息都会把 closed 会话重新打开（closed_at 清空）；
 * 未读只加给对面：站长发 → user_unread +1，用户发 → admin_unread +1。
 */
export async function appendMessage(
  db: D1Database,
  input: {
    threadId: string;
    senderId: string;
    senderRole: SenderRole;
    body: string;
    now?: number;
  },
) {
  const now = input.now ?? Date.now();
  const isAdmin = input.senderRole === "admin";
  const id = crypto.randomUUID();

  await db.batch([
    db
      .prepare(
        `INSERT INTO message (id, thread_id, sender_id, sender_role, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, input.threadId, input.senderId, input.senderRole, input.body, now),
    db
      .prepare(
        `UPDATE message_thread SET
           last_message_at = ?,
           updated_at = ?,
           last_sender_role = ?,
           user_unread = user_unread + ?,
           admin_unread = admin_unread + ?,
           status = ?,
           closed_at = NULL,
           closed_by_user_id = NULL,
           first_admin_reply_at = CASE
             WHEN ? = 1 AND first_admin_reply_at IS NULL THEN ?
             ELSE first_admin_reply_at
           END
         WHERE id = ?`,
      )
      .bind(
        now,
        now,
        input.senderRole,
        isAdmin ? 1 : 0,
        isAdmin ? 0 : 1,
        isAdmin ? "replied" : "open",
        isAdmin ? 1 : 0,
        now,
        input.threadId,
      ),
  ]);

  return { id, createdAt: now };
}

/** 游标：`<时间戳>_<id>`。列表按时间倒排，同毫秒再用 id 兜底稳定排序。 */
export function encodeCursor(createdAt: number, id: string) {
  return `${Math.trunc(createdAt)}_${id}`;
}

export function decodeCursor(
  value: string | null,
): { createdAt: number; id: string } | null {
  if (!value) return null;
  const match = /^(\d{1,16})_([a-zA-Z0-9-]{8,64})$/.exec(value);
  if (!match) return null;
  return { createdAt: Number(match[1]), id: match[2] };
}

/**
 * 惰性自动关单：只有「站长已回复」的会话会被关掉，`open` 多久都不动
 * ——用户还等着回复的单子不该被系统关掉。后台队列读取时顺手执行，不需要独立 Worker。
 */
export async function autoCloseStaleThreads(
  db: D1Database,
  setting: MessageSetting,
  now = Date.now(),
) {
  if (!setting.enabled || setting.autoCloseDays <= 0) return 0;
  const cutoff = now - setting.autoCloseDays * 86_400_000;
  const result = await db
    .prepare(
      `UPDATE message_thread
       SET status = 'closed', closed_at = ?, updated_at = ?
       WHERE status = 'replied' AND last_message_at < ?`,
    )
    .bind(now, now, cutoff)
    .run();
  return Number(result.meta?.changes ?? 0);
}

/** 两侧未读总数的汇总，Header 角标和列表页头共用 */
export async function loadUnreadSummary(db: D1Database, userId: string) {
  const [notice, ticket] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total FROM notification
         WHERE user_id = ? AND read_at IS NULL`,
      )
      .bind(userId)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(user_unread), 0) AS total FROM message_thread
         WHERE requester_id = ? AND user_unread > 0`,
      )
      .bind(userId)
      .first<{ total: number }>(),
  ]);
  const notices = Number(notice?.total ?? 0);
  const tickets = Number(ticket?.total ?? 0);
  return { notices, tickets, total: notices + tickets };
}

export function mapThreadRow(row: Record<string, unknown>): MessageThreadSummary {
  return {
    id: String(row.id),
    category: row.category as MessageCategory,
    subject: String(row.subject),
    status: row.status as MessageStatus,
    lastSenderRole: row.lastSenderRole as SenderRole,
    userUnread: Number(row.userUnread ?? 0),
    adminUnread: Number(row.adminUnread ?? 0),
    lastMessageAt: Number(row.lastMessageAt),
    createdAt: Number(row.createdAt),
    closedAt: row.closedAt ? Number(row.closedAt) : null,
    excerpt: row.excerpt ? String(row.excerpt) : "",
  };
}

export function mapMessageRow(row: Record<string, unknown>): MessageItem {
  return {
    id: String(row.id),
    threadId: String(row.threadId),
    senderId: String(row.senderId),
    senderRole: row.senderRole as SenderRole,
    body: String(row.body),
    createdAt: Number(row.createdAt),
    deletedAt: row.deletedAt ? Number(row.deletedAt) : null,
  };
}
