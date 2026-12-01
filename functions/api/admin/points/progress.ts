import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import {
  loadProgressConfig,
  loadProgressSnapshot,
  parseDetailImages,
  progressPercent,
} from "../../../../src/lib/progress";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const authorize = async (request: Request, env: Env) => {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return { error: json({ error: "请先登录。" }, 401) };
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return { error: json({ error: "你没有积分管理权限。" }, 403) };
  }
  return { userId: session.user.id };
};

interface ExcludedRow {
  userId: string;
  name: string | null;
}

const listExcluded = async (db: D1Database) => {
  const result = await db
    .prepare(
      `SELECT e.user_id AS userId, u.name AS name
       FROM site_progress_excluded_user e
       LEFT JOIN user u ON u.id = e.user_id
       ORDER BY e.created_at ASC`,
    )
    .all<ExcludedRow>();
  return result.results.map((row) => ({
    userId: row.userId,
    name: row.name ?? null,
  }));
};

const snapshotPayload = async (db: D1Database) => {
  const snapshot = await loadProgressSnapshot(db);
  const config = snapshot.config ?? (await loadProgressConfig(db));
  return {
    progress: config,
    stats: {
      redeemedPoints: snapshot.redeemedPoints,
      automaticCents: snapshot.automaticCents,
      currentCents: Math.max(0, snapshot.currentCents),
      percent: config
        ? progressPercent(
            Math.max(0, snapshot.currentCents),
            config.targetCents,
          )
        : 0,
    },
    excluded: await listExcluded(db),
  };
};

/** 只保留真实存在的用户 id，避免外键报错，也顺手挡住手滑填错的 uid */
const filterExistingUserIds = async (db: D1Database, ids: string[]) => {
  const existing: string[] = [];
  for (let index = 0; index < ids.length; index += 40) {
    const chunk = ids.slice(index, index + 40);
    const placeholders = chunk.map(() => "?").join(", ");
    const result = await db
      .prepare(`SELECT id FROM user WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<{ id: string }>();
    result.results.forEach((row) => existing.push(row.id));
  }
  const keep = new Set(existing);
  return {
    kept: ids.filter((id) => keep.has(id)),
    ignored: ids.filter((id) => !keep.has(id)),
  };
};

const parseBody = async (request: Request) => {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
};

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (!["GET", "PATCH"].includes(request.method)) {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, PATCH" },
    });
  }

  const access = await authorize(request, env);
  if (access.error) return access.error;

  if (request.method === "GET") {
    return json(await snapshotPayload(env.DB));
  }

  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }
  const input = await parseBody(request);
  if (!input) return json({ error: "请求内容格式无效。" }, 400);

  const enabled = input.enabled === true;
  const currency =
    typeof input.currency === "string" ? input.currency.trim() : "¥";
  const purpose =
    typeof input.purpose === "string" ? input.purpose.trim() : "";
  const targetCents = Number(input.targetCents);
  const manualCents = Number(input.manualCents ?? 0);
  const pointsPerYuan = Number(input.pointsPerYuan ?? 100);
  const rawExcluded = Array.isArray(input.excludedUserIds)
    ? input.excludedUserIds
    : [];
  const detailTitle =
    typeof input.detailTitle === "string" ? input.detailTitle.trim() : "";
  const detailBody =
    typeof input.detailBody === "string" ? input.detailBody.trim() : "";
  const detailImages = parseDetailImages(input.detailImages);
  const optionalTime = (value: unknown) =>
    value === null || value === undefined || value === ""
      ? null
      : Number.isSafeInteger(Number(value)) && Number(value) > 0
        ? Number(value)
        : NaN;
  const countFrom = optionalTime(input.countFrom);
  const countTo = optionalTime(input.countTo);

  if (!Number.isSafeInteger(targetCents) || targetCents < 0 || targetCents > 1e11) {
    return json({ error: "目标金额格式无效。" }, 400);
  }
  if (!Number.isSafeInteger(manualCents) || Math.abs(manualCents) > 1e11) {
    return json({ error: "手动调整金额格式无效。" }, 400);
  }
  if (
    !Number.isSafeInteger(pointsPerYuan) ||
    pointsPerYuan < 1 ||
    pointsPerYuan > 1e6
  ) {
    return json({ error: "换算比例需要是 1 到 1000000 的整数。" }, 400);
  }
  if (currency.length < 1 || currency.length > 4) {
    return json({ error: "货币符号需要 1 到 4 个字符。" }, 400);
  }
  if (purpose.length > 200) {
    return json({ error: "用途说明不能超过 200 个字符。" }, 400);
  }
  if (rawExcluded.length > 200) {
    return json({ error: "排除名单最多 200 个用户。" }, 400);
  }
  if (enabled && targetCents <= 0) {
    return json({ error: "开启显示前请先填写大于 0 的目标金额。" }, 400);
  }
  if (Number.isNaN(countFrom) || Number.isNaN(countTo)) {
    return json({ error: "统计区间的时间格式无效。" }, 400);
  }
  if (countFrom && countTo && countTo <= countFrom) {
    return json({ error: "统计区间的结束时间必须晚于开始时间。" }, 400);
  }
  if (detailTitle.length > 60) {
    return json({ error: "说明标题不能超过 60 个字符。" }, 400);
  }
  if (detailBody.length > 2000) {
    return json({ error: "说明正文不能超过 2000 个字符。" }, 400);
  }

  const seen = new Set<string>();
  const candidateIds: string[] = [];
  for (const value of rawExcluded) {
    if (typeof value !== "string") {
      return json({ error: "排除名单里有非法的用户编号。" }, 400);
    }
    const id = value.trim();
    if (!id) continue;
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) {
      return json({ error: `「${id}」不是有效的用户编号。` }, 400);
    }
    if (seen.has(id)) continue;
    seen.add(id);
    candidateIds.push(id);
  }

  const { kept, ignored } = await filterExistingUserIds(env.DB, candidateIds);

  const now = Date.now();
  const statements = [
    env.DB.prepare(
      `INSERT INTO site_progress
         (id, enabled, currency, target_cents, manual_cents, points_per_yuan,
          purpose, count_from, count_to, detail_title, detail_body,
          detail_images, updated_by_user_id, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         currency = excluded.currency,
         target_cents = excluded.target_cents,
         manual_cents = excluded.manual_cents,
         points_per_yuan = excluded.points_per_yuan,
         purpose = excluded.purpose,
         count_from = excluded.count_from,
         count_to = excluded.count_to,
         detail_title = excluded.detail_title,
         detail_body = excluded.detail_body,
         detail_images = excluded.detail_images,
         updated_by_user_id = excluded.updated_by_user_id,
         updated_at = excluded.updated_at`,
    ).bind(
      enabled ? 1 : 0,
      currency,
      targetCents,
      manualCents,
      pointsPerYuan,
      purpose,
      countFrom,
      countTo,
      detailTitle,
      detailBody,
      JSON.stringify(detailImages),
      access.userId,
      now,
    ),
    env.DB.prepare("DELETE FROM site_progress_excluded_user"),
    ...kept.map((userId) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO site_progress_excluded_user (user_id, created_at)
         VALUES (?, ?)`,
      ).bind(userId, now),
    ),
  ];

  await env.DB.batch(statements);
  return json({
    ok: true,
    ...(await snapshotPayload(env.DB)),
    ignoredUserIds: ignored,
  });
};
