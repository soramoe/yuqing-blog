import type { PagesFunction } from "@cloudflare/workers-types";
import { escapeLike } from "../../../../src/lib/comment-admin";
import {
  autoCloseStaleThreads,
  decodeCursor,
  encodeCursor,
  excerptOf,
  isMessageCategory,
  isMessageStatus,
  loadMessageSetting,
  mapThreadRow,
  sanitizeBody,
  sanitizeSubject,
  type MessageStatus,
} from "../../../../src/lib/message";
import { notifyUser } from "../../../../src/lib/notify";
import {
  json,
  methodNotAllowed,
  readJson,
  requireAdmin,
} from "../../messages/_shared";

const PAGE_SIZE = 20;

const listQueue: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const setting = await loadMessageSetting(env.DB);
  const autoClosed = await autoCloseStaleThreads(env.DB, setting);

  const url = new URL(request.url);
  const statusParam = url.searchParams.get("status") ?? "open";
  const status: MessageStatus | null =
    statusParam === "all"
      ? null
      : isMessageStatus(statusParam)
        ? statusParam
        : "open";
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
  const uidParam = (url.searchParams.get("uid") ?? "").trim();
  const uid = /^\d{1,10}$/.test(uidParam) ? Number(uidParam) : null;

  const where: string[] = [];
  const bindings: (string | number)[] = [];

  if (status) {
    where.push("t.status = ?");
    bindings.push(status);
  }
  if (uid !== null) {
    where.push("p.uid = ?");
    bindings.push(uid);
  }
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    where.push(
      "(t.subject LIKE ? ESCAPE '!' OR u.name LIKE ? ESCAPE '!' OR u.email LIKE ? ESCAPE '!')",
    );
    bindings.push(pattern, pattern, pattern);
  }
  if (cursor) {
    where.push("(t.last_message_at < ? OR (t.last_message_at = ? AND t.id < ?))");
    bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }

  const condition = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const rows = await env.DB.prepare(
    `SELECT t.id, t.category, t.subject, t.status,
            t.last_sender_role AS lastSenderRole,
            t.user_unread AS userUnread, t.admin_unread AS adminUnread,
            t.last_message_at AS lastMessageAt, t.created_at AS createdAt,
            t.closed_at AS closedAt,
            u.name AS userName, u.email AS userEmail, p.uid AS uid,
            (SELECT m.body FROM message m
              WHERE m.thread_id = t.id
              ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS excerpt
     FROM message_thread t
     JOIN user u ON u.id = t.requester_id
     LEFT JOIN user_profile p ON p.user_id = t.requester_id
     ${condition}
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

  const [counts, unread] = await Promise.all([
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open,
         SUM(CASE WHEN status = 'replied' THEN 1 ELSE 0 END) AS replied,
         SUM(CASE WHEN status <> 'closed' THEN 1 ELSE 0 END) AS active
       FROM message_thread`,
    ).first<Record<string, number>>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(admin_unread), 0) AS total FROM message_thread`,
    ).first<{ total: number }>(),
  ]);

  return json({
    threads: visible.map((row) => {
      const thread = mapThreadRow(row);
      return {
        ...thread,
        excerpt: excerptOf(thread.excerpt),
        user: {
          name: String(row.userName ?? ""),
          email: String(row.userEmail ?? ""),
          uid: row.uid === null || row.uid === undefined ? null : Number(row.uid),
        },
      };
    }),
    nextCursor,
    autoClosed,
    counts: {
      open: Number(counts?.open ?? 0),
      replied: Number(counts?.replied ?? 0),
      active: Number(counts?.active ?? 0),
    },
    unread: Number(unread?.total ?? 0),
    setting: {
      enabled: setting.enabled,
      autoCloseDays: setting.autoCloseDays,
    },
  });
};

/** 站长主动开单：请求者仍是用户，第一条由站长发出 */
const openOnBehalf: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireAdmin(request, env);
  if ("response" in gate) return gate.response;

  const input = await readJson(request);
  const userId = typeof input?.userId === "string" ? input.userId : "";
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(userId)) {
    return json({ error: "用户编号无效。" }, 400);
  }
  if (!isMessageCategory(input?.category)) {
    return json({ error: "请选择分类。" }, 400);
  }
  const subject = sanitizeSubject(input?.subject);
  if (!subject) return json({ error: "标题需要 1–80 个字。" }, 400);
  const body = sanitizeBody(input?.body);
  if (!body) return json({ error: "内容需要 1–2000 个字。" }, 400);

  const target = await env.DB.prepare(`SELECT id FROM user WHERE id = ?`)
    .bind(userId)
    .first<{ id: string }>();
  if (!target) return json({ error: "用户不存在。" }, 404);

  const now = Date.now();
  const threadId = crypto.randomUUID();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO message_thread
         (id, category, subject, requester_id, status, last_sender_role,
          user_unread, admin_unread, first_admin_reply_at,
          created_at, updated_at, last_message_at)
       VALUES (?, ?, ?, ?, 'replied', 'admin', 1, 0, ?, ?, ?, ?)`,
    ).bind(threadId, input?.category, subject, userId, now, now, now, now),
    env.DB.prepare(
      `INSERT INTO message (id, thread_id, sender_id, sender_role, body, created_at)
       VALUES (?, ?, ?, 'admin', ?, ?)`,
    ).bind(crypto.randomUUID(), threadId, gate.userId, body, now),
  ]);

  await notifyUser(env.DB, userId, {
    type: "info",
    title: `站长来信：${subject}`,
    body: excerptOf(body),
    link: `/messages/?id=${threadId}`,
    dedupeKey: `ticket:${threadId}:new`,
  });

  return json({ ok: true, id: threadId }, 201);
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return listQueue(context);
  if (context.request.method === "POST") return openOnBehalf(context);
  return methodNotAllowed("GET, POST");
};
