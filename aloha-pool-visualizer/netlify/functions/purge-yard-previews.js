// Deletes yard preview images whose expiry date has passed.
// Scheduled from netlify.toml. Runs on published production deploys only,
// against the site-wide store, not a deploy preview store.

const { purgeExpired, loadBlobs, STORE_NAME } = require("../lib/preview-image");

exports.handler = async function (event) {
  try {
    const blobs = loadBlobs(event);
    const store = blobs.getStore(STORE_NAME);
    const result = await purgeExpired(store, Date.now());
    console.log(JSON.stringify({ purgedYardPreviews: result.deleted, directories: result.directories }));
    return { statusCode: 200, body: "ok" };
  } catch (err) {
    console.error("Yard preview purge failed:", err && err.message ? err.message : err);
    return { statusCode: 500, body: "purge failed" };
  }
};
