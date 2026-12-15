// Netlify serverless function.
// Runs on Netlify's servers, never in the customer's browser, so the
// Gemini API key set below is never exposed to anyone visiting the site.
//
// The frontend calls this function at /.netlify/functions/generate-image
// instead of calling Google directly. This function adds the API key
// (read from an environment variable, never hardcoded) and forwards the
// request to Gemini, then returns the result back to the frontend.

function requestHost(event) {
  const headers = (event && event.headers) || {};
  const raw = headers.host || headers.Host || "";
  return String(raw).split(",")[0].trim().toLowerCase();
}

function partSummary(part) {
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

function summarizeGemini(data, status) {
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

function firstImagePart(data) {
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

// gemini-2.5-flash-image is deprecated and often returns HTTP 200 with
// finishReason IMAGE_OTHER and no image parts. 3.1 Flash-Lite Image is the
// documented replacement and uses the same generateContent request.
const IMAGE_MODEL = "gemini-3.1-flash-lite-image";
const RETRYABLE_REASONS = new Set(["", "IMAGE_OTHER", "NO_IMAGE", "OTHER"]);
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

function shouldRetryGemini(summary) {
  if (!summary || summary.blockReason) return false;
  const candidates = summary.candidates || [];
  const hasImage = candidates.some((candidate) => (candidate.parts || []).some((part) => part.inlineChars > 0));
  if (hasImage) return false;
  const reasons = candidates.map((candidate) => candidate.finishReason || "");
  if (reasons.some((reason) => BLOCKED_REASONS.has(reason))) return false;
  // IMAGE_OTHER and NO_IMAGE come back with no parts. A text-only STOP is the
  // same outcome for this endpoint: the caller still has no preview image.
  return reasons.length === 0 || reasons.every((reason) => RETRYABLE_REASONS.has(reason) || reason === "STOP");
}

async function requestGemini(apiKey, prompt, mimeType, base64Data, imageOnly) {
  const generationConfig = {
    responseModalities: imageOnly ? ["IMAGE"] : ["TEXT", "IMAGE"],
  };
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: base64Data } }] }],
        generationConfig,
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

function previewFailureSimulationAllowed(event) {
  const context = process.env.CONTEXT || "";
  if (context === "production") return false;
  if (context === "deploy-preview" || context === "branch-deploy" || context === "dev") return true;
  // CONTEXT is not always set inside the function at runtime. The preview
  // and branch-deploy hostnames are the backup, and the production host is not.
  const host = requestHost(event);
  if (host === "localhost" || host.startsWith("localhost:") || host.startsWith("127.0.0.1")) return true;
  if (host === "alohapoolsusa.netlify.app") return false;
  if (/^deploy-preview-\d+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
  if (/^[a-z0-9-]+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
  return false;
}

exports.summarizeGemini = summarizeGemini;
exports.firstImagePart = firstImagePart;
exports.shouldRetryGemini = shouldRetryGemini;
exports.IMAGE_MODEL = IMAGE_MODEL;

exports.handler = async function (event) {
  const startedAt = Date.now();
  // Only accept POST requests.
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  let payload;
  try {
    payload = JSON.parse(event.body);
  } catch (e) {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid request body" }) };
  }

  // Deploy previews, branch deploys, and local `netlify dev` can force a
  // failure with { simulatePreviewFailure: true } so the page fallback can
  // be checked without calling Gemini. Production ignores the flag.
  if (payload && payload.simulatePreviewFailure === true && previewFailureSimulationAllowed(event)) {
    return {
      statusCode: 503,
      body: JSON.stringify({ error: "Simulated preview failure" }),
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: "Server is missing GEMINI_API_KEY. Set it in Netlify's environment variables." }),
    };
  }

  const { prompt, mimeType, base64Data } = payload;
  if (!prompt || !mimeType || !base64Data) {
    return { statusCode: 400, body: JSON.stringify({ error: "Missing prompt, mimeType, or base64Data" }) };
  }

  try {
    let attempt = await requestGemini(apiKey, prompt, mimeType, base64Data, false);
    if (!attempt.res.ok) {
      console.error("Gemini request failed:", JSON.stringify(attempt.summary));
      return {
        statusCode: attempt.res.status,
        body: JSON.stringify({ error: `Gemini API error: ${attempt.data?.error?.message || attempt.res.statusText}` }),
      };
    }

    // A no-image answer from this model is often IMAGE_OTHER or text only.
    // One more try, asking for an image only, still fits in the function limit
    // because those answers come back in about a second.
    const elapsed = Date.now() - startedAt;
    if (!attempt.inline && shouldRetryGemini(attempt.summary) && elapsed < 12000) {
      console.error("Gemini returned no image, retrying:", JSON.stringify(attempt.summary));
      const retry = await requestGemini(apiKey, prompt, mimeType, base64Data, true);
      if (retry.res.ok) attempt = retry;
      else console.error("Gemini retry failed:", JSON.stringify(retry.summary));
    }

    const inline = attempt.inline;
    if (!inline?.data) {
      console.error("Gemini returned no image:", JSON.stringify(attempt.summary));
      return { statusCode: 502, body: JSON.stringify({ error: "Gemini responded but did not return an image." }) };
    }

    const mt = inline.mimeType || inline.mime_type || "image/png";
    // Saving the preview must not fail the generation. A short timeout keeps
    // this inside the function limit. A null previewUrl means the lead form
    // submits without the image link.
    let previewUrl = null;
    try {
      const preview = require("../lib/preview-image");
      previewUrl = await preview.savePreviewFromGenerate(event, inline.data, mt, startedAt);
    } catch (err) {
      console.error("Yard preview image save failed:", err && err.message ? err.message : err);
    }
    return {
      statusCode: 200,
      body: JSON.stringify({ image: `data:${mt};base64,${inline.data}`, previewUrl }),
    };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: err.message || "Unexpected server error" }) };
  }
};
