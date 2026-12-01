import type { PagesFunction } from "@cloudflare/workers-types";
import { loadProgressSnapshot } from "../../src/lib/progress";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const { config, currentCents } = await loadProgressSnapshot(env.DB);
  if (!config || !config.enabled || config.targetCents <= 0) {
    return json({ visible: false });
  }
  const hasDetail =
    Boolean(config.detailTitle) ||
    Boolean(config.detailBody) ||
    config.detailImages.length > 0;
  return json({
    visible: true,
    currency: config.currency,
    targetCents: config.targetCents,
    currentCents: Math.max(0, currentCents),
    purpose: config.purpose,
    countFrom: config.countFrom,
    countTo: config.countTo,
    detail: hasDetail
      ? {
          title: config.detailTitle,
          body: config.detailBody,
          images: config.detailImages,
        }
      : null,
  });
};

export const onRequest: PagesFunction<Env> = (context) => {
  if (context.request.method === "GET") return onRequestGet(context);
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET" },
  });
};
