import type { PagesFunction } from "@cloudflare/workers-types";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

interface TierRow {
  id: number;
  label: string;
  url: string;
}

/**
 * 充值弹窗的公开档位列表：只返回启用中的 label / url / id，按 sort_order 排序。
 * label 与 url 本来就会显示给用户并跳转，不含任何运营敏感字段。
 * 表还没建（新代码先于迁移上线）时返回空数组，弹窗显示「暂无档位」，不影响账号页。
 */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const result = await env.DB.prepare(
      `SELECT id, label, url FROM recharge_tier
       WHERE active = 1 ORDER BY sort_order ASC, id ASC`,
    ).all<TierRow>();

    const tiers = (result.results ?? []).map((row) => ({
      id: Number(row.id),
      label: row.label,
      url: row.url ?? "",
    }));

    return json({ tiers });
  } catch {
    return json({ tiers: [] });
  }
};
