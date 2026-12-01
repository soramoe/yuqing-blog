export type AnnouncementType =
  | "info"
  | "success"
  | "warning"
  | "maintenance";

export type AnnouncementPlacement = "site" | "points" | "shop" | "custom";

export interface Announcement {
  id: string;
  title: string;
  body: string;
  type: AnnouncementType;
  placement: AnnouncementPlacement;
  priority: number;
  targetPath: string | null;
  linkUrl: string | null;
  linkText: string | null;
  active: boolean;
  startsAt: number | null;
  endsAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface AnnouncementArchiveItem extends Announcement {
  expired: boolean;
}

export function normalizeAnnouncementPath(value: string) {
  const path = value.trim().split(/[?#]/, 1)[0];
  if (!path.startsWith("/") || path.startsWith("//") || path.length > 200) {
    return null;
  }
  if (path === "/") return "/";
  return path.endsWith("/") ? path : `${path}/`;
}

/**
 * 把浏览器给出的路径统一成「始终以 / 结尾」的形式，
 * 这样 /ai-image、/ai-image/、/ai-image/x 才能落在同一个匹配口径上。
 */
export function normalizeCurrentPath(value: string) {
  const raw = value.trim().split(/[?#]/, 1)[0];
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/";
  const trimmed = raw.replace(/\/+$/, "");
  return trimmed === "" ? "/" : `${trimmed}/`;
}

export function announcementMatchesPath(
  announcement: Announcement,
  currentPath: string,
) {
  const path = normalizeCurrentPath(currentPath);
  if (announcement.targetPath) {
    const target = normalizeCurrentPath(announcement.targetPath);
    return path === target || path.startsWith(target);
  }
  if (announcement.placement === "site") return true;
  if (announcement.placement === "points") {
    return path.startsWith("/points/");
  }
  if (announcement.placement === "shop") {
    return path.startsWith("/shop/");
  }
  return false;
}
