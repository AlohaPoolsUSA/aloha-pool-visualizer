// Serves one preview JPEG at /yard-preview/<unguessable key>.jpg.
// There is no list route. A missing or expired key is a plain 404.

import { generic, requestHost } from "../lib/guard.mjs";
import { imageObjectKey, keyAllowed, shouldDelete } from "../lib/images.mjs";
import { openYardStore } from "../lib/store.mjs";

export default async function handler(req, context) {
  if (req.method !== "GET") return generic(405, "method");
  const raw = context && context.params ? String(context.params.key || "") : "";
  const key = raw.endsWith(".jpg") ? raw.slice(0, -4) : raw;
  if (!keyAllowed(key)) return generic(404, "missing");

  try {
    const store = openYardStore(requestHost(req));
    const objectKey = imageObjectKey(key);
    const entry = await store.getWithMetadata(objectKey, { type: "arrayBuffer" });
    if (!entry) return generic(404, "missing");
    if (shouldDelete(entry.metadata || {}, Date.now())) {
      await store.delete(objectKey);
      return generic(404, "missing");
    }
    return new Response(entry.data, {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "public, max-age=86400",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex",
      },
    });
  } catch (err) {
    console.error("Preview image read failed", err && err.name ? err.name : "Error");
    return generic(404, "missing");
  }
}

export const config = {
  path: "/yard-preview/:key",
  method: "GET",
  rateLimit: {
    windowLimit: 120,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
