import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import leadSession from "../lead-session.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function memoryStorage(initial) {
  const items = new Map(initial ? Object.entries(initial) : []);
  return {
    items,
    getItem(key) { return items.has(key) ? items.get(key) : null; },
    setItem(key, value) { items.set(key, String(value)); },
    removeItem(key) { items.delete(key); },
  };
}

function visitFrom(storage) {
  const saved = leadSession.read(storage);
  return {
    leadSubmitted: !!(saved && saved.captured),
    firstName: saved && saved.firstName || "",
    deliveryFailed: !!(saved && saved.deliveryFailed),
    submittedProductId: null,
    hubspotSubmits: 0,
    formMounts: 0,
  };
}

// Mirrors the page: the form is mounted only when the gate says to collect
// a lead, and the stub HubSpot submit runs only from that form.
function generate(state, productId) {
  const gate = leadSession.gateAfterGenerate({
    leadSubmitted: state.leadSubmitted,
    sessionCaptured: state.leadSubmitted,
    submittedProductId: state.submittedProductId,
    productId,
  });
  assert.equal(gate.requestAnotherLead, false);
  if (gate.showForm) state.formMounts += 1;
  state.leadSubmitted = gate.leadSubmitted;
  state.productId = productId;
  return gate;
}

function stubHubSpotSubmit(state, storage, firstName) {
  assert.equal(state.leadSubmitted, false);
  assert.ok(state.formMounts > state.hubspotSubmits);
  state.hubspotSubmits += 1;
  state.leadSubmitted = true;
  state.submittedProductId = state.productId;
  state.firstName = firstName;
  state.deliveryFailed = false;
  const saved = leadSession.remember(storage, { firstName, deliveryFailed: false });
  assert.equal(saved.captured, true);
}

test("the first preview asks for the lead and a redesign does not submit again", () => {
  const storage = memoryStorage();
  const state = visitFrom(storage);

  const first = generate(state, "pool-gunite");
  assert.equal(first.showForm, true);
  assert.equal(first.submitLead, true);
  stubHubSpotSubmit(state, storage, "Tina");
  assert.equal(state.hubspotSubmits, 1);

  const sameProduct = generate(state, "pool-gunite");
  assert.equal(sameProduct.showForm, false);
  assert.equal(sameProduct.submitLead, false);
  assert.equal(sameProduct.productChanged, false);

  const otherProduct = generate(state, "ht-geneva");
  assert.equal(otherProduct.productChanged, true);
  assert.equal(otherProduct.showForm, false);
  assert.equal(otherProduct.submitLead, false);
  assert.equal(otherProduct.leadSubmitted, true);
  assert.equal(state.hubspotSubmits, 1);
  assert.equal(state.formMounts, 1);

  const reloaded = visitFrom(storage);
  const afterReload = generate(reloaded, "hydropool-aquaplay");
  assert.equal(reloaded.firstName, "Tina");
  assert.equal(reloaded.deliveryFailed, false);
  assert.equal(afterReload.showForm, false);
  assert.equal(afterReload.submitLead, false);
  assert.equal(reloaded.hubspotSubmits, 0);
});

test("a failed delivery is remembered without asking for a second form", () => {
  const storage = memoryStorage();
  const saved = leadSession.remember(storage, { firstName: "Pat", deliveryFailed: true });
  assert.equal(saved.deliveryFailed, true);
  const state = visitFrom(storage);
  assert.equal(state.deliveryFailed, true);
  assert.equal(state.firstName, "Pat");
  const gate = generate(state, "pool-vinyl");
  assert.equal(gate.showForm, false);
  assert.equal(state.hubspotSubmits, 0);
});

test("session storage ignores junk and survives a storage failure", () => {
  const storage = memoryStorage();
  storage.setItem(leadSession.STORAGE_KEY, "{");
  assert.equal(leadSession.read(storage), null);
  storage.setItem(leadSession.STORAGE_KEY, JSON.stringify({ v: 2, captured: true, firstName: "Nope" }));
  assert.equal(leadSession.read(storage), null);
  storage.setItem(leadSession.STORAGE_KEY, JSON.stringify({ v: 1, captured: false, firstName: "Nope" }));
  assert.equal(leadSession.read(storage), null);

  const longName = "A".repeat(120) + "<script>";
  const saved = leadSession.remember(storage, { firstName: longName, deliveryFailed: "yes" });
  assert.equal(saved.firstName.length, 80);
  assert.equal(saved.firstName.includes("<"), false);
  assert.equal(saved.deliveryFailed, false);
  const raw = JSON.parse(storage.getItem(leadSession.STORAGE_KEY));
  assert.equal(raw.email, undefined);
  assert.equal(raw.phone, undefined);

  const denied = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("denied"); },
  };
  assert.equal(leadSession.read(denied), null);
  assert.equal(leadSession.remember(denied, { firstName: "Tina" }), null);
  assert.equal(leadSession.read(null), null);
  assert.equal(leadSession.gateAfterGenerate(null).showForm, true);
});

test("the page keeps the captured lead when the product changes", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes('<script src="lead-session.js"></script>'));

  const generateStart = html.indexOf("async function generatePreview");
  const generateEnd = html.indexOf("const product = PRODUCTS.find");
  const generate = html.slice(generateStart, generateEnd);
  assert.ok(generate.includes("gateAfterGenerate"));
  assert.ok(generate.includes("submittedProductId: submittedProductIdRef.current"));
  assert.ok(generate.includes("productId: productId"));
  assert.equal(generate.includes("setLeadSubmitted(false)"), false);
  assert.equal(generate.includes("setFormRound"), false);
  assert.equal(generate.includes("rememberStoredLead"), false);

  const unlockStart = html.indexOf("function unlockLead");
  const unlockEnd = html.indexOf("function onLeadMessage");
  const unlock = html.slice(unlockStart, unlockEnd);
  assert.ok(unlock.includes("rememberStoredLead(name, false)"));
  assert.equal(unlock.includes("confirmPreviewImage"), false);

  const submitStart = html.indexOf("async function submitLead");
  const submitEnd = html.indexOf("function toggleFeature");
  const submit = html.slice(submitStart, submitEnd);
  assert.ok(submit.includes("rememberStoredLead(leadFirst.trim(), !delivered)"));
  assert.equal(submit.includes("confirmPreviewImage"), false);
  assert.equal(submit.includes("setLeadSubmitted(false)"), false);
  assert.ok(html.includes("publishGalleryVisit"));
  assert.ok(html.includes('action: "open-gallery"'));
  assert.ok(html.includes('action: "add-design"'));
  assert.ok(html.includes('action: "add-photo"'));

  assert.equal(html.includes("setFormRound"), false);
  assert.equal(html.includes('key={formRound}'), false);

  const form = fs.readFileSync(path.join(root, "lead-form.html"), "utf8");
  assert.ok(form.includes('onFormSubmit: function ($form)'));
  assert.ok(form.includes('yard_preview_selection'));
  assert.ok(form.includes('yard_preview_image'));
  assert.ok(form.includes('hs-form-event:on-submission:success'));
  assert.equal(form.includes("sessionStorage"), false);
});
