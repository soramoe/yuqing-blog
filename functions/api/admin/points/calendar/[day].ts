import type { PagesFunction } from "@cloudflare/workers-types";
import { CHECKIN_AWARD_MAX } from "../../../../../src/lib/points";
import { authorizeAdmin, isDateKey, json, methodNotAllowed } from "../_shared";

const readBonus = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > CHECKIN_AWARD_MAX) {
    return undefined;
  }
  return number;
};

/** 单日覆盖：标假期 / 标调休上班 / 改额外积分 */
export const onRequestPut: PagesFunction<Env> = async ({
  request,
  env,
  params,
}) => {
  const gate = await authorizeAdmin(request, env);
  if ("error" in gate) return gate.error;

  const day = params.day;
  if (!isDateKey(day)) return json({ error: "日期格式无效。" }, 400);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "请求内容格式无效。" }, 400);
  }
  const input = payload as Record<string, unknown>;

  const kind = input.kind === "workday" ? "workday" : "holiday";
  const bonus = readBonus(input.bonusOverride);
  if (bonus === undefined) {
    return json(
      { error: `额外积分必须是 0 到 ${CHECKIN_AWARD_MAX} 之间的整数，或留空用全局值。` },
      400,
    );
  }
  const label = String(input.label ?? "")
    .replace(/[\u0000-\u001f<>"]/g, "")
    .trim()
    .slice(0, 40);

  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO checkin_calendar
         (day, kind, label, bonus_override, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (day) DO UPDATE SET
         kind = excluded.kind,
         label = excluded.label,
         bonus_override = excluded.bonus_override,
         updated_at = excluded.updated_at`,
    )
      .bind(day, kind, label, bonus, now, now)
      .run();
  } catch {
    return json({ error: "日历写入失败，请先执行 migrations/0057。" }, 503);
  }

  return json({ ok: true, day, kind, label, bonusOverride: bonus });
};

/** 删掉那天的覆盖，恢复成普通日 */
export const onRequestDelete: PagesFunction<Env> = async ({
  request,
  env,
  params,
}) => {
  const gate = await authorizeAdmin(request, env);
  if ("error" in gate) return gate.error;

  const day = params.day;
  if (!isDateKey(day)) return json({ error: "日期格式无效。" }, 400);

  await env.DB.prepare(`DELETE FROM checkin_calendar WHERE day = ?`)
    .bind(day)
    .run();
  return json({ ok: true, day });
};

export const onRequest: PagesFunction<Env> = (context) => {
  const method = context.request.method;
  if (method === "PUT") return onRequestPut(context);
  if (method === "DELETE") return onRequestDelete(context);
  return methodNotAllowed("PUT, DELETE");
};
