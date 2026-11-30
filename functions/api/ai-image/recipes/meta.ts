import type { PagesFunction } from "@cloudflare/workers-types";
import {
  RECIPE_CATEGORIES,
  categoryLabel,
} from "../../../../src/lib/image-recipe";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/**
 * 广场筛选项：分类固定枚举 + 实际有内容的模型。
 * 模型列表从已发布内容里取 distinct tested_provider，并尽量补上供应商显示名。
 */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const [counts, models] = await Promise.all([
      env.DB.prepare(
        `SELECT category, COUNT(*) AS n FROM image_recipe
         WHERE status = 'published' GROUP BY category`,
      ).all<{ category: string; n: number }>(),
      env.DB.prepare(
        `SELECT r.tested_provider AS id, MAX(p.name) AS name,
                COUNT(*) AS n
         FROM image_recipe r
         INNER JOIN image_provider p
           ON p.id = r.tested_provider AND p.deleted_at IS NULL
         WHERE r.status = 'published' AND r.tested_provider IS NOT NULL
           AND r.tested_provider != ''
         GROUP BY r.tested_provider
         ORDER BY n DESC`,
      ).all<{ id: string; name: string | null; n: number }>(),
    ]);

    const countMap = new Map(
      counts.results.map((row) => [row.category, Number(row.n)]),
    );
    const total = [...countMap.values()].reduce((sum, n) => sum + n, 0);

    return json({
      total,
      categories: RECIPE_CATEGORIES.map((item) => ({
        id: item.id,
        label: item.label,
        count: countMap.get(item.id) ?? 0,
      })).filter((item) => item.count > 0),
      models: models.results.map((row) => ({
        id: row.id,
        name: row.name || row.id,
        count: Number(row.n),
      })),
    });
  } catch (error) {
    console.error("list recipe meta failed", error);
    return json({ error: "读取筛选项失败。" }, 500);
  }
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET" },
  });
};

export { categoryLabel };
