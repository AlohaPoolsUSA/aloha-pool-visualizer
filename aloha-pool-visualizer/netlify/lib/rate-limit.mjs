import { createHash } from "node:crypto";

// One key per IP per minute. Reads use strong consistency so a fast burst
// sees the writes it just made. A conflicting write is retried.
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
  const key = `rl/${bucket}/${clientKey(ip)}/${windowStart}`;
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await store.getWithMetadata(key, { type: "json", consistency: "strong" });
    const count = current && current.data && Number.isFinite(Number(current.data.count))
      ? Number(current.data.count)
      : 0;
    if (count >= limit) return true;
    const next = { count: count + 1 };
    const write = current
      ? await store.setJSON(key, next, { onlyIfMatch: current.etag })
      : await store.setJSON(key, next, { onlyIfNew: true });
    if (write && write.modified) return false;
  }
  return true;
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
