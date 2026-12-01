import type { PagesFunction } from "@cloudflare/workers-types";
import { CHECKIN_AWARD_MAX, shiftDateKey } from "../../../../src/lib/points";
import type { AdminCheckinCalendarDay } from "../../../../src/lib/admin-points";
import {
  authorizeAdmin,
  isDateKey,
  json,
  methodNotAllowed,
} from "./_shared";

const MAX_BATCH_DAYS = 366;
const MAX_READ_DAYS = 62;

const readKind = (value: unknown) =>
  value === "holiday" || value === "workday" ? value : null;

const readBonus = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > CHECKIN_AWARD_MAX) {
    return undefined;
  }
  return number;
};

/** 读一段时间里的日历覆盖，给后台月视图用 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await authorizeAdmin(request, env);
  if ("error" in gate) return gate.error;

  const url = new URL(request.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!isDateKey(from) || !isDateKey(to) || from > to) {
    return json({ error: "日期范围无效。" }, 400);
  }
  if (shiftDateKey(from, MAX_READ_DAYS) < to) {
    return json({ error: `一次最多查询 ${MAX_READ_DAYS} 天。` }, 400);
  }

  const { results } = await env.DB.prepare(
    `SELECT day, kind, label, bonus_override AS bonusOverride
     FROM checkin_calendar WHERE day >= ? AND day <= ?
     ORDER BY day`,
  )
    .bind(from, to)
    .all<AdminCheckinCalendarDay>();

  return json({ days: results ?? [] } satisfies {
    days: AdminCheckinCalendarDay[];
  });
};

/**
 * 批量录一段日期（春节、国庆这种连休一次录完）。
 * 已存在的日期会被覆盖成本次的值。
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await authorizeAdmin(request, env);
  if ("error" in gate) return gate.error;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "请求内容格式无效。" }, 400);
  }
  const input = payload as Record<string, unknown>;

  if (!isDateKey(input.from) || !isDateKey(input.to) || input.from > input.to) {
    return json({ error: "日期范围无效。" }, 400);
  }
  const kind = readKind(input.kind);
  if (!kind) return json({ error: "请选择假期还是调休上班。" }, 400);

  const bonus = readBonus(input.bonusOverride);
  if (bonus === undefined) {
    return json(
      { error: `额外积分必须是 0 到 ${CHECKIN_AWARD_MAX} 之间的整数，或留空。` },
      400,
    );
  }
  const label = String(input.label ?? "")
    .replace(/[\u0000-\u001f<>"]/g, "")
    .trim()
    .slice(0, 40);

  const days: string[] = [];
  for (
    let cursor = input.from;
    cursor <= input.to && days.length < MAX_BATCH_DAYS;
    cursor = shiftDateKey(cursor, 1)
  ) {
    days.push(cursor);
  }
  if (days.length >= MAX_BATCH_DAYS && days.at(-1) !== input.to) {
    return json({ error: `一次最多录 ${MAX_BATCH_DAYS} 天。` }, 400);
  }

  const now = Date.now();
  try {
    await env.DB.batch(
      days.map((day) =>
        env.DB.prepare(
          `INSERT INTO checkin_calendar
             (day, kind, label, bonus_override, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (day) DO UPDATE SET
             kind = excluded.kind,
             label = excluded.label,
             bonus_override = excluded.bonus_override,
             updated_at = excluded.updated_at`,
        ).bind(day, kind, label, bonus, now, now),
      ),
    );
  } catch {
    return json({ error: "日历写入失败，请先执行 migrations/0057。" }, 503);
  }

  return json({ ok: true, days: days.length });
};

export const onRequest: PagesFunction<Env> = (context) => {
  const method = context.request.method;
  if (method === "GET") return onRequestGet(context);
  if (method === "POST") return onRequestPost(context);
  return methodNotAllowed("GET, POST");
};
