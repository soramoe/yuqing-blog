import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins";
import { drizzle } from "drizzle-orm/d1";
import { sendOtpEmail } from "./email";
import { notifyUser } from "./notify";
import {
  consumeInviteCode,
  ensureUserProfile,
  isOpenRegistration,
  readInviteCodeById,
  readInviteSetting,
  readInviteTicket,
  resolveInvitePoints,
} from "./invite";
import * as schema from "./auth-schema";

export interface AuthEnv {
  DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
}

const TRUSTED_ORIGIN_LIST = [
  "https://xhz6.com",
  "https://www.xhz6.com",
  // Cloudflare Pages 预览域名：<hash>.<project>.pages.dev 与 <branch>.<project>.pages.dev
  "https://yuqing-blog.pages.dev",
  "https://*.yuqing-blog.pages.dev",
  "http://localhost:4321",
  "http://127.0.0.1:4321",
];

function buildTrustedOrigins(env: AuthEnv, requestUrl: URL): string[] {
  const origins = new Set(TRUSTED_ORIGIN_LIST);

  if (env.BETTER_AUTH_URL) {
    try {
      origins.add(new URL(env.BETTER_AUTH_URL).origin);
    } catch {
      // BETTER_AUTH_URL 不是合法 URL 时忽略，回落 requestUrl.origin
    }
  }

  // wrangler pages dev 的本地端口不固定，运行时来源总应被信任
  if (
    requestUrl.hostname === "localhost" ||
    requestUrl.hostname === "127.0.0.1"
  ) {
    origins.add(requestUrl.origin);
  }

  return [...origins];
}

export function createAuth(env: AuthEnv, requestUrl: URL) {
  if (!env.DB) {
    throw new Error("Cloudflare D1 binding DB is not configured.");
  }
  if (!env.BETTER_AUTH_SECRET) {
    throw new Error("BETTER_AUTH_SECRET is not configured.");
  }

  const baseURL = env.BETTER_AUTH_URL || requestUrl.origin;
  const github =
    env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? {
          clientId: env.GITHUB_CLIENT_ID,
          clientSecret: env.GITHUB_CLIENT_SECRET,
        }
      : null;

  return betterAuth({
    appName: "渔情",
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(
      drizzle(env.DB, {
        schema,
      }),
      {
        provider: "sqlite",
        schema,
      },
    ),
    socialProviders: github ? { github } : undefined,
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      requireEmailVerification: false,
      revokeSessionsOnPasswordReset: true,
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 10 * 60,
        allowedAttempts: 5,
        storeOTP: "hashed",
        rateLimit: {
          window: 60,
          max: 3,
        },
        async sendVerificationOTP({ email, otp, type }) {
          await sendOtpEmail(env, {
            email,
            otp,
            purpose:
              type === "email-verification"
                ? "bind-email"
                : type === "forget-password"
                  ? "reset-password"
                  : "login",
          });
        },
      }),
    ],
    account: {
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        allowDifferentEmails: true,
        trustedProviders: ["github"],
      },
    },
    trustedOrigins: buildTrustedOrigins(env, requestUrl),
    /**
     * 邀请制注册门禁。
     *
     * before：只在「新建用户」时触发，所以老用户用邮箱或 GitHub 登录都不受影响。
     *         没有有效的门禁 ticket 就拒绝建号，这是唯一的安全边界。
     *         唯一的例外是「限时开放注册」窗口内，此时临时免码。
     * after：建号成功后分配 UID、占用注册码、发注册积分。
     *        这里失败不能影响登录，所以整体 try/catch，只记日志；
     *        漏发的码和积分可以在 /admin/users/ 里看到并补。
     */
    databaseHooks: {
      user: {
        create: {
          before: async (userData, ctx) => {
            const setting = await readInviteSetting(env.DB);
            if (!setting.enabled) return { data: userData };

            // 开放注册窗口内不需要注册码，窗口一过自动恢复验码
            if (isOpenRegistration(setting)) return { data: userData };

            const headers = ctx?.headers ?? new Headers();
            const codeId = await readInviteTicket(
              headers,
              env.BETTER_AUTH_SECRET,
            );
            if (!codeId) {
              throw new APIError("FORBIDDEN", {
                message: "现在需要注册码才能注册，请先在登录页验证注册码。",
              });
            }

            // ticket 只证明「验过码」，这里再确认一次码此刻仍然可用
            const code = await readInviteCodeById(env.DB, codeId);
            const now = Date.now();
            if (
              !code ||
              !code.active ||
              code.usedCount >= code.maxUses ||
              (code.expiresAt !== null && Number(code.expiresAt) <= now)
            ) {
              throw new APIError("FORBIDDEN", {
                message: "这枚注册码已经失效或用完了，请换一枚。",
              });
            }

            return { data: userData };
          },
          after: async (createdUser, ctx) => {
            const userId = String(createdUser?.id ?? "");
            if (!userId) return;
            const now = Date.now();
            const channel = String(createdUser?.email ?? "").includes(
              "users.noreply.github.com",
            )
              ? "github"
              : "email";

            try {
              const setting = await readInviteSetting(env.DB);
              // 开放注册期间不走码：即使浏览器里还留着 ticket 也不消耗，
              // 免得白白用掉一枚注册码
              const codeId =
                setting.enabled && !isOpenRegistration(setting, now)
                  ? await readInviteTicket(
                      ctx?.headers ?? new Headers(),
                      env.BETTER_AUTH_SECRET,
                      now,
                    )
                  : null;

              await ensureUserProfile(env.DB, userId, {
                inviteCodeId: codeId,
                channel,
                now,
              });

              // 新用户收件箱不空着：第一次打开站内信就有东西可看
              await notifyUser(
                env.DB,
                userId,
                {
                  type: "success",
                  title: "欢迎来到渔情",
                  body: "账号已经建好。有问题、想提建议或者账号上有疑问，都可以在「站内信 → 新建工单」里写信给站长。",
                  link: "/messages/",
                  dedupeKey: `welcome:${userId}`,
                },
                now,
              );

              if (!codeId) return;
              const code = await readInviteCodeById(env.DB, codeId);
              if (!code) return;

              await consumeInviteCode(env.DB, {
                codeId,
                userId,
                amount: resolveInvitePoints(code, setting),
                channel,
                description: code.note
                  ? `注册奖励（${code.note}）`
                  : "注册奖励",
                now,
              });
            } catch (error) {
              console.error("[invite] 建号后处理失败", { userId, error });
            }
          },
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    advanced: {
      database: {
        joins: true,
      },
    },
  });
}
