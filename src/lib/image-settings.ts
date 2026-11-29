export const IMAGE_POINT_VALUE_CENTS = 1;
export const IMAGE_STANDARD_POINTS = 20;
export const IMAGE_HD_POINTS = 32;
export const IMAGE_STUDIO_POINTS = 40;
export const IMAGE_STUDIO_HD_POINTS = 1000;

export type ImageQuality = "standard" | "hd";
export type ImageFeature = "story_chapter" | "image_studio" | "admin_test";
export type ImagePermission = "private" | "public";
export type ImageProviderAdapter =
  | "workers-ai"
  | "dashscope-images"
  | "openai-images"
  | "ark-images"
  | "bigmodel-image";

// 读取 provider 时只做校验、不做改写：未知的适配器保持原样（不会被路由），
// 绝不能回落成某个真实适配器，否则请求会被发到别家服务商。
const toAdapter = (value: string | null | undefined): ImageProviderAdapter => {
  const normalized = value?.trim() ?? "";
  // 历史数据：适配器列为空时按最早接入的千问处理
  return (normalized || "dashscope-images") as ImageProviderAdapter;
};

// 仍在维护的适配器。不在列表里的（如已下线的 colab-sdxl）不会被路由，也不出现在后台；
// 其数据行保留在库里，只为维持历史生成记录的关联。
export const IMAGE_PROVIDER_ADAPTERS: readonly ImageProviderAdapter[] = [
  "workers-ai",
  "dashscope-images",
  "openai-images",
  "ark-images",
  "bigmodel-image",
];

export const isSupportedImageAdapter = (adapter: string) =>
  (IMAGE_PROVIDER_ADAPTERS as readonly string[]).includes(adapter);

export interface ImageSettings {
  enabled: boolean;
  /** 互动小说章节插画独立开关：总开关关闭时仍然整体不开放 */
  storyEnabled: boolean;
  /** 提示词英译总开关：关闭后前端隐藏翻译入口，服务端也不再兜底翻译 */
  translateEnabled: boolean;
  pointValueCents: number;
  standardPoints: number;
  hdPoints: number;
  studioPoints: number;
  /** 「AI 生图」2K 单价；1K 使用 studioPoints */
  studioHdPoints: number;
  dailyJobLimit: number;
  /** 单用户每日生图次数上限；0 表示不限制 */
  userDailyLimit: number;
  /** 登录用户免费试用总开关（未登录不参与） */
  freeTrialEnabled: boolean;
  /** 每个登录用户每天可免费生成几次（仅 1K 标准图） */
  freeTrialDailyLimit: number;
  /** 每个登录用户累计最多免费几张（跨天累加）；0 表示不限 */
  freeTrialUserTotalLimit: number;
  /** 全站每天免费总量，兜住批量注册账号刷额度 */
  freeTrialTotalDailyLimit: number;
  monthlyBudgetCents: number;
  updatedAt: number | null;
  updatedBy: string | null;
}

export interface ImageProviderConfig {
  id: string;
  name: string;
  adapter: ImageProviderAdapter;
  model: string;
  /** 逗号分隔的功能白名单；为空表示对所有生图功能可用 */
  features: string;
  /** 供应商绑定的 API 密钥（后台可改；留空回退环境变量） */
  apiKey: string;
  /** 供应商自定义接入地址（留空回退默认值） */
  baseUrl: string;
  enabled: boolean;
  priority: number;
  reserveCostCents: number;
  actualCostCents: number;
  allowPaidOverage: boolean;
  failureThreshold: number;
  cooldownSeconds: number;
  consecutiveFailures: number;
  cooldownUntil: number | null;
  updatedAt: number;
}

export const DEFAULT_IMAGE_SETTINGS: ImageSettings = {
  enabled: false,
  storyEnabled: true,
  translateEnabled: true,
  pointValueCents: IMAGE_POINT_VALUE_CENTS,
  standardPoints: IMAGE_STANDARD_POINTS,
  hdPoints: IMAGE_HD_POINTS,
  studioPoints: IMAGE_STUDIO_POINTS,
  studioHdPoints: IMAGE_STUDIO_HD_POINTS,
  dailyJobLimit: 100,
  userDailyLimit: 30,
  freeTrialEnabled: false,
  freeTrialDailyLimit: 1,
  freeTrialUserTotalLimit: 0,
  freeTrialTotalDailyLimit: 20,
  monthlyBudgetCents: 5000,
  updatedAt: null,
  updatedBy: null,
};

