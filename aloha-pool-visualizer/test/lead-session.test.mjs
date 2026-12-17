import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import leadGallery from "../lead-gallery.js";
import leadSession from "../lead-session.js";

const DAY = 24 * 60 * 60 * 1000;
const START = 1_700_000_000_000;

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

  const storageAt = html.indexOf('<script src="lead-storage.js"></script>');
  const sessionAt = html.indexOf('<script src="lead-session.js"></script>');
  const galleryAt = html.indexOf('<script src="lead-gallery.js"></script>');
  assert.ok(storageAt > -1 && storageAt < sessionAt && sessionAt < galleryAt);
  assert.equal(html.includes("AlohaLeadSession.read(window.sessionStorage)"), false);
  assert.equal(html.includes("AlohaLeadGallery.read(window.sessionStorage)"), false);
  assert.ok(html.includes('AlohaLeadSession.load(browserStorage("localStorage"), browserStorage("sessionStorage"))'));
  assert.ok(html.includes('AlohaLeadSession.persist(browserStorage("localStorage"), browserStorage("sessionStorage")'));
  assert.ok(html.includes('AlohaLeadGallery.load(browserStorage("localStorage"), browserStorage("sessionStorage"))'));
  assert.ok(html.includes('AlohaLeadGallery.persist(browserStorage("localStorage"), browserStorage("sessionStorage")'));
});

test("a captured lead stays for 30 days and then starts over", () => {
  assert.equal(leadSession.TTL_MS, 30 * DAY);
  assert.equal(leadGallery.TTL_MS, leadSession.TTL_MS);
  assert.equal(leadGallery.VISIT_KEY, leadSession.VISIT_KEY);

  const storage = memoryStorage();
  const saved = leadSession.remember(storage, { firstName: "Tina" }, START);
  assert.equal(saved.savedAt, START);
  assert.equal(leadSession.read(storage, START + leadSession.TTL_MS - 1).firstName, "Tina");

  const updated = leadSession.remember(storage, { firstName: "Tina", deliveryFailed: true }, START + 10 * DAY);
  assert.equal(updated.savedAt, START);
  assert.equal(updated.deliveryFailed, true);
  assert.equal(leadSession.read(storage, START + leadSession.TTL_MS - 1).deliveryFailed, true);

  assert.equal(leadSession.read(storage, START + leadSession.TTL_MS), null);
  assert.equal(storage.getItem(leadSession.STORAGE_KEY), null);
  assert.equal(storage.getItem(leadSession.VISIT_KEY), null);

  const again = leadSession.remember(storage, { firstName: "Sam" }, START + leadSession.TTL_MS + 5);
  assert.equal(again.firstName, "Sam");
  assert.equal(again.savedAt, START + leadSession.TTL_MS + 5);
  assert.equal(leadSession.read(storage, START + leadSession.TTL_MS + 5).firstName, "Sam");
});

test("a lead submitted later joins the gallery clock instead of outliving it", () => {
  const storage = memoryStorage();
  const key = "c".repeat(43);
  const url = `https://deploy-preview-8--alohapoolsusa.netlify.app/yard-gallery/${key}`;
  const gallery = leadGallery.persist(storage, null, { key, url }, START);
  assert.equal(gallery.savedAt, START);

  const lead = leadSession.persist(storage, null, { firstName: "Tina" }, START + 29 * DAY);
  assert.equal(lead.savedAt, START);
  assert.equal(leadSession.read(storage, START + 29 * DAY).captured, true);
  assert.equal(leadGallery.read(storage, START + 29 * DAY).key, key);
  assert.equal(leadSession.read(storage, START + leadSession.TTL_MS - 1).captured, true);
  assert.equal(leadGallery.read(storage, START + leadGallery.TTL_MS), null);
  assert.equal(leadSession.read(storage, START + leadSession.TTL_MS), null);
});

