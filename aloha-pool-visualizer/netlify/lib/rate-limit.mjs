import { createHash } from "node:crypto";

// One blob per request, per IP, per minute. Listing those keys is the count.
// A single counter key would lose updates when two requests land together.
const WINDOW_MS = 60 * 1000;

export function clientKey(ip) {
  return createHash("sha256").update(String(ip || "unknown")).digest("hex").slice(0, 20);
}

export function requestIp(req, context) {
  if (context && context.ip) return String(context.ip);
  const header = req.headers.get("x-nf-client-connection-ip")
    || req.headers.get("x-forwarded-for")
    || "";
  return header.split(",")[0].trim() || "unknown";
}

export async function tooManyRequests(store, bucket, ip, limit, now = Date.now()) {
  const windowStart = Math.floor(now / WINDOW_MS);
  const prefix = `rl/${bucket}/${clientKey(ip)}/${windowStart}/`;
  let count = 0;
  for await (const page of store.list({ prefix, paginate: true })) {
    count += page.blobs.length;
  }
  if (count >= limit) return true;
  await store.set(`${prefix}${crypto.randomUUID()}`, "1", {
    metadata: { createdAt: String(now) },
    onlyIfNew: true,
  });
  return false;
}

export async function purgeOldRateWindows(store, now = Date.now()) {
  const cutoff = Math.floor(now / WINDOW_MS) - 120;
  let deleted = 0;
  for await (const page of store.list({ prefix: "rl/", paginate: true })) {
    for (const blob of page.blobs) {
      const windowStart = Number(String(blob.key).split("/")[3]);
      if (Number.isFinite(windowStart) && windowStart < cutoff) {
        await store.delete(blob.key);
        deleted += 1;
      }
    }
  }
  return deleted;
}
