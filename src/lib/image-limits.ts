/**
 * 生图提示词相关的共享上限与内置负面提示词。
 * 纯常量模块：页面脚本、Functions、服务层都可以 import，不要在这里引入运行时依赖。
 */

/** 生图提示词上限（字符数） */
export const MAX_PROMPT_CHARS = 2000;

/** 英文提示词上限：译文通常比中文长，和主提示词同档 */
export const MAX_ENGLISH_PROMPT_CHARS = 2000;

/** 负面提示词上限（内置词 + 调用方追加） */
export const MAX_NEGATIVE_PROMPT_CHARS = 1000;

/**
 * 内置负面提示词：每个生图任务默认带上，不需要用户填写。
 * 有 negative_prompt 参数的适配器按字段发送；GPT images/edits、Seedream、GLM
 * 没有该参数，由 image-providers 的 appendAvoidClause 拼成「避免」从句。
 */
export const BUILTIN_NEGATIVE_PROMPT = [
  "worst quality",
  "low quality",
  "score_1",
  "score_2",
  "score_3",
  "artist name",
  "blurry",
  "jpeg artifacts",
  "chromatic aberration",
  "extra characters",
  "bad anatomy",
  "deformed hands",
  "text",
  "watermark",
].join(", ");

/** 内置负面词 + 调用方追加（如后台测试），去空后截断到上限 */
export function mergeNegativePrompt(extra?: string | null): string {
  const trimmed = (extra ?? "").trim();
  const merged = trimmed
    ? `${BUILTIN_NEGATIVE_PROMPT}, ${trimmed}`
    : BUILTIN_NEGATIVE_PROMPT;
  return merged.slice(0, MAX_NEGATIVE_PROMPT_CHARS);
}
