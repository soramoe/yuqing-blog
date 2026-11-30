import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";
import { formatInviteCode } from "../../../../src/lib/invite";
import type {
  AdminUserRow,
  AdminUsersResponse,
} from "../../../../src/lib/invite-admin";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

/** 防止搜索框里的 % / _ 变成通配符 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * 用户管理页的用户列表。
 * 只读：UID 分配、注册码绑定都由建号 hook 和老用户初始化完成，这里不提供直接改 UID 的接口。
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const auth = createAuth(env, url);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return json({ error: "请先登录。" }, 401);
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return json({ error: "你没有用户管理权限。" }, 403);
  }

  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
  const where = ["u.email NOT LIKE '%@internal.invalid'"];
  const bindings: (string | number)[] = [];

  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    const uid = /^\d+$/.test(q) ? Number(q) : null;
    if (uid !== null && uid <= 2147483647) {
      where.push(
        "(u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR p.uid = ?)",
      );
      bindings.push(pattern, pattern, uid);
    } else {
      where.push("(u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')");
      bindings.push(pattern, pattern);
    }
  }

  const condition = where.join(" AND ");
  const join =
    "FROM user u LEFT JOIN user_profile p ON p.user_id = u.id " +
    "LEFT JOIN invite_code c ON c.id = p.invite_code_id " +
    "LEFT JOIN point_account pa ON pa.user_id = u.id";

  const [listResult, countResult] = await Promise.all([
    env.DB.prepare(
      `SELECT u.id, u.name, u.email, u.created_at AS createdAt,
              p.uid, p.channel, c.code_key AS codeKey, pa.balance
       ${join}
       WHERE ${condition}
       ORDER BY CASE WHEN p.uid IS NULL THEN 1 ELSE 0 END,
                COALESCE(p.uid, 0), u.created_at
       LIMIT 300`,
    )
      .bind(...bindings)
      .all<Record<string, unknown>>(),
    env.DB.prepare(`SELECT COUNT(*) AS total ${join} WHERE ${condition}`)
      .bind(...bindings)
      .first<{ total: number }>(),
  ]);

  const users: AdminUserRow[] = (listResult.results ?? []).map((row) => {
    const codeKey = row.codeKey ? String(row.codeKey) : null;
    return {
      id: String(row.id ?? ""),
      uid: row.uid === null || row.uid === undefined ? null : Number(row.uid),
      name: String(row.name ?? "（未命名）"),
      email: String(row.email ?? ""),
      channel: String(row.channel ?? ""),
      createdAt: Number(row.createdAt ?? 0),
      codeKey,
      display: codeKey ? formatInviteCode(codeKey) : null,
      balance: Number(row.balance ?? 0),
    };
  });

  const payload: AdminUsersResponse = {
    users,
    total: Number(countResult?.total ?? users.length),
    query: q,
  };
  return json(payload);
};
