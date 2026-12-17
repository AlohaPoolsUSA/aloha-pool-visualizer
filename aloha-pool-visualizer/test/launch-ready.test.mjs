import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  MAX_PROMPT_CHARS,
  decodeBase64,
  magicMatches,
  mimeAllowed,
  originAllowed,
} from "../netlify/lib/guard.mjs";
import { keyAllowed, randomKey, shouldDelete, PENDING_TTL_MS, SAVED_TTL_MS } from "../netlify/lib/images.mjs";
import { toWebJpeg } from "../netlify/lib/jpeg.mjs";
import { purgeExpired } from "../netlify/lib/purge.mjs";
import { clientKey, normalizeClientIp, requestIp, tooManyRequests } from "../netlify/lib/rate-limit.mjs";
import {
  DEFAULT_MONTHLY_CAP,
  PAUSE_MESSAGE,
  capDecision,
  clearMonth,
  fillToCap,
  monthKey,
  nextMonthKey,
  readCap,
  readCapForHost,
  recordGeneration,
} from "../netlify/lib/usage.mjs";
import leadFields from "../lead-fields.js";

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
      const etag = `e${objects.size + 1}`;
      objects.set(key, { value, metadata: opts.metadata || {}, etag });
      return { modified: true, etag };
    },
    async setJSON(key, data, opts = {}) {
      const existing = objects.get(key);
      if (opts.onlyIfNew && existing) return { modified: false };
      if (opts.onlyIfMatch && (!existing || existing.etag !== opts.onlyIfMatch)) return { modified: false };
      const etag = `e${objects.size + 1}`;
      objects.set(key, { value: JSON.stringify(data), metadata: opts.metadata || {}, etag });
      return { modified: true, etag };
    },
    async delete(key) {
      objects.delete(key);
    },
    async get(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return typeof entry.value === "string" ? entry.value : null;
    },
    async getMetadata(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return { metadata: entry.metadata };
    },
    async getWithMetadata(key, options) {
      const entry = objects.get(key);
      if (!entry) return null;
      let data = entry.value;
      if (options && options.type === "json" && typeof data === "string") data = JSON.parse(data);
      return { data, metadata: entry.metadata, etag: entry.etag };
    },
    list({ prefix }) {
      const blobs = [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key }));
      return (async function* pages() {
        yield { blobs };
      })();
    },
  };
}

test("allowed origins include the app, the WordPress site, and this site's previews", () => {
  assert.equal(originAllowed("https://alohapoolsusa.netlify.app"), true);
  assert.equal(originAllowed("https://alohapoolsusa.com"), true);
  assert.equal(originAllowed("https://www.alohapoolsusa.com"), true);
  assert.equal(originAllowed("https://deploy-preview-12--alohapoolsusa.netlify.app"), true);
  assert.equal(originAllowed("https://main--alohapoolsusa.netlify.app"), true);
  assert.equal(originAllowed("http://localhost:8888"), true);
  assert.equal(originAllowed("https://evil.example"), false);
  assert.equal(originAllowed("http://alohapoolsusa.com"), false);
  assert.equal(originAllowed("https://alohapoolsusa.netlify.app.evil.example"), false);
  assert.equal(originAllowed("https://notalohapoolsusa.netlify.app"), false);
  assert.equal(originAllowed(""), false);
  assert.equal(originAllowed(null), false);
});

test("image bytes must match an allowed type", () => {
  assert.equal(mimeAllowed("image/jpeg"), true);
  assert.equal(mimeAllowed("image/png"), true);
  assert.equal(mimeAllowed("image/webp"), true);
  assert.equal(mimeAllowed("image/gif"), false);
  assert.equal(mimeAllowed("text/plain"), false);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
  const gif = Buffer.from("GIF89a......", "ascii");
  assert.equal(magicMatches("image/jpeg", jpeg), true);
  assert.equal(magicMatches("image/jpeg", gif), false);
  assert.equal(magicMatches("image/gif", gif), false);
  assert.equal(decodeBase64(jpeg.toString("base64"))?.length, jpeg.length);
  assert.equal(decodeBase64("%%%"), null);
});

