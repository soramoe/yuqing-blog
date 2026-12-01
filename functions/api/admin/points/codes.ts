import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import type {
  AdminCodeFacet,
  AdminRedemptionCode,
  AdminRedemptionCodesResponse,
} from "../../../../src/lib/admin-points";

/**
 * 后台兑换码库：按积分数 + 使用状态分页浏览历史兑换码。
 *
 * 和 /api/admin/points 分开的原因：
 *   - 用户列表每次搜索都会重查，码库只在翻页/筛选时查，混在一起会拖慢两边；
 *   - 码库需要总页数、状态统计、积分数分组，返回结构完全不同。
 *
 * 明文不落库，这里只能给出 code_hint；明文仍然只在生成响应里出现一次。
 */

const PER_PAGE = 20;
const STATUSES = ["all", "unused", "used"] as const;
type Status = (typeof STATUSES)[number];

interface CodeRow {
  id: string;
  codeHint: string;
  amount: number;
  batchId: string;
  createdAt: number;
  expiresAt: number | null;
  redeemedAt: number | null;
  redeemedByName: string | null;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return json({ error: "请先登录。" }, 401);
  }
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return json({ error: "你没有积分管理权限。" }, 403);
  }

  const url = new URL(request.url);

  // 积分数：缺省或 all 表示不按积分数过滤
  const rawAmount = (url.searchParams.get("amount") ?? "").trim();
  let amount: number | null = null;
  if (rawAmount && rawAmount !== "all") {
    const parsed = Number(rawAmount);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
      return json({ error: "积分数需要在 1 到 100000 之间。" }, 400);
    }
    amount = parsed;
  }

  const rawStatus = url.searchParams.get("status") ?? "all";
  const status: Status = STATUSES.includes(rawStatus as Status)
    ? (rawStatus as Status)
    : "all";

  const rawPage = Number(url.searchParams.get("page") ?? "1");
  const page =
    Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= 100000
      ? rawPage
      : 1;

  const amountWhere = amount === null ? "" : "WHERE amount = ?";
  const amountBinds = amount === null ? [] : [amount];

  const filters: string[] = [];
  const filterBinds: unknown[] = [];
  if (amount !== null) {
    filters.push("c.amount = ?");
    filterBinds.push(amount);
  }
  if (status === "unused") filters.push("c.redeemed_at IS NULL");
  if (status === "used") filters.push("c.redeemed_at IS NOT NULL");
  const filterWhere = filters.length ? `WHERE ${filters.join(" AND ")}` : "";

  const [facetsResult, summaryResult, countResult, codesResult] =
    await Promise.all([
      // 积分数分组：按最近一次生成排序，刚生成过的积分数排在最前
      env.DB.prepare(
        `SELECT
           amount,
           COUNT(*) AS total,
           SUM(CASE WHEN redeemed_at IS NULL THEN 1 ELSE 0 END) AS unused,
           MAX(created_at) AS latestAt
         FROM point_redemption_code
         GROUP BY amount
         ORDER BY latestAt DESC`,
      ).all<AdminCodeFacet & { latestAt: number }>(),
      // 当前积分数下的状态统计（分页条和筛选按钮共用）
      env.DB.prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN redeemed_at IS NULL THEN 1 ELSE 0 END) AS unused,
           SUM(CASE WHEN redeemed_at IS NOT NULL THEN 1 ELSE 0 END) AS used
         FROM point_redemption_code
         ${amountWhere}`,
      )
        .bind(...amountBinds)
        .first<{ total: number; unused: number; used: number }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM point_redemption_code c
         ${filterWhere}`,
      )
        .bind(...filterBinds)
        .first<{ total: number }>(),
      env.DB.prepare(
        `SELECT
           c.id, c.code_hint AS codeHint, c.amount, c.batch_id AS batchId,
           c.created_at AS createdAt, c.expires_at AS expiresAt,
           c.redeemed_at AS redeemedAt,
           u.name AS redeemedByName
         FROM point_redemption_code c
         LEFT JOIN user u ON u.id = c.redeemed_by_user_id
         ${filterWhere}
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...filterBinds, PER_PAGE, (page - 1) * PER_PAGE)
        .all<CodeRow>(),
    ]);

  const total = Number(countResult?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));

  const response: AdminRedemptionCodesResponse = {
    facets: facetsResult.results.map((row) => ({
      amount: Number(row.amount),
      total: Number(row.total),
      unused: Number(row.unused),
    })),
    summary: {
      total: Number(summaryResult?.total ?? 0),
      unused: Number(summaryResult?.unused ?? 0),
      used: Number(summaryResult?.used ?? 0),
    },
    total,
    page,
    perPage: PER_PAGE,
    pages,
    codes: codesResult.results.map<AdminRedemptionCode>((row) => ({
      id: row.id,
      codeHint: row.codeHint,
      amount: Number(row.amount),
      batchId: row.batchId,
      createdAt: Number(row.createdAt),
      expiresAt: row.expiresAt === null ? null : Number(row.expiresAt),
      redeemedAt: row.redeemedAt === null ? null : Number(row.redeemedAt),
      redeemedByName: row.redeemedByName,
    })),
  };

  return json(response);
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET" },
  });
};
