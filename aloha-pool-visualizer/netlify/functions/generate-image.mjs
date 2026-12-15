// Generates a yard preview with Gemini. The API key stays on the server.
// A site-wide monthly cap (US Central) stops new generations once
// MONTHLY_GENERATION_CAP successful images have been made. The lead form
// is separate and keeps working when this returns the pause message.

import {
  MAX_PROMPT_CHARS,
  decodeBase64,
  envGet,
  generic,
  json,
  magicMatches,
  mimeAllowed,
  originAllowed,
  previewFailureAllowed,
  RATE_LIMIT_ERROR,
  readJsonLimited,
  requestHost,
} from "../lib/guard.mjs";
import { requestIp, tooManyRequests } from "../lib/rate-limit.mjs";
import { openYardStore } from "../lib/store.mjs";
import { PAUSE_MESSAGE, capDecision, monthKey, readCapForHost, recordGeneration } from "../lib/usage.mjs";

function paused() {
  return json(503, { paused: true, error: PAUSE_MESSAGE, reason: "cap" });
}

// gemini-2.5-flash-image is deprecated and often returns HTTP 200 with
// finishReason IMAGE_OTHER and no image parts. 3.1 Flash-Lite Image is the
// documented replacement and uses the same generateContent request.
export const IMAGE_MODEL = "gemini-3.1-flash-lite-image";
const BLOCKED_REASONS = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "RECITATION",
  "IMAGE_RECITATION",
  "SPII",
]);

export function partSummary(part) {
  const value = part || {};
  const inline = value.inlineData || value.inline_data;
  const text = typeof value.text === "string" ? value.text : "";
  return {
    keys: Object.keys(value),
    textChars: text.length,
    textStart: text.slice(0, 80),
    inlineMime: inline ? (inline.mimeType || inline.mime_type || "") : "",
    inlineChars: inline && inline.data ? String(inline.data).length : 0,
    thought: value.thought === true,
  };
}

export function summarizeGemini(data, status) {
  const body = data || {};
  const feedback = body.promptFeedback || {};
  const candidates = Array.isArray(body.candidates) ? body.candidates : [];
  return {
    status,
    modelVersion: body.modelVersion || "",
    blockReason: feedback.blockReason || "",
    candidateCount: candidates.length,
    candidates: candidates.slice(0, 2).map((candidate) => {
      const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
        ? candidate.content.parts
        : [];
      return {
        finishReason: (candidate && candidate.finishReason) || "",
        finishMessage: candidate && candidate.finishMessage ? String(candidate.finishMessage).slice(0, 160) : "",
        partCount: parts.length,
        parts: parts.slice(0, 6).map(partSummary),
      };
    }),
  };
}

export function firstImagePart(data) {
  const candidates = (data && data.candidates) || [];
  for (const candidate of candidates) {
    const parts = (candidate && candidate.content && candidate.content.parts) || [];
    for (const part of parts) {
      const inline = part && (part.inlineData || part.inline_data);
      if (inline && inline.data) return inline;
    }
  }
  return null;
}

export function shouldRetryGemini(summary) {
  if (!summary || summary.blockReason) return false;
  const candidates = summary.candidates || [];
  const hasImage = candidates.some((candidate) => (candidate.parts || []).some((part) => part.inlineChars > 0));
  if (hasImage) return false;
  const reasons = candidates.map((candidate) => candidate.finishReason || "");
  if (reasons.some((reason) => BLOCKED_REASONS.has(reason))) return false;
  return true;
}

async function requestGemini(apiKey, prompt, mimeType, base64Data, imageOnly) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64Data } },
          ],
        }],
        generationConfig: { responseModalities: imageOnly ? ["IMAGE"] : ["TEXT", "IMAGE"] },
      }),
    }
  );
  let data = {};
  try {
    data = await res.json();
  } catch (err) {
    data = {};
  }
  return { res, data, summary: summarizeGemini(data, res.status), inline: firstImagePart(data) };
}

export default async function handler(req, context) {
  if (req.method !== "POST") return generic(405, "method");

  const host = requestHost(req);
  if (!originAllowed(req.headers.get("origin"))) return generic(403, "origin");

  // Count every request that passed the origin check, before the body is
  // validated. A store failure rejects the request instead of letting it through.
  try {
    const limited = await tooManyRequests(openYardStore(host), "generate", requestIp(req), 12);
    if (limited) return json(429, { error: RATE_LIMIT_ERROR, reason: "limit" });
  } catch (err) {
    console.error("Rate limit check failed", err && err.name ? err.name : "Error");
    return json(429, { error: RATE_LIMIT_ERROR, reason: "limit" });
  }

  const parsed = await readJsonLimited(req);
  if (!parsed.ok) return generic(parsed.reason === "size" ? 413 : 400, parsed.reason);

  const payload = parsed.value;
  if (payload.simulatePreviewFailure === true && previewFailureAllowed(host)) {
    return json(503, { error: "Simulated preview failure", reason: "simulate" });
  }

  let decision;
  try {
    const store = openYardStore(host);
    decision = await capDecision(store, monthKey(new Date()), readCapForHost(host));
  } catch (err) {
    console.error("Generation cap check failed", err && err.name ? err.name : "Error");
    return paused();
  }
  if (!decision.allowed) return paused();

  const prompt = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
  const mimeType = typeof payload.mimeType === "string" ? payload.mimeType.toLowerCase() : "";
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) return generic(400, "prompt");
  if (!mimeAllowed(mimeType)) return generic(400, "type");

  const bytes = decodeBase64(payload.base64Data);
  if (!bytes || !magicMatches(mimeType, bytes)) return generic(400, "type");

  const apiKey = envGet("GEMINI_API_KEY");
  if (!apiKey) {
    console.error("Image service is not configured");
    return generic(500, "unavailable");
  }

  try {
    const imageBase64 = bytes.toString("base64");
    const startedAt = Date.now();
    let attempt = await requestGemini(apiKey, prompt, mimeType, imageBase64, false);
    if (!attempt.res.ok) {
      console.error("Image service returned status", attempt.res.status, JSON.stringify(attempt.summary));
      return generic(502, "upstream");
    }

    // One more try when Gemini answers with no image. The monthly cap was
    // already checked, and this retry is still the same visitor request, so
    // it does not take a second rate-limit slot. Only a successful image is
    // recorded against the cap.
    if (!attempt.inline && shouldRetryGemini(attempt.summary) && Date.now() - startedAt < 12000) {
      console.error("Image service returned no image, retrying", JSON.stringify(attempt.summary));
      const retry = await requestGemini(apiKey, prompt, mimeType, imageBase64, true);
      if (retry.res.ok) attempt = retry;
      else console.error("Image service retry failed", retry.res.status, JSON.stringify(retry.summary));
    }

    const inline = attempt.inline;
    if (!inline?.data) {
      console.error("Image service returned no image", JSON.stringify(attempt.summary));
      return generic(502, "upstream");
    }

    try {
      await recordGeneration(openYardStore(host), decision.month);
    } catch (err) {
      console.error("Generation count was not recorded", err && err.name ? err.name : "Error");
    }

    const mt = inline.mimeType || inline.mime_type || "image/png";
    return json(200, { image: `data:${mt};base64,${inline.data}` });
  } catch (err) {
    console.error("Image service request failed", err && err.name ? err.name : "Error");
    return generic(500, "unavailable");
  }
}

// Platform backstop above the in-function limit of 12 per minute.
// Netlify can take about 10 seconds to start returning 429, so the function
// also counts requests itself and returns the generic limit message immediately.
export const config = {
  rateLimit: {
    windowLimit: 30,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
