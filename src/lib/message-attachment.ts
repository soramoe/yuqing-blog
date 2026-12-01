// 工单附件的共用地基：上限、魔数嗅探、对象键、行映射。
//
// 只收位图（png / jpeg / webp / gif / avif），**故意不收 svg**——svg 里能塞
// <script>，同一份字节从 /api/messages/attachments/<id> 直出会被当成文档执行。
// 类型判定一律看魔数，不看浏览器给的 Content-Type。

export const TICKET_ATTACHMENT_MAX_FILES = 4;
export const TICKET_ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024;
export const TICKET_ATTACHMENT_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/avif";

export interface AttachmentItem {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((byte, index) => bytes[offset + index] === byte);

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

/** 看图头，不认识就返回 null（含 svg 与伪造的 Content-Type） */
export const sniffImage = (bytes: Uint8Array) => {
  if (bytes.length < 16) return null;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: "image/png", ext: "png" };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (ascii(bytes, 0, 4) === "GIF8") return { mime: "image/gif", ext: "gif" };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  if (ascii(bytes, 4, 4) === "ftyp" && /^avi[fs]$/.test(ascii(bytes, 8, 4))) {
    return { mime: "image/avif", ext: "avif" };
  }
  return null;
};

export const attachmentObjectKey = (threadId: string, id: string, ext: string) =>
  `tickets/${threadId}/${id}.${ext}`;

export const attachmentUrl = (id: string) => `/api/messages/attachments/${id}`;

export const formatBytes = (size: number) =>
  size >= 1024 * 1024
    ? `${(size / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(size / 1024))} KB`;

/** 一次把消息 id 批量取附件，避免 N+1 */
export async function attachmentsByMessage(
  db: D1Database,
  messageIds: string[],
): Promise<Map<string, AttachmentItem[]>> {
  const map = new Map<string, AttachmentItem[]>();
  if (!messageIds.length) return map;
  const placeholders = messageIds.map(() => "?").join(",");
  const { results } = await db
    .prepare(
      `SELECT id, message_id AS messageId, file_name AS fileName,
              mime, size
       FROM message_attachment
       WHERE message_id IN (${placeholders})
       ORDER BY created_at, id`,
    )
    .bind(...messageIds)
    .all<{
      id: string;
      messageId: string;
      fileName: string;
      mime: string;
      size: number;
    }>();
  for (const row of results ?? []) {
    const list = map.get(row.messageId) ?? [];
    list.push({
      id: row.id,
      name: row.fileName,
      mime: row.mime,
      size: Number(row.size),
      url: attachmentUrl(row.id),
    });
    map.set(row.messageId, list);
  }
  return map;
}

/** 删除一批消息对应的 R2 对象（D1 行由外键级联处理） */
export async function deleteAttachmentsOf(
  db: D1Database,
  bucket: R2Bucket,
  messageIds: string[],
) {
  if (!messageIds.length) return;
  const placeholders = messageIds.map(() => "?").join(",");
  const { results } = await db
    .prepare(
      `SELECT object_key AS objectKey FROM message_attachment
       WHERE message_id IN (${placeholders})`,
    )
    .bind(...messageIds)
    .all<{ objectKey: string }>();
  const keys = (results ?? []).map((row) => row.objectKey);
  if (!keys.length) return;
  await bucket.delete(keys);
}
