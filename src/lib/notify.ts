// 站内信通知的唯一写入口。
//
// 之前 no one 往 notification 写：唯一的生产者 system-notify.ts 随 Colab 适配器一起删了，
// 收件箱因此恒空。所有业务事件现在统一走这里，靠 dedupe_key 唯一索引吃掉重试。
//
// 两种语义：
//   notifyUser  单发（业务事件、站长主动开单提醒）
//   notifyMany  群发（全站广播），按 100 一批绑定参数，D1 单语句上限

import { normalizeMessagePath, type NotificationType } from "./message";

export const NOTIFICATION_TITLE_MAX = 120;
export const NOTIFICATION_BODY_MAX = 1000;
/** D1 单条语句绑定参数上限 100，留一点余量 */
const BATCH_SIZE = 90;

const TYPES = new Set<string>(["info", "success", "warning", "error"]);

export const normalizeNotificationType = (
  value: unknown,
): NotificationType =>
  typeof value === "string" && TYPES.has(value)
    ? (value as NotificationType)
    : "info";

const clean = (value: unknown, max: number) => {
  if (typeof value !== "string") return "";
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  return text.length > max ? text.slice(0, max) : text;
};

export interface NotifyInput {
  type?: NotificationType;
  title: string;
  body: string;
  link?: string | null;
  /** 同一用户同一个 key 只投递一次，事件源重试不会刷屏 */
  dedupeKey?: string | null;
  /** 群发批次归属 */
  batchId?: string | null;
}

interface NormalizedNotify {
  type: NotificationType;
  title: string;
  body: string;
  link: string | null;
  dedupeKey: string | null;
  batchId: string | null;
}

function normalize(input: NotifyInput): NormalizedNotify | null {
  const title = clean(input.title, NOTIFICATION_TITLE_MAX);
  const body = clean(input.body, NOTIFICATION_BODY_MAX);
  if (!title || !body) return null;
  return {
    type: normalizeNotificationType(input.type),
    title,
    body,
    link: normalizeMessagePath(input.link ?? null),
    dedupeKey: input.dedupeKey ? String(input.dedupeKey).slice(0, 120) : null,
    batchId: input.batchId ? String(input.batchId).slice(0, 64) : null,
  };
}

/** 单发。返回是否真的写进去了（被 dedupe 吞掉返回 false）。 */
export async function notifyUser(
  db: D1Database,
  userId: string,
  input: NotifyInput,
  now = Date.now(),
) {
  const data = normalize(input);
  if (!data) return false;
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO notification
         (id, user_id, type, title, body, link, read_at, created_at, batch_id, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      data.type,
      data.title,
      data.body,
      data.link,
      now,
      data.batchId,
      data.dedupeKey,
    )
    .run();
  return Number(result.meta?.changes ?? 0) > 0;
}

/** 群发。返回投递条数。dedupe_key 不参与群发，同一批允许每人都收一条。 */
export async function notifyMany(
  db: D1Database,
  userIds: string[],
  input: NotifyInput,
  now = Date.now(),
) {
  const data = normalize({ ...input, dedupeKey: null });
  if (!data) return 0;

  const unique = [...new Set(userIds)].filter(Boolean);
  let inserted = 0;

  for (let offset = 0; offset < unique.length; offset += BATCH_SIZE) {
    const chunk = unique.slice(offset, offset + BATCH_SIZE);
    const values = chunk.map(() => "(?, ?, ?, ?, ?, ?, NULL, ?, ?)").join(", ");
    const bindings: unknown[] = [];
    for (const userId of chunk) {
      bindings.push(
        crypto.randomUUID(),
        userId,
        data.type,
        data.title,
        data.body,
        data.link,
        now,
        data.batchId,
      );
    }
    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO notification
           (id, user_id, type, title, body, link, read_at, created_at, batch_id)
         VALUES ${values}`,
      )
      .bind(...bindings)
      .run();
    inserted += Number(result.meta?.changes ?? 0);
  }

  return inserted;
}
