const test = require("node:test");
const assert = require("node:assert/strict");
const generate = require("../netlify/functions/generate-image");

test("an IMAGE_OTHER response with no parts is retried", () => {
  const summary = generate.summarizeGemini({
    modelVersion: "gemini-2.5-flash-image",
    candidates: [{ index: 0, finishReason: "IMAGE_OTHER" }],
  }, 200);
  assert.equal(summary.candidates[0].finishReason, "IMAGE_OTHER");
  assert.equal(summary.candidates[0].partCount, 0);
  assert.equal(generate.shouldRetryGemini(summary), true);
  assert.equal(generate.firstImagePart({ candidates: [{ finishReason: "IMAGE_OTHER" }] }), null);
});

test("a text-only STOP is retried because the preview still has no image", () => {
  const summary = generate.summarizeGemini({
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: "I cannot edit that photo." }] } }],
  }, 200);
  assert.equal(summary.candidates[0].parts[0].inlineChars, 0);
  assert.equal(generate.shouldRetryGemini(summary), true);
});

test("a safety block is not retried", () => {
  const summary = generate.summarizeGemini({
    promptFeedback: { blockReason: "SAFETY" },
    candidates: [],
  }, 200);
  assert.equal(generate.shouldRetryGemini(summary), false);
  const imageSafety = generate.summarizeGemini({
    candidates: [{ finishReason: "IMAGE_SAFETY", content: { parts: [] } }],
  }, 200);
  assert.equal(generate.shouldRetryGemini(imageSafety), false);
});

test("an inline image part is found under either name", () => {
  const data = {
    candidates: [{
      finishReason: "STOP",
      content: { parts: [{ text: "ok" }, { inline_data: { mime_type: "image/png", data: "abc" } }] },
    }],
  };
  assert.equal(generate.firstImagePart(data).data, "abc");
  assert.equal(generate.shouldRetryGemini(generate.summarizeGemini(data, 200)), false);
});

test("the preview model is the documented 2.5 replacement", () => {
  assert.equal(generate.IMAGE_MODEL, "gemini-3.1-flash-lite-image");
});
