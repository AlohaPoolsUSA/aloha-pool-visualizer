// Hidden lead fields shared by the HubSpot frame and the Netlify fallback.
// A missing HubSpot field must not throw. The image link is optional.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AlohaLeadFields = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var IMAGE_FIELD = "yard_preview_image_url";

  function imageUrlAcceptable(url, expectedHost) {
    if (!url || typeof url !== "string") return false;
    try {
      var parsed = new URL(url);
      if (parsed.protocol !== "https:") return false;
      if (expectedHost && parsed.host !== expectedHost) return false;
      return /^\/yard-preview\/[A-Za-z0-9_-]{43}\.jpg$/.test(parsed.pathname);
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
    params.set(IMAGE_FIELD, fields.yard_preview_image_url || "");
    params.set("hubspot_error", more.hubspotError || "");
    params.set("bot-field", "");
    return params.toString();
  }

  return {
    IMAGE_FIELD: IMAGE_FIELD,
    imageUrlAcceptable: imageUrlAcceptable,
    writeHubSpotField: writeHubSpotField,
    fallbackBody: fallbackBody,
  };
});
