import test from "node:test";
import assert from "node:assert/strict";
import { IMAGE_MODEL, firstImagePart, shouldRetryGemini, summarizeGemini } from "../netlify/functions/generate-image.mjs";

test("an IMAGE_OTHER response with no parts is retried", () => {
  const summary = summarizeGemini({
    modelVersion: "gemini-2.5-flash-image",
    candidates: [{ index: 0, finishReason: "IMAGE_OTHER" }],
  }, 200);
  assert.equal(summary.candidates[0].partCount, 0);
  assert.equal(shouldRetryGemini(summary), true);
  assert.equal(firstImagePart({ candidates: [{ finishReason: "IMAGE_OTHER" }] }), null);
});

test("a safety block is not retried", () => {
  const blocked = summarizeGemini({ promptFeedback: { blockReason: "SAFETY" }, candidates: [] }, 200);
  assert.equal(shouldRetryGemini(blocked), false);
  const imageSafety = summarizeGemini({
    candidates: [{ finishReason: "IMAGE_SAFETY", content: { parts: [] } }],
  }, 200);
  assert.equal(shouldRetryGemini(imageSafety), false);
});

test("an image part stops the retry", () => {
  const summary = summarizeGemini({
    candidates: [{
      finishReason: "STOP",
      content: { parts: [{ inline_data: { mime_type: "image/jpeg", data: "abc" } }] },
    }],
  }, 200);
  assert.equal(firstImagePart({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/jpeg", data: "abc" } }] } }],
  }).data, "abc");
  assert.equal(shouldRetryGemini(summary), false);
});

test("the preview model is the documented 2.5 replacement", () => {
  assert.equal(IMAGE_MODEL, "gemini-3.1-flash-lite-image");
});
