// Remembers that this browser tab already sent the Yard Preview lead.
// A later redesign regenerates the preview and does not open the form again.
// Nothing here contacts HubSpot. The first submission still goes through
// the embed (or the Netlify fallback) exactly once.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AlohaLeadSession = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var STORAGE_KEY = "aloha-yard-lead-v1";
  var NAME_LIMIT = 80;

  function cleanName(value) {
    if (typeof value !== "string") return "";
    return value.replace(/[<>]/g, "").trim().slice(0, NAME_LIMIT);
  }

  function read(storage) {
    if (!storage || typeof storage.getItem !== "function") return null;
    var raw;
    try { raw = storage.getItem(STORAGE_KEY); }
    catch (e) { return null; }
    if (!raw) return null;
    try {
      var data = JSON.parse(raw);
      if (!data || data.v !== 1 || data.captured !== true) return null;
      return {
        captured: true,
        firstName: cleanName(data.firstName),
        deliveryFailed: data.deliveryFailed === true,
      };
    } catch (e) {
      return null;
    }
  }

  function remember(storage, record) {
    if (!storage || typeof storage.setItem !== "function") return null;
    var src = record || {};
    var payload = {
      v: 1,
      captured: true,
      firstName: cleanName(src.firstName),
      deliveryFailed: src.deliveryFailed === true,
    };
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      return null;
    }
    return {
      captured: true,
      firstName: payload.firstName,
      deliveryFailed: payload.deliveryFailed,
    };
  }

  // Called after a preview finishes. A captured lead stays captured when the
  // product, size, or add-ons change. That used to clear the lead and mount
  // a second HubSpot form, which asked for reCAPTCHA again and created
  // another contact.
  function gateAfterGenerate(input) {
    var src = input || {};
    var captured = src.leadSubmitted === true || src.sessionCaptured === true;
    var productChanged = !!(
      src.submittedProductId &&
      src.productId &&
      src.submittedProductId !== src.productId
    );
    return {
      leadSubmitted: captured,
      showForm: !captured,
      submitLead: !captured,
      productChanged: productChanged,
      requestAnotherLead: false,
    };
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    read: read,
    remember: remember,
    gateAfterGenerate: gateAfterGenerate,
  };
});
