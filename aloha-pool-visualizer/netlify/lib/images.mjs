import { randomBytes } from "node:crypto";

export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
export const SAVED_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export function randomKey() {
  return randomBytes(32).toString("base64url");
}

// Blobs accepts an ArrayBuffer. A Node Buffer is a view over a larger pool,
// so copy the exact bytes before storing.
export function toArrayBuffer(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

export function keyAllowed(key) {
  return KEY_RE.test(String(key || ""));
}

export function imageObjectKey(key) {
  return `images/${key}`;
}

export function shouldDelete(metadata, now) {
  const created = Number(metadata && metadata.createdAt);
  if (!Number.isFinite(created)) return true;
  const age = now - created;
  if (age >= SAVED_TTL_MS) return true;
  if (metadata.status !== "saved" && age >= PENDING_TTL_MS) return true;
  return false;
}

export async function savePendingImage(store, bytes) {
  const key = randomKey();
  await store.set(imageObjectKey(key), toArrayBuffer(bytes), {
    metadata: {
      createdAt: String(Date.now()),
      status: "pending",
      bytes: String(bytes.length),
    },
  });
  return key;
}

export async function confirmImage(store, key, now) {
  if (!keyAllowed(key)) return false;
  const objectKey = imageObjectKey(key);
  const entry = await store.getWithMetadata(objectKey, { type: "arrayBuffer" });
  if (!entry) return false;
  const metadata = entry.metadata || {};
  if (shouldDelete(metadata, now)) {
    await store.delete(objectKey);
    return false;
  }
  await store.set(objectKey, toArrayBuffer(entry.data), {
    metadata: {
      createdAt: String(metadata.createdAt || now),
      status: "saved",
      bytes: String(metadata.bytes || entry.data.byteLength || ""),
      savedAt: String(now),
    },
  });
  return true;
}

export function publicImageUrl(req, key) {
  const forwarded = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  const host = forwarded.split(",")[0].trim();
  if (host) {
    const local = host.startsWith("localhost") || host.startsWith("127.0.0.1");
    return `${local ? "http" : "https"}://${host}/yard-preview/${key}.jpg`;
  }
  return `${new URL(req.url).origin}/yard-preview/${key}.jpg`;
}
