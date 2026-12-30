import assert from "node:assert/strict";
import test from "node:test";
import {
  createOnDeviceSpeechOptions,
  isValidSpeechLanguageTag,
} from "../utils/local-speech.ts";

test("accepts common BCP 47 language tags", () => {
  assert.equal(isValidSpeechLanguageTag("en-IN"), true);
  assert.equal(isValidSpeechLanguageTag("en-US"), true);
  assert.equal(isValidSpeechLanguageTag("hi-IN"), true);
});

test("rejects empty and malformed language tags", () => {
  for (const value of ["", " ", "en_", "english", "en--IN", "123"]) {
    assert.equal(isValidSpeechLanguageTag(value), false, value);
  }
});

test("always requests on-device dictation and never remote recognition", () => {
  assert.deepEqual(createOnDeviceSpeechOptions("en-IN"), {
    langs: ["en-IN"],
    processLocally: true,
    quality: "dictation",
  });
  assert.throws(() => createOnDeviceSpeechOptions("invalid_tag"), /language tag/);
});
