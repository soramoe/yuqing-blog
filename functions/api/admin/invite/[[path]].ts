import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import {
  DAY_MS,
  OPEN_REGISTRATION_MAX_DAYS,
  UID_FIRST_NEW,
  UID_OWNER,
  UID_RESERVED_END,
  formatInviteCode,
  generateInviteCode,
  normalizeGetCodeUrl,
  readInviteSetting,
} from "../../../../src/lib/invite";
import type {
  AdminInviteCode,
  AdminInviteCodesResponse,
  AdminInviteOverview,
  AdminInviteRedemption,
  GeneratedInviteCode,
} from "../../../../src/lib/invite-admin";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

async function requireAdmin(request: Request, env: Env) {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return { error: json({ error: "请先登录。" }, 401) };
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return { error: json({ error: "你没有注册码管理权限。" }, 403) };
  }
  return { userId: session.user.id };
}

async function loadOverview(env: Env): Promise<AdminInviteOverview> {
  const setting = await readInviteSetting(env.DB);

  const [redemptionsResult, codeStats, redemptionStats, userStats] =
    await Promise.all([
      env.DB.prepare(
        `SELECT r.id, r.amount, r.channel, r.used_at AS usedAt, r.user_id AS userId,
                c.code_key AS codeKey, c.note,
                p.uid, u.name AS userName, u.email AS userEmail
         FROM invite_redemption r
         JOIN invite_code c ON c.id = r.code_id
         LEFT JOIN user_profile p ON p.user_id = r.user_id
         LEFT JOIN user u ON u.id = r.user_id
         ORDER BY r.used_at DESC
         LIMIT 200`,
      ).all<Record<string, unknown>>(),

      env.DB.prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END), 0) AS activeCount
         FROM invite_code`,
      ).first<{ total: number; activeCount: number }>(),

      env.DB.prepare(
        `SELECT COUNT(*) AS redemptions,
                COALESCE(SUM(amount), 0) AS pointsIssued
         FROM invite_redemption`,
      ).first<{ redemptions: number; pointsIssued: number }>(),

      env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM user) AS totalUsers,
           (SELECT COUNT(*) FROM user_profile) AS usersWithProfile`,
      ).first<{ totalUsers: number; usersWithProfile: number }>(),
    ]);

  const redemptions: AdminInviteRedemption[] = (
    redemptionsResult.results ?? []
  ).map((row) => {
    const codeKey = String(row.codeKey ?? "");
    return {
      id: String(row.id ?? ""),
      codeKey,
      display: formatInviteCode(codeKey),
      note: String(row.note ?? ""),
      userId: String(row.userId ?? ""),
      uid: row.uid === null ? null : Number(row.uid),
      userName: String(row.userName ?? "（已注销）"),
      userEmail: String(row.userEmail ?? ""),
      amount: Number(row.amount ?? 0),
      channel: String(row.channel ?? "web"),
      usedAt: Number(row.usedAt ?? 0),
    };
  });

  return {
    setting,
    stats: {
      totalCodes: Number(codeStats?.total ?? 0),
      activeCodes: Number(codeStats?.activeCount ?? 0),
      totalUsers: Number(userStats?.totalUsers ?? 0),
      usersWithProfile: Number(userStats?.usersWithProfile ?? 0),
      redemptions: Number(redemptionStats?.redemptions ?? 0),
      pointsIssued: Number(redemptionStats?.pointsIssued ?? 0),
    },
    redemptions,
  };
}

const CODES_PER_PAGE = 20;
const CODE_FILTERS = ["all", "unused", "used"] as const;
type CodeFilter = (typeof CODE_FILTERS)[number];

const codeFilterWhere = (filter: CodeFilter) =>
  filter === "unused"
    ? "WHERE c.used_count = 0"
    : filter === "used"
      ? "WHERE c.used_count > 0"
      : "";

