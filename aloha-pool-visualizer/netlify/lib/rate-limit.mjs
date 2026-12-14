import { createHash } from "node:crypto";

// One key per IP per minute. Reads use strong consistency so a fast burst
// sees the writes it just made. A conflicting write is retried.
const WINDOW_MS = 60 * 1000;

export function clientKey(ip) {
  return createHash("sha256").update(String(ip || "unknown")).digest("hex").slice(0, 20);
}

// Netlify sets x-nf-client-connection-ip to the visitor address. A source port
// on that value would change every connection and give each request its own
// bucket, so the port is stripped. context.ip and x-forwarded-for are not used.
export function normalizeClientIp(raw) {
  let value = String(raw || "").split(",")[0].trim();
  if (!value) return "missing";
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
  if (bracket) return bracket[1].toLowerCase();
  const v4port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(value);
  if (v4port) return v4port[1];
  return value.toLowerCase();
}

export function requestIp(req) {
  const header = req && req.headers && typeof req.headers.get === "function"
    ? req.headers.get("x-nf-client-connection-ip")
    : "";
  return normalizeClientIp(header);
}

export async function tooManyRequests(store, bucket, ip, limit, now = Date.now()) {
  const windowStart = Math.floor(now / WINDOW_MS);
  const key = `rl/${bucket}/${clientKey(ip || "missing")}/${windowStart}`;
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await store.getWithMetadata(key, { type: "text", consistency: "strong" });
    const raw = current == null || current.data == null ? "" : String(current.data);
    const count = raw === "" ? 0 : Number(raw);
    if (!Number.isFinite(count) || count >= limit) return true;
    const next = String(count + 1);
    let write;
    if (current == null) {
      write = await store.set(key, next, { onlyIfNew: true });
    } else if (current.etag) {
      write = await store.set(key, next, { onlyIfMatch: current.etag });
    } else {
      return true;
    }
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
