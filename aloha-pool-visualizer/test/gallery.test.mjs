import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  GALLERY_DESIGN_CAP,
  addGalleryDesign,
  addGalleryPhoto,
  cleanSelection,
  loadGalleryPage,
  openGallery,
  renderGalleryHtml,
} from "../netlify/lib/gallery.mjs";
import { SAVED_TTL_MS, shouldDelete } from "../netlify/lib/images.mjs";
import { purgeExpired } from "../netlify/lib/purge.mjs";
import leadGallery from "../lead-gallery.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DAY = 24 * 60 * 60 * 1000;

function mockStore() {
  const objects = new Map();
  return {
    objects,
    async set(key, value, opts = {}) {
      const existing = objects.get(key);
      if (opts.onlyIfNew && existing) return { modified: false };
      if (opts.onlyIfMatch && (!existing || existing.etag !== opts.onlyIfMatch)) return { modified: false };
      const etag = `e${objects.size + 1}-${Math.random()}`;
      objects.set(key, { value, metadata: opts.metadata || {}, etag });
      return { modified: true, etag };
    },
    async setJSON(key, data, opts = {}) {
      return this.set(key, JSON.stringify(data), opts);
    },
    async delete(key) {
      objects.delete(key);
    },
    async getMetadata(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return { metadata: entry.metadata, etag: entry.etag };
    },
    async getWithMetadata(key, options) {
      const entry = objects.get(key);
      if (!entry) return null;
      let data = entry.value;
      if (options && options.type === "json" && typeof data === "string") data = JSON.parse(data);
      return { data, metadata: entry.metadata, etag: entry.etag };
    },
    list({ prefix }) {
      const blobs = [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key }));
      return (async function* pages() {
        yield { blobs };
      })();
    },
  };
}

function memoryStorage() {
  const items = new Map();
  return {
    getItem(key) { return items.has(key) ? items.get(key) : null; },
    setItem(key, value) { items.set(key, String(value)); },
    removeItem(key) { items.delete(key); },
  };
}

test("a visit gallery keeps every redesign, newest first, and drops past the cap", async () => {
  const store = mockStore();
  const now = Date.now();
  const opened = await openGallery(store, "not-a-real-key", now);
  assert.equal(opened.key.length, 43);
  assert.notEqual(opened.key, "not-a-real-key");
  const again = await openGallery(store, opened.key, now);
  assert.equal(again.key, opened.key);

  await addGalleryPhoto(store, opened.key, Buffer.from([1, 2, 3]), now);
  const firstPhoto = (await loadGalleryPage(store, opened.key, now)).photoKey;
  await addGalleryPhoto(store, opened.key, Buffer.from([4, 5, 6]), now + 1);
  const pageAfterPhoto = await loadGalleryPage(store, opened.key, now + 1);
  assert.notEqual(pageAfterPhoto.photoKey, firstPhoto);
  assert.equal(store.objects.has(`images/${firstPhoto}`), false);

  await addGalleryDesign(store, opened.key, Buffer.from([9]), "Pool: first", now);
  await addGalleryDesign(store, opened.key, Buffer.from([8]), "<script>alert(1)</script>", now + 2);
  let page = await loadGalleryPage(store, opened.key, now + 2);
  assert.equal(page.designs[0].selection, "<script>alert(1)</script>");
  assert.equal(page.designs[1].selection, "Pool: first");
  assert.equal(page.photoKey, pageAfterPhoto.photoKey);
  const earlyHtml = renderGalleryHtml(page);
  assert.equal(earlyHtml.includes("<script>alert"), false);
  assert.ok(earlyHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.equal(earlyHtml.includes("<form"), false);
  assert.ok(earlyHtml.includes('content="noindex, nofollow"'));
  assert.ok(earlyHtml.includes("Original yard photo"));
  assert.ok(earlyHtml.indexOf(page.designs[0].key) < earlyHtml.indexOf(page.designs[1].key));

  for (let i = 0; i < GALLERY_DESIGN_CAP; i++) {
    await addGalleryDesign(store, opened.key, Buffer.from([i + 1]), `Design ${i}`, now + 10 + i);
  }
  page = await loadGalleryPage(store, opened.key, now + 30);
  assert.equal(page.designs.length, GALLERY_DESIGN_CAP);
  assert.equal(page.designs[0].selection, `Design ${GALLERY_DESIGN_CAP - 1}`);
  assert.equal(page.designs.some((item) => item.selection === "Pool: first"), false);
  assert.equal(store.objects.has(`images/${page.designs[0].key}`), true);

  assert.equal(cleanSelection("a".repeat(500)).length, 400);
});

test("an empty gallery still renders, and saved designs outlive the 24 hour pending window", async () => {
  const store = mockStore();
  const now = Date.now();
  const opened = await openGallery(store, "", now);
  const empty = await loadGalleryPage(store, opened.key, now);
  assert.equal(empty.designs.length, 0);
  assert.equal(empty.photoKey, "");
  const html = renderGalleryHtml(empty);
  assert.ok(html.includes("No designs were saved for this visit yet."));
  assert.equal(html.includes("<form"), false);
  assert.equal(await loadGalleryPage(store, "nope", now), null);

  await addGalleryDesign(store, opened.key, Buffer.from([7]), "Hot Tub: Aria", now);
  const designKey = (await loadGalleryPage(store, opened.key, now)).designs[0].key;
  await store.set("images/pending-old", Buffer.from([1]), {
    metadata: { createdAt: String(now - 25 * 60 * 60 * 1000), status: "pending" },
  });
  const later = now + 2 * DAY;
  const purged = await purgeExpired(store, later);
  assert.equal(store.objects.has(`images/${designKey}`), true);
  assert.equal(store.objects.has(`galleries/${opened.key}`), true);
  assert.equal(store.objects.has("images/pending-old"), false);
  assert.ok(purged.kept >= 2);

  const expiredAt = now + SAVED_TTL_MS + DAY;
  await purgeExpired(store, expiredAt);
  assert.equal(store.objects.has(`galleries/${opened.key}`), false);
  assert.equal(store.objects.has(`images/${designKey}`), false);
  assert.equal(shouldDelete({
    createdAt: String(now - 100 * DAY),
    updatedAt: String(now - DAY),
    status: "saved",
  }, now), false);
});

test("the browser remembers one gallery address for the visit", () => {
  const storage = memoryStorage();
  const key = "c".repeat(43);
  const url = `https://deploy-preview-8--alohapoolsusa.netlify.app/yard-gallery/${key}`;
  assert.equal(leadGallery.remember(storage, { key, url }).key, key);
  assert.equal(leadGallery.read(storage).url, url);
  assert.equal(leadGallery.remember(storage, { key: "short", url }), null);
  assert.equal(leadGallery.remember(storage, { key, url: "https://evil.example/yard-gallery/" + key }), null);
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes('<script src="lead-gallery.js"></script>'));
  const publishStart = html.indexOf("function publishGalleryVisit");
  const publishEnd = html.indexOf("function leadFormUrl");
  const publish = html.slice(publishStart, publishEnd);
  assert.ok(publish.includes("open-gallery"));
  assert.ok(publish.includes("add-design"));
  assert.ok(publish.includes("add-photo"));
  assert.equal(html.includes("confirmPreviewImage"), false);
});

