// Remembers this browser's Yard Preview gallery so later redesigns append to it.
// The key stays in localStorage for 30 days. The server creates the key.
// This file does not contact HubSpot.
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AlohaLeadGallery = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  var shared = leadStore(root);
  var KEY_RE = /^[A-Za-z0-9_-]{43}$/;

  function leadStore(root) {
    if (typeof module === "object" && module.exports && typeof require === "function") {
      return require("./lead-storage.js");
    }
    return root && root.AlohaLeadStore;
  }

  function keyAllowed(key) {
    return KEY_RE.test(String(key || ""));
  }

  function hostAllowed(hostname) {
    var host = String(hostname || "").toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") return true;
    if (host === "alohapoolsusa.netlify.app") return true;
    if (host === "alohapoolsusa.com" || host === "www.alohapoolsusa.com") return true;
    if (/^deploy-preview-\d+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
    if (/^[a-z0-9-]+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
    return false;
  }

  function urlAllowed(url) {
    if (!url || typeof url !== "string") return false;
    try {
      var parsed = new URL(url);
      var local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
      if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) return false;
      if (!hostAllowed(parsed.hostname)) return false;
      return /^\/yard-gallery\/[A-Za-z0-9_-]{43}$/.test(parsed.pathname);
    } catch (e) {
      return false;
    }
  }

  function acceptable(record) {
    return keyAllowed(record.key) && urlAllowed(record.url);
  }

  if (!shared || typeof shared.createVisitStore !== "function") {
    throw new Error("lead-storage.js must load before lead-gallery.js");
  }

  return shared.createVisitStore({
    key: "aloha-yard-gallery-v1",
    valid: acceptable,
    parse: function (data) {
      if (!data || data.v !== 1 || !acceptable(data)) return null;
      return { key: data.key, url: data.url };
    },
    payload: function (record, savedAt) {
      if (!acceptable(record)) return null;
      return { v: 1, key: record.key, url: record.url, savedAt: savedAt };
    },
  });
});
