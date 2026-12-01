import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../src/lib/auth";
import { isCommentAdmin } from "../../../src/lib/comment-admin";
import { attachmentsByMessage } from "../../../src/lib/message-attachment";
import { mapMessageRow } from "../../../src/lib/message";

export const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });

export const readJson = async (
  request: Request,
): Promise<Record<string, unknown> | null> => {
  try {
    const payload = (await request.json()) as unknown;
    return payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/** 同源校验 + 会话；失败时直接给出可返回的 Response */
export const requireUser = async (
  request: Request,
  env: Env,
): Promise<{ userId: string } | { response: Response }> => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return { response: json({ error: "请求来源不受信任。" }, 403) };
  }
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return { response: json({ error: "请先登录。", code: "auth" }, 401) };
  }
  return { userId: session.user.id };
};

export const requireAdmin = async (
  request: Request,
  env: Env,
): Promise<{ userId: string } | { response: Response }> => {
  const gate = await requireUser(request, env);
  if ("response" in gate) return gate;
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, gate.userId)) {
    return { response: json({ error: "你没有站内信管理权限。" }, 403) };
  }
  return gate;
};

export interface OwnerThread {
  id: string;
  category: string;
  subject: string;
  status: string;
  userUnread: number;
  adminUnread: number;
  createdAt: number;
  lastMessageAt: number;
  closedAt: number | null;
}

/** 工单 id 固定紧跟 `/messages/` 一段；只接受 UUID 形状 */
export const threadIdFrom = (request: Request) => {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const at = parts.lastIndexOf("messages");
  const id = at >= 0 ? parts[at + 1] : undefined;
  return id && /^[a-zA-Z0-9-]{8,64}$/.test(id) ? id : null;
};

export const lastSegment = (request: Request) => {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  return parts.at(-1) ?? "";
};

export const loadOwnedThread = async (
  env: Env,
  threadId: string,
  userId: string,
) => {
  const thread = await env.DB.prepare(
    `SELECT id, category, subject, status,
            user_unread AS userUnread, admin_unread AS adminUnread,
            created_at AS createdAt, last_message_at AS lastMessageAt,
            closed_at AS closedAt
     FROM message_thread WHERE id = ? AND requester_id = ?`,
  )
    .bind(threadId, userId)
    .first<OwnerThread>();
  return thread ?? null;
};

export const requireOwnerThread = async (
  request: Request,
  env: Env,
): Promise<
  | { userId: string; thread: OwnerThread }
  | { response: Response }
> => {
  const gate = await requireUser(request, env);
  if ("response" in gate) return gate;
  const threadId = threadIdFrom(request);
  if (!threadId) {
    return { response: json({ error: "工单编号无效。" }, 400) };
  }
  const thread = await loadOwnedThread(env, threadId, gate.userId);
  // 不存在与没权限统一 404，不给人枚举
  if (!thread) {
    return { response: json({ error: "工单不存在。" }, 404) };
  }
  return { userId: gate.userId, thread };
};

export const adminThreadExists = async (env: Env, threadId: string) =>
  Boolean(
    await env.DB.prepare(`SELECT id FROM message_thread WHERE id = ?`)
      .bind(threadId)
      .first<{ id: string }>(),
  );

export const methodNotAllowed = (allow: string) =>
  new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: allow },
  });

export type ApiHandler = PagesFunction<Env>;

/** 把消息行映射成对外的形状，并把附件并进去（一次批量取，不做 N+1） */
export const withAttachments = async (
  db: D1Database,
  rows: Record<string, unknown>[],
) => {
  const messages = rows.map(mapMessageRow);
  const attachments = await attachmentsByMessage(
    db,
    messages.map((item) => item.id),
  );
  return messages.map((item) => ({
    ...item,
    attachments: attachments.get(item.id) ?? [],
  }));
};
