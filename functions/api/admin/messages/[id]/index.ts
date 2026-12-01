import type { PagesFunction } from "@cloudflare/workers-types";
import { sendMessageEmail } from "../../../../../src/lib/email";
import {
  appendMessage,
  isMessageCategory,
  isMessageStatus,
  sanitizeBody,
} from "../../../../../src/lib/message";
import { notifyUser } from "../../../../../src/lib/notify";
import {
  json,
  methodNotAllowed,
  readJson,
  requireAdmin,
  threadIdFrom,
  withAttachments,
} from "../../../messages/_shared";

interface AdminThread {
  id: string;
  category: string;
  subject: string;
  status: string;
  requesterId: string;
  lastSenderRole: string;
  userUnread: number;
  adminUnread: number;
  createdAt: number;
  lastMessageAt: number;
  closedAt: number | null;
  userName: string;
  userEmail: string;
  uid: number | null;
  messageEmail: number;
}

const load = async (env: Env, id: string) =>
  env.DB.prepare(
    `SELECT t.id, t.category, t.subject, t.status, t.requester_id AS requesterId,
            t.last_sender_role AS lastSenderRole,
            t.user_unread AS userUnread, t.admin_unread AS adminUnread,
            t.created_at AS createdAt, t.last_message_at AS lastMessageAt,
            t.closed_at AS closedAt,
            u.name AS userName, u.email AS userEmail, p.uid AS uid,
            COALESCE(p.message_email, 1) AS messageEmail
     FROM message_thread t
     JOIN user u ON u.id = t.requester_id
     LEFT JOIN user_profile p ON p.user_id = t.requester_id
     WHERE t.id = ?`,
  )
    .bind(id)
    .first<AdminThread>();

const requireThread = async (request: Request, env: Env) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate;
  const threadId = threadIdFrom(request);
  if (!threadId) return { response: json({ error: "工单编号无效。" }, 400) };
  const thread = await load(env, threadId);
  if (!thread) return { response: json({ error: "工单不存在。" }, 404) };
  return { ...gate, thread };
};

const getThread: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireThread(request, env);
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
    env.DB.prepare(`UPDATE message_thread SET admin_unread = 0 WHERE id = ?`)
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
      user: {
        id: gate.thread.requesterId,
        name: gate.thread.userName,
        email: gate.thread.userEmail,
        uid: gate.thread.uid,
        messageEmail: Boolean(gate.thread.messageEmail),
      },
    },
    messages: await withAttachments(env.DB, messages.results ?? []),
  });
};

const reply: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireThread(request, env);
  if ("response" in gate) return gate.response;

  const input = await readJson(request);
  const body = sanitizeBody(input?.body);
  if (!body) return json({ error: "内容需要 1–2000 个字。" }, 400);

  const firstInBurst = gate.thread.lastSenderRole === "user";

  const saved = await appendMessage(env.DB, {
    threadId: gate.thread.id,
    senderId: gate.userId,
    senderRole: "admin",
    body,
  });

  await env.DB.prepare(
    `UPDATE message_thread SET assignee_id = COALESCE(assignee_id, ?) WHERE id = ?`,
  )
    .bind(gate.userId, gate.thread.id)
    .run();

  await notifyUser(env.DB, gate.thread.requesterId, {
    type: "info",
    title: `站长回复了：${gate.thread.subject}`,
    body: body.slice(0, 120),
    link: `/messages/?id=${gate.thread.id}`,
  });

  const wantEmail = input?.email === true || firstInBurst;
  let mailed = false;
  if (wantEmail && gate.thread.messageEmail) {
    try {
      await sendMessageEmail(env, {
        email: gate.thread.userEmail,
        title: gate.thread.subject,
        url: `${new URL(request.url).origin}/messages/?id=${gate.thread.id}`,
      });
      mailed = true;
    } catch (error) {
      // 邮件失败不影响回复本身，站内信已经落库
      console.error("message email failed", error);
    }
  }

  return json(
    { ok: true, id: saved.id, createdAt: saved.createdAt, mailed },
    201,
  );
};

const patchThread: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireThread(request, env);
  if ("response" in gate) return gate.response;

  const input = await readJson(request);
  if (!input) return json({ error: "参数格式无效。" }, 400);

  const sets: string[] = [];
  const bindings: (string | number | null)[] = [];
  let closedNow = false;

  if (input.status !== undefined) {
    if (!isMessageStatus(input.status)) {
      return json({ error: "状态无效。" }, 400);
    }
    const now = Date.now();
    sets.push("status = ?");
    bindings.push(input.status);
    if (input.status === "closed") {
      sets.push("closed_at = ?", "closed_by_user_id = ?");
      bindings.push(now, gate.userId);
      closedNow = gate.thread.status !== "closed";
      if (closedNow) {
        sets.push("user_unread = 0");
      }
    } else {
      sets.push("closed_at = NULL", "closed_by_user_id = NULL");
    }
  }

  if (input.category !== undefined) {
    if (!isMessageCategory(input.category)) {
      return json({ error: "分类无效。" }, 400);
    }
    sets.push("category = ?");
    bindings.push(input.category);
  }

  if (!sets.length) return json({ ok: true, updated: false });

  sets.push("updated_at = ?");
  bindings.push(Date.now());
  bindings.push(gate.thread.id);

  await env.DB.prepare(
    `UPDATE message_thread SET ${sets.join(", ")} WHERE id = ?`,
  )
    .bind(...bindings)
    .run();

  if (closedNow && gate.thread.messageEmail) {
    try {
      await sendMessageEmail(env, {
        email: gate.thread.userEmail,
        title: gate.thread.subject,
        url: `${new URL(request.url).origin}/messages/?id=${gate.thread.id}`,
      });
    } catch (error) {
      console.error("message email failed", error);
    }
  }

  return json({ ok: true, updated: true });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return getThread(context);
  if (context.request.method === "POST") return reply(context);
  if (context.request.method === "PATCH") return patchThread(context);
  return methodNotAllowed("GET, POST, PATCH");
};
