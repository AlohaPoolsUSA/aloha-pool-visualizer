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
import { clientKey, requestIp, tooManyRequests } from "../lib/rate-limit.mjs";
import { openYardStore } from "../lib/store.mjs";
import { PAUSE_MESSAGE, capDecision, monthKey, readCapForHost, recordGeneration } from "../lib/usage.mjs";

function paused() {
  return json(503, { paused: true, error: PAUSE_MESSAGE, reason: "cap" });
}

export default async function handler(req, context) {
  if (req.method !== "POST") return generic(405, "method");

  const host = requestHost(req);
  if (!originAllowed(req.headers.get("origin"))) return generic(403, "origin");

  const parsed = await readJsonLimited(req);
  if (!parsed.ok) return generic(parsed.reason === "size" ? 413 : 400, parsed.reason);

  try {
    const limited = await tooManyRequests(openYardStore(host), "generate", requestIp(req, context), 12);
    if (limited) return json(429, { error: RATE_LIMIT_ERROR, reason: "limit" });
  } catch (err) {
    console.error("Rate limit check failed", err && err.name ? err.name : "Error");
    if (previewFailureAllowed(host)) {
      return json(500, {
        error: "Request could not be completed.",
        reason: "limit-check",
        name: err && err.name ? String(err.name) : "Error",
      });
    }
  }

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
  if (!mimeAllowed(mimeType)) {
    const body = { error: "Request could not be completed.", reason: "type" };
    if (previewFailureAllowed(host)) body.mark = clientKey(requestIp(req, context)).slice(0, 8);
    return json(400, body);
  }

  const bytes = decodeBase64(payload.base64Data);
  if (!bytes || !magicMatches(mimeType, bytes)) return generic(400, "type");

  const apiKey = envGet("GEMINI_API_KEY");
  if (!apiKey) {
    console.error("Image service is not configured");
    return generic(500, "unavailable");
  }

  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: bytes.toString("base64") } },
            ],
          }],
          generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
        }),
      }
    );

    if (!res.ok) {
      console.error("Image service returned status", res.status);
      return generic(502, "upstream");
    }

    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const imgPart = parts.find((part) => part.inlineData || part.inline_data);
    const inline = imgPart?.inlineData || imgPart?.inline_data;
    if (!inline?.data) {
      console.error("Image service returned no image");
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
