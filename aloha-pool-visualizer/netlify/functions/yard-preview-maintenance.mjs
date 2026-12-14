// Preview-only helper for launch checks. Refuses production.
// Seeds blobs, runs the real purge, and reads the real monthly cap.
// It does not call Gemini and it does not submit a lead.

import { allowsMaintenance, generic, json, originAllowed, readJsonLimited, requestHost } from "../lib/guard.mjs";
import { randomKey, toArrayBuffer } from "../lib/images.mjs";
import { imageExists, purgeExpired } from "../lib/purge.mjs";
import { openYardStore } from "../lib/store.mjs";
import { clientKey, requestIp, tooManyRequests } from "../lib/rate-limit.mjs";
import { capDecision, clearMonth, fillToCap, monthKey, nextMonthKey, readCapForHost } from "../lib/usage.mjs";

const TINY_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxISEhUQEhIVFhUVFRUVFRUVFRUVFRUWFxUVFRUYHSggGBolGxUVITEhJSkrLi4uFx8zODMtNygtLisBCgoKDg0OGhAQGy0lHyUtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLf/AABEIAAEAAQMBIgACEQEDEQH/xAAbAAABBQEBAAAAAAAAAAAAAAADAAIEBQYHCP/EABQBAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGf/9k=",
  "base64"
);

const DAY_MS = 24 * 60 * 60 * 1000;

export default async function handler(req) {
  const host = requestHost(req);
  if (!allowsMaintenance(host)) return generic(404, "missing");
  if (req.method !== "POST") return generic(405, "method");
  if (!originAllowed(req.headers.get("origin"))) return generic(403, "origin");

  const parsed = await readJsonLimited(req);
  if (!parsed.ok) return generic(parsed.reason === "size" ? 413 : 400, parsed.reason);

  const action = parsed.value.action;
  const store = openYardStore(host);
  const now = Date.now();

  try {
    if (action === "seed-and-purge") {
      const oldKey = randomKey();
      const freshKey = randomKey();
      await store.set(`images/${oldKey}`, toArrayBuffer(TINY_JPEG), {
        metadata: {
          createdAt: String(now - 91 * DAY_MS),
          status: "saved",
          bytes: String(TINY_JPEG.length),
        },
      });
      await store.set(`images/${freshKey}`, toArrayBuffer(TINY_JPEG), {
        metadata: {
          createdAt: String(now),
          status: "saved",
          bytes: String(TINY_JPEG.length),
        },
      });
      const oldBefore = await imageExists(store, oldKey);
      const freshBefore = await imageExists(store, freshKey);
      await purgeExpired(store, now);
      const oldAfter = await imageExists(store, oldKey);
      const freshAfter = await imageExists(store, freshKey);
      return json(200, {
        oldKey,
        freshKey,
        oldExistedBefore: oldBefore,
        freshExistedBefore: freshBefore,
        oldExistsAfter: oldAfter,
        freshExistsAfter: freshAfter,
        freshBytes: TINY_JPEG.length,
      });
    }

    if (action === "cap-status") {
      const cap = readCapForHost(host);
      const current = monthKey(new Date());
      const next = nextMonthKey(current);
      const currentDecision = await capDecision(store, current, cap);
      const nextDecision = await capDecision(store, next, cap);
      return json(200, { cap, current: currentDecision, next: nextDecision });
    }

    if (action === "fill-cap") {
      const cap = readCapForHost(host);
      const month = monthKey(new Date());
      try {
        const count = await fillToCap(store, month, cap);
        const decision = await capDecision(store, month, cap);
        return json(200, { cap, month, count, allowed: decision.allowed });
      } catch (err) {
        if (err && err.message === "cap-too-large") {
          return json(400, {
            error: "Request could not be completed.",
            reason: "cap-too-large",
            cap: err.cap,
            count: err.count,
          });
        }
        throw err;
      }
    }

    if (action === "who") {
      const header = req.headers.get("x-nf-client-connection-ip") || "";
      const ip = requestIp(req);
      const limited = await tooManyRequests(store, "who", ip, 3);
      return json(200, {
        missing: header.trim() === "",
        len: header.length,
        colons: (header.match(/:/g) || []).length,
        id: clientKey(ip).slice(0, 8),
        limited,
      });
    }

    if (action === "clear-usage") {
      const month = monthKey(new Date());
      const removed = await clearMonth(store, month);
      const decision = await capDecision(store, month, readCapForHost(host));
      return json(200, { month, removed, count: decision.count, allowed: decision.allowed });
    }

    return generic(400, "parse");
  } catch (err) {
    console.error("Preview maintenance failed", err && err.name ? err.name : "Error");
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
