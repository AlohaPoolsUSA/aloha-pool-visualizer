import {
  asArrayBuffer,
  genericError,
  isProduction,
  jpegFromUpload,
  jsonResult,
  MAX_UPLOAD_BYTES,
  openStore,
  originAllowed,
  randomToken,
  resolveCreatedAt,
  resolveStatus,
  safePublicOrigin,
} from "../lib/yard-preview.mjs";

async function readBody(req) {
  const declared = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) return { error: "size" };
  const buffer = Buffer.from(await req.arrayBuffer());
  if (buffer.length > MAX_UPLOAD_BYTES) return { error: "size" };
  return { buffer };
}

export default async function yardPreviewUpload(req, context) {
  try {
    if (req.method !== "POST") return genericError(405);
    if (!originAllowed(req)) return genericError(403);

    const loaded = await readBody(req);
    if (loaded.error) return genericError(loaded.error === "size" ? 413 : 400);
    const made = jpegFromUpload(loaded.buffer, req.headers.get("content-type"));
    if (made.error) return genericError(made.error === "size" ? 413 : 400);

    const production = isProduction(req, context);
    const store = openStore(production);
    const key = randomToken();
    const claim = randomToken();
    const createdAt = resolveCreatedAt(req, production);
    const status = resolveStatus(req, production);
    await store.set(key, asArrayBuffer(made.jpeg), {
      onlyIfNew: true,
      metadata: {
        createdAt: String(createdAt),
        status,
        claim,
      },
    });

    const url = safePublicOrigin(req) + "/yard-preview/" + key + ".jpg";
    return jsonResult({ url, key, claim });
  } catch (err) {
    console.error("yard-preview upload failed");
    return genericError(500);
  }
}

export const config = {
  path: "/api/yard-preview-image",
  method: "POST",
  rateLimit: {
    action: "rate_limit",
    windowLimit: 8,
    windowSize: 120,
    aggregateBy: ["ip", "domain"],
  },
};
