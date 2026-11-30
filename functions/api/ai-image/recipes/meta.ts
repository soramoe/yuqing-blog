import type { PagesFunction } from "@cloudflare/workers-types";
import {
  RECIPE_CATEGORIES,
  categoryLabel,
} from "../../../../src/lib/image-recipe";
import { isSupportedImageAdapter } from "../../../../src/lib/image-settings";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/**
 * 广场筛选项：分类固定枚举 + **全部在架的绘图模型**。
 * 模型即使暂时没有配方也要出现（计数 0），让用户知道站上能用哪些模型。
 */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const [counts, modelCounts, providers] = await Promise.all([
      env.DB.prepare(
        `SELECT category, COUNT(*) AS n FROM image_recipe
         WHERE status = 'published' GROUP BY category`,
      ).all<{ category: string; n: number }>(),
      env.DB.prepare(
        `SELECT tested_provider AS id, COUNT(*) AS n
         FROM image_recipe
         WHERE status = 'published' AND tested_provider IS NOT NULL
           AND tested_provider != ''
         GROUP BY tested_provider`,
      ).all<{ id: string; n: number }>(),
      env.DB.prepare(
        `SELECT id, name, adapter, features, priority
         FROM image_provider
         WHERE enabled = 1 AND deleted_at IS NULL
         ORDER BY priority ASC, name ASC`,
      ).all<{
        id: string;
        name: string;
        adapter: string;
        features: string;
        priority: number;
      }>(),
    ]);

    const countMap = new Map(
      counts.results.map((row) => [row.category, Number(row.n)]),
    );
    const modelCountMap = new Map(
      modelCounts.results.map((row) => [row.id, Number(row.n)]),
    );
    const total = [...countMap.values()].reduce((sum, n) => sum + n, 0);

    return json({
      total,
      categories: RECIPE_CATEGORIES.map((item) => ({
        id: item.id,
        label: item.label,
        count: countMap.get(item.id) ?? 0,
      })).filter((item) => item.count > 0),
      models: providers.results
        .filter((provider) => {
          if (!isSupportedImageAdapter(provider.adapter)) return false;
          return provider.features
            .split(",")
            .map((item) => item.trim())
            .includes("image_studio");
        })
        .map((provider) => ({
          id: provider.id,
          name: provider.name,
          count: modelCountMap.get(provider.id) ?? 0,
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