const clampInteger = (
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
) => {
  const parsed = Number(value);
  return Number.isInteger(parsed)
    ? Math.min(maximum, Math.max(minimum, parsed))
    : fallback;
};

export function sanitizeImageSettings(value: unknown): ImageSettings {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    enabled: typeof input.enabled === "boolean" ? input.enabled : false,
    // 旧客户端不传该字段时保持开启，避免一次普通保存把小说插画关掉
    storyEnabled:
      typeof input.storyEnabled === "boolean" ? input.storyEnabled : true,
    // 同理：没传就保持开启，否则老表单保存会把翻译关掉
    translateEnabled:
      typeof input.translateEnabled === "boolean" ? input.translateEnabled : true,
    pointValueCents: clampInteger(
      input.pointValueCents,
      1,
      100,
      IMAGE_POINT_VALUE_CENTS,
    ),
    standardPoints: clampInteger(
      input.standardPoints,
      1,
      1000,
      IMAGE_STANDARD_POINTS,
    ),
    hdPoints: clampInteger(
      input.hdPoints,
      1,
      1000,
      IMAGE_HD_POINTS,
    ),
    studioPoints: clampInteger(
      input.studioPoints,
      1,
      10000,
      IMAGE_STUDIO_POINTS,
    ),
    studioHdPoints: clampInteger(
      input.studioHdPoints,
      1,
      10000,
      IMAGE_STUDIO_HD_POINTS,
    ),
    dailyJobLimit: clampInteger(input.dailyJobLimit, 1, 5000, 100),
    // 0 是合法值（不限制），不能像其它字段那样把 0 当缺省
    userDailyLimit:
      Number(input.userDailyLimit) === 0
        ? 0
        : clampInteger(input.userDailyLimit, 1, 500, 30),
    // 免费试用默认关闭：这是直接花钱的功能，不能因为表单漏字段就打开
    freeTrialEnabled:
      typeof input.freeTrialEnabled === "boolean" ? input.freeTrialEnabled : false,
    // 不允许配成 0（0 在这里等于「无限免费」，风险太高）
    freeTrialDailyLimit: clampInteger(input.freeTrialDailyLimit, 1, 50, 1),
    // 累计上限 0 是合法值（不限），不能像每日次数那样把 0 当缺省
    freeTrialUserTotalLimit:
      Number(input.freeTrialUserTotalLimit) === 0
        ? 0
        : clampInteger(input.freeTrialUserTotalLimit, 1, 1000, 0),
    freeTrialTotalDailyLimit: clampInteger(
      input.freeTrialTotalDailyLimit,
      1,
      5000,
      20,
    ),
    monthlyBudgetCents: clampInteger(
      input.monthlyBudgetCents,
      0,
      1_000_000,
      5000,
    ),
    updatedAt: null,
    updatedBy: null,
  };
}

