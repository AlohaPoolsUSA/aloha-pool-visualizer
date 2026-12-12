// Browser helper for the yard preview link. The server is the source of the
// URL. This only accepts a link this site would have issued.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AlohaPreviewUrl = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  var PATH_RE = /^\/yard-preview\/\d{4}-\d{2}-\d{2}\/[A-Za-z0-9_-]{43}$/;

  function hostAllowed(hostname) {
    var host = String(hostname || "").toLowerCase();
    if (host === "alohapoolsusa.netlify.app" || host === "localhost" || host === "127.0.0.1") return true;
    if (/^deploy-preview-\d+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
    if (/^[a-z0-9-]+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
    return false;
  }

  function accept(value, page) {
    if (!value) return "";
    try {
      var url = new URL(String(value));
      if (url.username || url.password || url.search || url.hash) return "";
      if (!PATH_RE.test(url.pathname)) return "";
      var local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      if (url.protocol === "http:") {
        if (!local) return "";
      } else if (url.protocol !== "https:") {
        return "";
      }
      if (!hostAllowed(url.hostname)) return "";
      if (page && page.host && url.host !== page.host) return "";
      if (page && page.hostname && !hostAllowed(page.hostname)) return "";
      return url.origin + url.pathname;
    } catch (e) {
      return "";
    }
  }

  function leadFormQuery(options) {
    options = options || {};
    var params = new URLSearchParams();
    params.set("selection", options.selection || "");
    params.set("source", options.leadSource || "Visualizer");
    if (options.failed) params.set("failed", "1");
    else if (options.imageUrl) params.set("image", options.imageUrl);
    if (options.harness) params.set("harness", "1");
    return params.toString();
  }

  function snapshotFromValues(list) {
    var out = {};
    if (!Array.isArray(list)) return out;
    list.forEach(function (entry) {
      if (!entry || !entry.name) return;
      var shortName = String(entry.name).split("/").pop();
      var value = entry.value;
      if (Array.isArray(value)) {
        value = value.filter(function (item) { return item != null && item !== ""; }).join("");
      }
      if (value == null) value = "";
      out[shortName] = String(value);
    });
    return out;
  }

  function imageInPayload(snapshot, imageUrl) {
    var got = snapshot && snapshot.yard_preview_image;
    if (!imageUrl) return !got;
    return got === imageUrl;
  }

  return {
    accept: accept,
    hostAllowed: hostAllowed,
    leadFormQuery: leadFormQuery,
    snapshotFromValues: snapshotFromValues,
    imageInPayload: imageInPayload,
  };
});
