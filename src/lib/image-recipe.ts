/**
 * 绘图广场（原「配方广场」）的公共常量与序列化。
 *
 * 内容有两个来源：
 * - user：用户从自己的成功生图分享的配方，带公开图片副本。
 * - curated：站内精选提示词，没有效果图（image_key 为空串），卡片显示分类占位。
 *
 * 精选内容的 user_id 统一挂系统用户 guest-image，作者名在 author_name；
 * 用户内容 author_name 为空，展示 user.name。
 */

import { MAX_PROMPT_CHARS } from "./image-limits";

export const RECIPE_IMAGE_PREFIX = "ai/recipes/";
export const RECIPE_TITLE_MAX = 60;
export const RECIPE_DESCRIPTION_MAX = 300;
export const RECIPE_PROMPT_MAX = MAX_PROMPT_CHARS;
export const RECIPE_PAGE_SIZE = 24;
/** 单个账号最多保留多少条公开配方，防止刷库 */
export const RECIPE_USER_LIMIT = 60;

export type RecipeStatus = "published" | "hidden" | "deleted";
export type RecipeSort = "new" | "hot";
export type RecipeSource = "user" | "curated";

export const RECIPE_CATEGORIES = [
  { id: "anime", label: "二次元 / 动漫" },
  { id: "illustration", label: "插画 / 氛围" },
  { id: "portrait", label: "人像 / 角色" },
  { id: "scene", label: "场景 / 风景" },
  { id: "layout", label: "海报 / 版式" },
  { id: "product", label: "产品 / 电商" },
  { id: "sheet", label: "设定图 / 三视图" },
  { id: "style", label: "风格转绘" },
  { id: "retro", label: "复古 / 胶片" },
  { id: "render3d", label: "3D / 渲染" },
  { id: "photo", label: "摄影 / 写实" },
  { id: "other", label: "通用 / 其他" },
] as const;

export type RecipeCategory = (typeof RECIPE_CATEGORIES)[number]["id"];

export const isRecipeCategory = (value: unknown): value is RecipeCategory =>
  typeof value === "string" &&
  RECIPE_CATEGORIES.some((item) => item.id === value);

export const categoryLabel = (id: string) =>
  RECIPE_CATEGORIES.find((item) => item.id === id)?.label ?? "通用 / 其他";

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
  source: RecipeSource;
  category: string;
  authorName: string;
  promptStyle: string;
  needsReference: number;
  needsMask: number;
  supportsNegative: number;
  maxReferenceCount: number;
  modelHint: string;
  testedProvider: string | null;
  testedModel: string;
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
  imageUrl: string | null;
  source: RecipeSource;
  category: string;
  categoryLabel: string;
  promptStyle: string;
  needsReference: boolean;
  needsMask: boolean;
  supportsNegative: boolean;
  maxReferenceCount: number;
  modelHint: string;
  testedProvider: string | null;
  testedModel: string;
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
    imageUrl: row.imageKey ? recipeImageUrl(row.id) : null,
    source: row.source === "curated" ? "curated" : "user",
    category: row.category || "other",
    categoryLabel: categoryLabel(row.category),
    promptStyle: row.promptStyle || "natural_language",
    needsReference: Boolean(Number(row.needsReference)),
    needsMask: Boolean(Number(row.needsMask)),
    supportsNegative: Boolean(Number(row.supportsNegative)),
    maxReferenceCount: Number(row.maxReferenceCount) || 0,
    modelHint: row.modelHint || "",
    testedProvider: row.testedProvider,
    testedModel: row.testedModel || "",
    author: {
      id: row.userId,
      name: row.authorName || row.userName || "匿名创作者",
      image: row.userImage ?? null,
    },
    isOwner: Boolean(viewerId) && (viewerId === row.userId || isAdmin),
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
  r.source, r.category, r.author_name AS authorName,
  r.prompt_style AS promptStyle, r.needs_reference AS needsReference,
  r.needs_mask AS needsMask, r.supports_negative AS supportsNegative,
  r.max_reference_count AS maxReferenceCount, r.model_hint AS modelHint,
  r.tested_provider AS testedProvider, r.tested_model AS testedModel,
  u.name AS userName, u.image AS userImage`;