test("a gallery address lasts 30 days, survives a new tab, and then starts fresh", () => {
  const start = 1_700_000_000_000;
  const local = memoryStorage();
  const tab = memoryStorage();
  const key = "c".repeat(43);
  const url = `https://alohapoolsusa.netlify.app/yard-gallery/${key}`;
  const legacy = JSON.stringify({ v: 1, key, url });
  tab.setItem(leadGallery.STORAGE_KEY, legacy);

  const migrated = leadGallery.load(local, tab, start);
  assert.equal(migrated.key, key);
  assert.equal(migrated.url, url);
  assert.equal(migrated.savedAt, start);
  assert.equal(tab.getItem(leadGallery.STORAGE_KEY), null);
  assert.equal(leadGallery.read(local, start + leadGallery.TTL_MS - 1).url, url);

  const again = leadGallery.persist(local, tab, { key, url }, start + 20 * DAY);
  assert.equal(again.savedAt, start);
  assert.equal(leadGallery.read(local, start + leadGallery.TTL_MS), null);
  assert.equal(local.getItem(leadGallery.STORAGE_KEY), null);

  const fresh = leadGallery.persist(local, null, { key, url }, start + leadGallery.TTL_MS + 5);
  assert.equal(fresh.savedAt, start + leadGallery.TTL_MS + 5);

  const denied = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("denied"); },
    removeItem() { throw new Error("denied"); },
  };
  assert.equal(leadGallery.persist(denied, null, { key, url }, start), null);
  assert.equal(leadGallery.load(denied, null, start), null);
  const fallback = memoryStorage();
  const kept = leadGallery.persist(denied, fallback, { key, url }, start);
  assert.equal(kept.key, key);
  assert.equal(leadGallery.load(denied, fallback, start).url, url);

  const junk = memoryStorage();
  junk.setItem(leadGallery.STORAGE_KEY, "{");
  assert.equal(leadGallery.read(junk, start), null);
  assert.equal(leadGallery.persist(local, null, { key: "short", url }, start), null);
  assert.equal(leadGallery.persist(junk, null, { key, url: "https://evil.example/yard-gallery/" + key }, start), null);
  assert.equal(junk.getItem(leadGallery.VISIT_KEY), null);
});
