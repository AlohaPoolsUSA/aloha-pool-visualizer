// Sets the hidden HubSpot field yard_preview_image_url.
// Loaded by index.html and lead-form.html. Also imported by the unit test.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AlohaYardPreviewField = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var IMAGE_FIELD = "yard_preview_image_url";

  function hostAllowed(host) {
    if (host === "localhost" || host === "127.0.0.1") return true;
    if (host === "alohapoolsusa.netlify.app") return true;
    if (/^deploy-preview-\d+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
    if (/^[a-z0-9-]+--alohapoolsusa\.netlify\.app$/.test(host)) return true;
    return false;
  }

  function isPreviewImageUrl(value, pageHref) {
    if (typeof value !== "string" || value.length < 20 || value.length > 500) return false;
    var url;
    try { url = new URL(value); }
    catch (e) { return false; }
    var host = url.hostname.toLowerCase();
    var local = host === "localhost" || host === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return false;
    if (url.username || url.password || url.search || url.hash) return false;
    if (!hostAllowed(host)) return false;
    if (pageHref) {
      var page;
      try { page = new URL(pageHref); }
      catch (e) { return false; }
      if (url.host !== page.host) return false;
    }
    return /^\/yard-preview\/[A-Za-z0-9_-]{43}\.jpg$/.test(url.pathname);
  }

  function fieldKeys(name) {
    return ["0-1/" + name, name];
  }

  function fieldCandidates(value) {
    return [value, [value]];
  }

  function valuesMatch(got, value) {
    if (Array.isArray(got)) return got.filter(Boolean).join("") === value;
    return got != null && String(got) === value;
  }

  // Writes a hidden field and reads it back. Returns false when the field
  // is not on the form, so a missing field never blocks the lead.
  function writeField(form, name, value, delayMs) {
    var wait = typeof delayMs === "number" ? delayMs : 120;
    if (!form || typeof form.setFieldValue !== "function" || !value) {
      return Promise.resolve(false);
    }
    var keys = fieldKeys(name);
    var i = 0;
    function tryKey() {
      if (i >= keys.length) return Promise.resolve(false);
      var key = keys[i++];
      var candidates = fieldCandidates(value);
      var c = 0;
      function tryCandidate() {
        if (c >= candidates.length) return tryKey();
        var candidate = candidates[c++];
        try { form.setFieldValue(key, candidate); }
        catch (e) { return tryCandidate(); }
        return new Promise(function (resolve) { setTimeout(resolve, wait); }).then(function () {
          if (typeof form.getFieldValue !== "function") return tryCandidate();
          return form.getFieldValue(key).then(function (got) {
            if (valuesMatch(got, value)) return true;
            return tryCandidate();
          }).catch(function () { return tryCandidate(); });
        });
      }
      return tryCandidate();
    }
    return tryKey();
  }

  return {
    IMAGE_FIELD: IMAGE_FIELD,
    isPreviewImageUrl: isPreviewImageUrl,
    fieldKeys: fieldKeys,
    fieldCandidates: fieldCandidates,
    valuesMatch: valuesMatch,
    writeField: writeField,
  };
});
