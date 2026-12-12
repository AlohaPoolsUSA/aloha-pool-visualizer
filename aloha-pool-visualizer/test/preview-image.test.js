const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const preview = require("../netlify/lib/preview-image");
const client = require("../preview-url");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 1)]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([16, 0, 0, 0]),
  Buffer.from("WEBP"),
  Buffer.alloc(8, 2),
]);

function memoryStore() {
  const data = new Map();
  return {
    async set(key, value, opts = {}) {
      if (opts.onlyIfNew && data.has(key)) return { modified: false };
      const bytes = Buffer.from(value);
      data.set(key, { bytes, metadata: opts.metadata || {} });
      return { modified: true, etag: "t" };
    },
    async getWithMetadata(key) {
      const row = data.get(key);
      if (!row) return null;
      return {
        data: row.bytes.buffer.slice(row.bytes.byteOffset, row.bytes.byteOffset + row.bytes.byteLength),
        metadata: row.metadata,
        etag: "t",
      };
    },
    async delete(key) {
      data.delete(key);
    },
    async list(opts = {}) {
      const keys = [...data.keys()];
      if (opts.prefix) {
        return { blobs: keys.filter((key) => key.startsWith(opts.prefix)).map((key) => ({ key, etag: "t" })), directories: [] };
      }
      const directories = [...new Set(keys.map((key) => key.split("/")[0]))];
      return { blobs: [], directories };
    },
    _data: data,
  };
}

function idsInOrder(values) {
  let i = 0;
  return function randomBytes(size) {
    const buf = Buffer.alloc(size);
    const seed = values[Math.min(i, values.length - 1)];
    i += 1;
    buf[size - 1] = seed;
    return buf;
  };
}

test("preview ids are 32 random bytes and are not taken from the image", async () => {
  const store = memoryStore();
  const origin = "https://alohapoolsusa.netlify.app";
  const first = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store,
    origin,
    now: Date.parse("2026-12-12T12:00:00.000Z"),
  });
  const second = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store,
    origin,
    now: Date.parse("2026-12-12T12:00:00.000Z"),
  });
  assert.equal(first.url.includes(second.url.split("/").pop()), false);
  const id = first.url.split("/").pop();
  assert.match(id, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(id, "base64url").length, preview.ID_BYTES);
  assert.equal(first.url.includes("png"), false);
});

test("saved url uses the expiry date and an https production host", async () => {
  const store = memoryStore();
  const now = Date.parse("2026-12-12T12:00:00.000Z");
  const saved = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store,
    origin: "https://alohapoolsusa.netlify.app",
    now,
    randomBytes: idsInOrder([7]),
  });
  const expectedDate = preview.expiryDateFromNow(now);
  assert.equal(expectedDate, "2028-06-12");
  assert.match(saved.url, new RegExp(`^https://alohapoolsusa\\.netlify\\.app/yard-preview/${expectedDate}/[A-Za-z0-9_-]{43}$`));
  const row = [...store._data.values()][0];
  assert.equal(row.metadata.contentType, "image/png");
  assert.equal(row.metadata.expiresAt, "2028-06-13T00:00:00.000Z");
});

test("only png, jpeg, and webp are stored, and the declared type must match", async () => {
  const origin = "https://alohapoolsusa.netlify.app";
  const now = Date.parse("2026-12-12T12:00:00.000Z");
  async function attempt(bytes, mime) {
    const store = memoryStore();
    const saved = await preview.saveGeneratedPreview({
      base64: bytes.toString("base64"),
      mimeType: mime,
      store,
      origin,
      now,
    });
    return { saved, writes: store._data.size };
  }
  assert.equal((await attempt(PNG, "image/png")).saved.url.startsWith("https://"), true);
  assert.equal((await attempt(JPEG, "image/jpeg")).saved.contentType, "image/jpeg");
  assert.equal((await attempt(JPEG, "image/jpg")).saved.contentType, "image/jpeg");
  assert.equal((await attempt(WEBP, "image/webp")).saved.contentType, "image/webp");
  assert.equal((await attempt(PNG, "image/jpeg")).saved.url, null);
  assert.equal((await attempt(PNG, "image/jpeg")).writes, 0);
  assert.equal((await attempt(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), "image/svg+xml")).saved.reason, "type");
  assert.equal((await attempt(Buffer.from("GIF89a"), "image/gif")).saved.reason, "type");
  assert.equal((await attempt(Buffer.alloc(0), "image/png")).saved.reason, "empty");
});

