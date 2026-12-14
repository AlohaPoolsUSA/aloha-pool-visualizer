import {
  applyClaim,
  genericError,
  isPreviewKey,
  isProduction,
  jsonResult,
  openStore,
  originAllowed,
} from "../lib/yard-preview.mjs";

export default async function yardPreviewClaim(req, context) {
  try {
    if (req.method !== "POST") return genericError(405);
    if (!originAllowed(req)) return genericError(403);

    const raw = await req.text();
    if (raw.length > 4096) return genericError(400);
    let body;
    try {
      body = JSON.parse(raw);
    } catch (e) {
      return genericError(400);
    }
    const action = body && body.action;
    const key = body && body.key;
    const claim = body && body.claim;
    if ((action !== "confirm" && action !== "release") || typeof key !== "string" || typeof claim !== "string") {
      return genericError(400);
    }
    if (!isPreviewKey(key) || !isPreviewKey(claim)) return jsonResult({ ok: true });

    const production = isProduction(req, context);
    const force = !production && action === "release" && req.headers.get("x-aloha-force") === "1";
    const store = openStore(production);
    await applyClaim(store, key, claim, action, force);
    return jsonResult({ ok: true });
  } catch (err) {
    console.error("yard-preview claim failed");
    return genericError(500);
  }
}

export const config = {
  path: "/api/yard-preview-image/claim",
  method: "POST",
  rateLimit: {
    action: "rate_limit",
    windowLimit: 20,
    windowSize: 120,
    aggregateBy: ["ip", "domain"],
  },
};
