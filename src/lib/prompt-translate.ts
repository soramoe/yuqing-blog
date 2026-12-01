import type { ImageProviderEnv } from "./image-providers";
import { MAX_ENGLISH_PROMPT_CHARS, MAX_PROMPT_CHARS } from "./image-limits";

// 只处理含中文的提示词；纯英文/日文原样放行，避免多一次模型往返
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export type PromptStyle = "natural" | "keywords";

export type PromptEngine =
  | "external-llm"
  | "workers-ai-scout"
  | "workers-ai-70b"
  | "none";

/**
 * 提示词增强的运行时依赖。
 * 默认只走 Workers AI。只有显式配置 PROMPT_AI_* 时才启用外部
 * OpenAI 兼容接口，不会自动借用故事线的 STORY_AI_* 密钥。
 */
export type PromptTranslateEnv = Pick<ImageProviderEnv, "AI"> & {
  PROMPT_AI_API_KEY?: string;
  PROMPT_AI_BASE_URL?: string;
  PROMPT_AI_MODEL?: string;
};

interface ExternalPromptConfig {
  endpoint: string;
  key: string;
  model: string;
}

/**
 * 外部 LLM 配置：只有显式设置 PROMPT_AI_API_KEY 才启用。
 * 当前默认不配置，翻译/改写一律走 Workers AI。
 */
function externalPromptConfig(
  env: PromptTranslateEnv,
): ExternalPromptConfig | null {
  const key = env.PROMPT_AI_API_KEY?.trim();
  if (!key) return null;
  const base =
    env.PROMPT_AI_BASE_URL?.trim() || "https://api.openai.com/v1";
  const endpoint = /\/chat\/completions$/.test(base)
    ? base
    : `${base.replace(/\/+$/, "")}/chat/completions`;
  const model = env.PROMPT_AI_MODEL?.trim() || "gpt-4o-mini";
  return { endpoint, key, model };
}

/** 调外部 OpenAI 兼容接口；返回清理后的单段文本 */
async function runExternalModel(
  config: ExternalPromptConfig,
  system: string,
  text: string,
  timeoutMs: number,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(config.endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${config.key}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: text },
        ],
        temperature: 0.2,
        max_tokens: MAX_OUTPUT_TOKENS,
      }),
    });
    if (!response.ok) throw new Error(`external-${response.status}`);
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return cleanPrompt(payload.choices?.[0]?.message?.content ?? "");
  } finally {
    clearTimeout(timer);
  }
}

// 中文语义精度实测：scout 与 qwen3.8-27b 明显好于 llama-3.3-70b，且 scout 快 2~3 秒；
// 8B 反而更差（把"水墨"翻成 watercolor、给真人加 anthropomorphic），已从降级链移除。
const PRIMARY_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const FALLBACK_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_INPUT_CHARS = MAX_PROMPT_CHARS;
// 2000 字原文翻成英文会明显变长，输出预算跟着放宽
const MAX_OUTPUT_TOKENS = 2048;

