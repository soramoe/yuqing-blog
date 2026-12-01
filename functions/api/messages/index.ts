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
import {
  attachmentObjectKey,
  formatBytes,
  sniffImage,
  TICKET_ATTACHMENT_MAX_BYTES,
  TICKET_ATTACHMENT_MAX_FILES,
} from "../../../src/lib/message-attachment";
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

/** 新建工单：JSON（老客户端）与 multipart（带图）都吃 */
const parseCompose = async (
  request: Request,
): Promise<{ input: Record<string, unknown>; files: File[] } | null> => {
  const type = request.headers.get("Content-Type") ?? "";
  if (type.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return null;
    }
    const files = form
      .getAll("files")
      .filter((value): value is File => value instanceof File && value.size > 0);
    return {
      input: {
        category: form.get("category"),
        subject: form.get("subject"),
        body: form.get("body"),
        pagePath: form.get("pagePath"),
      },
      files,
    };
  }
  try {
    const payload = (await request.json()) as unknown;
    return {
      input:
        payload && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {},
      files: [],
    };
  } catch {
    return null;
  }
};

/** 文件名只用来显示：去掉路径与控制字符，留 80 字 */
const displayName = (name: string) =>
  (name.split(/[\\/]/).pop() ?? "图片")
    .replace(/[\u0000-\u001f<>"]/g, "")
    .trim()
    .slice(0, 80) || "图片";

const checkAttachmentFiles = (files: File[]) => {
  if (files.length > TICKET_ATTACHMENT_MAX_FILES) {
    return `一次最多带 ${TICKET_ATTACHMENT_MAX_FILES} 张图。`;
  }
  const limitLabel = `${TICKET_ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB`;
  for (const file of files) {
    if (file.size > TICKET_ATTACHMENT_MAX_BYTES) {
      return `「${displayName(file.name)}」有 ${formatBytes(file.size)}，单张不能超过 ${limitLabel}。`;
    }
  }
  return null;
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

  const parsed = await parseCompose(request);
  if (!parsed) return json({ error: "参数格式无效。" }, 400);
  const { input, files } = parsed;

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

  const fileError = checkAttachmentFiles(files);
  if (fileError) return json({ error: fileError }, 400);

  const now = Date.now();
  const threadId = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const category: MessageCategory = input.category;

  // 先嗅探再落盘：不认识的字节一个都不进 R2
  const prepared: {
    id: string;
    key: string;
    name: string;
    mime: string;
    size: number;
    bytes: Uint8Array;
  }[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sniffed = sniffImage(bytes);
    if (!sniffed) {
      return json(
        { error: `「${displayName(file.name)}」不是支持的图片（png / jpeg / webp / gif / avif）。` },
        400,
      );
    }
    const id = crypto.randomUUID();
    prepared.push({
      id,
      key: attachmentObjectKey(threadId, id, sniffed.ext),
      name: displayName(file.name),
      mime: sniffed.mime,
      size: bytes.byteLength,
      bytes,
    });
  }

  const uploaded: string[] = [];
  try {
    for (const item of prepared) {
      await env.MEDIA_PRIVATE_BUCKET.put(item.key, item.bytes, {
        httpMetadata: { contentType: item.mime },
      });
      uploaded.push(item.key);
    }
  } catch {
    if (uploaded.length) {
      await env.MEDIA_PRIVATE_BUCKET.delete(uploaded).catch(() => {});
    }
    return json({ error: "图片上传失败，请重试。" }, 502);
  }

  const statements = [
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
    ...prepared.map((item) =>
      env.DB.prepare(
        `INSERT INTO message_attachment
           (id, message_id, thread_id, object_key, file_name, mime, size, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        item.id,
        messageId,
        threadId,
        item.key,
        item.name,
        item.mime,
        item.size,
        now,
      ),
    ),
  ];

  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (uploaded.length) {
      await env.MEDIA_PRIVATE_BUCKET.delete(uploaded).catch(() => {});
    }
    throw error;
  }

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
