// Shared logic for storing a yard preview JPEG in Netlify Blobs and
// deleting it later. Production uses one site-wide store so a link keeps
// working after later deploys. Every other context uses a deploy-scoped
// store so tests never read or delete production images.
//
// Site-wide stores live in Netlify's default region (us-east-2) when no
// region is passed. Every openStore call omits region on purpose so they
// all see the same data.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { getDeployStore, getStore } from "@netlify/blobs";
import jpegJs from "jpeg-js";
import pngjs from "pngjs";

export const STORE_NAME = "yard-preview-images";
export const PENDING_TTL_MS = 48 * 60 * 60 * 1000;
export const KEPT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const TARGET_MIN_BYTES = 200 * 1024;
export const TARGET_MAX_BYTES = 400 * 1024;
export const MAX_UPLOAD_BYTES = 1_500_000;
export const MAX_EDGE = 4096;
export const MAX_PIXELS = 8_000_000;

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const PRODUCTION_HOST = "alohapoolsusa.netlify.app";

export function isPreviewKey(value) {
  return typeof value === "string" && KEY_RE.test(value);
}

export function randomToken() {
  return randomBytes(32).toString("base64url");
}

export function hostAllowed(hostname, protocol) {
  const host = String(hostname || "").toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1";
  if (protocol === "http:" && !local) return false;
  if (protocol !== "https:" && protocol !== "http:") return false;
  if (local) return true;
  if (host === PRODUCTION_HOST) return true;
  if (/^deploy-preview-\d+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
  if (/^[a-z0-9-]+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
  return false;
}

export function requestHost(req) {
  try {
    const url = new URL(req.url);
    if (url.host) return url.host.toLowerCase();
  } catch (e) {
    // Fall through to the Host header.
  }
  const raw = (req.headers && req.headers.get && req.headers.get("host")) || "";
  return String(raw).split(",")[0].trim().toLowerCase();
}

export function safePublicOrigin(req) {
  const host = requestHost(req);
  const hostname = host.split(":")[0];
  if (hostname === "localhost" || hostname === "127.0.0.1") return "http://" + host;
  return "https://" + hostname;
}

export function originAllowed(req) {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch (e) {
    return false;
  }
  if (originUrl.username || originUrl.password) return false;
  if (originUrl.host.toLowerCase() !== requestHost(req)) return false;
  return hostAllowed(originUrl.hostname, originUrl.protocol);
}

export function deployContext(context) {
  try {
    if (typeof Netlify !== "undefined" && Netlify.env && typeof Netlify.env.get === "function") {
      const value = Netlify.env.get("CONTEXT");
      if (value) return String(value);
    }
  } catch (e) {
    // Netlify.env is only present inside a function.
  }
  if (process.env.CONTEXT) return String(process.env.CONTEXT);
  if (context && context.deploy && context.deploy.context) return String(context.deploy.context);
  return "";
}

export function isProductionHost(host) {
  return String(host || "").toLowerCase().split(":")[0] === PRODUCTION_HOST;
}

export function isProduction(req, context) {
  const ctx = deployContext(context);
  if (ctx === "production") return true;
  if (ctx === "deploy-preview" || ctx === "branch-deploy" || ctx === "dev") return false;
  return isProductionHost(requestHost(req));
}

// Region is intentionally omitted. See the file header.
export function openStore(production) {
  const options = { name: STORE_NAME, consistency: "strong" };
  if (production) return getStore(options);
  return getDeployStore(options);
}

export function expiryDecision(metadata, now) {
  const createdAt = Number(metadata && metadata.createdAt);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return "delete";
  const age = now - createdAt;
  if (age >= KEPT_TTL_MS) return "delete";
  const status = metadata && metadata.status === "kept" ? "kept" : "pending";
  if (status !== "kept" && age >= PENDING_TTL_MS) return "delete";
  return "keep";
}

function normalizeType(contentType) {
  return String(contentType || "").split(";")[0].trim().toLowerCase();
}

function markerSize(buf, start) {
  let i = start;
  while (i + 8 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) return null;
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (len < 7) return null;
      return {
        height: buf.readUInt16BE(i + 5),
        width: buf.readUInt16BE(i + 7),
      };
    }
    i += 2 + len;
  }
  return null;
}

export function jpegSize(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  return markerSize(buf, 2);
}

export function pngSize(buf) {
  if (!buf || buf.length < 24) return null;
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[i] !== sig[i]) return null;
  }
  if (buf.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function dimensionsOk(size) {
  if (!size) return false;
  const { width, height } = size;
  if (!width || !height) return false;
  if (width > MAX_EDGE || height > MAX_EDGE) return false;
  if (width * height > MAX_PIXELS) return false;
  return true;
}

// Returns "" when the upload is acceptable, otherwise "size" or "type".
export function inspectUpload(buffer, contentType) {
  if (!buffer || buffer.length < 4) return "type";
  if (buffer.length > MAX_UPLOAD_BYTES) return "size";
  const type = normalizeType(contentType);
  if (type !== "image/jpeg" && type !== "image/png") return "type";
  const size = type === "image/jpeg" ? jpegSize(buffer) : pngSize(buffer);
  if (!size) return "type";
  if (!dimensionsOk(size)) return "size";
  // A real JPEG or PNG is larger than a bare header.
  if (buffer.length < 32) return "type";
  return "";
}

function downsample(rgba, width, height, maxEdge) {
  const edge = Math.max(width, height);
  if (edge <= maxEdge) return { data: rgba, width, height };
  const scale = maxEdge / edge;
  const nw = Math.max(1, Math.round(width * scale));
  const nh = Math.max(1, Math.round(height * scale));
  const src = rgba;
  const out = Buffer.alloc(nw * nh * 4);
  for (let y = 0; y < nh; y += 1) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < nw; x += 1) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const si = (sy * width + sx) * 4;
      const di = (y * nw + x) * 4;
      out[di] = src[si];
      out[di + 1] = src[si + 1];
      out[di + 2] = src[si + 2];
      out[di + 3] = 255;
    }
  }
  return { data: out, width: nw, height: nh };
}

