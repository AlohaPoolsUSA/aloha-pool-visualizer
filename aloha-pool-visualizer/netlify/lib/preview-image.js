// Saves and serves AI yard previews.
//
// The id is 32 random bytes. It is not derived from the lead.
// Images are kept for 18 months (548 days). A request after that deletes
// the object. The daily purge function deletes expired objects that nobody
// opened. Deploy previews and local dev write to a deploy-scoped store so
// they cannot overwrite production images.

const crypto = require("crypto");

const STORE_NAME = "yard-preview-images";
const ID_BYTES = 32;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const RETENTION_DAYS = 548;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
const FUNCTION_BUDGET_MS = 24000;
const MAX_SAVE_MS = 2500;
const MIN_SAVE_MS = 200;

const ROBOTS_TAG = "noindex, noimageindex";

const PRODUCTION_HOST = "alohapoolsusa.netlify.app";
const PREVIEW_HOST = /^deploy-preview-\d+--alohapoolsusa\.netlify\.app$/;
const BRANCH_HOST = /^[a-z0-9-]+--alohapoolsusa\.netlify\.app$/;
const ID_RE = /^[A-Za-z0-9_-]{43}$/;

function hostAllowed(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (host === PRODUCTION_HOST || host === "localhost" || host === "127.0.0.1") return true;
  if (PREVIEW_HOST.test(host)) return true;
  if (BRANCH_HOST.test(host)) return true;
  return false;
}

function requestHost(event) {
  const headers = (event && event.headers) || {};
  const raw = headers.host || headers.Host || "";
  return String(Array.isArray(raw) ? raw[0] : raw).split(",")[0].trim().toLowerCase();
}

function originFromHost(hostHeader) {
  const raw = String(hostHeader || "").split(",")[0].trim().toLowerCase();
  if (!raw || /[/@\s]/.test(raw)) return null;
  const hostname = raw.split(":")[0];
  if (!hostAllowed(hostname)) return null;
  const local = hostname === "localhost" || hostname === "127.0.0.1";
  if (!local && raw !== hostname) return null;
  return `${local ? "http" : "https"}://${raw}`;
}

function originFromAbsolute(value) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch (e) {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (!hostAllowed(url.hostname)) return null;
  if (url.username || url.password) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.search || url.hash) return null;
  return url.origin;
}

function publicOrigin({ host, deployPrimeUrl, siteUrl }) {
  return originFromHost(host) || originFromAbsolute(deployPrimeUrl) || originFromAbsolute(siteUrl) || null;
}

function contextFromEvent(event) {
  if (process.env.CONTEXT) return process.env.CONTEXT;
  const headers = (event && event.headers) || {};
  const key = Object.keys(headers).find((name) => name.toLowerCase() === "x-nf-deploy-context");
  return key ? String(headers[key]).toLowerCase() : "";
}

function useSiteStore(host, context) {
  const name = context === undefined ? (process.env.CONTEXT || "") : context;
  if (name === "production") return true;
  if (name === "deploy-preview" || name === "branch-deploy" || name === "dev") return false;
  return String(host || "").split(":")[0].toLowerCase() === PRODUCTION_HOST;
}

// Deploy-scoped stores need an AWS region. Lambda connectLambda does not
// pass one through, and the site's blob region is us-east-2.
const DEPLOY_STORE_REGION = "us-east-2";

function openStore(blobs, host, context) {
  if (useSiteStore(host, context)) return blobs.getStore(STORE_NAME);
  if (typeof blobs.getDeployStore === "function") {
    const options = { name: STORE_NAME, region: DEPLOY_STORE_REGION };
    if (process.env.DEPLOY_ID) options.deployID = process.env.DEPLOY_ID;
    return blobs.getDeployStore(options);
  }
  return blobs.getStore(`${STORE_NAME}-nonprod`);
}

function loadBlobs(event) {
  const lib = require("@netlify/blobs");
  if (event && event.blobs && typeof lib.connectLambda === "function") {
    lib.connectLambda(event);
  }
  return lib;
}

function normalizeMime(mime) {
  const base = String(mime || "").split(";")[0].trim().toLowerCase();
  if (base === "image/jpg" || base === "image/pjpeg") return "image/jpeg";
  if (base === "image/x-png") return "image/png";
  return base;
}

