// Hidden lead fields shared by the HubSpot frame and the Netlify fallback.
// A missing HubSpot field must not throw. The image link is optional.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AlohaLeadFields = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var IMAGE_FIELD = "yard_preview_image";

  function imageUrlAcceptable(url, expectedHost) {
    if (!url || typeof url !== "string") return false;
    try {
      var parsed = new URL(url);
      var local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
      if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) return false;
      if (expectedHost && parsed.host !== expectedHost) return false;
      if (/^\/yard-preview\/[A-Za-z0-9_-]{43}\.jpg$/.test(parsed.pathname)) return true;
      return /^\/yard-gallery\/[A-Za-z0-9_-]{43}$/.test(parsed.pathname);
    } catch (e) {
      return false;
    }
  }

  function hubSpotFieldMatches(got, value) {
    if (Array.isArray(got)) return got.filter(Boolean).join("") === value;
    return got != null && String(got) === value;
  }

  function writeHubSpotField(form, name, value) {
    if (!form || typeof form.setFieldValue !== "function" || !value) return Promise.resolve(false);
    var keys = ["0-1/" + name, name];
    var i = 0;
    function tryKey() {
      if (i >= keys.length) return Promise.resolve(false);
      var key = keys[i++];
      var candidates = [value, [value]];
      var c = 0;
      function tryCandidate() {
        if (c >= candidates.length) return tryKey();
        var candidate = candidates[c++];
        try { form.setFieldValue(key, candidate); } catch (e) { return tryCandidate(); }
        return new Promise(function (resolve) { setTimeout(resolve, 120); }).then(function () {
          if (typeof form.getFieldValue !== "function") return false;
          return form.getFieldValue(key).then(function (got) {
            if (hubSpotFieldMatches(got, value)) return true;
            return tryCandidate();
          }).catch(function () { return tryCandidate(); });
        });
      }
      return tryCandidate();
    }
    return tryKey();
  }

  function fallbackBody(fields, extra) {
    var more = extra || {};
    var params = new URLSearchParams();
    params.set("form-name", "lead-capture");
    params.set("firstname", fields.firstname || "");
    params.set("lastname", fields.lastname || "");
    params.set("email", fields.email || "");
    params.set("phone", fields.phone || "");
    params.set("zip", fields.zip || "");
    params.set("state_estimator", fields.state_estimator || "");
    params.set("county", more.county || "");
    params.set("product_of_interest", fields.product_of_interest || "");
    params.set("timeframe_to_purchase", fields.timeframe_to_purchase || "");
    params.set("opt_in_sms", fields.opt_in_sms || "");
    params.set("yard_preview_selection", fields.yard_preview_selection || "");
    params.set("lead_source", fields.lead_source || "");
    params.set(IMAGE_FIELD, fields.yard_preview_image || "");
    params.set("hubspot_error", more.hubspotError || "");
    params.set("bot-field", "");
    return params.toString();
  }

  // Retries a saved-image confirm. Callers must not await this from the
  // lead submit path. A failure here never rejects the lead.
  function confirmImageWithRetry(key, post, waits) {
    if (!key || typeof post !== "function") return Promise.resolve(false);
    var gaps = waits || [0, 500, 1500];
    function once(i) {
      var settled = false;
      return new Promise(function (resolve) {
        var timer = setTimeout(function () {
          if (settled) return;
          settled = true;
          resolve({ timedOut: true });
        }, 8000);
        Promise.resolve()
          .then(function () { return post({ action: "confirm", key: key }); })
          .then(function (res) {
            if (!res || typeof res.json !== "function") return { res: res, data: null };
            return res.json().catch(function () { return null; }).then(function (data) {
              return { res: res, data: data };
            });
          })
          .then(function (result) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result || { res: null, data: null });
          })
          .catch(function () {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ failed: true });
          });
      }).then(function (result) {
        var saved = result && result.res && result.res.ok && result.data && result.data.ok === true;
        if (saved || i + 1 >= gaps.length) return saved;
        return new Promise(function (resolve) {
          setTimeout(resolve, gaps[i + 1]);
        }).then(function () { return once(i + 1); });
      });
    }
    return once(0).catch(function () { return false; });
  }

  return {
    IMAGE_FIELD: IMAGE_FIELD,
    imageUrlAcceptable: imageUrlAcceptable,
    writeHubSpotField: writeHubSpotField,
    fallbackBody: fallbackBody,
    confirmImageWithRetry: confirmImageWithRetry,
  };
});
