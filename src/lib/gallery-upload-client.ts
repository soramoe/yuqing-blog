/**
 * 浏览器端「把一张站内图片上传到图库」的公共实现。
 *
 * 图库接口要求客户端先裁出 480/960/1920 三档 WebP 变体，不能直接传原图。
 * 生图页与「我的生图历史」都用这一份，避免两处逻辑漂移。
 */

const VARIANT_WIDTHS = [480, 960, 1920] as const;

export interface GalleryUploadOutcome {
  /** 站长上传直接 approved；普通用户是 pending，需要后台审核 */
  approved: boolean;
  status: string | null;
}

async function buildWebpVariants(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const variants = new Map<number, Blob>();
    for (const width of VARIANT_WIDTHS) {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, width / bitmap.width);
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      ctx?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const webp = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", 0.86),
      );
      if (webp) variants.set(width, webp);
    }
    return { width: bitmap.width, height: bitmap.height, variants };
  } finally {
    bitmap.close();
  }
}

export async function uploadImageUrlToGallery(
  url: string,
  title: string,
): Promise<GalleryUploadOutcome> {
  const source = await fetch(url, { credentials: "same-origin" });
  if (!source.ok) {
    throw new Error(
      source.status === 401 ? "登录状态已失效，请重新登录。" : "读取图片失败。",
    );
  }

  const { width, height, variants } = await buildWebpVariants(
    await source.blob(),
  );
  for (const target of VARIANT_WIDTHS) {
    if (!variants.has(target)) throw new Error("图片转换失败，请重试。");
  }

  const data = new FormData();
  data.append("title", title.trim().slice(0, 80) || "AI 生图");
  data.append("width", String(width));
  data.append("height", String(height));
  data.append("visibility", "public");
  for (const [target, webp] of variants) {
    data.append(`variant-${target}`, webp, `variant-${target}.webp`);
  }

  const response = await fetch("/api/gallery/upload", {
    method: "POST",
    credentials: "same-origin",
    body: data,
  });
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
    item?: { status?: string };
  } | null;
  if (!response.ok) {
    throw new Error(payload?.error ?? `上传失败（HTTP ${response.status}）`);
  }
  const status = payload?.item?.status ?? null;
  return { approved: status === "approved", status };
}
