import type { ImageProviderEnv } from "./image-providers";

// 只处理含中文的提示词；纯英文/日文原样放行，避免多一次模型往返
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export type PromptStyle = "natural" | "keywords";
/** 复用生图供应商环境里的 AI 绑定，不额外声明连接类型 */
export type PromptTranslateEnv = Pick<ImageProviderEnv, "AI">;

const PRIMARY_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const FALLBACK_MODEL = "@cf/meta/llama-3.1-8b-instruct";
const MAX_INPUT_CHARS = 800;

// GPT / Seedream / GLM 这类指令型模型吃自然语言，SD 系才吃关键词；
// 默认自然语言，需要时可以显式切到 keywords。
const SYSTEM_PROMPTS: Record<PromptStyle, string> = {
  natural: [
    "你是 AI 绘画提示词译者。把用户的中文画面描述翻译成自然、具体的英文描述，供图像生成模型使用。要求：",
    "1. 输出一到两句连贯的英文描述，不要列表、不要引号、不要任何解释或前缀。",
    "2. 完整保留主体、数量、动作、服饰、场景、构图、光线、色彩与画风；不要添加原文没有的元素。",
    "3. 保留专有名词（人名、地名、品牌、画面中的文字），必要时音译并在括号内附中文原词。",
    "4. 如果主体是穿着衣物或拟人化的动物，用 anthropomorphic 明确表达，避免被画成真人。",
    "5. 只输出英文本身。",
  ].join("\n"),
  keywords: [
    "你是 Stable Diffusion 提示词工程师。把用户的中文生图描述改写成逗号分隔的英文关键词短语。要求：",
    "1. 只输出关键词短语，不要完整句子、不要解释、不要引号。",
    "2. 完整保留主体、动作、场景、构图、光影、色彩、艺术风格；不要添加原文没有的内容。",
    "3. 保留专有名词，必要时音译并在括号内附中文原词。",
    "4. 拟人化或穿着衣物的动物，必须在主体短语里加 anthropomorphic。",
    "5. 末尾可补 highly detailed, sharp focus。",
  ].join("\n"),
};

export const hasCjk = (text: string) => CJK.test(text);

const cleanPrompt = (value: string) =>
  value
    .trim()
    .replace(/^["'`\s]+|["'`\s]+$/g, "")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .slice(0, 1200);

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
      max_tokens: 420,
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
  engine: "workers-ai-70b" | "workers-ai-8b" | "none";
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
 * 先用 70B，失败或超时再试 8B；两次都不行就返回空字符串，由调用方决定回退原文。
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
  if (!env.AI) {
    return {
      english: "",
      engine: "none",
      reason: "no-ai-binding",
      elapsedMs: Date.now() - started,
    };
  }

  const style: PromptStyle = options.style === "keywords" ? "keywords" : "natural";
  const budget = options.timeoutMs ?? 12_000;
  const deadline = started + budget;
  const system = SYSTEM_PROMPTS[style];
  const attempts = [
    { model: PRIMARY_MODEL, engine: "workers-ai-70b" as const },
    { model: FALLBACK_MODEL, engine: "workers-ai-8b" as const },
  ];

  for (const attempt of attempts) {
    const remaining = deadline - Date.now();
    // 剩余时间太短就别开新请求了，只有 8B 降级还需要留一点余地
    if (remaining < (attempt.engine === "workers-ai-70b" ? 1_200 : 800)) break;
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
          english,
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
