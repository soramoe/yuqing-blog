import type { PagesFunction } from "@cloudflare/workers-types";
import {
  decodeCursor,
  encodeCursor,
  loadUnreadSummary,
} from "../../../src/lib/message";
import {
  json,
  methodNotAllowed,
  readJson,
  requireUser,
} from "../messages/_shared";

const PAGE_SIZE = 30;

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  readAt: number | null;
  createdAt: number;
}

const list: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireUser(request, env);
  if ("response" in gate) return gate.response;

  const url = new URL(request.url);
  const unreadOnly = url.searchParams.get("filter") === "unread";
  const type = (url.searchParams.get("type") ?? "").trim().slice(0, 30);
  const cursor = decodeCursor(url.searchParams.get("cursor"));

  const where = ["user_id = ?"];
  const bindings: (string | number)[] = [gate.userId];
  if (unreadOnly) where.push("read_at IS NULL");
  if (type === "alert") {
    where.push("type IN ('warning', 'error')");
  } else if (type) {
    where.push("type = ?");
    bindings.push(type);
  }
  if (cursor) {
    where.push("(created_at < ? OR (created_at = ? AND id < ?))");
    bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }

  const rows = await env.DB.prepare(
    `SELECT id, type, title, body, link, read_at AS readAt, created_at AS createdAt
     FROM notification
     WHERE ${where.join(" AND ")}
     ORDER BY created_at DESC, id DESC
     LIMIT ${PAGE_SIZE + 1}`,
  )
    .bind(...bindings)
    .all<NotificationRow>();

  const items = rows.results ?? [];
  const visible = items.slice(0, PAGE_SIZE);
  const tail = visible[visible.length - 1];
  const nextCursor =
    items.length > PAGE_SIZE && tail
      ? encodeCursor(Number(tail.createdAt), String(tail.id))
      : null;

  const summary = await loadUnreadSummary(env.DB, gate.userId);

  return json({
    unread: summary.notices,
    ticketUnread: summary.tickets,
    total: summary.total,
    nextCursor,
    items: visible.map((row) => ({
      ...row,
      readAt: row.readAt ? Number(row.readAt) : null,
      createdAt: Number(row.createdAt),
    })),
  });
};

const markRead: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireUser(request, env);
  if ("response" in gate) return gate.response;

  const input = await readJson(request);
  const now = Date.now();

  if (input?.all === true) {
    await env.DB.prepare(
      `UPDATE notification SET read_at = ? WHERE user_id = ? AND read_at IS NULL`,
    )
      .bind(now, gate.userId)
      .run();
    return json({ ok: true });
  }

  const id = typeof input?.id === "string" ? input.id : "";
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) {
    return json({ error: "通知标识无效。" }, 400);
  }
  await env.DB.prepare(
    `UPDATE notification SET read_at = ?
     WHERE id = ? AND user_id = ? AND read_at IS NULL`,
  )
    .bind(now, id, gate.userId)
    .run();
  return json({ ok: true });
};

/** 删除：`?id=` 删单条；`?scope=read` 清空已读。未读的一条都不会被误删。 */
const remove: PagesFunction<Env> = async ({ request, env }) => {
  const gate = await requireUser(request, env);
  if ("response" in gate) return gate.response;

  const url = new URL(request.url);
  if (url.searchParams.get("scope") === "read") {
    const result = await env.DB.prepare(
      `DELETE FROM notification WHERE user_id = ? AND read_at IS NOT NULL`,
    )
      .bind(gate.userId)
      .run();
    return json({ ok: true, deleted: Number(result.meta?.changes ?? 0) });
  }

  const id = (url.searchParams.get("id") ?? "").trim();
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) {
    return json({ error: "通知标识无效。" }, 400);
  }
  const result = await env.DB.prepare(
    `DELETE FROM notification WHERE id = ? AND user_id = ?`,
  )
    .bind(id, gate.userId)
    .run();
  return json({ ok: true, deleted: Number(result.meta?.changes ?? 0) });
};

export const onRequest: PagesFunction<Env> = (context) => {
  const method = context.request.method;
  if (method === "GET") return list(context);
  if (method === "POST") return markRead(context);
  if (method === "DELETE") return remove(context);
  return methodNotAllowed("GET, POST, DELETE");
};