function encodeAt(pixels, width, height, quality) {
  const encoded = jpegJs.encode({ data: pixels, width, height }, quality);
  return Buffer.from(encoded.data);
}

// Re-encode to a JPEG. Photos land around 200-400 KB. A very simple image
// can be smaller; we do not pad it.
export function encodeWebJpeg(rgba, width, height) {
  if (!width || !height || !rgba) return null;
  let pixels = rgba;
  let w = width;
  let h = height;
  if (Math.max(w, h) > 1600) {
    const scaled = downsample(pixels, w, h, 1600);
    pixels = scaled.data;
    w = scaled.width;
    h = scaled.height;
  }
  let quality = 82;
  let best = encodeAt(pixels, w, h, quality);
  let guard = 0;
  while (best.length > TARGET_MAX_BYTES && guard < 12) {
    guard += 1;
    if (quality > 48) {
      quality -= 8;
    } else if (Math.max(w, h) > 480) {
      const scaled = downsample(pixels, w, h, Math.round(Math.max(w, h) * 0.75));
      pixels = scaled.data;
      w = scaled.width;
      h = scaled.height;
      quality = 70;
    } else {
      break;
    }
    best = encodeAt(pixels, w, h, quality);
  }
  let bump = 0;
  while (best.length < TARGET_MIN_BYTES && quality < 90 && bump < 4) {
    const nextQuality = Math.min(90, quality + 8);
    const higher = encodeAt(pixels, w, h, nextQuality);
    if (higher.length > TARGET_MAX_BYTES) break;
    quality = nextQuality;
    best = higher;
    bump += 1;
  }
  if (best.length > TARGET_MAX_BYTES) return null;
  return best;
}

export function rasterFromUpload(buffer, contentType) {
  const type = normalizeType(contentType);
  if (type === "image/jpeg") {
    const decoded = jpegJs.decode(buffer, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: 8,
      maxMemoryUsageInMB: 128,
    });
    return { data: decoded.data, width: decoded.width, height: decoded.height };
  }
  if (type === "image/png") {
    const png = pngjs.PNG.sync.read(buffer);
    return { data: png.data, width: png.width, height: png.height };
  }
  return null;
}

export function jpegFromUpload(buffer, contentType) {
  const problem = inspectUpload(buffer, contentType);
  if (problem) return { error: problem };
  let raster;
  try {
    raster = rasterFromUpload(buffer, contentType);
  } catch (e) {
    return { error: "type" };
  }
  if (!raster) return { error: "type" };
  const jpeg = encodeWebJpeg(raster.data, raster.width, raster.height);
  if (!jpeg || jpeg.length < 32 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return { error: "type" };
  return { jpeg };
}

export function asArrayBuffer(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function resolveCreatedAt(req, production, now) {
  const current = now || Date.now();
  if (production) return current;
  const header = req.headers.get("x-aloha-created-at");
  if (!header) return current;
  const stamp = Number(header);
  if (!Number.isFinite(stamp)) return current;
  const age = current - stamp;
  if (age < 0 || age > 400 * 24 * 60 * 60 * 1000) return current;
  return stamp;
}

export function resolveStatus(req, production) {
  if (!production && req.headers.get("x-aloha-status") === "kept") return "kept";
  return "pending";
}

export async function cleanupStore(store, now, timeBudgetMs = 20000) {
  const started = Date.now();
  let deleted = 0;
  let kept = 0;
  let truncated = false;
  const pages = store.list({ paginate: true });
  for await (const page of pages) {
    const blobs = (page && page.blobs) || [];
    for (const blob of blobs) {
      if (Date.now() - started >= timeBudgetMs) {
        truncated = true;
        break;
      }
      const meta = await store.getMetadata(blob.key, { consistency: "strong" });
      if (!meta || !meta.metadata || expiryDecision(meta.metadata, now) === "delete") {
        await store.delete(blob.key);
        deleted += 1;
      } else {
        kept += 1;
      }
    }
    if (truncated) break;
  }
  return { deleted, kept, truncated };
}

export async function applyClaim(store, key, claim, action, force) {
  if (!isPreviewKey(key) || !isPreviewKey(claim)) return false;
  if (action !== "confirm" && action !== "release") return false;
  const meta = await store.getMetadata(key, { consistency: "strong" });
  if (!meta || !meta.metadata) return false;
  if (!safeEqual(meta.metadata.claim, claim)) return false;
  if (action === "confirm") {
    if (meta.metadata.status === "kept") return true;
    const data = await store.get(key, { type: "arrayBuffer", consistency: "strong" });
    if (!data) return false;
    await store.set(key, data, {
      metadata: {
        createdAt: String(meta.metadata.createdAt || ""),
        status: "kept",
        claim: String(meta.metadata.claim),
      },
    });
    return true;
  }
  if (meta.metadata.status === "kept" && !force) return true;
  await store.delete(key);
  return true;
}

export function genericError(status) {
  return new Response(JSON.stringify({ error: "Unable to save the preview." }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export function jsonResult(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
