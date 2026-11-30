/**
 * AI 配方分享的公共常量与序列化。
 *
 * 配方 = 一次成功生图的提示词快照 + 公开图片副本。原 image_job 仍是私有，
 * 分享时把图片复制到公开桶 `ai/recipes/` 下（见 functions/api/ai-image/recipes/index.ts），
 * 由 /api/ai-image/recipes/<id>/image 提供，这样「我的生图历史」里删原图不会连坐配方。
 */

export const RECIPE_IMAGE_PREFIX = "ai/recipes/";
export const RECIPE_TITLE_MAX = 60;
export const RECIPE_DESCRIPTION_MAX = 300;
export const RECIPE_PROMPT_MAX = 800;
export const RECIPE_PAGE_SIZE = 24;
/** 单个账号最多保留多少条公开配方，防止刷库 */
export const RECIPE_USER_LIMIT = 60;

export type RecipeStatus = "published" | "hidden" | "deleted";
export type RecipeSort = "new" | "hot";

export interface RecipeRow {
  id: string;
  userId: string;
  jobId: string | null;
  title: string;
  description: string;
  prompt: string;
  englishPrompt: string | null;
  negativePrompt: string;
  providerId: string | null;
  providerName: string;
  model: string;
  quality: "standard" | "hd";
  aspectRatio: string;
  imageKey: string;
  imageContentType: string;
  width: number;
  height: number;
  status: RecipeStatus;
  useCount: number;
  createdAt: number;
  userName: string;
  userImage: string | null;
}

export interface RecipeItem {
  id: string;
  title: string;
  description: string;
  prompt: string;
  englishPrompt: string | null;
  negativePrompt: string;
  providerId: string | null;
  providerName: string;
  model: string;
  quality: "standard" | "hd";
  aspectRatio: string;
  width: number;
  height: number;
  useCount: number;
  createdAt: number;
  imageUrl: string;
  author: {
    id: string;
    name: string;
    image: string | null;
  };
  isOwner: boolean;
}

export const recipeImageUrl = (id: string) =>
  `/api/ai-image/recipes/${encodeURIComponent(id)}/image`;

export function extensionForContentType(contentType: string): string {
  switch (contentType.toLowerCase()) {
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    default:
      return "png";
  }
}

export const recipeTitle = (value: unknown, fallbackPrompt: string): string => {
  const raw = typeof value === "string" ? value.trim() : "";
  const base = raw || fallbackPrompt.trim();
  return base.slice(0, RECIPE_TITLE_MAX) || "未命名配方";
};

export const recipeDescription = (value: unknown): string =>
  typeof value === "string"
    ? value.trim().slice(0, RECIPE_DESCRIPTION_MAX)
    : "";

export function toRecipeItem(
  row: RecipeRow,
  viewerId: string | null,
  isAdmin = false,
): RecipeItem {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    prompt: row.prompt,
    englishPrompt: row.englishPrompt,
    negativePrompt: row.negativePrompt,
    providerId: row.providerId,
    providerName: row.providerName,
    model: row.model,
    quality: row.quality === "hd" ? "hd" : "standard",
    aspectRatio: row.aspectRatio || "1:1",
    width: Number(row.width) || 0,
    height: Number(row.height) || 0,
    useCount: Number(row.useCount) || 0,
    createdAt: Number(row.createdAt) || 0,
    imageUrl: recipeImageUrl(row.id),
    author: {
      id: row.userId,
      name: row.userName || "匿名创作者",
      image: row.userImage ?? null,
    },
    isOwner:
      Boolean(viewerId) && (viewerId === row.userId || isAdmin),
  };
}

/** 供各端点复用的行查询列清单（表别名固定为 r） */
export const RECIPE_SELECT_COLUMNS = `r.id, r.user_id AS userId, r.job_id AS jobId,
  r.title, r.description, r.prompt, r.english_prompt AS englishPrompt,
  r.negative_prompt AS negativePrompt, r.provider_id AS providerId,
  r.provider_name AS providerName, r.model, r.quality,
  r.aspect_ratio AS aspectRatio, r.image_key AS imageKey,
  r.image_content_type AS imageContentType, r.width, r.height,
  r.status, r.use_count AS useCount, r.created_at AS createdAt,
  u.name AS userName, u.image AS userImage`;
