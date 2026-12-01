import type { PagesFunction } from "@cloudflare/workers-types";
import type { AdminPointsSetting } from "../../../../src/lib/admin-points";
import { CHECKIN_AWARD_MAX, readPointsSetting } from "../../../../src/lib/points";
import { authorizeAdmin, json, methodNotAllowed } from "./_shared";

/**
 * 积分配置：签到随机区间与三项加成。
 *
 * 只影响之后发生的签到：历史 daily_checkin 与积分流水都是当时的金额，
 * 改这里不会回溯重算。
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await authorizeAdmin(request, env);
  if ("error" in gate) return gate.error;

  const setting = await readPointsSetting(env.DB);
  return json({ setting } satisfies { setting: AdminPointsSetting });
};

/** 读一个整数配置：必须是整数、落在 [0, CHECKIN_AWARD_MAX] */
const readField = (value: unknown) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  if (value < 0 || value > CHECKIN_AWARD_MAX) return null;
  return value;
};

export const onRequestPatch: PagesFunction<Env> = async ({ request, env }) => {
  // authorizeAdmin 里已经带了同源校验
  const gate = await authorizeAdmin(request, env);
  if ("error" in gate) return gate.error;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "请求内容格式无效。" }, 400);
  }
  const input = payload as Record<string, unknown>;

  const checkinMin = readField(input.checkinMin);
  const checkinMax = readField(input.checkinMax);
  const bonusSaturday = readField(input.bonusSaturday);
  const bonusSunday = readField(input.bonusSunday);
  const bonusHoliday = readField(input.bonusHoliday);

  if (
    checkinMin === null ||
    checkinMax === null ||
    bonusSaturday === null ||
    bonusSunday === null ||
    bonusHoliday === null
  ) {
    return json(
      {
        error: `所有配置都必须是 0 到 ${CHECKIN_AWARD_MAX} 之间的整数。`,
      },
      400,
    );
  }
  if (checkinMin > checkinMax) {
    return json({ error: "随机区间的最小值不能大于最大值。" }, 400);
  }

  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO point_setting
         (id, checkin_reward, checkin_min, checkin_max,
          bonus_saturday, bonus_sunday, bonus_holiday,
          updated_at, updated_by_user_id)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         checkin_reward = excluded.checkin_reward,
         checkin_min = excluded.checkin_min,
         checkin_max = excluded.checkin_max,
         bonus_saturday = excluded.bonus_saturday,
         bonus_sunday = excluded.bonus_sunday,
         bonus_holiday = excluded.bonus_holiday,
         updated_at = excluded.updated_at,
         updated_by_user_id = excluded.updated_by_user_id`,
    )
      // checkin_reward 只是给部署窗口里的旧代码留的镜像，取区间上限
      .bind(
        checkinMax,
        checkinMin,
        checkinMax,
        bonusSaturday,
        bonusSunday,
        bonusHoliday,
        now,
        gate.userId,
      )
      .run();
  } catch {
    // 迁移 0057 还没执行时给出明确提示，而不是 500
    return json({ error: "配置表尚未升级，请先执行 migrations/0057。" }, 503);
  }

  const setting = await readPointsSetting(env.DB);
  return json({ setting } satisfies { setting: AdminPointsSetting });
};

export const onRequest: PagesFunction<Env> = (context) => {
  const method = context.request.method;
  if (method === "GET") return onRequestGet(context);
  if (method === "PATCH") return onRequestPatch(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, PATCH" },
  });
};
