import assert from "node:assert/strict";
import test from "node:test";
import field from "../../yard-preview-field.js";

const KEY = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const URL = "https://alohapoolsusa.netlify.app/yard-preview/" + KEY + ".jpg";
const PAGE = "https://alohapoolsusa.netlify.app/index.html";

test("image field name and url shape", () => {
  assert.equal(field.IMAGE_FIELD, "yard_preview_image_url");
  assert.equal(KEY.length, 43);
  assert.equal(field.isPreviewImageUrl(URL, PAGE), true);
  assert.equal(field.isPreviewImageUrl("javascript:alert(1)", PAGE), false);
  assert.equal(field.isPreviewImageUrl(URL + "?x=1", PAGE), false);
  assert.equal(field.isPreviewImageUrl("https://evil.example/yard-preview/" + KEY + ".jpg", PAGE), false);
  assert.equal(field.isPreviewImageUrl(URL, "https://deploy-preview-2--alohapoolsusa.netlify.app/"), false);
  assert.equal(field.isPreviewImageUrl(
    "http://localhost:8888/yard-preview/" + KEY + ".jpg",
    "http://localhost:8888/lead-form.html",
  ), true);
  assert.equal(field.isPreviewImageUrl("http://alohapoolsusa.netlify.app/yard-preview/" + KEY + ".jpg", PAGE), false);
});

test("writeField stores the url and reports a missing field", async () => {
  const values = new Map();
  const form = {
    setFieldValue(key, value) { values.set(key, value); },
    getFieldValue(key) { return Promise.resolve(values.has(key) ? values.get(key) : ""); },
  };
  const ok = await field.writeField(form, field.IMAGE_FIELD, URL, 0);
  assert.equal(ok, true);
  assert.equal(values.get("0-1/" + field.IMAGE_FIELD), URL);

  const missing = {
    setFieldValue() {},
    getFieldValue() { return Promise.resolve(""); },
  };
  const stuck = await field.writeField(missing, field.IMAGE_FIELD, URL, 0);
  assert.equal(stuck, false);
  assert.equal(await field.writeField(null, field.IMAGE_FIELD, URL, 0), false);
});

test("hidden fields that come back as a one-item array still match", async () => {
  const form = {
    setFieldValue() {},
    getFieldValue() { return Promise.resolve([URL]); },
  };
  assert.equal(await field.writeField(form, field.IMAGE_FIELD, URL, 0), true);
});
