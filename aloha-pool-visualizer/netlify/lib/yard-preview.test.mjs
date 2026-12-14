import assert from "node:assert/strict";
import test from "node:test";
import pngjs from "pngjs";
import {
  KEPT_TTL_MS,
  PENDING_TTL_MS,
  TARGET_MAX_BYTES,
  TARGET_MIN_BYTES,
  cleanupStore,
  encodeWebJpeg,
  expiryDecision,
  inspectUpload,
  isPreviewKey,
  isProduction,
  jpegFromUpload,
  jpegSize,
  originAllowed,
  randomToken,
  resolveCreatedAt,
  resolveStatus,
  safePublicOrigin,
} from "./yard-preview.mjs";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_700_000_000_000;

function request(url, headers) {
  return new Request(url, { headers: headers || {} });
}

test("expiry keeps a submitted image for 90 days and then deletes it", () => {
  const justUnder = NOW - KEPT_TTL_MS + 1000;
  const exact = NOW - KEPT_TTL_MS;
  assert.equal(expiryDecision({ createdAt: String(justUnder), status: "kept" }, NOW), "keep");
  assert.equal(expiryDecision({ createdAt: String(exact), status: "kept" }, NOW), "delete");
  assert.equal(expiryDecision({ createdAt: String(NOW - 91 * DAY), status: "kept" }, NOW), "delete");
});

test("expiry deletes an unsubmitted image after 48 hours", () => {
  assert.equal(expiryDecision({ createdAt: String(NOW - PENDING_TTL_MS + 1000), status: "pending" }, NOW), "keep");
  assert.equal(expiryDecision({ createdAt: String(NOW - PENDING_TTL_MS), status: "pending" }, NOW), "delete");
  assert.equal(expiryDecision({ createdAt: String(NOW - 3 * DAY), status: "pending" }, NOW), "delete");
  assert.equal(expiryDecision({ createdAt: String(NOW - 3 * DAY), status: "kept" }, NOW), "keep");
  assert.equal(expiryDecision({}, NOW), "delete");
  assert.equal(expiryDecision({ createdAt: "nope", status: "kept" }, NOW), "delete");
});

test("cleanup deletes backdated blobs and keeps a fresh submitted one", async () => {
  const entries = {
    oldKept: { createdAt: String(NOW - 91 * DAY), status: "kept", claim: "a" },
    oldPending: { createdAt: String(NOW - 3 * DAY), status: "pending", claim: "b" },
    freshKept: { createdAt: String(NOW - DAY), status: "kept", claim: "c" },
    freshPending: { createdAt: String(NOW - 60 * 1000), status: "pending", claim: "d" },
    broken: null,
  };
  const deleted = [];
  const store = {
    list() {
      return {
        async *[Symbol.asyncIterator]() {
          yield { blobs: Object.keys(entries).map((key) => ({ key, etag: "1" })) };
        },
      };
    },
    async getMetadata(key) {
      if (entries[key] == null) return null;
      return { etag: "1", metadata: entries[key] };
    },
    async delete(key) {
      deleted.push(key);
      delete entries[key];
    },
  };
  const result = await cleanupStore(store, NOW, 5000);
  assert.equal(result.truncated, false);
  assert.deepEqual(deleted.sort(), ["broken", "oldKept", "oldPending"]);
  assert.equal(result.kept, 2);
  assert.ok(entries.freshKept);
  assert.ok(entries.freshPending);
});

test("cleanup stops when the time budget is already spent", async () => {
  const store = {
    list() {
      return {
        async *[Symbol.asyncIterator]() {
          yield { blobs: [{ key: "one" }] };
        },
      };
    },
    async getMetadata() {
      throw new Error("should not read");
    },
    async delete() {
      throw new Error("should not delete");
    },
  };
  const result = await cleanupStore(store, NOW, 0);
  assert.equal(result.truncated, true);
  assert.equal(result.deleted, 0);
});

test("origin check allows this site and rejects everyone else", () => {
  assert.equal(originAllowed(request("https://alohapoolsusa.netlify.app/api/yard-preview-image", {
    origin: "https://alohapoolsusa.netlify.app",
  })), true);
  assert.equal(originAllowed(request("https://deploy-preview-12--alohapoolsusa.netlify.app/api/yard-preview-image", {
    origin: "https://deploy-preview-12--alohapoolsusa.netlify.app",
  })), true);
  assert.equal(originAllowed(request("http://localhost:8888/api/yard-preview-image", {
    origin: "http://localhost:8888",
  })), true);
  assert.equal(originAllowed(request("https://alohapoolsusa.netlify.app/api/yard-preview-image", {
    origin: "https://evil.example",
  })), false);
  assert.equal(originAllowed(request("https://alohapoolsusa.netlify.app/api/yard-preview-image")), false);
  assert.equal(originAllowed(request("http://alohapoolsusa.netlify.app/api/yard-preview-image", {
    origin: "http://alohapoolsusa.netlify.app",
  })), false);
});

