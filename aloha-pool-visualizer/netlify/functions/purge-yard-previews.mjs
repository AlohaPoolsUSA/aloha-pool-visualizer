// Deletes expired preview images from the production store.
// Runs at 15 minutes past every hour, UTC. Pending images (no lead submit)
// are removed after 24 hours. Saved images are removed after 90 days.
// Hourly so a pending image does not sit long past that 24 hour mark.
// Scheduled functions have no public URL and run on published deploys only.

import { purgeExpired } from "../lib/purge.mjs";
import { purgeOldRateWindows } from "../lib/rate-limit.mjs";
import { openYardStore } from "../lib/store.mjs";

export default async function handler() {
  const store = openYardStore("alohapoolsusa.netlify.app");
  const now = Date.now();
  const result = await purgeExpired(store, now);
  const rateWindows = await purgeOldRateWindows(store, now);
  console.log("Purged yard preview images", result.deleted, "kept", result.kept, "old rate windows", rateWindows);
  return new Response(JSON.stringify({ deleted: result.deleted, kept: result.kept }), {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export const config = {
  schedule: "15 * * * *",
};