// GPT / Seedream / GLM 这类指令型模型吃自然语言，SD 系才吃关键词；
// 默认自然语言，需要时可以显式切到 keywords。
const SYSTEM_PROMPTS: Record<PromptStyle, string> = {
  natural: [
    "你是 AI 绘画提示词译者。把用户的中文画面描述翻译成自然、具体的英文描述，供图像生成模型使用。要求：",
    "1. 输出一到两句连贯的英文描述，不要列表、不要引号、不要任何解释或前缀。",
    "2. 只翻译原文已有的信息：主体、数量、动作、服饰、场景、构图、光线、色彩与画风。不要添加原文没有的元素、氛围词、评价句或否定项，越贴近原文越好。",
    "3. 保留专有名词（人名、地名、品牌），必要时音译并在括号内附中文原词；画面中出现的文字要给出英文意译或音译，不要只留中文。",
    "4. anthropomorphic 只用于动物（猫、狗、狐狸等）穿衣或拟人时；人类角色（女孩、男人、老人等）绝对不要加这个词。",
    "5. 仅当原文明确写了否定要求（不要文字、不要水印、不要多余的手指、无阴影）时，才把它们压成结尾的逗号短语，例如 no text, no watermark, no extra fingers。原文没提就一个字都不要加。",
    "6. 画种与技法用固定译法：水墨=ink wash painting，工笔=gongbi，写意=xieyi freehand，留白=negative space，逆光=backlit。",
    "7. 提示词里的 @图1、@图2 是参考图编号，原样保留 @ 和数字，不要翻译成 figure 或改写。",
    "8. 只输出英文本身。",
  ].join("\n"),
  keywords: [
    "你是 Stable Diffusion 提示词工程师。把用户的中文生图描述改写成逗号分隔的英文关键词短语。要求：",
    "1. 只输出关键词短语，不要完整句子、不要解释、不要引号。",
    "2. 只保留原文已有的主体、动作、场景、构图、光影、色彩、艺术风格；不要添加原文没有的内容，也不要自行补形容词或否定词。",
    "3. 保留专有名词，必要时音译并在括号内附中文原词；画面中的文字给出英文意译或音译。",
    "4. anthropomorphic 只用于动物穿衣或拟人的情况；人类角色（女孩、男人、老人等）绝对不要加。",
    "5. 仅当原文写了否定要求时，才在结尾加 no text、no watermark 这类短语；原文没提就不要加。",
    "6. 画种与技法固定译法：水墨=ink wash painting，工笔=gongbi，写意=xieyi freehand，留白=negative space。",
    "7. 提示词里的 @图1、@图2 是参考图编号，原样保留，不要改写。",
    "8. 末尾可补 highly detailed, sharp focus。",
  ].join("\n"),
};

export const hasCjk = (text: string) => CJK.test(text);

