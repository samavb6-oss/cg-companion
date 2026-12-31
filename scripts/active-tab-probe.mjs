import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer";

const extensionDir = await fs.mkdtemp(path.join(os.tmpdir(), "cg-active-tab-probe-"));
const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end("<!doctype html><title>ActiveTab permission fixture</title><main>Permission probe page</main>");
});
let browser;
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Could not start activeTab fixture server.");
const fixtureUrl = `http://127.0.0.1:${address.port}/fixture`;

try {
  await fs.writeFile(path.join(extensionDir, "manifest.json"), JSON.stringify({
    manifest_version: 3,
    name: "ActiveTab isolated probe",
    version: "1.0.0",
    permissions: ["activeTab", "scripting"],
    action: { default_popup: "popup.html" },
  }));
  await fs.writeFile(path.join(extensionDir, "popup.html"), `<!doctype html><meta charset="utf-8"><title>Probe</title><pre id="result">Waiting</pre><script src="popup.js"></script>`);
  await fs.writeFile(path.join(extensionDir, "popup.js"), `
    (async () => {
      const result = document.querySelector("#result");
      try {
        const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        const tab = tabs[0];
        if (!tab?.id) throw new Error("No active tab ID returned.");
        const [injected] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => ({ title: document.title, body: document.body.innerText })
        });
        result.textContent = JSON.stringify({ ok: true, title: injected.result.title, body: injected.result.body });
      } catch (error) {
        result.textContent = JSON.stringify({ ok: false, error: error.message });
      }
    })();
  `);

  browser = await puppeteer.launch({
    headless: false,
    enableExtensions: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();
  await page.goto(fixtureUrl, { waitUntil: "domcontentloaded" });
  await page.bringToFront();
  await page.waitForFunction(() => document.visibilityState === "visible" && document.hasFocus());

  const extension = await browser.installExtension(extensionDir);
  const popupTargetPromise = browser.waitForTarget(
    (target) => target.type() === "page" && target.url() === `chrome-extension://${extension.id}/popup.html`,
    { timeout: 15000 },
  );
  await extension.triggerAction(page);
  const popupTarget = await popupTargetPromise;
  const popup = await popupTarget.asPage();
  await popup.waitForFunction(() => {
    const value = document.querySelector("#result")?.textContent || "";
    return value !== "Waiting";
  }, { timeout: 10000 });
  const result = await popup.$eval("#result", (node) => JSON.parse(node.textContent || "{}"));
  console.log("Isolated activeTab probe:", JSON.stringify(result));
  assert.equal(result.ok, true, "A toolbar action should grant activeTab access to its target page.");
  assert.equal(result.title, "ActiveTab permission fixture");
  assert.match(result.body, /Permission probe page/);
  console.log("PASS: isolated Puppeteer action grants activeTab and scripting access.");
} finally {
  try {
    if (browser) await browser.close();
  } finally {
    try {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    } finally {
      await fs.rm(extensionDir, { recursive: true, force: true });
    }
  }
}
