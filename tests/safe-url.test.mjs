import test from "node:test";
import assert from "node:assert/strict";
import { sanitizePageUrl } from "../utils/safe-url.ts";

test("removes query parameters and fragments from displayed page URLs", () => {
  assert.equal(
    sanitizePageUrl("https://example.test/article?access_token=secret&session=private#account"),
    "https://example.test/article"
  );
});

test("does not expose URL-embedded credentials", () => {
  assert.equal(
    sanitizePageUrl("https://user:password@example.test/private/path?token=secret"),
    "https://example.test/private/path"
  );
});

test("preserves the origin and pathname for ordinary URLs", () => {
  assert.equal(
    sanitizePageUrl("http://example.test:8080/news/today"),
    "http://example.test:8080/news/today"
  );
});

test("rejects non-web and malformed URLs", () => {
  assert.throws(() => sanitizePageUrl("chrome://settings"), /HTTP\(S\)/);
  assert.throws(() => sanitizePageUrl("not a URL"));
});
