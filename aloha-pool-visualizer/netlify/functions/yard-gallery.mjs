// Read-only gallery for one Yard Preview visit.
// The address is the unguessable key. There is no index of visits.

import { galleryHeaders, loadGalleryPage, renderGalleryHtml } from "../lib/gallery.mjs";
import { generic, requestHost } from "../lib/guard.mjs";
import { keyAllowed } from "../lib/images.mjs";
import { openYardStore } from "../lib/store.mjs";

export default async function handler(req, context) {
  if (req.method !== "GET" && req.method !== "HEAD") return generic(405, "method");
  const raw = context && context.params ? String(context.params.key || "") : "";
  if (!keyAllowed(raw)) return generic(404, "missing");

  try {
    const page = await loadGalleryPage(openYardStore(requestHost(req)), raw, Date.now());
    if (!page) return generic(404, "missing");
    const headers = galleryHeaders();
    if (req.method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(renderGalleryHtml(page), { status: 200, headers });
  } catch (err) {
    console.error("Gallery read failed", err && err.name ? err.name : "Error");
    return generic(404, "missing");
  }
}

export const config = {
  path: "/yard-gallery/:key",
  method: "GET",
  rateLimit: {
    windowLimit: 60,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
