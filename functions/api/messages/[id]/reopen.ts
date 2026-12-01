import type { PagesFunction } from "@cloudflare/workers-types";
import { adminUserIdList } from "../../../../src/lib/comment-admin";
import { loadMessageSetting } from "../../../../src/lib/message";
import { notifyUser } from "../../../../src/lib/notify";
import { json, methodNotAllowed, requireOwnerThread } from "../_shared";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireOwnerThread(request, env);
  if ("response" in gate) return gate.response;

  if (gate.thread.status !== "closed") {
    return json({ ok: true, status: gate.thread.status });
  }

  const setting = await loadMessageSetting(env.DB);
  if (!setting.enabled) {
    return json({ error: "站内信暂时关闭。" }, 503);
  }

  const open = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM message_thread
     WHERE requester_id = ? AND status <> 'closed'`,
  )
    .bind(gate.userId)
    .first<{ total: number }>();
  if (Number(open?.total ?? 0) >= setting.maxOpenThreads) {
    return json(
      { error: "你还有未关闭的工单，先处理那边再来重开。" },
      409,
    );
  }

  const now = Date.now();
  await env.DB.prepare(
    `UPDATE message_thread
     SET status = 'open', closed_at = NULL, closed_by_user_id = NULL,
         updated_at = ?, admin_unread = admin_unread + 1
     WHERE id = ?`,
  )
    .bind(now, gate.thread.id)
    .run();

  const link = `/admin/messages/?id=${gate.thread.id}`;
  await Promise.all(
    adminUserIdList(env.COMMENT_ADMIN_USER_IDS).map((adminId) =>
      notifyUser(env.DB, adminId, {
        type: "info",
        title: `工单被重新打开：${gate.thread.subject}`,
        body: "用户重新打开了已关闭的工单。",
        link,
      }),
    ),
  );

  return json({ ok: true, status: "open" });
};

export const onRequest: PagesFunction<Env> = (context) =>
  context.request.method === "POST"
    ? onRequestPost(context)
    : methodNotAllowed("POST");
