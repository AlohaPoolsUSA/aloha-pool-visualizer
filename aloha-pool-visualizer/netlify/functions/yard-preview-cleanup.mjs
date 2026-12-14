import {
  cleanupStore,
  isProduction,
  openStore,
} from "../lib/yard-preview.mjs";

// Daily at 08:15 UTC, which is 3:15 AM Eastern Standard Time and 4:15 AM
// Eastern Daylight Time. Scheduled functions run only on the published deploy.
export default async function yardPreviewCleanup(req, context) {
  try {
    try {
      await req.json();
    } catch (e) {
      // A manual invoke may send an empty body.
    }
    const store = openStore(isProduction(req, context));
    const result = await cleanupStore(store, Date.now());
    console.log("yard-preview cleanup deleted=" + result.deleted + " kept=" + result.kept);
    return new Response(JSON.stringify({ deleted: result.deleted, kept: result.kept }), {
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  } catch (err) {
    console.error("yard-preview cleanup failed");
    return new Response(JSON.stringify({ error: "Unable to save the preview." }), {
      status: 500,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }
}

export const config = {
  schedule: "15 8 * * *",
};
