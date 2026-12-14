import {
  expiryDecision,
  isPreviewKey,
  isProduction,
  openStore,
} from "../lib/yard-preview.mjs";

function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    },
  });
}

export default async function yardPreviewImage(req, context) {
  try {
    if (req.method !== "GET" && req.method !== "HEAD") return notFound();
    const rawKey = (context && context.params && context.params.key) || "";
    const key = String(rawKey).replace(/\.jpg$/i, "");
    if (!isPreviewKey(key)) return notFound();

    const store = openStore(isProduction(req, context));
    const entry = await store.getWithMetadata(key, { type: "arrayBuffer", consistency: "strong" });
    if (!entry || !entry.data) return notFound();
    if (expiryDecision(entry.metadata, Date.now()) === "delete") {
      await store.delete(key);
      return notFound();
    }

    return new Response(req.method === "HEAD" ? null : entry.data, {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "public, max-age=86400",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex",
        "content-disposition": "inline; filename=\"yard-preview.jpg\"",
      },
    });
  } catch (err) {
    console.error("yard-preview read failed");
    return notFound();
  }
}

export const config = {
  path: "/yard-preview/:key",
  method: ["GET", "HEAD"],
};