test("prompt cap constant is above the catalog prompts and still bounded", () => {
  assert.equal(MAX_PROMPT_CHARS, 8000);
});

test("month key follows US Central, including the daylight-saving shift", () => {
  assert.equal(monthKey(new Date("2026-03-01T05:30:00Z")), "2026-02");
  assert.equal(monthKey(new Date("2026-03-01T06:00:00Z")), "2026-03");
  assert.equal(monthKey(new Date("2026-08-01T04:30:00Z")), "2026-07");
  assert.equal(monthKey(new Date("2026-08-01T05:00:00Z")), "2026-08");
  assert.equal(nextMonthKey("2026-12"), "2027-01");
});

test("monthly cap defaults to 2000 and blocks once the month is full", async () => {
  const previous = process.env.MONTHLY_GENERATION_CAP;
  delete process.env.MONTHLY_GENERATION_CAP;
  assert.equal(readCap(), DEFAULT_MONTHLY_CAP);
  const previousContext = process.env.CONTEXT;
  process.env.CONTEXT = "deploy-preview";
  assert.equal(readCapForHost("deploy-preview-4--alohapoolsusa.netlify.app"), 2);
  process.env.CONTEXT = "production";
  assert.equal(readCapForHost("alohapoolsusa.netlify.app"), DEFAULT_MONTHLY_CAP);
  if (previousContext == null) delete process.env.CONTEXT;
  else process.env.CONTEXT = previousContext;
  process.env.MONTHLY_GENERATION_CAP = "2";
  assert.equal(readCap(), 2);
  process.env.MONTHLY_GENERATION_CAP = "nope";
  assert.equal(readCap(), DEFAULT_MONTHLY_CAP);
  process.env.MONTHLY_GENERATION_CAP = "2";

  const store = mockStore();
  const month = "2099-01";
  let decision = await capDecision(store, month, readCap());
  assert.equal(decision.allowed, true);
  assert.equal(decision.count, 0);
  await recordGeneration(store, month);
  await recordGeneration(store, month);
  decision = await capDecision(store, month, readCap());
  assert.equal(decision.allowed, false);
  assert.equal(decision.count, 2);
  const next = await capDecision(store, nextMonthKey(month), readCap());
  assert.equal(next.allowed, true);
  assert.equal(next.count, 0);
  await fillToCap(store, month, 2);
  assert.equal((await capDecision(store, month, 2)).count, 2);
  const removed = await clearMonth(store, month);
  assert.equal(removed, 2);
  assert.equal((await capDecision(store, month, 2)).allowed, true);

  if (previous == null) delete process.env.MONTHLY_GENERATION_CAP;
  else process.env.MONTHLY_GENERATION_CAP = previous;
});

test("purge deletes a 91 day image and keeps a fresh one", async () => {
  const store = mockStore();
  const now = Date.now();
  await store.set("images/old", new Uint8Array([1]), {
    metadata: { createdAt: String(now - 91 * DAY), status: "saved" },
  });
  await store.set("images/fresh", new Uint8Array([1]), {
    metadata: { createdAt: String(now), status: "saved" },
  });
  await store.set("images/pending-old", new Uint8Array([1]), {
    metadata: { createdAt: String(now - PENDING_TTL_MS - 1000), status: "pending" },
  });
  const result = await purgeExpired(store, now);
  assert.equal(store.objects.has("images/old"), false);
  assert.equal(store.objects.has("images/fresh"), true);
  assert.equal(store.objects.has("images/pending-old"), false);
  assert.equal(result.deleted, 2);
  assert.equal(result.kept, 1);
  assert.equal(shouldDelete({ createdAt: String(now - SAVED_TTL_MS), status: "saved" }, now), true);
  assert.equal(shouldDelete({ createdAt: String(now - DAY), status: "saved" }, now), false);
});

