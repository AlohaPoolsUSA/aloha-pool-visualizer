// Serves one saved yard preview. The link is the secret. There is no login.
// Response headers are set here. netlify.toml headers do not apply to functions.

const { servePreview, loadBlobs, openStore, requestHost, ROBOTS_TAG } = require("../lib/preview-image");

exports.handler = async function (event) {
  try {
    const blobs = loadBlobs(event);
    const store = openStore(blobs, requestHost(event));
    return await servePreview(event, store);
  } catch (err) {
    console.error("Yard preview read failed:", err && err.stack ? err.stack : err);
    const headers = (event && event.headers) || {};
    const headerNames = Object.keys(headers).filter((key) => /nf|blob|deploy|site/i.test(key)).slice(0, 12).join(",");
    const detail = [
      err && err.name,
      err && err.message ? String(err.message).slice(0, 180) : "",
      "context=" + (process.env.CONTEXT || ""),
      "deployEnv=" + (process.env.DEPLOY_ID ? "yes" : "no"),
      "blobs=" + (event && event.blobs ? "yes" : "no"),
      "headers=" + headerNames,
    ].join(" | ");
    return {
      statusCode: 500,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Robots-Tag": ROBOTS_TAG,
        "Cache-Control": "no-store",
        "X-Debug-Error": detail,
      },
      body: "Preview unavailable",
    };
  }
};
