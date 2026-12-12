// Serves one saved yard preview. The link is the secret. There is no login.
// Response headers are set here. netlify.toml headers do not apply to functions.

const { servePreview, loadBlobs, openStore, requestHost, contextFromEvent, ROBOTS_TAG } = require("../lib/preview-image");

exports.handler = async function (event) {
  try {
    const blobs = loadBlobs(event);
    const store = openStore(blobs, requestHost(event), contextFromEvent(event));
    return await servePreview(event, store);
  } catch (err) {
    console.error("Yard preview read failed:", err && err.message ? err.message : err);
    return {
      statusCode: 500,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Robots-Tag": ROBOTS_TAG,
        "Cache-Control": "no-store",
      },
      body: "Preview unavailable",
    };
  }
};