test("client IP comes only from x-nf-client-connection-ip", () => {
  const req = {
    headers: {
      get(name) {
        const values = {
          "x-nf-client-connection-ip": "203.0.113.10",
          "x-forwarded-for": "198.51.100.8, 203.0.113.10",
        };
        return values[name] || null;
      },
    },
  };
  assert.equal(requestIp(req), "203.0.113.10");
  assert.equal(normalizeClientIp("203.0.113.10:54421"), "203.0.113.10");
  assert.equal(normalizeClientIp("[2001:db8::1]:54421"), "2001:db8::1");
  assert.equal(requestIp({ headers: { get() { return "203.0.113.10:54421"; } } }), "203.0.113.10");
  assert.equal(requestIp({ headers: { get() { return ""; } } }), "missing");
  assert.equal(requestIp({ headers: { get() { return null; } } }), "missing");
});

test("a bad stored count fails closed", async () => {
  const store = mockStore();
  const now = Date.now();
  const ip = "203.0.113.5";
  await store.set(`rl/generate/${clientKey(ip)}/${Math.floor(now / 60000)}`, "nope");
  const limited = await tooManyRequests(store, "generate", ip, 12, now);
  assert.equal(limited, true);
});

test("per-IP rate limit blocks the 13th request in the same minute", async () => {
  const store = mockStore();
  const now = Date.now();
  for (let i = 0; i < 12; i++) {
    assert.equal(await tooManyRequests(store, "generate", "203.0.113.5", 12, now), false);
  }
  assert.equal(await tooManyRequests(store, "generate", "203.0.113.5", 12, now), true);
  assert.equal(await tooManyRequests(store, "generate", "203.0.113.9", 12, now), false);
});

test("image saves allow 30 requests per IP per minute and block the 31st", async () => {
  const saveSource = fs.readFileSync(path.join(root, "netlify/functions/save-yard-preview.mjs"), "utf8");
  const declared = saveSource.match(/SAVE_REQUESTS_PER_MINUTE = (\d+)/);
  assert.ok(declared);
  const limit = Number(declared[1]);
  assert.equal(limit, 30);
  assert.ok(saveSource.includes('tooManyRequests(openYardStore(host), "save", requestIp(req), SAVE_REQUESTS_PER_MINUTE)'));
  const platform = saveSource.match(/windowLimit:\s*(\d+)/);
  assert.ok(platform);
  assert.ok(Number(platform[1]) > limit);

  const store = mockStore();
  const now = Date.now();
  const ip = "203.0.113.40";
  for (let i = 0; i < limit; i++) {
    assert.equal(await tooManyRequests(store, "save", ip, limit, now), false);
  }
  assert.equal(await tooManyRequests(store, "save", ip, limit, now), true);
  assert.equal(await tooManyRequests(store, "save", "203.0.113.41", limit, now), false);
  assert.equal(await tooManyRequests(store, "save", ip, limit, now + 60 * 1000), false);
});

test("image keys are unguessable and fixed length", () => {
  const key = randomKey();
  assert.equal(key.length, 43);
  assert.equal(keyAllowed(key), true);
  assert.equal(keyAllowed("short"), false);
  assert.equal(keyAllowed("../etc/passwd"), false);
});

test("noisy photo compresses to a web JPEG in the target band", async () => {
  const width = 1400;
  const height = 900;
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 17 + (i % 251)) & 255;
  const png = await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
  const jpeg = await toWebJpeg(png);
  assert.equal(jpeg[0], 0xff);
  assert.equal(jpeg[1], 0xd8);
  assert.ok(jpeg.length >= 200 * 1024, `jpeg too small: ${jpeg.length}`);
  assert.ok(jpeg.length <= 400 * 1024, `jpeg too large: ${jpeg.length}`);
});