export async function getImageSettings(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT
        enabled,
        story_enabled AS storyEnabled,
        translate_enabled AS translateEnabled,
        point_value_cents AS pointValueCents,
        standard_points AS standardPoints,
        hd_points AS hdPoints,
        studio_points AS studioPoints,
        studio_hd_points AS studioHdPoints,
        daily_job_limit AS dailyJobLimit,
        user_daily_limit AS userDailyLimit,
        free_trial_enabled AS freeTrialEnabled,
        free_trial_daily_limit AS freeTrialDailyLimit,
        free_trial_user_total_limit AS freeTrialUserTotalLimit,
        free_trial_total_daily_limit AS freeTrialTotalDailyLimit,
        monthly_budget_cents AS monthlyBudgetCents,
        updated_at AS updatedAt,
        updated_by AS updatedBy
       FROM image_setting
       WHERE id = 'global'`,
    )
    .first<{
      enabled: number;
      storyEnabled: number;
      translateEnabled: number;
      pointValueCents: number;
      standardPoints: number;
      hdPoints: number;
      studioPoints: number;
      studioHdPoints: number;
      dailyJobLimit: number;
      userDailyLimit: number;
      freeTrialEnabled: number;
      freeTrialDailyLimit: number;
      freeTrialUserTotalLimit: number;
      freeTrialTotalDailyLimit: number;
      monthlyBudgetCents: number;
      updatedAt: number;
      updatedBy: string | null;
    }>();
  if (!row) return { ...DEFAULT_IMAGE_SETTINGS };
  return {
    enabled: Boolean(row.enabled),
    storyEnabled: Boolean(row.storyEnabled),
    translateEnabled: Boolean(row.translateEnabled),
    pointValueCents: Number(row.pointValueCents),
    standardPoints: Number(row.standardPoints),
    hdPoints: Number(row.hdPoints),
    studioPoints: Number(row.studioPoints),
    studioHdPoints: Number(row.studioHdPoints),
    dailyJobLimit: Number(row.dailyJobLimit),
    userDailyLimit: Number(row.userDailyLimit ?? 30),
    freeTrialEnabled: Boolean(row.freeTrialEnabled),
    freeTrialDailyLimit: Number(row.freeTrialDailyLimit ?? 1),
    freeTrialUserTotalLimit: Number(row.freeTrialUserTotalLimit ?? 0),
    freeTrialTotalDailyLimit: Number(row.freeTrialTotalDailyLimit ?? 20),
    monthlyBudgetCents: Number(row.monthlyBudgetCents),
    updatedAt: Number(row.updatedAt),
    updatedBy: row.updatedBy,
  } satisfies ImageSettings;
}

export async function listImageProviders(db: D1Database) {
  const result = await db
    .prepare(
      `SELECT
        id,
        name,
        adapter,
        model,
        features,
        api_key AS apiKey,
        base_url AS baseUrl,
        enabled,
        priority,
        daily_job_limit AS dailyJobLimit,
        monthly_budget_cents AS monthlyBudgetCents,
        reserve_cost_cents AS reserveCostCents,
        actual_cost_cents AS actualCostCents,
        allow_paid_overage AS allowPaidOverage,
        failure_threshold AS failureThreshold,
        cooldown_seconds AS cooldownSeconds,
        consecutive_failures AS consecutiveFailures,
        cooldown_until AS cooldownUntil,
        updated_at AS updatedAt
       FROM image_provider
       WHERE deleted_at IS NULL
       ORDER BY priority ASC, id ASC`,
    )
    .all<{
      id: string;
      name: string;
      adapter: string;
      model: string;
      features: string;
      apiKey: string;
      baseUrl: string;
      enabled: number;
      priority: number;
      dailyJobLimit: number;
      monthlyBudgetCents: number;
      reserveCostCents: number;
      actualCostCents: number;
      allowPaidOverage: number;
      failureThreshold: number;
      cooldownSeconds: number;
      consecutiveFailures: number;
      cooldownUntil: number | null;
      updatedAt: number;
    }>();
  return result.results.map(
    (row): ImageProviderConfig => ({
      id: row.id,
      name: row.name,
      adapter: toAdapter(row.adapter),
      model: row.model,
      features: row.features ?? "",
      apiKey: row.apiKey ?? "",
      baseUrl: row.baseUrl ?? "",
      enabled: Boolean(row.enabled),
      priority: Number(row.priority),
      dailyJobLimit: Number(row.dailyJobLimit),
      monthlyBudgetCents: Number(row.monthlyBudgetCents),
      reserveCostCents: Number(row.reserveCostCents),
      actualCostCents: Number(row.actualCostCents),
      allowPaidOverage: Boolean(row.allowPaidOverage),
      failureThreshold: Number(row.failureThreshold),
      cooldownSeconds: Number(row.cooldownSeconds),
      consecutiveFailures: Number(row.consecutiveFailures),
      cooldownUntil: row.cooldownUntil ? Number(row.cooldownUntil) : null,
      updatedAt: Number(row.updatedAt),
    }),
  );
}
