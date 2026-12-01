import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import {
  RECIPE_DESCRIPTION_MAX,
  RECIPE_IMAGE_PREFIX,
  RECIPE_PAGE_SIZE,
  RECIPE_PROMPT_MAX,
  RECIPE_SELECT_COLUMNS,
  RECIPE_USER_LIMIT,
  extensionForContentType,
  isRecipeCategory,
  recipeDescription,
  recipeTitle,
  toRecipeItem,
  type RecipeRow,
  type RecipeSort,
  type RecipeSource,
  type RecipeStatus,
} from "../../../../src/lib/image-recipe";
import { MAX_ENGLISH_PROMPT_CHARS } from "../../../../src/lib/image-limits";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

interface JobRow {
  id: string;
  userId: string;
  feature: string;
  status: string;
  prompt: string;
  englishPrompt: string | null;
  negativePrompt: string;
  quality: "standard" | "hd";
  aspectRatio: string;
  providerId: string | null;
  providerName: string | null;
  model: string | null;
  permission: string;
  r2Key: string;
  contentType: string;
  width: number;
  height: number;
}

/** 公开广场列表；mine=1 时返回自己的全部（含隐藏），需登录 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  const url = new URL(request.url);
  const mine = url.searchParams.get("mine") === "1";
  if (mine && !session?.user) {
    return json({ error: "请先登录。", code: "auth" }, 401);
  }

  const sort: RecipeSort =
    url.searchParams.get("sort") === "hot" ? "hot" : "new";
  const sourceParam = url.searchParams.get("source");
  const source: RecipeSource | "all" =
    sourceParam === "user" || sourceParam === "curated"
      ? sourceParam
      : "all";
  const categoryParam = url.searchParams.get("category");
  const category = isRecipeCategory(categoryParam) ? categoryParam : "";
  const model = (url.searchParams.get("model") ?? "").trim().slice(0, 80);
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 60);

  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const offset = (page - 1) * RECIPE_PAGE_SIZE;

  const parts = [
    mine
      ? "r.user_id = ? AND r.status != 'deleted'"
      : "r.status = 'published'",
  ];
  const filterArgs: unknown[] = mine ? [session!.user.id] : [];
  if (source !== "all") {
    parts.push("r.source = ?");
    filterArgs.push(source);
  }
  if (category) {
    parts.push("r.category = ?");
    filterArgs.push(category);
  }
  if (model) {
    parts.push("r.tested_provider = ?");
    filterArgs.push(model);
  }
  if (query) {
    parts.push("(r.title LIKE ? OR r.prompt LIKE ?)");
    filterArgs.push(`%${query}%`, `%${query}%`);
  }

  const filter = parts.join(" AND ");
  const orderBy =
    sort === "hot"
      ? "r.use_count DESC, r.created_at DESC"
      : "r.created_at DESC";

  try {
    const [rows, totalRow] = await Promise.all([
      env.DB.prepare(
        `SELECT ${RECIPE_SELECT_COLUMNS}
         FROM image_recipe r
         INNER JOIN user u ON u.id = r.user_id
         WHERE ${filter}
         ORDER BY ${orderBy}
         LIMIT ? OFFSET ?`,
      )
        .bind(...filterArgs, RECIPE_PAGE_SIZE, offset)
        .all<RecipeRow>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS total FROM image_recipe r WHERE ${filter}`,
      )
        .bind(...filterArgs)
        .first<{ total: number }>(),
    ]);

    return json({
      items: rows.results.map((row) =>
        toRecipeItem(
          row,
          session?.user.id ?? null,
          Boolean(
            session?.user &&
              isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id),
          ),
        ),
      ),
      page,
      pageSize: RECIPE_PAGE_SIZE,
      total: Number(totalRow?.total ?? 0),
      sort,
      source,
      category,
      model,
      q: query,
    });
  } catch (error) {
    console.error("list image recipes failed", error);
    return json({ error: "读取广场内容失败，请稍后重试。" }, 500);
  }
};

/** 把自己的一张成功生图发布成配方 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "请求来源不受信任。" }, 403);
  }

  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return json({ error: "请先登录。", code: "auth" }, 401);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "请求内容格式无效。" }, 400);
  }
  const jobId = (payload as { jobId?: unknown }).jobId;
  if (typeof jobId !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(jobId)) {
    return json({ error: "生图记录标识无效。" }, 400);
  }

  const job = await env.DB.prepare(
    `SELECT j.id, j.user_id AS userId, j.feature, j.status, j.prompt,
            j.english_prompt AS englishPrompt,
            j.negative_prompt AS negativePrompt,
            j.quality, j.aspect_ratio AS aspectRatio,
            j.provider_id AS providerId, p.name AS providerName,
            j.model, j.permission,
            a.r2_key AS r2Key, a.content_type AS contentType,
            a.width, a.height
     FROM image_job j
     INNER JOIN image_asset a ON a.job_id = j.id
     LEFT JOIN image_provider p ON p.id = j.provider_id
     WHERE j.id = ?`,
  )
    .bind(jobId)
    .first<JobRow>();
  if (!job) return json({ error: "生图记录不存在或图片已被删除。" }, 404);
  if (job.userId !== session.user.id) {
    return json({ error: "只能分享自己的作品。" }, 403);
  }
  if (job.feature !== "image_studio" || job.status !== "succeeded") {
    return json({ error: "这张图还没有生成完成，无法分享。" }, 409);
  }

  const existing = await env.DB.prepare(
    "SELECT id FROM image_recipe WHERE job_id = ? AND status != 'deleted'",
  )
    .bind(jobId)
    .first<{ id: string }>();
  if (existing) {
    return json(
      { error: "这张图已经分享过了。", recipeId: existing.id },
      409,
    );
  }

  const used = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM image_recipe WHERE user_id = ? AND status != 'deleted'",
  )
    .bind(session.user.id)
    .first<{ n: number }>();
  if (Number(used?.n ?? 0) >= RECIPE_USER_LIMIT) {
    return json(
      { error: `配方数量已达上限（${RECIPE_USER_LIMIT} 个），先删除旧配方再分享。` },
      429,
    );
  }

  // 作品本身可能是私有的：复制一份到公开桶，配方与 job 生命周期解耦
  const sourceBucket =
    job.permission === "public" ? env.MEDIA_BUCKET : env.MEDIA_PRIVATE_BUCKET;
  let bytes: ArrayBuffer;
  try {
    const object = await sourceBucket.get(job.r2Key);
    if (!object) return json({ error: "图片文件不存在。" }, 404);
    if (object.size > MAX_IMAGE_BYTES) {
      return json({ error: "图片超过 20MB，无法分享。" }, 413);
    }
    bytes = await object.arrayBuffer();
  } catch (error) {
    console.error("read recipe source image failed", error);
    return json({ error: "读取图片失败，请稍后重试。" }, 500);
  }

  const recipeId = crypto.randomUUID();
  const now = new Date();
  const key = `${RECIPE_IMAGE_PREFIX}${now.getUTCFullYear()}/${String(
    now.getUTCMonth() + 1,
  ).padStart(2, "0")}/${recipeId}.${extensionForContentType(job.contentType)}`;

  try {
    await env.MEDIA_BUCKET.put(key, bytes, {
      httpMetadata: {
        contentType: job.contentType,
        cacheControl: "public, max-age=31536000, immutable",
      },
      customMetadata: {
        recipeId,
        jobId,
        userId: session.user.id,
      },
    });
  } catch (error) {
    console.error("store recipe image failed", error);
    return json({ error: "保存配方图片失败，请稍后重试。" }, 500);
  }

  const title = recipeTitle(
    (payload as { title?: unknown }).title,
    job.prompt,
  );
  const description = recipeDescription(
    (payload as { description?: unknown }).description,
  );
  const categoryRaw = (payload as { category?: unknown }).category;
  const category = isRecipeCategory(categoryRaw) ? categoryRaw : "other";

  try {
    await env.DB.prepare(
      `INSERT INTO image_recipe
        (id, user_id, job_id, title, description, prompt, english_prompt,
         negative_prompt, provider_id, provider_name, model, quality,
         aspect_ratio, image_key, image_content_type, width, height,
         status, use_count, created_at, updated_at,
         source, category, author_name, prompt_style, needs_reference,
         needs_mask, supports_negative, max_reference_count, model_hint,
         tested_provider, tested_model)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               'published', 0, ?, ?,
               'user', ?, '', 'natural_language', 0, 0, 0, 0, ?, ?, ?)`,
    )
      .bind(
        recipeId,
        session.user.id,
        jobId,
        title,
        description,
        job.prompt.slice(0, RECIPE_PROMPT_MAX),
        job.englishPrompt
          ? job.englishPrompt.slice(0, MAX_ENGLISH_PROMPT_CHARS)
          : null,
        job.negativePrompt ?? "",
        job.providerId,
        job.providerName ?? "",
        job.model ?? "",
        job.quality,
        job.aspectRatio || "1:1",
        key,
        job.contentType,
        Number(job.width) || 0,
        Number(job.height) || 0,
        Date.now(),
        Date.now(),
        category,
        job.providerName || job.model || "",
        job.providerId,
        job.model ?? "",
      )
      .run();
  } catch (error) {
    await env.MEDIA_BUCKET.delete(key).catch(() => undefined);
    console.error("insert image recipe failed", error);
    // 并发双击：部分唯一索引先一步占位
    const raced = await env.DB.prepare(
      "SELECT id FROM image_recipe WHERE job_id = ? AND status != 'deleted'",
    )
      .bind(jobId)
      .first<{ id: string }>()
      .catch(() => null);
    if (raced) {
      return json(
        { error: "这张图已经分享过了。", recipeId: raced.id },
        409,
      );
    }
    return json({ error: "发布配方失败，请稍后重试。" }, 500);
  }

  const row = await env.DB.prepare(
    `SELECT ${RECIPE_SELECT_COLUMNS}
     FROM image_recipe r
     INNER JOIN user u ON u.id = r.user_id
     WHERE r.id = ?`,
  )
    .bind(recipeId)
    .first<RecipeRow>();

  return json(
    {
      item: row
        ? toRecipeItem(
            { ...row, status: row.status as RecipeStatus },
            session.user.id,
          )
        : null,
      id: recipeId,
      title,
      description: description.slice(0, RECIPE_DESCRIPTION_MAX),
    },
    201,
  );
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, POST" },
  });
};
