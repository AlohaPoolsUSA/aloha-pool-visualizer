// Exercises upload, retrieval, and 90-day cleanup against a running site.
// Does not submit a lead. Prints statuses and sizes, never claim tokens.
//
//   BASE_URL=http://localhost:8888 node scripts/yard-preview-live.mjs

import pngjs from "pngjs";
import { encodeWebJpeg } from "../netlify/lib/yard-preview.mjs";

const base = (process.env.BASE_URL || "http://localhost:8888").replace(/\/$/, "");
const origin = new URL(base).origin;
const DAY = 24 * 60 * 60 * 1000;

function noiseJpeg() {
  const width = 720;
  const height = 540;
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (i * 17) & 255;
    data[i + 1] = (i * 31) & 255;
    data[i + 2] = (i * 13) & 255;
    data[i + 3] = 255;
  }
  const jpeg = encodeWebJpeg(data, width, height);
  if (!jpeg) throw new Error("encoder produced no jpeg");
  return jpeg;
}

async function upload(jpeg, headers) {
  const res = await fetch(base + "/api/yard-preview-image", {
    method: "POST",
    headers: Object.assign({
      origin,
      "content-type": "image/jpeg",
    }, headers || {}),
    body: jpeg,
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch (e) { body = text.slice(0, 120); }
  return { status: res.status, body };
}

async function claim(link, action, force) {
  const res = await fetch(base + "/api/yard-preview-image/claim", {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      ...(force ? { "x-aloha-force": "1" } : {}),
    },
    body: JSON.stringify({ action, key: link.key, claim: link.claim }),
  });
  return res.status;
}

async function fetchImage(url) {
  const res = await fetch(url);
  const buf = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    type: res.headers.get("content-type"),
    bytes: buf.length,
    jpeg: buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  };
}

function summarize(link) {
  if (!link || !link.url) return null;
  return link.url.replace(/\/yard-preview\/(.{6}).*(.{4})\.jpg$/, "/yard-preview/$1...$2.jpg");
}

const report = [];
const created = [];
const jpeg = noiseJpeg();
report.push({ step: "encoded", bytes: jpeg.length, jpeg: jpeg[0] === 0xff && jpeg[1] === 0xd8 });

const denied = await upload(jpeg, { origin: "https://evil.example" });
report.push({ step: "reject-other-origin", status: denied.status });

const junk = await fetch(base + "/api/yard-preview-image", {
  method: "POST",
  headers: { origin, "content-type": "text/plain" },
  body: "this is not an image, it is just some text",
});
report.push({ step: "reject-non-image", status: junk.status });

const fresh = await upload(jpeg);
if (fresh.status !== 200 || !fresh.body || !fresh.body.url) {
  report.push({ step: "upload-fresh", status: fresh.status, body: fresh.body });
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}
created.push(fresh.body);
const got = await fetchImage(fresh.body.url);
report.push({
  step: "upload-and-get",
  uploadStatus: fresh.status,
  url: summarize(fresh.body),
  get: got,
});

const confirmed = await claim(fresh.body, "confirm", false);
report.push({ step: "confirm", status: confirmed });

const oldPending = await upload(jpeg, { "x-aloha-created-at": String(Date.now() - 91 * DAY) });
const stalePending = await upload(jpeg, { "x-aloha-created-at": String(Date.now() - 3 * DAY) });
const oldKept = await upload(jpeg, {
  "x-aloha-created-at": String(Date.now() - 3 * DAY),
  "x-aloha-status": "kept",
});
for (const item of [oldPending, stalePending, oldKept]) {
  if (item.body && item.body.key) created.push(item.body);
}
report.push({
  step: "seeded",
  oldPending: oldPending.status,
  stalePending: stalePending.status,
  oldKept: oldKept.status,
});

const cleanupRes = await fetch(base + "/api/yard-preview-cleanup", {
  method: "POST",
  headers: { origin },
});
const cleanupBody = await cleanupRes.json().catch(() => null);
report.push({ step: "cleanup", status: cleanupRes.status, body: cleanupBody });

const after = {};
if (fresh.body && fresh.body.url) after.freshConfirmed = await fetchImage(fresh.body.url);
if (oldPending.body && oldPending.body.url) after.ninetyOneDayPending = await fetchImage(oldPending.body.url);
if (stalePending.body && stalePending.body.url) after.threeDayPending = await fetchImage(stalePending.body.url);
if (oldKept.body && oldKept.body.url) after.threeDayKept = await fetchImage(oldKept.body.url);
report.push({ step: "after-cleanup", after });

for (const link of created) {
  if (link && link.key) await claim(link, "release", true);
}
const gone = await fetchImage(fresh.body.url);
report.push({ step: "removed-test-blobs", freshAfterDelete: gone.status });

console.log(JSON.stringify(report, null, 2));

const ok = fresh.status === 200
  && got.status === 200
  && got.jpeg
  && got.bytes >= 200 * 1024
  && got.bytes <= 400 * 1024
  && denied.status === 403
  && junk.status === 400
  && cleanupRes.status === 200
  && after.freshConfirmed && after.freshConfirmed.status === 200
  && after.ninetyOneDayPending && after.ninetyOneDayPending.status === 404
  && after.threeDayPending && after.threeDayPending.status === 404
  && after.threeDayKept && after.threeDayKept.status === 200
  && gone.status === 404;

process.exit(ok ? 0 : 1);
