import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import type { AdminPointsSetting } from "../../../../src/lib/admin-points";
import {
  CHECKIN_REWARD_MAX,
  CHECKIN_REWARD_MIN,
  readPointsSetting,
} from "../../../../src/lib/points";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const authorize = async (request: Request, env: Env) => {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return { error: json({ error: "请先登录。" }, 401) };
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return { error: json({ error: "你没有积分管理权限。" }, 403) };
  }
  return { userId: session.user.id };
};

/**
 * 积分配置（目前只有每日签到奖励）。
 *
 * 只影响之后发生的签到：历史 daily_checkin.points 和积分流水都是当时的金额，
 * 改这里不会回溯重算。
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await authorize(request, env);
  if ("error" in gate) return gate.error;

  const setting = await readPointsSetting(env.DB);
  return json({ setting } satisfies { setting: AdminPointsSetting });
};

export const onRequestPatch: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const gate = await authorize(request, env);
  if ("error" in gate) return gate.error;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "请求内容格式无效。" }, 400);
  }
  const input = payload as { checkinReward?: unknown };
  const reward =
    typeof input.checkinReward === "number"
      ? Math.trunc(input.checkinReward)
      : NaN;
  if (
    !Number.isSafeInteger(reward) ||
    reward < CHECKIN_REWARD_MIN ||
    reward > CHECKIN_REWARD_MAX
  ) {
    return json(
      {
        error: `签到奖励必须是 ${CHECKIN_REWARD_MIN} 到 ${CHECKIN_REWARD_MAX} 之间的整数。`,
      },
      400,
    );
  }

  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO point_setting (id, checkin_reward, updated_at, updated_by_user_id)
       VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         checkin_reward = excluded.checkin_reward,
         updated_at = excluded.updated_at,
         updated_by_user_id = excluded.updated_by_user_id`,
    )
      .bind(reward, now, gate.userId)
      .run();
  } catch {
    // 迁移 0055 还没执行时给出明确提示，而不是 500
    return json({ error: "配置表尚未创建，请先执行 migrations/0055。" }, 503);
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
