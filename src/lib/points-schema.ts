import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";

export const pointAccount = sqliteTable("point_account", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  balance: integer("balance").default(0).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
    .notNull(),
});

export const dailyCheckin = sqliteTable(
  "daily_checkin",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    checkinDate: text("checkin_date").notNull(),
    points: integer("points").notNull(),
    /** 明细：基础随机值 + 两项加成。老行 base_points 为 NULL，合计仍看 points */
    basePoints: integer("base_points"),
    weekendBonus: integer("weekend_bonus").notNull().default(0),
    holidayBonus: integer("holiday_bonus").notNull().default(0),
    /** 日历备注（春节 / 调休上班），事后对账用 */
    calendarLabel: text("calendar_label"),
    transactionId: text("transaction_id").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("daily_checkin_user_date_unique").on(
      table.userId,
      table.checkinDate,
    ),
    index("daily_checkin_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
  ],
);

/** 签到日历：某一天是假期还是调休上班，以及当天的额外积分。
 *  没行 = 普通日；周六/周日的加成由 weekday 决定，这里只做覆盖。 */
export const checkinCalendar = sqliteTable(
  "checkin_calendar",
  {
    day: text("day").primaryKey(),
    kind: text("kind").notNull().default("holiday"),
    label: text("label").notNull().default(""),
    bonusOverride: integer("bonus_override"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    check(
      "checkin_calendar_kind",
      sql`${table.kind} in ('holiday','workday')`,
    ),
  ],
);

export const pointTransaction = sqliteTable(  "point_transaction",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    type: text("type").notNull(),
    description: text("description").notNull(),
    referenceId: text("reference_id").notNull().unique(),
    balanceAfter: integer("balance_after").notNull(),
    operatorUserId: text("operator_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("point_transaction_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
  ],
);
