// One unguessable gallery per Yard Preview visit. The lead's
// yard_preview_image field points here. Later redesigns append to the
// same record. There is no list of galleries.

import {
  imageObjectKey,
  keyAllowed,
  publicGalleryUrl,
  randomKey,
  saveKeptImage,
  SAVED_TTL_MS,
  shouldDelete,
} from "./images.mjs";

export const GALLERY_DESIGN_CAP = 12;
export const SELECTION_MAX = 400;
const RETENTION_DAYS = Math.round(SAVED_TTL_MS / (24 * 60 * 60 * 1000));

export function galleryObjectKey(key) {
  return `galleries/${key}`;
}

export function cleanSelection(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, SELECTION_MAX);
}

function galleryMetadata(createdAt, now) {
  return {
    createdAt: String(createdAt || now),
    updatedAt: String(now),
    status: "saved",
    kind: "gallery",
  };
}

export function normalizeGallery(value) {
  const raw = value && typeof value === "object" ? value : {};
  const designs = [];
  const seen = new Set();
  const list = Array.isArray(raw.designs) ? raw.designs : [];
  for (const item of list) {
    if (!item || !keyAllowed(item.key) || seen.has(item.key)) continue;
    seen.add(item.key);
    designs.push({
      key: item.key,
      selection: cleanSelection(item.selection),
      createdAt: Number(item.createdAt) || 0,
    });
    if (designs.length >= GALLERY_DESIGN_CAP) break;
  }
  return {
    photoKey: keyAllowed(raw.photoKey) ? raw.photoKey : "",
    designs,
  };
}

async function blobExists(store, objectKey) {
  const meta = await store.getMetadata(objectKey);
  return meta != null;
}

export async function openGallery(store, requestedKey, now, attempt) {
  const stamp = now || Date.now();
  if (requestedKey && keyAllowed(requestedKey)) {
    const objectKey = galleryObjectKey(requestedKey);
    const existing = await store.getWithMetadata(objectKey, { type: "json" });
    if (existing && !shouldDelete(existing.metadata || {}, stamp)) {
      return { key: requestedKey, record: normalizeGallery(existing.data) };
    }
  }
  const key = randomKey();
  const record = { photoKey: "", designs: [] };
  const result = await store.setJSON(galleryObjectKey(key), record, {
    onlyIfNew: true,
    metadata: galleryMetadata(stamp, stamp),
  });
  if (!result || result.modified === false) {
    if ((attempt || 0) >= 2) return null;
    return openGallery(store, "", stamp, (attempt || 0) + 1);
  }
  return { key, record };
}

async function mutateGallery(store, galleryKey, now, mutator) {
  if (!keyAllowed(galleryKey)) return null;
  const objectKey = galleryObjectKey(galleryKey);
  for (let attempt = 0; attempt < 5; attempt++) {
    const entry = await store.getWithMetadata(objectKey, { type: "json" });
    if (!entry) return null;
    const metadata = entry.metadata || {};
    if (shouldDelete(metadata, now)) return null;
    const next = mutator(normalizeGallery(entry.data));
    const written = await store.setJSON(objectKey, next, {
      onlyIfMatch: entry.etag,
      metadata: galleryMetadata(metadata.createdAt || now, now),
    });
    if (written && written.modified !== false) return next;
  }
  return null;
}

export async function addGalleryDesign(store, galleryKey, bytes, selection, now) {
  const stamp = now || Date.now();
  if (!keyAllowed(galleryKey) || !bytes || !bytes.length) return { ok: false, removed: [] };
  const imageKey = await saveKeptImage(store, bytes, stamp);
  let removed = [];
  const caption = cleanSelection(selection);
  const updated = await mutateGallery(store, galleryKey, stamp, (record) => {
    removed = [];
    const designs = [{ key: imageKey, selection: caption, createdAt: stamp }]
      .concat(record.designs.filter((item) => item.key !== imageKey));
    while (designs.length > GALLERY_DESIGN_CAP) {
      const dropped = designs.pop();
      if (dropped && dropped.key) removed.push(dropped.key);
    }
    return { photoKey: record.photoKey, designs };
  });
  if (!updated) {
    await store.delete(imageObjectKey(imageKey));
    return { ok: false, removed: [] };
  }
  for (const key of removed) {
    await store.delete(imageObjectKey(key));
  }
  return { ok: true, removed };
}

export async function addGalleryPhoto(store, galleryKey, bytes, now) {
  const stamp = now || Date.now();
  if (!keyAllowed(galleryKey) || !bytes || !bytes.length) return { ok: false };
  const imageKey = await saveKeptImage(store, bytes, stamp);
  let previous = "";
  const updated = await mutateGallery(store, galleryKey, stamp, (record) => {
    previous = record.photoKey && record.photoKey !== imageKey ? record.photoKey : "";
    return { photoKey: imageKey, designs: record.designs };
  });
  if (!updated) {
    await store.delete(imageObjectKey(imageKey));
    return { ok: false };
  }
  if (previous) await store.delete(imageObjectKey(previous));
  return { ok: true };
}