test("images over 4 MB are refused and the store is not written", async () => {
  const huge = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(preview.MAX_IMAGE_BYTES, 7)]);
  assert.ok(huge.length > preview.MAX_IMAGE_BYTES);
  const store = memoryStore();
  const saved = await preview.saveGeneratedPreview({
    base64: huge.toString("base64"),
    mimeType: "image/png",
    store,
    origin: "https://alohapoolsusa.netlify.app",
  });
  assert.equal(saved.reason, "too-large");
  assert.equal(store._data.size, 0);
});

test("a disallowed host does not save and does not become the public url", async () => {
  const store = memoryStore();
  const saved = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store,
    origin: preview.publicOrigin({ host: "evil.example" }),
  });
  assert.equal(saved.url, null);
  assert.equal(saved.reason, "origin");
  assert.equal(store._data.size, 0);
  assert.equal(preview.publicOrigin({ host: "https://evil.com", deployPrimeUrl: "https://evil.com" }), null);
  assert.equal(
    preview.publicOrigin({ host: "deploy-preview-12--alohapoolsusa.netlify.app" }),
    "https://deploy-preview-12--alohapoolsusa.netlify.app"
  );
  assert.equal(preview.publicOrigin({ host: "alohapoolsusa.netlify.app.evil.com" }), null);
  assert.equal(preview.publicOrigin({ host: "localhost:8888" }), "http://localhost:8888");
});

test("save failure and timeout return no url and do not throw", async () => {
  const broken = {
    set() {
      return Promise.reject(new Error("store down"));
    },
  };
  const failed = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store: broken,
    origin: "https://alohapoolsusa.netlify.app",
  });
  assert.equal(failed.url, null);
  assert.equal(failed.reason, "save-failed");

  const hanging = {
    set() {
      return new Promise(() => {});
    },
  };
  const timed = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store: hanging,
    origin: "https://alohapoolsusa.netlify.app",
    maxSaveMs: 30,
    budgetMs: 100000,
    startedAt: Date.now(),
    now: Date.now(),
  });
  assert.equal(timed.url, null);
  assert.equal(timed.reason, "timeout");

  const skipped = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store: memoryStore(),
    origin: "https://alohapoolsusa.netlify.app",
    startedAt: Date.now() - 30000,
    now: Date.now(),
  });
  assert.equal(skipped.reason, "no-time");
});

test("an id collision retries once", async () => {
  const store = memoryStore();
  const randomBytes = idsInOrder([1, 2]);
  const date = preview.expiryDateFromNow(Date.parse("2026-12-12T00:00:00.000Z"));
  const firstId = randomBytes(32);
  // idsInOrder advanced. Build the same first id the saver will request.
  const reset = idsInOrder([1, 2]);
  const occupied = Buffer.from(reset(32)).toString("base64url");
  store._data.set(`${date}/${occupied}`, { bytes: Buffer.from("x"), metadata: {} });
  const saved = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store,
    origin: "https://alohapoolsusa.netlify.app",
    now: Date.parse("2026-12-12T00:00:00.000Z"),
    randomBytes: idsInOrder([1, 2]),
  });
  assert.ok(saved.url);
  assert.equal(saved.url.endsWith(occupied), false);
  assert.equal(firstId.length, 32);
});

test("production uses the site store and previews use the deploy store", () => {
  const calls = [];
  const blobs = {
    getStore(name) {
      calls.push(["site", name]);
      return { name };
    },
    getDeployStore(options) {
      calls.push(["deploy", options.name, options.region]);
      return { name: options.name };
    },
  };
  preview.openStore(blobs, "evil.example", "production");
  preview.openStore(blobs, "alohapoolsusa.netlify.app", "deploy-preview");
  preview.openStore(blobs, "alohapoolsusa.netlify.app", "");
  preview.openStore(blobs, "feature--alohapoolsusa.netlify.app", "");
  const noDeploy = {
    getStore(name) {
      calls.push(["fallback", name]);
      return { name };
    },
  };
  preview.openStore(noDeploy, "localhost:8888", "dev");
  assert.deepEqual(calls, [
    ["site", preview.STORE_NAME],
    ["deploy", preview.STORE_NAME, "us-east-2"],
    ["site", preview.STORE_NAME],
    ["deploy", preview.STORE_NAME, "us-east-2"],
    ["fallback", `${preview.STORE_NAME}-nonprod`],
  ]);
});

