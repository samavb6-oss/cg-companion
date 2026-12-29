import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { collectPageContext } from "../utils/page-context.ts";

test("collects article text while excluding interactive and editable content", () => {
  const { document } = parseHTML(`
    <html><head><title>Example article</title></head><body>
      <main><h1>Public headline</h1><p>Public article text.</p>
        <input value="secret-input-value">
        <textarea>private draft text</textarea>
        <select><option>private selection</option></select>
        <form><p>private form text</p></form>
        <div contenteditable="true">private rich editor text</div>
        <div contenteditable="plaintext-only">private plain editor text</div>
        <div role="textbox">private textbox text</div>
        <button>private button label</button>
        <script>private script text</script>
      </main>
    </body></html>
  `);
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  globalThis.document = document;
  globalThis.location = new URL("https://example.test/article?access_token=secret#private-fragment");

  try {
    const result = collectPageContext();
    assert.equal(result.title, "Example article");
    assert.equal(result.url, "https://example.test/article");
    assert.match(result.text, /Public headline/);
    assert.match(result.text, /Public article text/);
    assert.equal(result.text.includes("\\n"), false, "Whitespace should be normalized to single spaces.");
    for (const privateText of [
      "private draft text",
      "private selection",
      "private form text",
      "private rich editor text",
      "private plain editor text",
      "private textbox text",
      "private button label",
      "private script text",
      "secret-input-value",
    ]) {
      assert.equal(result.text.includes(privateText), false, `Unexpectedly included: ${privateText}`);
    }
    assert.equal(result.url.includes("access_token"), false);
    assert.equal(result.url.includes("private-fragment"), false);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});

test("limits extracted page text to 12,000 characters", () => {
  const { document } = parseHTML(`<html><head><title>Long page</title></head><body><p>${"A".repeat(13000)}</p></body></html>`);
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  globalThis.document = document;
  globalThis.location = new URL("https://example.test/long");
  try {
    assert.equal(collectPageContext().text.length, 12000);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});