const cleanPrompt = (value: string) =>
  value
    .trim()
    .replace(/^```[a-z]*\s*|\s*```$/gi, "")
    .replace(/^["'`\s]+|["'`\s]+$/g, "")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .slice(0, MAX_ENGLISH_PROMPT_CHARS);

const withNegationRequest = /(不要|不能|不可|避免|禁止|没有|不带|不含|别出现|去掉|去除|排除|无[\u4e00-\u9fff])/;

/**
 * 模型对"原文没提就别加否定项"这条指令遵循不稳，实测会自作主张补 no text, no watermark。
 * 原文没有任何否定要求时，这里把输出里的否定片段剪掉，属于确定性兜底。
 */
function stripUnrequestedNegatives(english: string, source: string) {
  if (withNegationRequest.test(source)) return english;
  const trimmed = english
    .replace(/[\s,;]+(?:no|without|avoid)\b[^,.;]*(?=[,.;]|$)/gi, "")
    .replace(/\s+,/g, ",")
    .replace(/[;,]\s*\./g, ".")
    .replace(/[;,]\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return trimmed || english;
}

const withTimeout = <T>(task: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("translate-timeout")), ms);
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

async function runWorkersAi(
  env: PromptTranslateEnv,
  model: string,
  system: string,
  text: string,
  timeoutMs: number,
) {
  if (!env.AI) throw new Error("ai-binding-missing");
  const output = await withTimeout(
    env.AI.run(model, {
      messages: [
        { role: "system", content: system },
        { role: "user", content: text },
      ],
      max_tokens: MAX_OUTPUT_TOKENS,
      temperature: 0.25,
    }),
    timeoutMs,
  );
  // 绑定对纯文本模型返回 { response }，对 chat 模板可能返回 OpenAI 结构，两种都认
  const payload = output as {
    response?: string;
    choices?: Array<{ message?: { content?: string } }>;
  } | null;
  const raw =
    typeof output === "string"
      ? output
      : (payload?.response ?? payload?.choices?.[0]?.message?.content ?? "");
  return cleanPrompt(raw);
}
export interface PromptTranslation {
  /** 空字符串表示没有拿到可用英文（未启用 / 非中文 / 失败），调用方应回退原文 */
  english: string;
  engine: PromptEngine;
  reason?: "empty-input" | "not-cjk" | "no-ai-binding" | "failed";
  elapsedMs: number;
}
export interface TranslateOptions {
  style?: PromptStyle;
  /** 整个翻译过程的总预算（含降级重试），默认 12 秒 */
  timeoutMs?: number;
}

/**
 * 中文提示词 → 英文提示词。
 * 先用 scout，失败或超时再试 70B；两次都不行就返回空字符串，由调用方决定回退原文。
 * 任何情况下都不抛错——翻译只是增强，不能拖垮生图。
 */
export async function translateImagePrompt(
  env: PromptTranslateEnv,
  text: string,
  options: TranslateOptions = {},
): Promise<PromptTranslation> {
  const started = Date.now();
  const input = text.trim().slice(0, MAX_INPUT_CHARS);
  if (!input) {
    return { english: "", engine: "none", reason: "empty-input", elapsedMs: 0 };
  }
  if (!hasCjk(input)) {
    return {
      english: "",
      engine: "none",
      reason: "not-cjk",
      elapsedMs: Date.now() - started,
    };
  }
  const style: PromptStyle = options.style === "keywords" ? "keywords" : "natural";
  const budget = options.timeoutMs ?? 18_000;
  const deadline = started + budget;
  const system = SYSTEM_PROMPTS[style];

  // 只有显式配置 PROMPT_AI_* 时才先走外部 LLM；当前默认配置下跳过。
  // 外部失败或超时回退 Workers AI，任何情况下都不阻断生图。
  const external = externalPromptConfig(env);
  if (external) {
    try {
      const english = await runExternalModel(
        external,
        system,
        input,
        Math.min(12_000, Math.max(4_000, budget - 3_000)),
      );
      if (english && /[a-z]{3}/i.test(english)) {
        return {
          english: stripUnrequestedNegatives(english, input),
          engine: "external-llm",
          elapsedMs: Date.now() - started,
        };
      }
    } catch {
      // 继续走 Workers AI
    }
  }
  if (!env.AI) {
    return {
      english: "",
      engine: "none",
      reason: "no-ai-binding",
      elapsedMs: Date.now() - started,
    };
  }

  const attempts = [
    { model: PRIMARY_MODEL, engine: "workers-ai-scout" as const, minMs: 1_200 },
    { model: FALLBACK_MODEL, engine: "workers-ai-70b" as const, minMs: 1_500 },
  ];

  for (const attempt of attempts) {
    const remaining = deadline - Date.now();
    // 剩余时间太短就别开新请求了，避免卡着超时白等一次
    if (remaining < attempt.minMs) break;
    try {
      const english = await runWorkersAi(
        env,
        attempt.model,
        system,
        input,
        remaining,
      );
      // 模型偶尔会原样吐出中文或空串，这种情况继续降级
      if (english && /[a-z]{3}/i.test(english)) {
        return {
          english: stripUnrequestedNegatives(english, input),
          engine: attempt.engine,
          elapsedMs: Date.now() - started,
        };
      }
    } catch {
      // 换下一个模型；两个都失败则走最后的空结果
    }
  }

  return {
    english: "",
    engine: "none",
    reason: "failed",
    elapsedMs: Date.now() - started,
  };
}

/* -------------------------------------------------------------------------- */
/* 按目标模型改写（广场「用这个提示词创作」的可选步骤）                        */
/* -------------------------------------------------------------------------- */

export interface PromptAdaptResult {
  /** 改写后的提示词；失败时为空字符串，调用方回退原文 */
  prompt: string;
  engine: PromptEngine;
  reason?: "empty-input" | "no-ai-binding" | "failed";
  elapsedMs: number;
}

type AdapterFamily = "openai" | "bigmodel" | "ark" | "generic";

const adapterFamily = (adapter: string): AdapterFamily => {
  if (adapter === "openai-images") return "openai";
  if (adapter === "bigmodel-image") return "bigmodel";
  if (adapter === "ark-images") return "ark";
  return "generic";
};

const ADAPT_SYSTEM_PROMPTS: Record<AdapterFamily, string> = {
  openai: [
    "你是图像生成提示词编辑。把用户给出的提示词改写成适合 GPT 图像模型的高质量英文提示词。要求：",
    "1. 保留原意，只调整表达：补全主体、动作、场景、构图、光线、材质与画风，不要新增原文没有的关键元素。",
    "2. 输出一段连贯英文，60–140 词，不要列表、不要引号、不要解释。",
    "3. 明确写出镜头/视角/光线时优先使用摄影术语；画面内文字保留原文语言并给英文意译。",
    "4. 提示词里的 @图1、@图2 是参考图编号，原样保留 @ 和数字，不要翻译或改写。",
    "5. 只输出改写后的英文本身。",
  ].join("\n"),
  bigmodel: [
    "你是图像生成提示词编辑。把用户给出的提示词改写成适合智谱 GLM-Image 的中文提示词。要求：",
    "1. 保留原意，用具体名词和可执行的视觉描述，少用抽象形容词。",
    "2. 控制在 900 个汉字以内，一段话，不要列表、不要引号、不要解释。",
    "3. 不要添加原文没有的主体或场景；需要否定时写在句末，用「不要……」表达。",
    "4. 提示词里的 @图1、@图2 是参考图编号，原样保留，不要改写。",
    "5. 只输出改写后的中文本身。",
  ].join("\n"),
  ark: [
    "你是图像生成提示词编辑。把用户给出的提示词改写成适合火山方舟 Seedream 的中文提示词。要求：",
    "1. 保留原意，写成一段具体、有画面感的中文，补全构图、镜头、光线、材质与氛围，但不要新增原文没有的关键主体。",
    "2. 控制在 80–220 个汉字，不要列表、不要引号、不要解释。",
    "3. 不要堆砌空泛形容词；需要否定时写在句末。",
    "4. 提示词里的 @图1、@图2 是参考图编号，原样保留，不要改写。",
    "5. 只输出改写后的中文本身。",
  ].join("\n"),
  generic: [
    "你是图像生成提示词编辑。把用户给出的提示词改写成更清晰、可执行的生图提示词，保留原意与语言。",
    "提示词里的 @图1、@图2 是参考图编号，原样保留。",
    "输出一段话，不要列表、不要引号、不要解释，控制在 220 字以内。",
  ].join("\n"),
};

/**
 * 按目标模型的适配器改写提示词。
 * 失败不抛错，返回空字符串由调用方回退原文。
 */
export async function adaptImagePrompt(
  env: PromptTranslateEnv,
  text: string,
  adapter: string,
  options: { timeoutMs?: number } = {},
): Promise<PromptAdaptResult> {
  const started = Date.now();
  const input = text.trim().slice(0, MAX_INPUT_CHARS);
  if (!input) {
    return { prompt: "", engine: "none", reason: "empty-input", elapsedMs: 0 };
  }
  const budget = options.timeoutMs ?? 15_000;
  const deadline = started + budget;
  const system = ADAPT_SYSTEM_PROMPTS[adapterFamily(adapter)];

  const external = externalPromptConfig(env);
  if (external) {
    try {
      const output = await runExternalModel(
        external,
        system,
        input,
        Math.min(12_000, Math.max(4_000, budget - 2_500)),
      );
      if (output && output.replace(/\s/g, "").length >= 8) {
        return {
          prompt: output.slice(0, MAX_ENGLISH_PROMPT_CHARS),
          engine: "external-llm",
          elapsedMs: Date.now() - started,
        };
      }
    } catch {
      // 回退 Workers AI
    }
  }
  if (!env.AI) {
    return { prompt: "", engine: "none", reason: "no-ai-binding", elapsedMs: 0 };
  }
  const attempts = [
    { model: PRIMARY_MODEL, engine: "workers-ai-scout" as const, minMs: 1_200 },
    { model: FALLBACK_MODEL, engine: "workers-ai-70b" as const, minMs: 1_500 },
  ];

  for (const attempt of attempts) {
    const remaining = deadline - Date.now();
    if (remaining < attempt.minMs) break;
    try {
      const output = await runWorkersAi(
        env,
        attempt.model,
        system,
        input,
        remaining,
      );
      // 至少要有 3 个有效字符，避免模型返回空串或乱码
      if (output && output.replace(/\s/g, "").length >= 8) {
        return {
          prompt: output.slice(0, MAX_ENGLISH_PROMPT_CHARS),
          engine: attempt.engine,
          elapsedMs: Date.now() - started,
        };
      }
    } catch {
      // 换下一个模型
    }
  }

  return {
    prompt: "",
    engine: "none",
    reason: "failed",
    elapsedMs: Date.now() - started,
  };
}