test("serve returns the image bytes, content type, and noindex header", async () => {
  const store = memoryStore();
  const now = Date.parse("2026-12-12T12:00:00.000Z");
  const saved = await preview.saveGeneratedPreview({
    base64: PNG.toString("base64"),
    mimeType: "image/png",
    store,
    origin: "https://deploy-preview-9--alohapoolsusa.netlify.app",
    now,
    randomBytes: idsInOrder([4]),
  });
  const res = await preview.servePreview({ httpMethod: "GET", path: new URL(saved.url).pathname }, store, now);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "image/png");
  assert.equal(res.headers["X-Robots-Tag"], "noindex, noimageindex");
  assert.equal(res.isBase64Encoded, true);
  assert.deepEqual(Buffer.from(res.body, "base64"), PNG);

  const head = await preview.servePreview({ httpMethod: "HEAD", rawUrl: saved.url }, store, now);
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, "");
  assert.equal(head.isBase64Encoded, false);

  const missing = await preview.servePreview({ httpMethod: "GET", path: "/yard-preview/2028-06-13/not-an-id" }, store, now);
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.headers["X-Robots-Tag"], "noindex, noimageindex");
  const posted = await preview.servePreview({ httpMethod: "POST", path: new URL(saved.url).pathname }, store, now);
  assert.equal(posted.statusCode, 405);
});

test("an expired link is deleted and later days are kept", async () => {
  const store = memoryStore();
  const saved = await preview.saveGeneratedPreview({
    base64: JPEG.toString("base64"),
    mimeType: "image/jpeg",
    store,
    origin: "https://alohapoolsusa.netlify.app",
    now: Date.parse("2026-12-12T12:00:00.000Z"),
    randomBytes: idsInOrder([9]),
  });
  const fresh = await preview.servePreview(
    { httpMethod: "GET", path: new URL(saved.url).pathname },
    store,
    Date.parse("2028-06-12T23:00:00.000Z")
  );
  assert.equal(fresh.statusCode, 200);
  const expired = await preview.servePreview(
    { httpMethod: "GET", path: new URL(saved.url).pathname },
    store,
    Date.parse("2028-06-13T00:00:00.000Z")
  );
  assert.equal(expired.statusCode, 404);
  assert.equal(store._data.size, 0);
});