test("production detection follows CONTEXT before the hostname", () => {
  const previous = process.env.CONTEXT;
  process.env.CONTEXT = "deploy-preview";
  try {
    assert.equal(isProduction(request("https://alohapoolsusa.netlify.app/"), {}), false);
  } finally {
    if (previous === undefined) delete process.env.CONTEXT;
    else process.env.CONTEXT = previous;
  }
  const saved = process.env.CONTEXT;
  delete process.env.CONTEXT;
  try {
    assert.equal(isProduction(request("https://alohapoolsusa.netlify.app/x"), {}), true);
    assert.equal(isProduction(request("https://deploy-preview-3--alohapoolsusa.netlify.app/x"), {}), false);
    assert.equal(isProduction(request("http://localhost:8888/x"), { deploy: { context: "dev" } }), false);
  } finally {
    if (saved !== undefined) process.env.CONTEXT = saved;
  }
});

test("public origin and test-only backdating stay off production", () => {
  assert.equal(safePublicOrigin(request("http://localhost:8888/api/yard-preview-image")), "http://localhost:8888");
  assert.equal(
    safePublicOrigin(request("https://deploy-preview-4--alohapoolsusa.netlify.app/api/yard-preview-image")),
    "https://deploy-preview-4--alohapoolsusa.netlify.app",
  );
  const backdated = request("http://localhost:8888/", { "x-aloha-created-at": String(NOW - 91 * DAY) });
  assert.equal(resolveCreatedAt(backdated, false, NOW), NOW - 91 * DAY);
  assert.equal(resolveCreatedAt(backdated, true, NOW), NOW);
  assert.equal(resolveStatus(request("http://localhost/", { "x-aloha-status": "kept" }), false), "kept");
  assert.equal(resolveStatus(request("https://alohapoolsusa.netlify.app/", { "x-aloha-status": "kept" }), true), "pending");
  const future = request("http://localhost/", { "x-aloha-created-at": String(NOW + DAY) });
  assert.equal(resolveCreatedAt(future, false, NOW), NOW);
});

test("keys are unguessable and fixed length", () => {
  const a = randomToken();
  const b = randomToken();
  assert.notEqual(a, b);
  assert.equal(isPreviewKey(a), true);
  assert.equal(a.length, 43);
  assert.equal(isPreviewKey("../secret"), false);
  assert.equal(isPreviewKey(""), false);
});

test("rejects non-images and oversized declared dimensions", () => {
  assert.equal(inspectUpload(Buffer.from("hello world, this is not an image!!"), "image/jpeg"), "type");
  assert.equal(inspectUpload(Buffer.from("hello world, this is not an image!!"), "text/plain"), "type");
  const huge = Buffer.alloc(24);
  huge[0] = 0xff;
  huge[1] = 0xd8;
  huge[2] = 0xff;
  huge[3] = 0xc0;
  huge.writeUInt16BE(11, 4);
  huge[6] = 8;
  huge.writeUInt16BE(9000, 7);
  huge.writeUInt16BE(9000, 9);
  huge[11] = 1;
  assert.equal(inspectUpload(huge, "image/jpeg"), "size");
});

test("compresses a noisy image to a JPEG in the web size range", () => {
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
  assert.ok(jpeg);
  assert.equal(jpeg[0], 0xff);
  assert.equal(jpeg[1], 0xd8);
  assert.ok(jpegSize(jpeg));
  assert.ok(jpeg.length <= TARGET_MAX_BYTES, "jpeg is " + jpeg.length);
  assert.ok(jpeg.length >= TARGET_MIN_BYTES, "jpeg is " + jpeg.length);
});

test("a small photo stays a jpeg even when it is under 200 KB", () => {
  const png = new pngjs.PNG({ width: 40, height: 30 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 20;
    png.data[i + 1] = 80;
    png.data[i + 2] = 140;
    png.data[i + 3] = 255;
  }
  const encoded = pngjs.PNG.sync.write(png);
  const made = jpegFromUpload(encoded, "image/png");
  assert.equal(made.error, undefined);
  assert.equal(made.jpeg[0], 0xff);
  assert.ok(made.jpeg.length < TARGET_MIN_BYTES);
  assert.ok(made.jpeg.length > 100);
});
