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
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: base64Data } }] }],
          generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
        }),
      }
    );

    const data = await res.json();

    if (!res.ok) {
      return {
        statusCode: res.status,
        body: JSON.stringify({ error: `Gemini API error: ${data?.error?.message || res.statusText}` }),
      };
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const imgPart = parts.find((p) => p.inlineData || p.inline_data);
    const inline = imgPart?.inlineData || imgPart?.inline_data;

    if (!inline?.data) {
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