function sniffContentType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "image/png";
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function validateImage(base64, mimeType) {
  const cleaned = String(base64 || "").replace(/\s+/g, "");
  if (!cleaned) return { ok: false, reason: "empty" };
  if (cleaned.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) return { ok: false, reason: "too-large" };
  const bytes = Buffer.from(cleaned, "base64");
  if (!bytes.length) return { ok: false, reason: "empty" };
  if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, reason: "too-large" };
  const sniffed = sniffContentType(bytes);
  if (!sniffed) return { ok: false, reason: "type" };
  const declared = normalizeMime(mimeType);
  if (declared && declared !== sniffed) return { ok: false, reason: "type" };
  return { ok: true, bytes, contentType: sniffed };
}

function isExpiryDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed)) return false;
  return new Date(parsed).toISOString().slice(0, 10) === value;
}

function expiryDateFromNow(nowMs) {
  return new Date(nowMs + RETENTION_MS).toISOString().slice(0, 10);
}

function expiryEndMs(dateStr) {
  return Date.parse(`${dateStr}T00:00:00.000Z`) + 24 * 60 * 60 * 1000;
}

function isExpiredDate(dateStr, nowMs) {
  if (!isExpiryDate(dateStr)) return true;
  return nowMs >= expiryEndMs(dateStr);
}

function metadataExpired(metadata, nowMs) {
  if (!metadata || !metadata.expiresAt) return false;
  const t = Date.parse(String(metadata.expiresAt));
  if (Number.isNaN(t)) return false;
  return nowMs >= t;
}

function newPreviewId(randomBytes) {
  const buf = randomBytes(ID_BYTES);
  if (!Buffer.isBuffer(buf) && !(buf instanceof Uint8Array)) {
    throw Object.assign(new Error("weak id"), { code: "WEAK_ID" });
  }
  if (buf.length !== ID_BYTES) throw Object.assign(new Error("weak id"), { code: "WEAK_ID" });
  return Buffer.from(buf).toString("base64url");
}

function previewUrl(origin, date, id) {
  if (!origin || !isExpiryDate(date) || !ID_RE.test(id)) return null;
  let url;
  try {
    url = new URL(`/yard-preview/${date}/${id}`, origin);
  } catch (e) {
    return null;
  }
  if (!hostAllowed(url.hostname)) return null;
  if (url.origin !== origin) return null;
  if (url.pathname !== `/yard-preview/${date}/${id}`) return null;
  return `${url.origin}${url.pathname}`;
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function promiseWithTimeout(promise, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error("preview-save-timeout");
      err.code = "TIMEOUT";
      reject(err);
    }, timeoutMs);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function saveGeneratedPreview({
  base64,
  mimeType,
  store,
  origin,
  now = Date.now(),
  startedAt = now,
  budgetMs = FUNCTION_BUDGET_MS,
  maxSaveMs = MAX_SAVE_MS,
  randomBytes = crypto.randomBytes,
}) {
  if (!origin) return { url: null, reason: "origin" };
  const remaining = budgetMs - (now - startedAt) - 400;
  if (remaining < MIN_SAVE_MS) return { url: null, reason: "no-time" };
  const timeoutMs = Math.min(maxSaveMs, remaining);
  const image = validateImage(base64, mimeType);
  if (!image.ok) return { url: null, reason: image.reason };
  const date = expiryDateFromNow(now);
  const metadata = {
    contentType: image.contentType,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(expiryEndMs(date)).toISOString(),
  };
  const body = toArrayBuffer(image.bytes);
  for (let attempt = 0; attempt < 2; attempt++) {
    let id;
    try {
      id = newPreviewId(randomBytes);
    } catch (err) {
      return { url: null, reason: "weak-id" };
    }
    if (!ID_RE.test(id)) return { url: null, reason: "weak-id" };
    const key = `${date}/${id}`;
    try {
      const result = await promiseWithTimeout(
        store.set(key, body.slice(0), { metadata, onlyIfNew: true }),
        timeoutMs
      );
      if (result && result.modified === false) continue;
      const url = previewUrl(origin, date, id);
      if (!url) return { url: null, reason: "origin" };
      return { url, id, date, contentType: image.contentType };
    } catch (err) {
      if (err && err.code === "TIMEOUT") return { url: null, reason: "timeout" };
      return { url: null, reason: "save-failed" };
    }
  }
  return { url: null, reason: "collision" };
}

