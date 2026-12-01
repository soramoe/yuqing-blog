import type { PagesFunction } from "@cloudflare/workers-types";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import { json, methodNotAllowed, requireUser } from "../_shared";

// 只给发起人与站长看：先认会话，再按 thread.requester_id 判权。
// 字节从私有桶直出，不落公开域名；nosniff + 明确 Content-Type，
// 加上只收位图，就不用担心附件被当成文档执行。
const getAttachment: PagesFunction<Env> = async ({ request, env, params }) => {
  const gate = await requireUser(request, env);
  if ("response" in gate) return gate.response;

  const id = String(params.id ?? "");
  if (!id) return json({ error: "附件编号无效。" }, 400);

  const row = await env.DB.prepare(
    `SELECT a.object_key AS objectKey, a.file_name AS fileName, a.mime, a.size,
            t.requester_id AS requesterId
     FROM message_attachment a
     JOIN message_thread t ON t.id = a.thread_id
     WHERE a.id = ?`,
  )
    .bind(id)
    .first<{
      objectKey: string;
      fileName: string;
      mime: string;
      size: number;
      requesterId: string;
    }>();
  if (!row) return json({ error: "附件不存在。" }, 404);

  const isOwner = row.requesterId === gate.userId;
  if (!isOwner && !isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, gate.userId)) {
    return json({ error: "无权查看这个附件。" }, 403);
  }

  const object = await env.MEDIA_PRIVATE_BUCKET.get(row.objectKey);
  if (!object) return json({ error: "附件文件已丢失。" }, 404);

  const headers = new Headers({
    "Content-Type": row.mime,
    "Content-Length": String(row.size),
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.fileName)}`,
  });
  return new Response(object.body, { headers });
};

export const onRequest: PagesFunction<Env> = (context) =>
  context.request.method === "GET"
    ? getAttachment(context)
    : methodNotAllowed("GET");
