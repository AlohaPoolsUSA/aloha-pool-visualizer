// Shared request checks for the public Yard Preview endpoints.
// Customer-facing messages stay generic. Details stay in status codes and
// a short reason code, never in upstream text.

export const GENERIC_ERROR = "Request could not be completed.";
export const RATE_LIMIT_ERROR = "Too many requests. Please wait and try again.";
export const MAX_BODY_BYTES = 4500000;
export const MAX_DECODED_BYTES = 4000000;
export const MAX_PROMPT_CHARS = 8000;

const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

export function envGet(name) {
  try {
    if (typeof Netlify !== "undefined" && Netlify.env && typeof Netlify.env.get === "function") {
      const value = Netlify.env.get(name);
      if (value != null && String(value).trim() !== "") return String(value);
    }
  } catch (e) {
    // Local Node has no Netlify global. process.env covers tests and `netlify dev`.
  }
  if (process.env[name] != null && String(process.env[name]).trim() !== "") {
    return String(process.env[name]);
  }
  return "";
}

export function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function generic(status, reason) {
  return json(status, { error: GENERIC_ERROR, reason });
}

export function requestHost(req) {
  const raw = (req.headers && req.headers.get && req.headers.get("host")) || "";
  return String(raw).split(",")[0].trim().toLowerCase();
}

export function hostnameOf(host) {
  const value = String(host || "").trim().toLowerCase();
  if (!value) return "";
  if (value.startsWith("[")) return value;
  return value.split(":")[0];
}

export function originAllowed(origin) {
  if (!origin || typeof origin !== "string") return false;
  let url;
  try {
    url = new URL(origin);
  } catch (e) {
    return false;
  }
  const host = url.hostname.toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1";
  if (url.protocol === "http:" && local) return true;
  if (url.protocol !== "https:" || url.port) return false;
  if (host === "alohapoolsusa.netlify.app") return true;
  if (host === "alohapoolsusa.com" || host === "www.alohapoolsusa.com") return true;
  if (/^deploy-preview-\d+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
  if (/^[a-z0-9-]+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
  return false;
}

export function isProductionStore(host) {
  const context = envGet("CONTEXT");
  if (context === "production") return true;
  if (context === "deploy-preview" || context === "branch-deploy" || context === "dev") return false;
  return hostnameOf(host) === "alohapoolsusa.netlify.app";
}

export function allowsMaintenance(host) {
  const context = envGet("CONTEXT");
  const name = hostnameOf(host);
  if (context === "production") return false;
  if (name === "alohapoolsusa.netlify.app") return false;
  if (context === "deploy-preview" || context === "branch-deploy" || context === "dev") return true;
  if (name === "localhost" || name === "127.0.0.1") return true;
  if (/^deploy-preview-\d+--alohapoolsusa\.netlify\.app$/.test(name)) return true;
  if (/^[a-z0-9-]+--alohapoolsusa\.netlify\.app$/.test(name)) return true;
  return false;
}

export function previewFailureAllowed(host) {
  return allowsMaintenance(host);
}

export function mimeAllowed(mimeType) {
  return ALLOWED_MIME.has(String(mimeType || "").toLowerCase());
}

export function magicMatches(mimeType, bytes) {
  const mime = String(mimeType || "").toLowerCase();
  if (!bytes || bytes.length < 12) return false;
  if (mime === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === "image/png") {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mime === "image/webp") {
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    return riff === "RIFF" && webp === "WEBP";
  }
  return false;
}

export function decodeBase64(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const cleaned = value.replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) && !/^[A-Za-z0-9_-]+={0,2}$/.test(cleaned)) return null;
  let bytes;
  try {
    bytes = Buffer.from(cleaned, "base64");
  } catch (e) {
    return null;
  }
  if (!bytes || bytes.length === 0 || bytes.length > MAX_DECODED_BYTES) return null;
  return bytes;
}

export async function readJsonLimited(req) {
  const declared = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return { ok: false, reason: "size" };
  }
  let text = "";
  try {
    text = await req.text();
  } catch (e) {
    return { ok: false, reason: "parse" };
  }
  if (text.length > MAX_BODY_BYTES) return { ok: false, reason: "size" };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, reason: "parse" };
    }
    return { ok: true, value };
  } catch (e) {
    return { ok: false, reason: "parse" };
  }
}