test("purge deletes only expired date directories", async () => {
  const store = memoryStore();
  store._data.set("2028-06-13/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", {
    bytes: PNG,
    metadata: { contentType: "image/png" },
  });
  store._data.set("2028-06-14/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", {
    bytes: PNG,
    metadata: { contentType: "image/png" },
  });
  const result = await preview.purgeExpired(store, Date.parse("2028-06-14T00:00:00.000Z"));
  assert.equal(result.deleted, 1);
  assert.equal(store._data.has("2028-06-13/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), false);
  assert.equal(store._data.has("2028-06-14/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"), true);
});

test("savePreviewFromGenerate still returns null when the store throws", async () => {
  const url = await preview.savePreviewFromGenerate(
    { headers: { host: "alohapoolsusa.netlify.app" } },
    PNG.toString("base64"),
    "image/png",
    Date.now(),
    {
      getStore() {
        return {
          set() {
            throw new Error("no blobs");
          },
        };
      },
    }
  );
  assert.equal(url, null);
});

test("the browser helper accepts only our own preview links", () => {
  const page = { protocol: "https:", host: "alohapoolsusa.netlify.app", hostname: "alohapoolsusa.netlify.app" };
  const good = "https://alohapoolsusa.netlify.app/yard-preview/2028-06-13/" + "a".repeat(43);
  assert.equal(client.accept(good, page), good);
  assert.equal(client.accept(good + "?x=1", page), "");
  assert.equal(client.accept("http://alohapoolsusa.netlify.app/yard-preview/2028-06-13/" + "a".repeat(43), page), "");
  assert.equal(client.accept("javascript:alert(1)", page), "");
  assert.equal(client.accept("https://evil.example/yard-preview/2028-06-13/" + "a".repeat(43), page), "");
  assert.equal(client.accept(good, { protocol: "https:", host: "deploy-preview-4--alohapoolsusa.netlify.app", hostname: "deploy-preview-4--alohapoolsusa.netlify.app" }), "");
  const local = "http://localhost:8888/yard-preview/2028-06-13/" + "b".repeat(43);
  assert.equal(client.accept(local, { protocol: "http:", host: "localhost:8888", hostname: "localhost" }), local);
});

test("the lead form query omits the image when generation failed or the url is empty", () => {
  const image = "https://alohapoolsusa.netlify.app/yard-preview/2028-06-13/" + "c".repeat(43);
  const ok = new URLSearchParams(client.leadFormQuery({
    selection: "Pool: Tahoe",
    leadSource: "Visualizer",
    imageUrl: image,
    harness: true,
  }));
  assert.equal(ok.get("image"), image);
  assert.equal(ok.get("source"), "Visualizer");
  assert.equal(ok.get("harness"), "1");
  const failed = new URLSearchParams(client.leadFormQuery({
    selection: "Pool: Tahoe",
    failed: true,
    imageUrl: image,
  }));
  assert.equal(failed.get("failed"), "1");
  assert.equal(failed.get("image"), null);
  const bare = new URLSearchParams(client.leadFormQuery({ selection: "Pool: Tahoe" }));
  assert.equal(bare.get("image"), null);
});

test("HubSpot payload inspection includes the image only when the field value matches", () => {
  const image = "https://alohapoolsusa.netlify.app/yard-preview/2028-06-13/" + "d".repeat(43);
  const withImage = client.snapshotFromValues([
    { name: "0-1/yard_preview_selection", value: "Pool: Tahoe" },
    { name: "0-1/lead_source", value: ["Visualizer"] },
    { name: "0-1/yard_preview_image", value: [image] },
  ]);
  assert.equal(withImage.yard_preview_image, image);
  assert.equal(client.imageInPayload(withImage, image), true);
  const without = client.snapshotFromValues([
    { name: "0-1/yard_preview_selection", value: "Pool: Tahoe" },
    { name: "0-1/lead_source", value: "Visualizer" },
  ]);
  assert.equal(Object.prototype.hasOwnProperty.call(without, "yard_preview_image"), false);
  assert.equal(client.imageInPayload(without, ""), true);
  assert.equal(client.imageInPayload(without, image), false);
});

test("the pages and functions wire the image field through without removing the lead", () => {
  const root = path.join(__dirname, "..");
  const lead = fs.readFileSync(path.join(root, "lead-form.html"), "utf8");
  const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const generate = fs.readFileSync(path.join(root, "netlify/functions/generate-image.js"), "utf8");
  const toml = fs.readFileSync(path.join(root, "netlify.toml"), "utf8");
  assert.match(lead, /yard_preview_image/);
  assert.match(lead, /getFormFieldValues/);
  assert.match(lead, /preview-url\.js/);
  assert.match(index, /preview-url\.js/);
  assert.match(index, /name="yard_preview_image"/);
  assert.match(index, /acceptedPreviewUrl\(data && data\.previewUrl\)/);
  assert.match(generate, /savePreviewFromGenerate/);
  assert.match(toml, /\/yard-preview\/:date\/:id/);
  assert.match(toml, /purge-yard-previews/);
  assert.equal(lead.includes("\u2014"), false);
  assert.equal(fs.readFileSync(path.join(root, "preview-url.js"), "utf8").includes("\u2014"), false);
});

test("two default ids differ", () => {
  const a = crypto.randomBytes(preview.ID_BYTES).toString("base64url");
  const b = crypto.randomBytes(preview.ID_BYTES).toString("base64url");
  assert.notEqual(a, b);
  assert.equal(a.length, 43);
});
