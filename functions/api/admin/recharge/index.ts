import type { PagesFunction } from "@cloudflare/workers-types";
import { createAuth } from "../../../../src/lib/auth";
import { isCommentAdmin } from "../../../../src/lib/comment-admin";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

interface AdminTier {
  id: number;
  label: string;
  url: string;
  sortOrder: number;
  active: boolean;
}

interface SavePayload {
  action?: "update" | "create" | "delete";
  id?: number;
  label?: string;
  url?: string;
  sortOrder?: number;
  active?: boolean;
}

async function requireAdmin(request: Request, env: Env) {
  const auth = createAuth(env, new URL(request.url));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return { error: json({ error: "请先登录。" }, 401) };
  if (!isCommentAdmin(env.COMMENT_ADMIN_USER_IDS, session.user.id)) {
    return { error: json({ error: "你没有积分管理权限。" }, 403) };
  }
  return { userId: session.user.id };
}

/**
 * 充值档位管理接口（后台 /admin/points/ 的「充值档位」区块用）。
 *
 * GET  /api/admin/recharge  → 全量列表（含停用的），按 sort_order
 * POST /api/admin/recharge  → { action: "update" | "create" | "delete", ... }
 *
 * url 只接受 http/https 或空串；空串 = 前端显示「待配置」不可点。
 * 保存后前端弹窗在下次打开时重新拉取，立即生效，无需部署。
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const guard = await requireAdmin(request, env);
  if (guard.error) return guard.error;

  try {
    const result = await env.DB.prepare(
      `SELECT id, label, url, sort_order AS sortOrder, active
       FROM recharge_tier ORDER BY sort_order ASC, id ASC`,
    ).all<Record<string, unknown>>();

    const tiers: AdminTier[] = (result.results ?? []).map((row) => ({
      id: Number(row.id),
      label: String(row.label ?? ""),
      url: String(row.url ?? ""),
      sortOrder: Number(row.sortOrder ?? 0),
      active: Boolean(row.active),
    }));

    return json({ tiers });
  } catch {
    return json({ tiers: [] });
  }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const guard = await requireAdmin(request, env);
  if (guard.error) return guard.error;

  let payload: SavePayload;
  try {
    payload = (await request.json()) as SavePayload;
  } catch {
    return json({ error: "请求体不是合法 JSON。" }, 400);
  }

  const now = Date.now();

  try {
    if (payload.action === "delete") {
      const id = Number(payload.id);
      if (!Number.isInteger(id) || id <= 0) {
        return json({ error: "无效的档位 ID。" }, 400);
      }
      const result = await env.DB.prepare(
        "DELETE FROM recharge_tier WHERE id = ?",
      )
        .bind(id)
        .run();
      if (!result.meta.changes) {
        return json({ error: "档位不存在或已删除。" }, 404);
      }
      return json({ ok: true });
    }

    if (payload.action === "create") {
      const label = (payload.label ?? "").trim();
      if (!label || label.length > 40) {
        return json({ error: "显示文字必填，且不超过 40 字。" }, 400);
      }
      const url = (payload.url ?? "").trim();
      if (url && !/^https?:\/\//i.test(url)) {
        return json({ error: "链接必须以 http:// 或 https:// 开头。" }, 400);
      }
      const sortOrder = Number.isFinite(payload.sortOrder)
        ? Math.max(0, Math.min(999, Math.floor(Number(payload.sortOrder))))
        : 99;
      const result = await env.DB.prepare(
        `INSERT INTO recharge_tier (label, url, sort_order, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          label,
          url,
          sortOrder,
          payload.active === false ? 0 : 1,
          now,
          now,
        )
        .run();
      return json({ ok: true, id: result.meta.last_row_id });
    }

    // update（默认）
    const id = Number(payload.id);
    if (!Number.isInteger(id) || id <= 0) {
      return json({ error: "无效的档位 ID。" }, 400);
    }
    const label = (payload.label ?? "").trim();
    if (!label || label.length > 40) {
      return json({ error: "显示文字必填，且不超过 40 字。" }, 400);
    }
    const url = (payload.url ?? "").trim();
    if (url && !/^https?:\/\//i.test(url)) {
      return json({ error: "链接必须以 http:// 或 https:// 开头。" }, 400);
    }
    const sortOrder = Number.isFinite(payload.sortOrder)
      ? Math.max(0, Math.min(999, Math.floor(Number(payload.sortOrder))))
      : 99;
    const result = await env.DB.prepare(
      `UPDATE recharge_tier
       SET label = ?, url = ?, sort_order = ?, active = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(label, url, sortOrder, payload.active === false ? 0 : 1, now, id)
      .run();
    if (!result.meta.changes) {
      return json({ error: "档位不存在。" }, 404);
    }
    return json({ ok: true });
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : "保存失败。" },
      500,
    );
  }
};
