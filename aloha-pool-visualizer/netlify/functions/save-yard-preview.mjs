// Stores a visit gallery and its preview JPEGs. The lead form gets the
// gallery link. A single pending image upload remains for older clients:
// that object stays pending for 24 hours unless confirm marks it saved
// for 90 days. A failed upload must not block the lead form.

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
import { addGalleryDesign, addGalleryPhoto, galleryUrlFor, openGallery } from "../lib/gallery.mjs";
import { confirmImage, keyAllowed, publicImageUrl, savePendingImage } from "../lib/images.mjs";
import { toWebJpeg } from "../lib/jpeg.mjs";
import { openYardStore } from "../lib/store.mjs";

// One redesign posts open-gallery and add-design (and add-photo once).
// 10 per minute was dropping later clicks. 30 leaves room for a fast series.
export const SAVE_REQUESTS_PER_MINUTE = 30;

async function jpegFromPayload(payload) {
  const mimeType = typeof payload.mimeType === "string" ? payload.mimeType.toLowerCase() : "";
  if (!mimeAllowed(mimeType)) return { error: generic(400, "type") };
  const bytes = decodeBase64(payload.base64Data);
  if (!bytes || !magicMatches(mimeType, bytes)) return { error: generic(400, "type") };
  try {
    return { jpeg: await toWebJpeg(bytes) };
  } catch (err) {
    console.error("Preview image was not stored", err && err.name ? err.name : "Error");
    return { error: generic(500, "unavailable") };
  }
}

async function handleGallery(req, store, payload) {
  const requested = typeof payload.key === "string" ? payload.key : "";
  try {
    if (payload.action === "open-gallery") {
      const opened = await openGallery(store, requested, Date.now());
      if (!opened || !opened.key) return json(200, { ok: false });
      return json(200, { ok: true, key: opened.key, url: galleryUrlFor(req, opened.key) });
    }
    if (!keyAllowed(requested)) return json(200, { ok: false });
    const prepared = await jpegFromPayload(payload);
    if (prepared.error) return prepared.error;
    const saved = payload.action === "add-photo"
      ? await addGalleryPhoto(store, requested, prepared.jpeg, Date.now())
      : await addGalleryDesign(store, requested, prepared.jpeg, payload.selection, Date.now());
    if (!saved || !saved.ok) return json(200, { ok: false });
    return json(200, { ok: true, key: requested, url: galleryUrlFor(req, requested) });
  } catch (err) {
    console.error("Gallery update failed", err && err.name ? err.name : "Error");
    return json(200, { ok: false });
  }
}

export default async function handler(req, context) {
  if (req.method !== "POST") return generic(405, "method");
  if (!originAllowed(req.headers.get("origin"))) return generic(403, "origin");

  const host = requestHost(req);

  // Count every request that passed the origin check, before the body is
  // validated. A store failure rejects the request instead of letting it through.
  try {
    const limited = await tooManyRequests(openYardStore(host), "save", requestIp(req), SAVE_REQUESTS_PER_MINUTE);
    if (limited) return json(429, { error: RATE_LIMIT_ERROR, reason: "limit" });
  } catch (err) {
    console.error("Rate limit check failed", err && err.name ? err.name : "Error");
    return json(429, { error: RATE_LIMIT_ERROR, reason: "limit" });
  }

  const parsed = await readJsonLimited(req);
  if (!parsed.ok) return generic(parsed.reason === "size" ? 413 : 400, parsed.reason);

  const payload = parsed.value;
  const store = openYardStore(host);

  if (payload.action === "open-gallery" || payload.action === "add-design" || payload.action === "add-photo") {
    return handleGallery(req, store, payload);
  }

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

// Platform backstop above the in-function limit of 30 per minute.
// Netlify can take about 10 seconds to start returning 429, so the function
// also counts requests itself and returns the generic limit message immediately.
// The higher platform window leaves room for a CORS preflight on each save.
export const config = {
  rateLimit: {
    windowLimit: 90,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
