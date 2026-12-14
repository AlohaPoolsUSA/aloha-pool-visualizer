// Stores a preview image only when the customer is about to send a lead.
// The browser uploads while the form is open. The object stays pending and
// is deleted after 24 hours unless the lead submit confirms it. Confirm
// keeps it for 90 days. A failed upload must not block the lead form:
// this function returns a generic error and the page submits without a link.

import {
  decodeBase64,
  generic,
  json,
  magicMatches,
  mimeAllowed,
  originAllowed,
  RATE_LIMIT_ERROR,
  readJsonLimited,
  requestHost,
} from "../lib/guard.mjs";
import { requestIp, tooManyRequests } from "../lib/rate-limit.mjs";
import { confirmImage, keyAllowed, publicImageUrl, savePendingImage } from "../lib/images.mjs";
import { toWebJpeg } from "../lib/jpeg.mjs";
import { openYardStore } from "../lib/store.mjs";

export default async function handler(req, context) {
  if (req.method !== "POST") return generic(405, "method");
  if (!originAllowed(req.headers.get("origin"))) return generic(403, "origin");

  const host = requestHost(req);

  // Count every request that passed the origin check, before the body is
  // validated. A store failure rejects the request instead of letting it through.
  try {
    const limited = await tooManyRequests(openYardStore(host), "save", requestIp(req), 10);
    if (limited) return json(429, { error: RATE_LIMIT_ERROR, reason: "limit" });
  } catch (err) {
    console.error("Rate limit check failed", err && err.name ? err.name : "Error");
    return json(429, { error: RATE_LIMIT_ERROR, reason: "limit" });
  }

  const parsed = await readJsonLimited(req);
  if (!parsed.ok) return generic(parsed.reason === "size" ? 413 : 400, parsed.reason);

  const payload = parsed.value;
  const store = openYardStore(host);

  if (payload.action === "confirm") {
    const key = typeof payload.key === "string" ? payload.key : "";
    if (!keyAllowed(key)) return json(200, { ok: false });
    try {
      const ok = await confirmImage(store, key, Date.now());
      return json(200, { ok });
    } catch (err) {
      console.error("Preview confirm failed", err && err.name ? err.name : "Error");
      return json(200, { ok: false });
    }
  }

  const mimeType = typeof payload.mimeType === "string" ? payload.mimeType.toLowerCase() : "";
  if (!mimeAllowed(mimeType)) return generic(400, "type");
  const bytes = decodeBase64(payload.base64Data);
  if (!bytes || !magicMatches(mimeType, bytes)) return generic(400, "type");

  try {
    const jpeg = await toWebJpeg(bytes);
    const key = await savePendingImage(store, jpeg);
    return json(200, {
      url: publicImageUrl(req, key),
      key,
      bytes: jpeg.length,
    });
  } catch (err) {
    console.error("Preview image was not stored", err && err.name ? err.name : "Error");
    return generic(500, "unavailable");
  }
}

export const config = {
  rateLimit: {
    windowLimit: 30,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
