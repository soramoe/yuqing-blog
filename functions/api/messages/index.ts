import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";
import { adminUserIdList } from "../../../src/lib/comment-admin";
import {
  autoCloseStaleThreads,
  checkSendLimit,
  decodeCursor,
  encodeCursor,
  excerptOf,
  isMessageCategory,
  isMessageStatus,
  loadMessageSetting,
  loadUnreadSummary,
  mapThreadRow,
  normalizeMessagePath,
  sanitizeBody,
  sanitizeSubject,
  type MessageCategory,
  type MessageStatus,
} from "../../../src/lib/message";
import { notifyUser } from "../../../src/lib/notify";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });

const PAGE_SIZE = 20;

const authorize = async (request: Request, env: Env) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return { error: json({ error: "请求来源不受信任。" }, 403) };
  }
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return { error: json({ error: "请先登录。", code: "auth" }, 401) };
  }
  return { userId: session.user.id };
};

const listThreads: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await authorize(request, env);
  if ("error" in gate) return gate.error;

  const setting = await loadMessageSetting(env.DB);
  await autoCloseStaleThreads(env.DB, setting);

  const url = new URL(request.url);
  const statusParam = url.searchParams.get("status") ?? "all";
  const status: MessageStatus | null = isMessageStatus(statusParam)
    ? statusParam
    : null;
  const cursor = decodeCursor(url.searchParams.get("cursor"));

  const where = ["t.requester_id = ?"];
  const bindings: (string | number)[] = [gate.userId];
  if (status) {
    where.push("t.status = ?");
    bindings.push(status);
  }
  if (cursor) {
    where.push(
      "(t.last_message_at < ? OR (t.last_message_at = ? AND t.id < ?))",
    );
    bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }

  const rows = await env.DB.prepare(
    `SELECT t.id, t.category, t.subject, t.status,
            t.last_sender_role AS lastSenderRole,
            t.user_unread AS userUnread, t.admin_unread AS adminUnread,
            t.last_message_at AS lastMessageAt, t.created_at AS createdAt,
            t.closed_at AS closedAt,
            (SELECT m.body FROM message m
              WHERE m.thread_id = t.id
              ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS excerpt
     FROM message_thread t
     WHERE ${where.join(" AND ")}
     ORDER BY t.last_message_at DESC, t.id DESC
     LIMIT ${PAGE_SIZE + 1}`,
  )
    .bind(...bindings)
    .all<Record<string, unknown>>();

  const items = rows.results ?? [];
  const visible = items.slice(0, PAGE_SIZE);
  const tail = visible[visible.length - 1];
  const nextCursor =
    items.length > PAGE_SIZE && tail
      ? encodeCursor(Number(tail.lastMessageAt), String(tail.id))
      : null;

  const [summary, open] = await Promise.all([
    loadUnreadSummary(env.DB, gate.userId),
    env.DB.prepare(
      `SELECT COUNT(*) AS total FROM message_thread
       WHERE requester_id = ? AND status <> 'closed'`,
    )
      .bind(gate.userId)
      .first<{ total: number }>(),
  ]);

  return json({
    threads: visible.map((row) => {
      const thread = mapThreadRow(row);
      return { ...thread, excerpt: excerptOf(thread.excerpt) };
    }),
    nextCursor,
    unread: summary.tickets,
    notices: summary.notices,
    openCount: Number(open?.total ?? 0),
    setting: {
      enabled: setting.enabled,
      notice: setting.notice,
      maxOpenThreads: setting.maxOpenThreads,
      maxPerDay: setting.maxPerDay,
    },
  });
};

const createThread: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await authorize(request, env);
  if ("error" in gate) return gate.error;

  const setting = await loadMessageSetting(env.DB);
  const limit = await checkSendLimit(env.DB, gate.userId, setting, {
    isNewThread: true,
  });
  if (!limit.ok) {
    return json(
      { error: limit.error },
      limit.status ?? 429,
      limit.retryAfter ? { "Retry-After": String(limit.retryAfter) } : {},
    );
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "参数格式无效。" }, 400);
  }
  const input =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};

  if (!isMessageCategory(input.category)) {
    return json({ error: "请选择工单分类。" }, 400);
  }
  const subject = sanitizeSubject(input.subject);
  if (!subject) {
    return json({ error: `标题需要 1–80 个字。` }, 400);
  }
  const body = sanitizeBody(input.body);
  if (!body) {
    return json({ error: `内容需要 1–2000 个字。` }, 400);
  }
  const pagePath = normalizeMessagePath(input.pagePath);

  const now = Date.now();
  const threadId = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const category: MessageCategory = input.category;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO message_thread
         (id, category, subject, requester_id, page_path, status,
          last_sender_role, user_unread, admin_unread,
          created_at, updated_at, last_message_at)
       VALUES (?, ?, ?, ?, ?, 'open', 'user', 0, 1, ?, ?, ?)`,
    ).bind(threadId, category, subject, gate.userId, pagePath, now, now, now),
    env.DB.prepare(
      `INSERT INTO message (id, thread_id, sender_id, sender_role, body, created_at)
       VALUES (?, ?, ?, 'user', ?, ?)`,
    ).bind(messageId, threadId, gate.userId, body, now),
  ]);

  const link = `/admin/messages/?id=${threadId}`;
  await Promise.all(
    adminUserIdList(env.COMMENT_ADMIN_USER_IDS).map((adminId) =>
      notifyUser(env.DB, adminId, {
        type: "info",
        title: `新工单：${subject}`,
        body: excerptOf(body),
        link,
        dedupeKey: `ticket:${threadId}:new`,
      }),
    ),
  );

  return json({ ok: true, id: threadId }, 201);
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return listThreads(context);
  if (context.request.method === "POST") return createThread(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, POST" },
  });
};