async function savePreviewFromGenerate(event, base64, mimeType, startedAt, deps) {
  try {
    const host = requestHost(event);
    const origin = publicOrigin({
      host,
      deployPrimeUrl: process.env.DEPLOY_PRIME_URL || "",
      siteUrl: process.env.URL || "",
    });
    const blobs = deps || loadBlobs(event);
    const store = openStore(blobs, host, contextFromEvent(event));
    const saved = await saveGeneratedPreview({
      base64,
      mimeType,
      store,
      origin,
      now: Date.now(),
      startedAt: startedAt || Date.now(),
    });
    if (!saved.url) {
      console.error("Yard preview image not saved:", saved.reason || "unknown");
      return null;
    }
    console.log("Yard preview image saved");
    return saved.url;
  } catch (err) {
    console.error("Yard preview image save failed:", err && err.message ? err.message : err);
    return null;
  }
}

function partsFromPath(path) {
  const clean = String(path || "").split("?")[0].replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const id = parts[parts.length - 1];
  const date = parts[parts.length - 2];
  if (!ID_RE.test(id) || !isExpiryDate(date)) return null;
  return { date, id, key: `${date}/${id}` };
}

function requestPath(event) {
  const paths = [];
  const raw = (event && (event.rawUrl || event.rawurl)) || "";
  if (raw) {
    try {
      paths.push(new URL(raw).pathname);
    } catch (e) {}
  }
  if (event && event.path) paths.push(event.path);
  for (const path of paths) {
    const parsed = partsFromPath(path);
    if (parsed) return parsed;
  }
  return null;
}

function asBuffer(data) {
  if (!data) return null;
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

function robotHeaders(extra) {
  return Object.assign(
    {
      "X-Robots-Tag": ROBOTS_TAG,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
    extra || {}
  );
}

function notFound() {
  return {
    statusCode: 404,
    headers: robotHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
    body: "Not found",
  };
}

async function servePreview(event, store, now = Date.now()) {
  const method = event && event.httpMethod;
  if (method !== "GET" && method !== "HEAD") {
    return {
      statusCode: 405,
      headers: robotHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
      body: "Method not allowed",
    };
  }
  const parsed = requestPath(event);
  if (!parsed) return notFound();
  if (isExpiredDate(parsed.date, now)) {
    try {
      await store.delete(parsed.key);
    } catch (err) {}
    return notFound();
  }
  const entry = await store.getWithMetadata(parsed.key, { type: "arrayBuffer" });
  if (!entry || entry.data == null) return notFound();
  if (metadataExpired(entry.metadata, now)) {
    try {
      await store.delete(parsed.key);
    } catch (err) {}
    return notFound();
  }
  const bytes = asBuffer(entry.data);
  const contentType = sniffContentType(bytes);
  const declared = entry.metadata && normalizeMime(entry.metadata.contentType);
  if (!bytes || !contentType || (declared && declared !== contentType)) return notFound();
  return {
    statusCode: 200,
    headers: robotHeaders({
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=86400",
      "Content-Disposition": "inline",
      "Referrer-Policy": "no-referrer",
    }),
    body: method === "HEAD" ? "" : bytes.toString("base64"),
    isBase64Encoded: method !== "HEAD",
  };
}

async function purgeExpired(store, now) {
  const listed = await store.list({ directories: true });
  const directories = (listed && listed.directories) || [];
  let deleted = 0;
  for (const dir of directories) {
    if (!isExpiryDate(dir) || !isExpiredDate(dir, now)) continue;
    const page = await store.list({ prefix: `${dir}/` });
    for (const blob of (page && page.blobs) || []) {
      await store.delete(blob.key);
      deleted += 1;
    }
  }
  return { deleted, directories: directories.length };
}

module.exports = {
  STORE_NAME,
  ID_BYTES,
  MAX_IMAGE_BYTES,
  RETENTION_DAYS,
  RETENTION_MS,
  ROBOTS_TAG,
  hostAllowed,
  requestHost,
  contextFromEvent,
  publicOrigin,
  useSiteStore,
  openStore,
  loadBlobs,
  validateImage,
  sniffContentType,
  isExpiryDate,
  expiryDateFromNow,
  isExpiredDate,
  saveGeneratedPreview,
  savePreviewFromGenerate,
  partsFromPath,
  servePreview,
  purgeExpired,
  previewUrl,
};
