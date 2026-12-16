// Remembers this tab's Yard Preview gallery so later redesigns append to it.
// The key is created by the server. This file does not contact HubSpot.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AlohaLeadGallery = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var STORAGE_KEY = "aloha-yard-gallery-v1";
  var KEY_RE = /^[A-Za-z0-9_-]{43}$/;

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

  function read(storage) {
    if (!storage || typeof storage.getItem !== "function") return null;
    var raw;
    try { raw = storage.getItem(STORAGE_KEY); }
    catch (e) { return null; }
    if (!raw) return null;
    try {
      var data = JSON.parse(raw);
      if (!data || data.v !== 1 || !keyAllowed(data.key) || !urlAllowed(data.url)) return null;
      return { key: data.key, url: data.url };
    } catch (e) {
      return null;
    }
  }

  function remember(storage, record) {
    if (!storage || typeof storage.setItem !== "function") return null;
    var src = record || {};
    if (!keyAllowed(src.key) || !urlAllowed(src.url)) return null;
    var payload = { v: 1, key: src.key, url: src.url };
    try { storage.setItem(STORAGE_KEY, JSON.stringify(payload)); }
    catch (e) { return null; }
    return { key: payload.key, url: payload.url };
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    read: read,
    remember: remember,
  };
});