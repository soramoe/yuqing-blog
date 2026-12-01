import type { PagesFunction } from "@cloudflare/workers-types";
import { adminUserIdList } from "../../../../src/lib/comment-admin";
import { attachmentsByMessage } from "../../../../src/lib/message-attachment";
import {
  appendMessage,
  checkSendLimit,
  excerptOf,
  loadMessageSetting,
  mapMessageRow,
  sanitizeBody,
} from "../../../../src/lib/message";
import { notifyUser } from "../../../../src/lib/notify";
import {
  json,
  methodNotAllowed,
  readJson,
  requireOwnerThread,
  withAttachments,
} from "../_shared";

const getThread: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireOwnerThread(request, env);
  if ("response" in gate) return gate.response;

  const afterParam = new URL(request.url).searchParams.get("after");
  const after =
    afterParam && /^\d{1,16}$/.test(afterParam) ? Number(afterParam) : 0;

  const [messages] = await Promise.all([
    env.DB.prepare(
      `SELECT id, thread_id AS threadId, sender_id AS senderId,
              sender_role AS senderRole, body, created_at AS createdAt,
              deleted_at AS deletedAt
       FROM message
       WHERE thread_id = ? AND created_at > ?
       ORDER BY created_at, id
       LIMIT 200`,
    )
      .bind(gate.thread.id, after)
      .all<Record<string, unknown>>(),
    // 打开详情即视为已读，用户侧未读清零
    env.DB.prepare(`UPDATE message_thread SET user_unread = 0 WHERE id = ?`)
      .bind(gate.thread.id)
      .run(),
  ]);

  return json({
    thread: {
      id: gate.thread.id,
      category: gate.thread.category,
      subject: gate.thread.subject,
      status: gate.thread.status,
      createdAt: Number(gate.thread.createdAt),
      lastMessageAt: Number(gate.thread.lastMessageAt),
      closedAt: gate.thread.closedAt ? Number(gate.thread.closedAt) : null,
    },
    messages: await withAttachments(env.DB, messages.results ?? []),
  });
};

const reply: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireOwnerThread(request, env);
  if ("response" in gate) return gate.response;

  const setting = await loadMessageSetting(env.DB);
  const limit = await checkSendLimit(env.DB, gate.userId, setting, {
    isNewThread: false,
  });
  if (!limit.ok) {
    return json(
      { error: limit.error },
      limit.status ?? 429,
      limit.retryAfter ? { "Retry-After": String(limit.retryAfter) } : {},
    );
  }

  const input = await readJson(request);
  const body = sanitizeBody(input?.body);
  if (!body) return json({ error: "内容需要 1–2000 个字。" }, 400);

  const saved = await appendMessage(env.DB, {
    threadId: gate.thread.id,
    senderId: gate.userId,
    senderRole: "user",
    body,
  });

  const link = `/admin/messages/?id=${gate.thread.id}`;
  await Promise.all(
    adminUserIdList(env.COMMENT_ADMIN_USER_IDS).map((adminId) =>
      notifyUser(env.DB, adminId, {
        type: "info",
        title: `工单有新回复：${gate.thread.subject}`,
        body: excerptOf(body),
        link,
      }),
    ),
  );

  return json({ ok: true, id: saved.id, createdAt: saved.createdAt }, 201);
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return getThread(context);
  if (context.request.method === "POST") return reply(context);
  return methodNotAllowed("GET, POST");
};