/** 注册码列表的一页；summary 是全量统计，不随筛选变化 */
async function loadCodesPage(
  env: Env,
  filter: CodeFilter,
  page: number,
): Promise<AdminInviteCodesResponse> {
  const where = codeFilterWhere(filter);

  const [countResult, summaryResult, codesResult] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS total FROM invite_code c ${where}`,
    ).first<{ total: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN used_count = 0 THEN 1 ELSE 0 END), 0) AS unused,
              COALESCE(SUM(CASE WHEN used_count > 0 THEN 1 ELSE 0 END), 0) AS used
       FROM invite_code`,
    ).first<{ total: number; unused: number; used: number }>(),
    env.DB.prepare(
      `SELECT c.id, c.code_key AS codeKey, c.note, c.points,
              c.max_uses AS maxUses, c.used_count AS usedCount, c.active,
              c.owner_user_id AS ownerUserId, c.expires_at AS expiresAt,
              c.created_at AS createdAt,
              p.uid AS ownerUid, u.name AS ownerName,
              (
                SELECT group_concat(x.email, '、') FROM (
                  SELECT u2.email AS email
                  FROM invite_redemption r2
                  JOIN user u2 ON u2.id = r2.user_id
                  WHERE r2.code_id = c.id
                  ORDER BY r2.used_at DESC
                  LIMIT 3
                ) x
              ) AS redeemers
       FROM invite_code c
       LEFT JOIN user_profile p ON p.user_id = c.owner_user_id
       LEFT JOIN user u ON u.id = c.owner_user_id
       ${where}
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(CODES_PER_PAGE, (page - 1) * CODES_PER_PAGE)
      .all<Record<string, unknown>>(),
  ]);

  const codes: AdminInviteCode[] = (codesResult.results ?? []).map((row) => {
    const codeKey = String(row.codeKey ?? "");
    return {
      id: String(row.id ?? ""),
      codeKey,
      display: formatInviteCode(codeKey),
      note: String(row.note ?? ""),
      points: Number(row.points ?? -1),
      maxUses: Number(row.maxUses ?? 1),
      usedCount: Number(row.usedCount ?? 0),
      active: Boolean(Number(row.active ?? 0)),
      ownerUserId: row.ownerUserId ? String(row.ownerUserId) : null,
      ownerUid: row.ownerUid === null ? null : Number(row.ownerUid),
      ownerName: row.ownerName ? String(row.ownerName) : null,
      expiresAt: row.expiresAt === null ? null : Number(row.expiresAt),
      createdAt: Number(row.createdAt ?? 0),
      redeemers: String(row.redeemers ?? ""),
    };
  });

  const total = Number(countResult?.total ?? 0);
  return {
    codes,
    total,
    page,
    perPage: CODES_PER_PAGE,
    pages: Math.max(1, Math.ceil(total / CODES_PER_PAGE)),
    summary: {
      total: Number(summaryResult?.total ?? 0),
      unused: Number(summaryResult?.unused ?? 0),
      used: Number(summaryResult?.used ?? 0),
    },
  };
}

/** DELETE 的 id 上限与分块大小，理由同积分兑换码 */
const MAX_DELETE = 500;
const DELETE_CHUNK = 90;

/**
 * 删除注册码。已经有人用过的码一律不删，这是底层规则：
 *
 *   invite_redemption 和 user_profile.invite_code_id 都没有外键，
 *   物理删掉一枚用过的码不会报错，只会把「谁用过、从哪来」变成孤儿数据，
 *   使用记录面板是内连接，记录会整行消失。
 *
 * 条件写在 SQL 里（used_count = 0 且没有使用记录），不依赖前端按钮禁用；
 * 被跳过的数量通过 skipped 返回，前端据此提示「只能停用」。
 */
async function handleDeleteCodes(env: Env, body: Record<string, unknown>) {
  const raw = Array.isArray(body.ids) ? body.ids : [body.id];
  const ids = [
    ...new Set(
      raw
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
  if (!ids.length) return json({ error: "请选择要删除的注册码。" }, 400);
  if (ids.length > MAX_DELETE) {
    return json({ error: `一次最多删除 ${MAX_DELETE} 枚注册码。` }, 400);
  }

  let deleted = 0;
  for (let index = 0; index < ids.length; index += DELETE_CHUNK) {
    const chunk = ids.slice(index, index + DELETE_CHUNK);
    const result = await env.DB.prepare(
      `DELETE FROM invite_code
       WHERE id IN (${chunk.map(() => "?").join(", ")})
         AND used_count = 0
         AND NOT EXISTS (
           SELECT 1 FROM invite_redemption r
           WHERE r.code_id = invite_code.id
         )`,
    )
      .bind(...chunk)
      .run();
    deleted += Number(result.meta.changes ?? 0);
  }

  return json({ ok: true, deleted, skipped: ids.length - deleted });
}

interface GenerateInput {
  count?: unknown;
  note?: unknown;
  maxUses?: unknown;
  points?: unknown;
  expiresInDays?: unknown;
}

async function handleGenerate(env: Env, operatorId: string, body: GenerateInput) {
  const count = Math.min(Math.max(Math.trunc(Number(body.count ?? 1)) || 1, 1), 50);
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 120) : "";
  const maxUses = Math.min(
    Math.max(Math.trunc(Number(body.maxUses ?? 1)) || 1, 1),
    999,
  );
  const rawPoints = Math.trunc(Number(body.points ?? -1));
  const points = Number.isFinite(rawPoints) ? Math.max(-1, Math.min(rawPoints, 1000000)) : -1;
  const days = Math.trunc(Number(body.expiresInDays ?? 0)) || 0;
  const now = Date.now();
  const expiresAt = days > 0 ? now + days * 24 * 60 * 60 * 1000 : null;

  const created: GeneratedInviteCode[] = [];
  const statements: D1PreparedStatement[] = [];

  for (let attempt = 0; attempt < count; attempt += 1) {
    let codeKey = "";
    for (let inner = 0; inner < 5; inner += 1) {
      const candidate = generateInviteCode();
      const exists = await env.DB.prepare(
        "SELECT id FROM invite_code WHERE code_key = ?",
      )
        .bind(candidate)
        .first<{ id: string }>();
      if (!exists) {
        codeKey = candidate;
        break;
      }
    }
    if (!codeKey) continue;

    const id = crypto.randomUUID();
    statements.push(
      env.DB.prepare(
        `INSERT INTO invite_code
          (id, code_key, note, points, max_uses, used_count, active,
           owner_user_id, expires_at, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 1, NULL, ?, ?, ?, ?)`,
      ).bind(id, codeKey, note, points, maxUses, expiresAt, operatorId, now, now),
    );
    created.push({
      id,
      codeKey,
      display: formatInviteCode(codeKey),
    });
  }

  if (statements.length) await env.DB.batch(statements);
  return json({ ok: true, codes: created }, 201);
}

async function handleUpdate(env: Env, body: Record<string, unknown>) {
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return json({ error: "缺少注册码 ID。" }, 400);

  const sets: string[] = [];
  const values: unknown[] = [];

  if (body.active !== undefined) {
    sets.push("active = ?");
    values.push(body.active ? 1 : 0);
  }
  if (typeof body.note === "string") {
    sets.push("note = ?");
    values.push(body.note.trim().slice(0, 120));
  }
  if (body.maxUses !== undefined) {
    const maxUses = Math.min(Math.max(Math.trunc(Number(body.maxUses)) || 1, 1), 999);
    sets.push("max_uses = ?");
    values.push(maxUses);
  }
  if (body.points !== undefined) {
    const points = Math.trunc(Number(body.points));
    sets.push("points = ?");
    values.push(Number.isFinite(points) ? Math.max(-1, points) : -1);
  }
  if (body.expiresAt !== undefined) {
    const value = body.expiresAt === null ? null : Number(body.expiresAt);
    sets.push("expires_at = ?");
    values.push(value === null || !Number.isFinite(value) ? null : value);
  }

  if (!sets.length) return json({ error: "没有需要更新的内容。" }, 400);

  sets.push("updated_at = ?");
  values.push(Date.now());
  values.push(id);

  await env.DB.prepare(
    `UPDATE invite_code SET ${sets.join(", ")} WHERE id = ?`,
  )
    .bind(...values)
    .run();

  return json({ ok: true });
}

async function handleSettings(env: Env, operatorId: string, body: Record<string, unknown>) {
  const sets: string[] = [];
  const values: unknown[] = [];

  if (body.enabled !== undefined) {
    sets.push("enabled = ?");
    values.push(body.enabled ? 1 : 0);
  }
  if (body.defaultPoints !== undefined) {
    const points = Math.trunc(Number(body.defaultPoints));
    sets.push("default_points = ?");
    values.push(Number.isFinite(points) ? Math.max(0, Math.min(points, 1000000)) : 0);
  }
  if (typeof body.noticeTitle === "string") {
    sets.push("notice_title = ?");
    values.push(body.noticeTitle.trim().slice(0, 80));
  }
  if (typeof body.noticeBody === "string") {
    sets.push("notice_body = ?");
    values.push(body.noticeBody.trim().slice(0, 600));
  }
  // 空串表示不显示「获取注册码」按钮；非法地址（非 http(s)/站内路径）也存空串
  if (typeof body.getCodeUrl === "string") {
    sets.push("get_code_url = ?");
    values.push(normalizeGetCodeUrl(body.getCodeUrl).slice(0, 500));
  }

  if (!sets.length) return json({ error: "没有需要更新的内容。" }, 400);

  sets.push("updated_at = ?", "updated_by = ?");
  const now = Date.now();
  values.push(now, operatorId);

  await env.DB.prepare(
    `UPDATE invite_setting SET ${sets.join(", ")} WHERE id = 1`,
  )
    .bind(...values)
    .run();

  const setting = await readInviteSetting(env.DB);
  return json({ ok: true, setting });
}

/**
 * 限时开放注册：从此刻起 N 天内新用户免码注册。
 *
 * 和「注册设置」分开成一个独立动作，是为了避免站长每次保存文案/积分时
 * 不小心把窗口续期。到期不需要收尾，读取时比一下时间就自动关闭了。
 *
 * body: { days: number } 开启；{ close: true } 立即关闭。
 */
async function handleOpen(env: Env, operatorId: string, body: Record<string, unknown>) {
  const now = Date.now();
  let openUntil = 0;

  if (!body.close) {
    const days = Math.trunc(Number(body.days ?? 0)) || 0;
    if (days < 1) {
      return json({ error: "请填写开放天数，至少 1 天。" }, 400);
    }
    openUntil = now + Math.min(days, OPEN_REGISTRATION_MAX_DAYS) * DAY_MS;
  }

  await env.DB.prepare(
    `UPDATE invite_setting SET open_registration_until = ?, updated_at = ?, updated_by = ?
     WHERE id = 1`,
  )
    .bind(openUntil, now, operatorId)
    .run();

  const setting = await readInviteSetting(env.DB);
  return json({ ok: true, setting });
}

/**
 * 老用户初始化：
 * 1. 按注册时间给所有还没有 UID 的用户分配 UID（站长 1，其余从 2 起）
 * 2. 给每个老用户补发一枚「已使用」的注册码，绑定到本人
 * 3. 写一条 channel=legacy 的使用记录，让后台的「谁用了哪个码」是完整的
 *
 * 幂等：已有 UID 的用户跳过，已有绑定码的跳过。
 */
async function handleBootstrap(env: Env, operatorId: string) {
  // 排除内部系统账号（生图游客等），它们不该有 UID，也不该补发注册码
  const usersResult = await env.DB.prepare(
    `SELECT id, name, email, created_at AS createdAt
     FROM user
     WHERE email NOT LIKE '%@internal.invalid'
     ORDER BY created_at ASC`,
  ).all<{ id: string; name: string; email: string; createdAt: number }>();
  const users = usersResult.results ?? [];

  const profileRows = await env.DB.prepare(
    "SELECT user_id AS userId, invite_code_id AS codeId FROM user_profile",
  ).all<{ userId: string; codeId: string | null }>();
  const hasProfile = new Set((profileRows.results ?? []).map((r) => r.userId));
  // 已经通过邀请码注册进来的用户不该再补一枚「老用户」码
  const hasBoundCode = new Set(
    (profileRows.results ?? [])
      .filter((r) => Boolean(r.codeId))
      .map((r) => r.userId),
  );

  const ownerRows = await env.DB.prepare(
    "SELECT owner_user_id AS ownerId FROM invite_code WHERE owner_user_id IS NOT NULL",
  ).all<{ ownerId: string }>();
  const hasOwnerCode = new Set((ownerRows.results ?? []).map((r) => r.ownerId));

  const adminIds = (env.COMMENT_ADMIN_USER_IDS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const ownerUserId =
    users.find((u) => adminIds.includes(u.id))?.id ?? users[0]?.id ?? null;

  const usedRows = await env.DB.prepare(
    "SELECT uid FROM user_profile",
  ).all<{ uid: number }>();
  const usedUids = new Set((usedRows.results ?? []).map((r) => Number(r.uid)));

  const now = Date.now();

  // 站长如果已经有 UID（比如先注册了新号），在 1 还空着的时候纠正过来
  if (ownerUserId) {
    const ownerProfile = await env.DB.prepare(
      "SELECT uid FROM user_profile WHERE user_id = ?",
    )
      .bind(ownerUserId)
      .first<{ uid: number }>();
    if (
      ownerProfile &&
      Number(ownerProfile.uid) !== UID_OWNER &&
      !usedUids.has(UID_OWNER)
    ) {
      await env.DB.prepare(
        "UPDATE user_profile SET uid = ?, updated_at = ? WHERE user_id = ?",
      )
        .bind(UID_OWNER, now, ownerUserId)
        .run();
      usedUids.delete(Number(ownerProfile.uid));
      usedUids.add(UID_OWNER);
    }
  }

  /**
   * 老用户走 2..200 这一段，从前往后找第一个空位；
   * 预留段用满后顺延到 201 之后，仍会跳过新用户已占用的号。
   */
  const takeLegacyUid = () => {
    for (let candidate = 2; candidate <= UID_RESERVED_END; candidate += 1) {
      if (!usedUids.has(candidate)) {
        usedUids.add(candidate);
        return candidate;
      }
    }
    let candidate = UID_FIRST_NEW;
    while (usedUids.has(candidate)) candidate += 1;
    usedUids.add(candidate);
    return candidate;
  };

  const statements: D1PreparedStatement[] = [];
  let assigned = 0;
  let codesCreated = 0;
  let skipped = 0;

  for (const user of users) {
    let uid: number | null = null;

    if (hasProfile.has(user.id)) {
      // 已有 UID，只补注册码
    } else if (user.id === ownerUserId && !usedUids.has(UID_OWNER)) {
      usedUids.add(UID_OWNER);
      uid = UID_OWNER;
    } else {
      uid = takeLegacyUid();
    }

    if (uid !== null) {
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO user_profile
            (user_id, uid, invite_code_id, channel, created_at, updated_at)
           VALUES (?, ?, NULL, 'legacy', ?, ?)`,
        ).bind(user.id, uid, user.createdAt ?? now, now),
      );
      assigned += 1;
    } else {
      skipped += 1;
    }

    if (hasOwnerCode.has(user.id) || hasBoundCode.has(user.id)) continue;

    const codeKey = generateInviteCode();
    const codeId = crypto.randomUUID();
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO invite_code
          (id, code_key, note, points, max_uses, used_count, active,
           owner_user_id, expires_at, created_by, created_at, updated_at)
         VALUES (?, ?, ?, -1, 1, 1, 0, ?, NULL, ?, ?, ?)`,
      ).bind(
        codeId,
        codeKey,
        `老用户补发：${user.name || user.email}`,
        user.id,
        operatorId,
        user.createdAt ?? now,
        now,
      ),
      env.DB.prepare(
        `INSERT OR IGNORE INTO invite_redemption
          (id, code_id, user_id, amount, channel, used_at)
         SELECT ?, ?, ?, 0, 'legacy', ?
         WHERE EXISTS (SELECT 1 FROM invite_code WHERE id = ?)`,
      ).bind(crypto.randomUUID(), codeId, user.id, user.createdAt ?? now, codeId),
      env.DB.prepare(
        `UPDATE user_profile SET invite_code_id = ?, channel = 'legacy', updated_at = ?
         WHERE user_id = ? AND invite_code_id IS NULL`,
      ).bind(codeId, now, user.id),
    );
    codesCreated += 1;
  }

  for (let i = 0; i < statements.length; i += 50) {
    await env.DB.batch(statements.slice(i, i + 50));
  }

  return json({ ok: true, assigned, codesCreated, skipped, totalUsers: users.length });
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const guard = await requireAdmin(request, env);
  if ("error" in guard) return guard.error;

  const segments = (context.params.path as string[] | undefined) ?? [];
  if ((segments[0] ?? "") === "codes") {
    const url = new URL(request.url);
    const rawStatus = url.searchParams.get("status") ?? "all";
    const filter: CodeFilter = CODE_FILTERS.includes(rawStatus as CodeFilter)
      ? (rawStatus as CodeFilter)
      : "all";
    const rawPage = Number(url.searchParams.get("page") ?? "1");
    const page =
      Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= 100000
        ? rawPage
        : 1;
    return json(await loadCodesPage(env, filter, page));
  }

  const overview = await loadOverview(env);
  return json({ overview });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const guard = await requireAdmin(request, env);
  if ("error" in guard) return guard.error;

  const segments = (context.params.path as string[] | undefined) ?? [];
  const action = segments[0] ?? "";

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  switch (action) {
    case "generate":
      return handleGenerate(env, guard.userId, body as GenerateInput);
    case "update":
      return handleUpdate(env, body);
    case "delete-codes":
      return handleDeleteCodes(env, body);
    case "settings":
      return handleSettings(env, guard.userId, body);
    case "open":
      return handleOpen(env, guard.userId, body);
    case "bootstrap":
      return handleBootstrap(env, guard.userId);
    default:
      return json({ error: "未知操作。" }, 404);
  }
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, POST" },
  });
};
