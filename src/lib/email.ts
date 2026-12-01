interface EmailEnv {
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
}

interface OtpEmail {
  email: string;
  otp: string;
  purpose: "login" | "bind-email" | "reset-password";
}

interface MessageEmail {
  email: string;
  /** 工单标题，只用来做邮件主题的一小段提示 */
  title: string;
  /** 会话地址，站内绝对路径拼出来的完整 URL */
  url: string;
}

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

/**
 * 站内信有新回复的提醒邮件。
 *
 * 刻意不复制会话正文：邮件会离开站点、进第三方邮箱，
 * 工单里可能有账号相关信息，只说「有新回复」就够了。
 */
export async function sendMessageEmail(env: EmailEnv, input: MessageEmail) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
    throw new Error("Email service is not configured.");
  }

  const title = input.title.trim().slice(0, 60) || "站内信";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [input.email],
      subject: `渔情站内信有新回复：${title}`,
      text: [
        `你在渔情的工单「${title}」有新的回复。`,
        "",
        `查看并回复：${input.url}`,
        "",
        "不想再收到这类邮件，可以在「账户 → 通知」里关掉。",
        "",
        "渔情",
      ].join("\n"),
      html: `
        <div style="font-family:Arial,'Microsoft YaHei',sans-serif;max-width:520px;margin:0 auto;padding:28px;color:#171717">
          <p style="margin:0 0 18px;color:#6c6f6a;font-size:12px;letter-spacing:.08em">YQ / INBOX</p>
          <h1 style="margin:0 0 18px;font-size:24px">站内信有新回复</h1>
          <p style="line-height:1.7">你在渔情的工单「${escapeHtml(title)}」有新的回复。</p>
          <p style="margin:24px 0">
            <a href="${escapeHtml(input.url)}" style="display:inline-block;padding:12px 20px;background:#171717;color:#fff;text-decoration:none;border-radius:6px">查看并回复</a>
          </p>
          <p style="color:#6c6f6a;font-size:13px;line-height:1.7">不想再收到这类邮件，可以在「账户 → 通知」里关掉。</p>
          <p style="margin-top:28px;color:#6c6f6a;font-size:13px">渔情</p>
        </div>
      `,
    }),
  });

  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 500).trim();
    } catch {
      // 读不到响应体就只报状态码
    }
    throw new Error(
      detail
        ? `Email delivery failed with status ${response.status}: ${detail}`
        : `Email delivery failed with status ${response.status}.`,
    );
  }
}

export async function sendOtpEmail(env: EmailEnv, input: OtpEmail) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
    throw new Error("Email service is not configured.");
  }

  const action =
    input.purpose === "login"
      ? "登录渔情"
      : input.purpose === "reset-password"
        ? "重置渔情密码"
        : "绑定渔情邮箱";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [input.email],
      subject: `${action}验证码`,
      text: [
        `你的${action}验证码是：${input.otp}`,
        "",
        "验证码 10 分钟内有效。",
        "如果不是你本人操作，请忽略这封邮件。",
        "",
        "渔情",
      ].join("\n"),
      html: `
        <div style="font-family:Arial,'Microsoft YaHei',sans-serif;max-width:520px;margin:0 auto;padding:28px;color:#171717">
          <p style="margin:0 0 18px;color:#6c6f6a;font-size:12px;letter-spacing:.08em">YQ / AUTH</p>
          <h1 style="margin:0 0 18px;font-size:28px">${escapeHtml(action)}</h1>
          <p style="line-height:1.7">请输入下面的验证码：</p>
          <p style="margin:24px 0;padding:16px 20px;border:1px solid #d8dad5;background:#f5f5f3;font-size:32px;font-weight:700;letter-spacing:.18em;text-align:center">${input.otp}</p>
          <p style="color:#6c6f6a;font-size:13px;line-height:1.7">验证码 10 分钟内有效。如果不是你本人操作，请忽略这封邮件。</p>
          <p style="margin-top:28px;color:#6c6f6a;font-size:13px">渔情</p>
        </div>
      `,
    }),
  });

  if (!response.ok) {
    // 把 Resend 的响应体带出来：状态码本身分不清 key 失效（401）、
    // 域名未验证（403）还是参数错误（422），排查时全靠这句话。
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 500).trim();
    } catch {
      // 读不到响应体就只报状态码
    }
    throw new Error(
      detail
        ? `Email delivery failed with status ${response.status}: ${detail}`
        : `Email delivery failed with status ${response.status}.`,
    );
  }
}
