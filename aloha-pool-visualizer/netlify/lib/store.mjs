import { getDeployStore, getStore } from "@netlify/blobs";
import { isProductionStore } from "./guard.mjs";

// One store name. Production uses the site-wide store so a saved preview
// survives the next production deploy. Every other context uses the
// deploy-scoped store, so a preview test cannot read or delete production images
// or the production generation count.
const STORE_NAME = "yard-previews";

export function openYardStore(host) {
  const options = { name: STORE_NAME, consistency: "strong" };
  if (isProductionStore(host)) return getStore(options);
  return getDeployStore(options);
}
