// 附件缩略条：站内信用户页与后台工单页共用，避免两边各写一份 DOM。
// 只负责把 [{id, name, size, url}] 拼成一条可点开的缩略图，样式在 global.css。

export interface AttachmentItem {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

const humanSize = (size: number) =>
  size >= 1024 * 1024
    ? `${(size / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(size / 1024))} KB`;

export function attachmentStrip(items: AttachmentItem[] | undefined) {
  if (!items?.length) return null;
  const wrap = document.createElement("div");
  wrap.className = "attach-strip";
  for (const item of items) {
    const link = document.createElement("a");
    link.className = "attach-thumb";
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.title = `${item.name} · ${humanSize(item.size)}`;
    const img = document.createElement("img");
    img.src = item.url;
    img.alt = item.name;
    img.loading = "lazy";
    img.decoding = "async";
    link.append(img);
    wrap.append(link);
  }
  return wrap;
}
