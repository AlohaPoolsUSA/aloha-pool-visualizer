import {
  cleanupStore,
  genericError,
  isProduction,
  jsonResult,
  openStore,
  originAllowed,
} from "../lib/yard-preview.mjs";

// Same cleanup as the daily job, callable only outside production so a
// deploy preview can prove a backdated image is removed. Production returns
// 404. The published site runs yard-preview-cleanup on its schedule instead.
export default async function yardPreviewCleanupRun(req, context) {
  try {
    if (isProduction(req, context)) return new Response("Not found", { status: 404 });
    if (req.method !== "POST") return genericError(405);
    if (!originAllowed(req)) return genericError(403);
    const store = openStore(false);
    const result = await cleanupStore(store, Date.now());
    console.log("yard-preview cleanup-run deleted=" + result.deleted + " kept=" + result.kept);
    return jsonResult({ deleted: result.deleted, kept: result.kept });
  } catch (err) {
    console.error("yard-preview cleanup-run failed");
    return genericError(500);
  }
}

export const config = {
  path: "/api/yard-preview-cleanup",
  method: "POST",
  rateLimit: {
    action: "rate_limit",
    windowLimit: 4,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