test("sessionStorage visits move into localStorage and an expired visit is not revived", () => {
  const local = memoryStorage();
  const tab = memoryStorage();
  const legacy = JSON.stringify({
    v: 1,
    captured: true,
    firstName: "Tina",
    deliveryFailed: false,
  });
  tab.setItem(leadSession.STORAGE_KEY, legacy);
  assert.equal(leadSession.read(tab, START), null);
  assert.equal(tab.getItem(leadSession.STORAGE_KEY), legacy);

  const loaded = leadSession.load(local, tab, START);
  assert.equal(loaded.firstName, "Tina");
  assert.equal(loaded.savedAt, START);
  assert.equal(tab.getItem(leadSession.STORAGE_KEY), null);
  assert.equal(leadSession.load(local, memoryStorage(), START + DAY).firstName, "Tina");

  const stale = memoryStorage();
  const leftover = memoryStorage();
  stale.setItem(leadSession.STORAGE_KEY, JSON.stringify({
    v: 1,
    captured: true,
    firstName: "Old",
    deliveryFailed: false,
    savedAt: START,
  }));
  stale.setItem(leadSession.VISIT_KEY, String(START));
  leftover.setItem(leadSession.STORAGE_KEY, legacy);
  assert.equal(leadSession.load(stale, leftover, START + leadSession.TTL_MS), null);
  assert.equal(stale.getItem(leadSession.STORAGE_KEY), null);
  assert.equal(leftover.getItem(leadSession.STORAGE_KEY), null);

  const broken = memoryStorage();
  const recovering = memoryStorage();
  broken.setItem(leadSession.STORAGE_KEY, "{");
  recovering.setItem(leadSession.STORAGE_KEY, legacy);
  assert.equal(leadSession.load(broken, recovering, START).firstName, "Tina");
  assert.equal(broken.getItem(leadSession.STORAGE_KEY).includes("Tina"), true);
});

test("blocked storage and bad JSON do not throw", () => {
  const denied = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("denied"); },
    removeItem() { throw new Error("denied"); },
  };
  const tab = memoryStorage();
  tab.setItem(leadSession.STORAGE_KEY, JSON.stringify({
    v: 1,
    captured: true,
    firstName: "Pat",
    deliveryFailed: true,
  }));
  assert.equal(leadSession.read(denied), null);
  assert.equal(leadSession.remember(denied, { firstName: "Tina" }), null);
  assert.equal(leadSession.load(denied, null), null);
  const fallback = leadSession.load(denied, tab, START);
  assert.equal(fallback.firstName, "Pat");
  assert.equal(fallback.deliveryFailed, true);
  assert.equal(tab.getItem(leadSession.STORAGE_KEY).includes("Pat"), true);

  const kept = leadSession.persist(denied, tab, { firstName: "Sam", deliveryFailed: false }, START);
  assert.equal(kept.firstName, "Sam");
  assert.equal(leadSession.read(tab, START).firstName, "Sam");

  const local = memoryStorage();
  local.setItem(leadSession.STORAGE_KEY, JSON.stringify({
    v: 1,
    captured: true,
    firstName: "Tina",
    deliveryFailed: false,
    savedAt: "not-a-time",
  }));
  assert.equal(leadSession.read(local, START), null);
  assert.equal(local.getItem(leadSession.STORAGE_KEY), null);

  const future = memoryStorage();
  future.setItem(leadSession.STORAGE_KEY, JSON.stringify({
    v: 1,
    captured: true,
    firstName: "Tina",
    deliveryFailed: false,
    savedAt: START + DAY,
  }));
  assert.equal(leadSession.read(future, START), null);

  const skewed = memoryStorage();
  leadSession.remember(skewed, { firstName: "Tina" }, START + 4 * 60 * 1000);
  assert.equal(leadSession.read(skewed, START).firstName, "Tina");

  const cranky = {
    raw: JSON.stringify({
      v: 1,
      captured: true,
      firstName: "Tina",
      deliveryFailed: false,
      savedAt: START,
    }),
    getItem() { return this.raw; },
    setItem() { throw new Error("nope"); },
    removeItem() { throw new Error("nope"); },
  };
  assert.equal(leadSession.read(cranky, START + leadSession.TTL_MS), null);
});