test("HubSpot image field can be missing without throwing, and the fallback still sends the link", async () => {
  const url = "https://alohapoolsusa.netlify.app/yard-preview/" + "a".repeat(43) + ".jpg";
  assert.equal(leadFields.imageUrlAcceptable(url, "alohapoolsusa.netlify.app"), true);
  assert.equal(leadFields.imageUrlAcceptable("https://evil.example/yard-preview/" + "a".repeat(43) + ".jpg", "alohapoolsusa.netlify.app"), false);
  assert.equal(leadFields.imageUrlAcceptable("javascript:alert(1)", "alohapoolsusa.netlify.app"), false);
  const galleryUrl = "https://alohapoolsusa.netlify.app/yard-gallery/" + "b".repeat(43);
  assert.equal(leadFields.imageUrlAcceptable(galleryUrl, "alohapoolsusa.netlify.app"), true);
  assert.equal(leadFields.imageUrlAcceptable("https://alohapoolsusa.netlify.app/yard-gallery/" + "b".repeat(43) + "/extra", "alohapoolsusa.netlify.app"), false);

  const missing = {
    setFieldValue(key) {
      if (String(key).includes("yard_preview_image")) throw new Error("unknown field");
      this.values = this.values || {};
      this.values[key] = arguments[1];
    },
    getFieldValue(key) {
      if (String(key).includes("yard_preview_image")) return Promise.reject(new Error("unknown field"));
      const values = this.values || {};
      return Promise.resolve(values[key] || "");
    },
  };
  const wroteImage = await leadFields.writeHubSpotField(missing, "yard_preview_image", url);
  assert.equal(wroteImage, false);
  const wroteSelection = await leadFields.writeHubSpotField(missing, "yard_preview_selection", "Hot Tub: test");
  assert.equal(wroteSelection, true);

  const body = leadFields.fallbackBody({
    firstname: "A",
    lastname: "B",
    email: "a@example.com",
    phone: "+15555550100",
    zip: "38261",
    state_estimator: "TN",
    product_of_interest: "New Hot Tub",
    timeframe_to_purchase: "I'm ready to buy now!",
    opt_in_sms: "false",
    yard_preview_selection: "Hot Tub: test",
    yard_preview_image: url,
    lead_source: "Visualizer",
  }, { county: "Obion", hubspotError: "" });
  const params = new URLSearchParams(body);
  assert.equal(params.get("yard_preview_image"), url);
  assert.equal(params.get("form-name"), "lead-capture");
  const empty = leadFields.fallbackBody({ yard_preview_selection: "Pool" }, {});
  assert.equal(new URLSearchParams(empty).get("yard_preview_image"), "");

  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes(PAUSE_MESSAGE));
  assert.ok(html.includes('name="yard_preview_image"'));
  const submitStart = html.indexOf("async function submitLead");
  const submitEnd = html.indexOf("function toggleFeature");
  const submit = html.slice(submitStart, submitEnd);
  assert.ok(submit.includes("leadFields(imageUrl)"));
  assert.equal(submit.includes("confirmPreviewImage"), false);
  const form = fs.readFileSync(path.join(root, "lead-form.html"), "utf8");
  assert.ok(form.includes("yard_preview_image"));

  let calls = 0;
  const saved = await leadFields.confirmImageWithRetry("abc", async () => {
    calls += 1;
    if (calls < 3) return { ok: false, json: async () => ({ ok: false }) };
    return { ok: true, json: async () => ({ ok: true }) };
  }, [0, 0, 0]);
  assert.equal(saved, true);
  assert.equal(calls, 3);
  let once = 0;
  const first = await leadFields.confirmImageWithRetry("abc", async () => {
    once += 1;
    return { ok: true, json: async () => ({ ok: true }) };
  }, [0, 0, 0]);
  assert.equal(first, true);
  assert.equal(once, 1);
  const skipped = await leadFields.confirmImageWithRetry("", async () => {
    throw new Error("should not post");
  });
  assert.equal(skipped, false);
});
