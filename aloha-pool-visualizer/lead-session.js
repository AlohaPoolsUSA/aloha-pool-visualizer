// Remembers that this browser already sent the Yard Preview lead.
// The flag stays in localStorage for 30 days, so a new tab does not open
// the form again. A later redesign regenerates the preview and does not
// open the form again. Nothing here contacts HubSpot.
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AlohaLeadSession = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  var shared = leadStore(root);
  var NAME_LIMIT = 80;

  function leadStore(root) {
    if (typeof module === "object" && module.exports && typeof require === "function") {
      return require("./lead-storage.js");
    }
    return root && root.AlohaLeadStore;
  }

  function cleanName(value) {
    if (typeof value !== "string") return "";
    return value.replace(/[<>]/g, "").trim().slice(0, NAME_LIMIT);
  }

  if (!shared || typeof shared.createVisitStore !== "function") {
    throw new Error("lead-storage.js must load before lead-session.js");
  }

  var api = shared.createVisitStore({
    key: "aloha-yard-lead-v1",
    parse: function (data) {
      if (!data || data.v !== 1 || data.captured !== true) return null;
      return {
        captured: true,
        firstName: cleanName(data.firstName),
        deliveryFailed: data.deliveryFailed === true,
      };
    },
    payload: function (record, savedAt) {
      return {
        v: 1,
        captured: true,
        firstName: cleanName(record.firstName),
        deliveryFailed: record.deliveryFailed === true,
        savedAt: savedAt,
      };
    },
  });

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

  api.gateAfterGenerate = gateAfterGenerate;
  return api;
});
