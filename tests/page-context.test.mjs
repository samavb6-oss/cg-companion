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
    assert.equal(/\s{2,}/.test(result.text), false, "Whitespace should be normalized to single spaces.");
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



test("includes accessible image and chart labels without exposing image URLs", () => {
  const { document } = parseHTML([
    '<html><head><title>Visual report</title></head><body>',
    '<main><h1>Quarterly report</h1>',
    '<img alt="Revenue by quarter" src="https://images.example/chart.png?token=private">',
    '<figure><svg role="img" aria-label="Operating margin trend"><text>Q1 12% · Q2 15%</text></svg><figcaption>Operating margin improved in Q4</figcaption></figure>',
    '<canvas aria-label="Customer growth chart"></canvas>',
    '<div role="img" aria-label="Regional sales comparison"></div>',
    '<div aria-hidden="true"><img alt="Hidden private graphic"></div>',
    '<input value="private form value"></main></body></html>',
  ].join(""));
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  globalThis.document = document;
  globalThis.location = new URL("https://example.test/report");
  try {
    const result = collectPageContext();
    assert.match(result.text, /ACCESSIBLE VISUAL LABELS/);
    assert.match(result.text, /Image: Revenue by quarter/);
    assert.match(result.text, /Figure: Operating margin improved in Q4/);\n    assert.match(result.text, /Chart text: Q1 12% · Q2 15%/);
    assert.match(result.text, /Canvas: Customer growth chart/);
    assert.match(result.text, /Visual: Regional sales comparison/);
    assert.equal(result.text.includes("Hidden private graphic"), false);
    assert.equal(result.text.includes("images.example"), false);
    assert.equal(result.text.includes("token=private"), false);
    assert.equal(result.text.includes("private form value"), false);
    assert.match(result.text, /not pixel analysis/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});
