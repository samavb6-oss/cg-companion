import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
        <div role="button">private custom button label</div>
        <div inert>private inert content</div>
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
      "private custom button label",
      "private inert content",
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

test("excludes content hidden by live CSS styles", () => {
  const { document } = parseHTML(`
    <html><head><title>CSS visibility test</title></head><body>
      <main>
        <input value="private input before hidden nodes">
        <p>Visible text remains available.</p>
        <div class="css-display-none">
          DISPLAY_NONE_SENTINEL
          <img alt="CSS hidden image label">
          <svg aria-label="CSS hidden SVG label"></svg>
        </div>
        <section class="css-visibility-hidden">
          <p>VISIBILITY_HIDDEN_SENTINEL</p>
          <img alt="Visibility hidden image label">
        </section>
        <div class="css-content-hidden">
          CONTENT_VISIBILITY_HIDDEN_SENTINEL
          <canvas aria-label="Content hidden canvas label"></canvas>
        </div>
        <div class="css-opacity-zero">
          OPACITY_ZERO_SENTINEL
          <img alt="Transparent image label">
        </div>
        <figure><figcaption>Visible caption text <span class="css-display-none">CSS_HIDDEN_CAPTION_SENTINEL</span></figcaption><svg><text>Visible SVG text <tspan class="css-display-none">CSS_HIDDEN_SVG_TEXT_SENTINEL</tspan></text></svg></figure>
      </main>
    </body></html>
  `);
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  const previousWindow = globalThis.window;
  globalThis.document = document;
  globalThis.location = new URL("https://example.test/css-visibility");
  globalThis.window = {
    getComputedStyle(element) {
      let current = element;
      let display = "block";
      let visibility = "visible";
      let contentVisibility = "visible";
      let opacity = "1";
      while (current) {
        if (current.classList?.contains("css-display-none")) display = "none";
        if (current.classList?.contains("css-visibility-hidden")) visibility = "hidden";
        if (current.classList?.contains("css-content-hidden")) contentVisibility = "hidden";
        if (current.classList?.contains("css-opacity-zero")) opacity = "0";
        current = current.parentElement;
      }
      return { display, visibility, contentVisibility, opacity };
    },
  };
  try {
    const result = collectPageContext();
    assert.match(result.text, /Visible text remains available/);
    assert.match(result.text, /SVG text: Visible SVG text/);
    for (const sentinel of [
      "DISPLAY_NONE_SENTINEL",
      "VISIBILITY_HIDDEN_SENTINEL",
      "CONTENT_VISIBILITY_HIDDEN_SENTINEL",
      "CSS hidden image label",
      "CSS hidden SVG label",
      "Visibility hidden image label",
      "Content hidden canvas label",
      "OPACITY_ZERO_SENTINEL",
      "Transparent image label",
      "CSS_HIDDEN_CAPTION_SENTINEL",
      "CSS_HIDDEN_SVG_TEXT_SENTINEL",
    ]) {
      assert.equal(result.text.includes(sentinel), false, `Unexpectedly included CSS-hidden text: ${sentinel}`);
    }
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("includes accessible image and visual labels without exposing image URLs", () => {
  const { document } = parseHTML([
    '<html><head><title>Visual report</title></head><body>',
    '<main><h1>Quarterly report</h1>',
    '<img alt="Revenue by quarter" src="https://images.example/chart.png?token=private">',
    '<figure><svg role="img" aria-label="Operating margin trend"><text>Q1 12% · Q2 15%</text></svg><figcaption>Operating margin improved in Q4 <button>Private caption action label</button><span contenteditable="true">Private caption editor</span><span hidden>Private hidden caption</span></figcaption></figure>',
    '<canvas aria-label="Customer growth chart"></canvas>',
    '<div role="img" aria-label="Regional sales comparison"></div>',
    '<div aria-hidden="true"><img alt="Hidden private graphic"></div>',
    '<form><img alt="Private form graphic"><figure><figcaption>Private form caption</figcaption></figure><svg aria-label="Private form chart"></svg></form>',
    '<div contenteditable="true"><svg aria-label="Private editor chart"><text>Private editor SVG text</text></svg><img alt="Private editor image"></div>',
    '<div role="textbox"><canvas aria-label="Private textbox canvas"></canvas></div>',
    '<div role="button"><svg aria-label="Private button icon"></svg></div>',
    '<div inert><img alt="Private inert image"></div>',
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
    assert.match(result.text, /Figure: Operating margin improved in Q4/);
    assert.match(result.text, /SVG text: Q1 12% · Q2 15%/);
    assert.match(result.text, /Canvas: Customer growth chart/);
    assert.match(result.text, /Visual: Regional sales comparison/);
    for (const privateLabel of [
      "Hidden private graphic",
      "Private form graphic",
      "Private form caption",
      "Private caption action label",
      "Private caption editor",
      "Private hidden caption",
      "Private form chart",
      "Private editor chart",
      "Private editor SVG text",
      "Private editor image",
      "Private textbox canvas",
      "Private button icon",
      "Private inert image",
      "private form value",
    ]) {
      assert.equal(result.text.includes(privateLabel), false, `Unexpectedly included: ${privateLabel}`);
    }
    assert.equal(result.text.includes("images.example"), false);
    assert.equal(result.text.includes("token=private"), false);
    assert.match(result.text, /not pixel analysis/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});


test("floating panel blocks form and financial page actions", () => {
  const popupSource = readFileSync(new URL("../entrypoints/popup/main.ts", import.meta.url), "utf8");
  assert.match(popupSource, /const restrictedActionPattern/);
  assert.match(popupSource, /const restrictedPagePattern/);
  assert.match(popupSource, /Boolean\(element\.closest\("form"\)\)/);
  assert.match(popupSource, /restrictedPagePattern\.test\(pageContext\)/);
  assert.match(popupSource, /if \(isRestrictedActionTarget\(selectedElement\)\)/);
  assert.match(popupSource, /isRestrictedActionTarget\(target\)/);
  assert.match(popupSource, /selectedElement && isRestrictedActionTarget\(selectedElement\)/);
  assert.match(popupSource, /\["text", "email", "search", "url", "tel"\]/);
  assert.doesNotMatch(popupSource, /\["text", "email", "search", "url", "tel", "number"\]/);
  assert.match(popupSource, /selectionOverlay\.style\.cssText = "position:fixed;inset:0;z-index:2147483647;/);
});

test("floating panel page reader applies the full privacy exclusion set", () => {
  const popupSource = readFileSync(new URL("../entrypoints/popup/main.ts", import.meta.url), "utf8");
  const start = popupSource.indexOf('read.addEventListener("click"');
  const end = popupSource.indexOf('copy.addEventListener("click"', start);
  assert.notEqual(start, -1, "Floating panel page reader should exist.");
  assert.notEqual(end, -1, "Floating panel copy action should follow the reader.");
  const reader = popupSource.slice(start, end);
  assert.match(reader, /window\.getComputedStyle\(element\)/, "Floating panel reader should exclude CSS-hidden content.");
  assert.match(reader, /style\.opacity === "0"/, "Floating panel reader should exclude fully transparent content.");
  for (const selector of [
    "[role='button']",
    "[role='textbox']",
    "[inert]",
    "[aria-hidden='true']",
    "[hidden]",
    "[contenteditable]:not([contenteditable='false'])",
  ]) {
    assert.ok(reader.includes(selector), `Floating panel reader is missing privacy exclusion: ${selector}`);
  }
});
