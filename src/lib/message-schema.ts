import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";

// 站内信工单：用户 → 站长。notification 继续承担单向系统消息与全站群发，
// 两者互不混杂。用户之间的私信本期不做，会话固定是「请求者 + 站长」二方。

export const messageSetting = sqliteTable(
  "message_setting",
  {
    id: integer("id").primaryKey(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    maxPerMinute: integer("max_per_minute").notNull().default(1),
    maxPerDay: integer("max_per_day").notNull().default(20),
    maxOpenThreads: integer("max_open_threads").notNull().default(5),
    autoCloseDays: integer("auto_close_days").notNull().default(14),
    notice: text("notice").notNull().default(""),
    updatedByUserId: text("updated_by_user_id"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    check("message_setting_minute_positive", sql`${table.maxPerMinute} > 0`),
    check("message_setting_day_positive", sql`${table.maxPerDay} > 0`),
  ],
);

export const messageBan = sqliteTable("message_ban", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  reason: text("reason").notNull().default(""),
  untilAt: integer("until_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  createdByUserId: text("created_by_user_id"),
});

export const messageThread = sqliteTable(
  "message_thread",
  {
    id: text("id").primaryKey(),
    category: text("category").notNull().default("other"),
    subject: text("subject").notNull(),
    requesterId: text("requester_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    pagePath: text("page_path"),
    status: text("status").notNull().default("open"),
    lastSenderRole: text("last_sender_role").notNull().default("user"),
    userUnread: integer("user_unread").notNull().default(0),
    adminUnread: integer("admin_unread").notNull().default(0),
    assigneeId: text("assignee_id"),
    firstAdminReplyAt: integer("first_admin_reply_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    lastMessageAt: integer("last_message_at", {
      mode: "timestamp_ms",
    }).notNull(),
    closedAt: integer("closed_at", { mode: "timestamp_ms" }),
    closedByUserId: text("closed_by_user_id"),
  },
  (table) => [
    index("message_thread_requester_idx").on(
      table.requesterId,
      table.lastMessageAt,
    ),
    index("message_thread_admin_queue_idx").on(
      table.status,
      table.adminUnread,
      table.lastMessageAt,
    ),
  ],
);

export const message = sqliteTable(
  "message",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => messageThread.id, { onDelete: "cascade" }),
    senderId: text("sender_id").notNull(),
    senderRole: text("sender_role").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("message_thread_created_idx").on(table.threadId, table.createdAt),
    index("message_sender_created_idx").on(table.senderId, table.createdAt),
  ],
);

/** 工单附件：只收图片，单张 ≤2MB，一条消息最多 4 张。
 *  字节存在 R2 私有桶，这里只记元数据；删消息时靠外键级联清行，
 *  R2 对象由调用方在删消息前显式清理（没有反向外键可用）。 */
export const messageAttachment = sqliteTable(
  "message_attachment",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => message.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => messageThread.id, { onDelete: "cascade" }),
    objectKey: text("object_key").notNull(),
    fileName: text("file_name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("message_attachment_message_idx").on(table.messageId),
    index("message_attachment_thread_idx").on(table.threadId),
  ],
);

export const messageBroadcast = sqliteTable(
  "message_broadcast",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull().default("info"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    link: text("link"),
    targetCount: integer("target_count").notNull().default(0),
    createdByUserId: text("created_by_user_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("message_broadcast_created_idx").on(table.createdAt)],
);
