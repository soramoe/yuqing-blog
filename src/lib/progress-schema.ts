import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";

/** 首页贡献进度条的单行配置（id 恒为 1） */
export const siteProgress = sqliteTable(
  "site_progress",
  {
    id: integer("id").primaryKey(),
    enabled: integer("enabled", { mode: "boolean" }).default(false).notNull(),
    currency: text("currency").default("¥").notNull(),
    targetCents: integer("target_cents").default(0).notNull(),
    manualCents: integer("manual_cents").default(0).notNull(),
    pointsPerYuan: integer("points_per_yuan").default(100).notNull(),
    purpose: text("purpose").default("").notNull(),
    updatedByUserId: text("updated_by_user_id"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(0)
      .notNull(),
  },
  (table) => [
    check("site_progress_target_nonnegative", sql`${table.targetCents} >= 0`),
    check("site_progress_ratio_positive", sql`${table.pointsPerYuan} > 0`),
  ],
);

/** 排除名单：这些用户兑换积分码不计入进度 */
export const siteProgressExcludedUser = sqliteTable(
  "site_progress_excluded_user",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
);