export async function loadGalleryPage(store, key, now) {
  if (!keyAllowed(key)) return null;
  const objectKey = galleryObjectKey(key);
  const entry = await store.getWithMetadata(objectKey, { type: "json" });
  if (!entry) return null;
  const stamp = now || Date.now();
  if (shouldDelete(entry.metadata || {}, stamp)) {
    await deleteGalleryBlobs(store, normalizeGallery(entry.data));
    await store.delete(objectKey);
    return null;
  }
  const record = normalizeGallery(entry.data);
  const designs = [];
  for (const design of record.designs) {
    if (await blobExists(store, imageObjectKey(design.key))) designs.push(design);
  }
  let photoKey = "";
  if (record.photoKey && await blobExists(store, imageObjectKey(record.photoKey))) photoKey = record.photoKey;
  return { photoKey, designs };
}

async function deleteGalleryBlobs(store, record) {
  const keys = [];
  if (record.photoKey) keys.push(record.photoKey);
  for (const design of record.designs) keys.push(design.key);
  for (const key of keys) {
    if (keyAllowed(key)) await store.delete(imageObjectKey(key));
  }
}

export async function purgeGalleries(store, now) {
  const deletedKeys = [];
  const keptKeys = [];
  for await (const page of store.list({ prefix: "galleries/", paginate: true })) {
    for (const blob of page.blobs) {
      const meta = await store.getMetadata(blob.key);
      const metadata = (meta && meta.metadata) || {};
      if (!shouldDelete(metadata, now)) {
        keptKeys.push(blob.key);
        continue;
      }
      const entry = await store.getWithMetadata(blob.key, { type: "json" });
      if (entry) await deleteGalleryBlobs(store, normalizeGallery(entry.data));
      await store.delete(blob.key);
      deletedKeys.push(blob.key);
    }
  }
  return { deleted: deletedKeys.length, kept: keptKeys.length, deletedKeys, keptKeys };
}

export function galleryUrlFor(req, key) {
  return publicGalleryUrl(req, key);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatWhen(createdAt) {
  const stamp = Number(createdAt);
  if (!Number.isFinite(stamp) || stamp <= 0) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(stamp));
  } catch (e) {
    return "";
  }
}

export function renderGalleryHtml(page) {
  const record = page || { photoKey: "", designs: [] };
  const designs = Array.isArray(record.designs) ? record.designs : [];
  const cards = designs.map((design) => {
    const when = formatWhen(design.createdAt);
    const caption = design.selection || "Yard preview";
    const src = `/yard-preview/${design.key}.jpg`;
    return `<article class="card">
      <img src="${escapeHtml(src)}" alt="Yard preview design" />
      <p class="caption">${escapeHtml(caption)}</p>
      ${when ? `<p class="when">${escapeHtml(when)}</p>` : ""}
    </article>`;
  }).join("");
  const empty = designs.length
    ? ""
    : `<p class="empty">No designs were saved for this visit yet.</p>`;
  const photo = record.photoKey && keyAllowed(record.photoKey)
    ? `<section class="photo"><h2>Original yard photo</h2><img src="/yard-preview/${escapeHtml(record.photoKey)}.jpg" alt="Original yard photo" /></section>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>Yard preview designs</title>
<style>
  body { margin: 0; background: #F3F6FA; color: #1E3350; font-family: Montserrat, system-ui, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 28px 18px 48px; }
  h1 { font-size: 28px; color: #316195; margin: 0 0 8px; }
  .lead, .foot, .when, .empty { color: rgba(30,51,80,0.75); }
  .lead { margin: 0 0 22px; line-height: 1.45; }
  .card, .photo { background: #fff; border: 1px solid #E3E9F0; border-radius: 16px; padding: 12px; margin: 0 0 16px; }
  img { width: 100%; height: auto; border-radius: 12px; display: block; background: #E8EEF5; }
  .caption { margin: 12px 4px 0; font-weight: 600; line-height: 1.4; }
  .when { margin: 4px 4px 4px; font-size: 13px; }
  h2 { font-size: 16px; color: #316195; margin: 4px 4px 10px; }
  .foot { font-size: 13px; line-height: 1.45; margin-top: 8px; }
</style>
</head>
<body>
<main>
  <h1>Yard preview designs</h1>
  <p class="lead">Designs from this visit, newest first. This page is read-only.</p>
  ${empty}
  ${cards}
  ${photo}
  <p class="foot">Up to ${GALLERY_DESIGN_CAP} designs from this visit are kept for ${RETENTION_DAYS} days.</p>
</main>
</body>
</html>`;
}

export function galleryHeaders() {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  };
}
