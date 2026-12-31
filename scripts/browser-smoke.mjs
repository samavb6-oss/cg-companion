import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath = process.env.CG_EXTENSION_PATH
  ? path.resolve(process.env.CG_EXTENSION_PATH)
  : path.join(root, ".output", "chrome-mv3");
const directPopupMode = process.env.CG_BROWSER_DIRECT_POPUP === "1";
const fixture = `<!doctype html>
<html><head><title>CG Companion smoke test</title>
<style>html,body{margin:0;background:linear-gradient(to bottom,rgb(250,0,200) 0 900px,rgb(0,180,0) 900px 1350px,rgb(0,0,250) 1350px 1800px);min-height:1800px}#capture-fixed-header{position:fixed;top:0;left:0;right:0;height:36px;background:rgb(255,0,0);z-index:99999}</style></head>
<body>
  <div id="capture-fixed-header">Fixed header should not appear in stitched capture</div>
  <main>
    <h1>Browser integration fixture</h1>
    <p id="public-copy">This ordinary article text should be readable by CG Companion.</p>
    <button id="safe-action" type="button" onclick="window.fixtureActionCount = (window.fixtureActionCount || 0) + 1">Confirm click target</button>
    <button id="other-action" type="button" onclick="window.otherActionCount = (window.otherActionCount || 0) + 1">Other action</button>
    <section id="ordinary-type-fixture">
      <label>Type target <input id="type-target" type="text" value="ORIGINAL" oninput="window.typeInputCount = (window.typeInputCount || 0) + 1"></label>
      <label>Ordinary textarea <textarea>ORDINARY_TEXTAREA_FIXTURE</textarea></label>
    </section>
    <form id="blocked-form" onsubmit="window.typeFormSubmitted = (window.typeFormSubmitted || 0) + 1; return false;">
      <label>Private test field <input value="DO_NOT_COLLECT_INPUT_VALUE"></label>
      <textarea>DO_NOT_COLLECT_TEXTAREA_VALUE</textarea>
      <button id="form-action" type="button" onclick="window.formActionCount = (window.formActionCount || 0) + 1">Form action</button>
    </form>
    <div contenteditable="true">DO_NOT_COLLECT_EDITABLE_VALUE</div>
  </main>
  <script>document.body.dataset.fixtureScript = "DO_NOT_COLLECT_SCRIPT_VALUE";</script>
</body></html>`;

const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(fixture);
});

async function openExtensionPopup(browser, page, extension) {
  if (directPopupMode) {
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${extension.id}/popup.html`, { waitUntil: "domcontentloaded" });
    return popup;
  }
  const targetPromise = browser.waitForTarget(
    (target) => target.type() === "page"
      && target.url().startsWith(`chrome-extension://${extension.id}/popup.html`),
    { timeout: 20000 },
  );
  await page.triggerExtensionAction(extension);
  return (await targetPromise).asPage();
}

async function waitForNewPage(
  browser,
  previousPages,
  previousTargets,
  previousBlankPages,
  previousBlankTargets,
  matchesUrl,
  timeoutMs = 10000,
) {
  const deadline = Date.now() + timeoutMs;
  let lastSnapshot = [];
  while (Date.now() < deadline) {
    for (const candidate of await browser.pages()) {
      const existedBefore = previousPages.has(candidate);
      const wasBlankBefore = previousBlankPages.has(candidate);
      if (existedBefore && !wasBlankBefore) continue;
      const url = candidate.url();
      // Vivaldi may navigate a pre-existing blank tab instead of creating a
      // new page object. Accept that tab only after it reaches the expected
      // fixture origin; the caller still checks the exact final URL.
      if (matchesUrl(url) && (!existedBefore || wasBlankBefore)) return candidate;
      if (!existedBefore && (url === "about:blank" || url === "nullblank")) return candidate;
    }

    // Some Chromium forks expose extension-opened tabs as CDP targets before
    // they appear in Browser.pages(). Inspect all page targets as a fallback.
    const pageTargets = browser.targets().filter((target) => target.type() === "page");
    lastSnapshot = pageTargets.map((target) => {
      let url = "";
      try { url = target.url(); } catch {}
      const existedBefore = previousTargets.has(target);
      const wasBlankBefore = previousBlankTargets.has(target);
      return {
        url: url ? (() => {
          try {
            const parsed = new URL(url);
            return parsed.origin + parsed.pathname;
          } catch { return "unavailable"; }
        })() : "blank",
        matchesExpectedUrl: matchesUrl(url),
        existedBefore,
        wasBlankBefore,
        eligibleAsNewTab: (!existedBefore || wasBlankBefore),
      };
    });
    for (const target of pageTargets) {
      const existedBefore = previousTargets.has(target);
      const wasBlankBefore = previousBlankTargets.has(target);
      if (existedBefore && !wasBlankBefore) continue;
      let url = "";
      try { url = target.url(); } catch {}
      if (matchesUrl(url) && (!existedBefore || wasBlankBefore)) {
        // Some Chromium forks expose newly opened tabs through a non-default
        // browser context; resolve the page from that target's own context.
        const contextPages = await target.browserContext().pages().catch(() => []);
        const candidate = contextPages.find((item) => item.target() === target) || await target.page();
        if (candidate && !candidate.isClosed()) return candidate;
        // If this browser exposes only the CDP target, return it so the caller
        // can verify its exact URL and loaded document through a CDP session.
        return target;
      }
      if (!existedBefore && (url === "about:blank" || url === "nullblank")) {
        const candidate = await target.page();
        if (candidate && !candidate.isClosed()) return candidate;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    "Timed out waiting for the newly opened browser tab. " +
    "Visible page targets (URL query and fragment omitted): " +
    JSON.stringify(lastSnapshot),
  );
}

let browser;
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Could not start local fixture server.");
const fixtureUrl = `http://127.0.0.1:${address.port}/article?session=PRIVATE_QUERY_VALUE#private-fragment`;

try {
  const executablePath = process.env.CG_BROWSER_EXECUTABLE_PATH;
  console.log(
    "Starting " + (executablePath || "Puppeteer's bundled Chromium")
    + " with extension support.",
  );
  const isVivaldi = executablePath?.toLowerCase().includes("vivaldi") ?? false;
  browser = await puppeteer.launch({
    headless: false,
    // Vivaldi's extension screenshot API captures the native window viewport;
    // other browsers retain Puppeteer's 800x600 fixture viewport for stable tests.
    ...(isVivaldi ? { defaultViewport: null } : {}),
    enableExtensions: true,
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });

  const page = await browser.newPage();
  await page.goto(fixtureUrl, { waitUntil: "domcontentloaded" });
  await page.bringToFront();
  await page.waitForFunction(() => document.visibilityState === "visible" && document.hasFocus());
  console.log(`Loaded and focused fixture page: ${page.url()}`);
  console.log("Fixture tab focus verified before invoking the extension.");

  // Vivaldi diagnostic control: verify a plain page-level native anchor can
  // open the same destination before the extension injects its shadow-DOM UI.
  // This separates browser/Puppeteer new-tab behavior from the companion link.
  if (process.env.CG_BROWSER_EXECUTABLE_PATH?.toLowerCase().includes("vivaldi")) {
    const baselineUrl = `${new URL(fixtureUrl).origin}/baseline?source=plain-anchor`;
    await page.evaluate((url) => {
      const link = document.createElement("a");
      link.id = "cg-native-anchor-baseline";
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Vivaldi native anchor baseline";
      link.style.cssText = "position:fixed;top:8px;left:8px;z-index:2147483647;background:white;color:black;padding:8px;";
      document.body.append(link);
    }, baselineUrl);
    const baselinePoint = await page.$eval("#cg-native-anchor-baseline", (link) => {
      const rect = link.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    const baselinePages = new Set(await browser.pages());
    const baselineTargets = new Set(browser.targets().filter((target) => target.type() === "page"));
    const baselineBlankPages = new Set(
      [...baselinePages].filter((candidate) => ["about:blank", "nullblank"].includes(candidate.url())),
    );
    const baselineBlankTargets = new Set(
      [...baselineTargets].filter((target) => {
        if (target.type() !== "page") return false;
        let url = "";
        try { url = target.url(); } catch {}
        return url === "about:blank" || url === "nullblank";
      }),
    );
    await page.mouse.click(baselinePoint.x, baselinePoint.y);
    // Vivaldi can expose a successfully navigated tab as a CDP target
    // without returning a Puppeteer Page object. For this baseline control,
    // assert the exact destination at the target level; the extension flow
    // below still requires a usable page and checks the exact final URL.
    const baselineTarget = await browser.waitForTarget(
      (target) => target.type() === "page" && target.url() === baselineUrl,
      { timeout: 10000 },
    );
    assert.equal(baselineTarget.url(), baselineUrl);
    // The native-anchor control creates a second ordinary webpage. Close it
    // before testing the extension action so getActiveTab() selects the
    // original fixture rather than this newer baseline tab.
    const baselinePage = await baselineTarget.page();
    if (baselinePage && !baselinePage.isClosed()) await baselinePage.close();
    await page.bringToFront();
    await page.waitForFunction(() => document.visibilityState === "visible" && document.hasFocus());
    await page.evaluate(() => document.getElementById("cg-native-anchor-baseline")?.remove());
    await page.bringToFront();
    await page.waitForFunction(() => document.visibilityState === "visible" && document.hasFocus());
    console.log("PASS: Vivaldi native page-level anchor opens the exact fixture URL in a new tab.");
  }

  const extension = await browser.installExtension(extensionPath);
  assert.ok(extension.id, "Chromium should install the unpacked extension.");
  console.log(`Installed ${extension.name} (${extension.id}); browser ${browser.version()}.`);

  console.log("Opening the extension popup on the fixture tab.");
  let popup = await openExtensionPopup(browser, page, extension);
  console.log(`Popup target opened: ${popup.url()}`);
  await popup.waitForSelector("#read");
  console.log("Popup UI is ready.");
  console.log(`Chromium version: ${await browser.version()}`);

  const tabDiagnostics = await popup.evaluate(async () => {
    const summarize = (tabs) => tabs.map((tab) => ({
      hasId: Boolean(tab.id),
      active: Boolean(tab.active),
      protocol: tab.url ? (() => {
        try { return new URL(tab.url).protocol; } catch { return "invalid"; }
      })() : "unavailable",
      hasTitle: Boolean(tab.title),
    }));
    return {
      currentWindow: summarize(await chrome.tabs.query({ active: true, currentWindow: true })),
      lastFocusedWindow: summarize(await chrome.tabs.query({ active: true, lastFocusedWindow: true })),
      allWindows: summarize(await chrome.tabs.query({ active: true })),
      allTabs: summarize(await chrome.tabs.query({})),
    };
  });
  console.log("Privacy-safe active-tab diagnostics:", JSON.stringify(tabDiagnostics));

  const permissionProbe = await popup.evaluate(async () => {
    const candidates = await chrome.tabs.query({});
    const ordered = [...candidates].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    const attempts = [];
    for (const candidate of ordered) {
      if (!candidate.id || candidate.url?.startsWith(chrome.runtime.getURL(""))) continue;
      const result = await new Promise((resolve) => {
        chrome.scripting.executeScript({
          target: { tabId: candidate.id },
          func: () => ({ protocol: location.protocol, isFixture: document.title === "CG Companion smoke test" }),
        }, (injected) => {
          const error = chrome.runtime.lastError?.message || "";
          resolve({
            injectionSucceeded: !error,
            errorMessage: error.replace(/https?:\/\/[^\s"'<>]+/g, "<redacted-url>").slice(0, 240),
            isFixture: injected?.[0]?.result?.isFixture === true,
            protocol: injected?.[0]?.result?.protocol || "unavailable",
          });
        });
      });
      attempts.push({
        active: Boolean(candidate.active),
        hasUrl: Boolean(candidate.url),
        lastAccessed: Number(candidate.lastAccessed || 0),
        ...result,
      });
      if (result.isFixture) return { tabCount: candidates.length, attempts };
    }
    return { tabCount: candidates.length, attempts };
  });
  console.log("Privacy-safe active-tab permission probe:", JSON.stringify(permissionProbe));


  // The handoff opens only a blank ChatGPT page. It must not encode page
  // context in the URL or trigger a prompt submission.
  const chatgptTargetPromise = browser.waitForTarget(
    (target) => target.type() === "page" && target.url().startsWith("https://chatgpt.com/"),
    { timeout: 10000 },
  );
  await popup.click("#open-chatgpt");
  const chatgptTarget = await chatgptTargetPromise;
  const chatgptPage = await chatgptTarget.asPage();
  // The target-created event can fire while the new tab still reports
  // about:blank. Wait for the browser to commit the requested navigation
  // before asserting the final URL.
  await chatgptPage.waitForFunction(
    () => location.href === "https://chatgpt.com/",
    { timeout: 15000 },
  );
  assert.equal(chatgptPage.url(), "https://chatgpt.com/");
  // Opening a new active tab closes a real browser-action popup, so
  // the popup frame is no longer available for a status-text assertion here.
  // The exact blank destination above verifies that no page context was
  // encoded into the handoff URL.
  await chatgptPage.close();
  // Direct-popup compatibility mode opens the popup as a normal tab. Close
  // that test tab to match the real browser-action popup's dismissal.
  if (directPopupMode && !popup.isClosed()) await popup.close();
  await page.bringToFront();
  await page.waitForFunction(() => document.visibilityState === "visible" && document.hasFocus());
  // The real browser-action popup was dismissed when ChatGPT opened.
  // Reopen it on the fixture tab before continuing the remaining smoke tests.
  popup = await openExtensionPopup(browser, page, extension);
  await popup.waitForSelector("#read");
  console.log("PASS: explicit ChatGPT handoff opens a blank URL with no page context or prompt submission.");

  // Verify the combined handoff copies filtered page context before opening
  // ChatGPT. Mock only the clipboard boundary; the page read and tab creation
  // still run through the real extension code in the browser.
  let copiedContext = "";
  await popup.exposeFunction("__cgCaptureClipboard", (value) => { copiedContext = String(value); });
  await popup.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (value) => window.__cgCaptureClipboard(value) },
    });
  });
  const handoffTargetPromise = browser.waitForTarget(
    (target) => target.type() === "page" && target.url().startsWith("https://chatgpt.com/"),
    { timeout: 10000 },
  );
  await popup.click("#handoff-chatgpt");
  const handoffTarget = await handoffTargetPromise;
  const handoffPage = await handoffTarget.asPage();
  await handoffPage.waitForFunction(() => location.href === "https://chatgpt.com/", { timeout: 15000 });
  assert.ok(copiedContext.includes("Browser integration fixture"));
  assert.ok(copiedContext.includes("This ordinary article text should be readable by CG Companion."));
  assert.ok(!copiedContext.includes("DO_NOT_COLLECT_INPUT_VALUE"));
  assert.ok(!copiedContext.includes("DO_NOT_COLLECT_TEXTAREA_VALUE"));
  assert.ok(!copiedContext.includes("PRIVATE_QUERY_VALUE"));
  assert.equal(handoffPage.url(), "https://chatgpt.com/");
  await handoffPage.close();
  // Match native browser-action behavior: its popup closes when a new tab opens.
  if (directPopupMode && !popup.isClosed()) await popup.close();
  await page.bringToFront();
  await page.waitForFunction(() => document.visibilityState === "visible" && document.hasFocus());
  popup = await openExtensionPopup(browser, page, extension);
  await popup.waitForSelector("#read");
  console.log("PASS: one-click handoff copies filtered page context and opens ChatGPT without auto-submitting it.");

  await popup.click("#read");
  await popup.waitForFunction(() => {
    const context = document.querySelector("#context");
    const status = document.querySelector("#status")?.textContent || "";
    return Boolean(context && !context.hidden) || /could not|open a regular|cannot be accessed|did not return/i.test(status);
  }, { timeout: 10000 });
  const readState = await popup.evaluate(() => ({
    visible: !document.querySelector("#context")?.hidden,
    context: document.querySelector("#context")?.textContent || "",
    status: document.querySelector("#status")?.textContent || "",
  }));
  if (!readState.visible || !readState.context.includes("ordinary article text")) {
    throw new Error("Page read smoke test failed: " + readState.status);
  }
  const popupContext = await popup.$eval("#context", (node) => node.textContent || "");
  assert.ok(popupContext.includes("Browser integration fixture"));
  assert.ok(popupContext.includes("http://127.0.0.1:"));
  assert.ok(!popupContext.includes("PRIVATE_QUERY_VALUE"));
  assert.ok(!popupContext.includes("private-fragment"));
  assert.ok(!popupContext.includes("DO_NOT_COLLECT_INPUT_VALUE"));
  assert.ok(!popupContext.includes("DO_NOT_COLLECT_TEXTAREA_VALUE"));
  assert.ok(!popupContext.includes("DO_NOT_COLLECT_EDITABLE_VALUE"));
  assert.ok(!popupContext.includes("DO_NOT_COLLECT_SCRIPT_VALUE"));
  console.log("PASS: popup reads the active page and filters private interactive content.");

  // Observe the extension popup's outbound web requests while voice
  // features are active. Blob URLs and extension-internal resources are
  // intentionally excluded; any HTTP(S) request is a network boundary event.
  const voiceNetworkRequests = [];
  popup.on("request", (request) => {
    try {
      const url = new URL(request.url());
      if (url.protocol === "http:" || url.protocol === "https:") {
        voiceNetworkRequests.push(url.origin + url.pathname);
      }
    } catch {
      // Non-web schemes (for example chrome-extension: and blob:) are local.
    }
  });

  await popup.click("#start-recording");
  await popup.waitForFunction(
    () => /Microphone is active/.test(document.querySelector("#voice-status")?.textContent || ""),
    { timeout: 10000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  await popup.click("#stop-recording");
  await popup.waitForFunction(
    () => /Recording ready/.test(document.querySelector("#voice-status")?.textContent || ""),
    { timeout: 10000 },
  );
  const recordedAudio = await popup.evaluate(async () => {
    const preview = document.querySelector("#audio-preview");
    const blob = preview?.src ? await fetch(preview.src).then((response) => response.blob()) : null;
    return {
      previewVisible: Boolean(preview && !preview.hidden),
      saveEnabled: !document.querySelector("#save-recording")?.disabled,
      mimeType: blob?.type || "",
      size: blob?.size || 0,
    };
  });
  assert.ok(recordedAudio.previewVisible && recordedAudio.saveEnabled && recordedAudio.size > 0);
  assert.ok(recordedAudio.mimeType.startsWith("audio/"));
  assert.deepEqual(
    voiceNetworkRequests,
    [],
    "Microphone recording must not trigger outbound HTTP(S) requests from the extension popup.",
  );
  console.log(`PASS: popup records microphone audio locally (${recordedAudio.mimeType}, ${recordedAudio.size} bytes); no outbound HTTP(S) requests.`);

  await popup.evaluate(() => {
    class MockLocalRecognition {
      constructor() { this.processLocally = false; }
      start() {
        window.__cgSpeechProcessLocally = this.processLocally;
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript: "local dictation verified" } }],
        });
      }
      stop() { this.onend?.(); }
    }
    MockLocalRecognition.available = async (options) => {
      window.__cgSpeechOptions = options;
      return "available";
    };
    MockLocalRecognition.install = async () => true;
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: MockLocalRecognition });
  });
  await popup.click("#start-dictation");
  await popup.waitForFunction(() => document.querySelector("#transcript-output")?.value.includes("local dictation verified"));
  const localDictation = await popup.evaluate(() => ({
    transcript: document.querySelector("#transcript-output")?.value || "",
    status: document.querySelector("#dictation-status")?.textContent || "",
    requestedLocal: window.__cgSpeechOptions?.processLocally,
    recognitionLocal: window.__cgSpeechProcessLocally,
  }));
  assert.ok(localDictation.transcript.includes("local dictation verified"));
  assert.equal(localDictation.requestedLocal, true);
  assert.equal(localDictation.recognitionLocal, true);
  assert.deepEqual(
    voiceNetworkRequests,
    [],
    "Local-only dictation must not trigger outbound HTTP(S) requests from the extension popup.",
  );
  await popup.click("#stop-dictation");
  await popup.waitForFunction(() => /Dictation stopped/.test(document.querySelector("#dictation-status")?.textContent || ""));
  console.log("PASS: dictation enforces processLocally=true, renders transcript text and stops cleanly (mocked recognition engine).");

  await popup.click("#attach");
  try {
    // Keep the tab-based popup alive until its asynchronous scripting call
    // has injected the companion. Closing it immediately can cancel the
    // in-flight extension context in Vivaldi.
    await page.waitForFunction(() => Boolean(document.getElementById("cg-companion-root")), { timeout: 10000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      rootPresent: Boolean(document.getElementById("cg-companion-root")),
      bodyText: (document.body?.innerText || "").slice(0, 500),
      activeElement: document.activeElement?.tagName || "",
    }));
    const popupDiagnostic = directPopupMode && popup.isClosed()
      ? { closedAfterAttachAction: true }
      : await popup.evaluate(() => ({
        status: document.querySelector("#status")?.textContent || "",
        pageUrl: location.origin + location.pathname,
        readyState: document.readyState,
      })).catch((popupError) => ({ error: String(popupError).slice(0, 240) }));
    throw new Error(`Floating companion did not attach after popup action: ${JSON.stringify({ page: diagnostic, popup: popupDiagnostic })}`, { cause: error });
  }
  if (directPopupMode && !popup.isClosed()) {
    await popup.close();
    await page.bringToFront();
  }
  console.log("PASS: popup adds the floating companion to the active page.");

  await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    const buttons = Array.from(root?.shadowRoot?.querySelectorAll("button") ?? []);
    const readButton = buttons.find((button) => button.textContent?.trim() === "Read page");
    if (!readButton) throw new Error("Floating panel Read page button was not found.");
    readButton.click();
  });
  await page.waitForFunction(() => {
    const root = document.getElementById("cg-companion-root");
    return Boolean(root?.shadowRoot?.querySelector("#cg-page-output")?.textContent?.includes("ordinary article text"));
  });
  const panelText = await page.evaluate(() => document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-page-output")?.textContent || "");
  assert.ok(panelText.includes("ordinary article text"));
  assert.ok(!panelText.includes("DO_NOT_COLLECT_INPUT_VALUE"));
  assert.ok(!panelText.includes("DO_NOT_COLLECT_EDITABLE_VALUE"));
  console.log("PASS: floating panel reads page text without collecting form or editable values.");

  const speechState = await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    const buttons = Array.from(root?.shadowRoot?.querySelectorAll("button") ?? []);
    const speak = buttons.find((button) => button.textContent?.trim() === "Read aloud");
    const stop = buttons.find((button) => button.textContent?.trim() === "Stop voice");
    const status = root?.shadowRoot?.querySelector(".status");
    if (!speak || !stop || !status) throw new Error("Speech controls were not found.");
    speak.click();
    const afterStart = status.textContent || "";
    stop.click();
    return { afterStart, afterStop: status.textContent || "" };
  });
  assert.ok(speechState.afterStart.includes("Voice playback queued locally"));
  assert.equal(speechState.afterStop, "Voice stopped.");
  console.log("PASS: floating panel starts native speech output and stops it on request.");

  await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    root?.shadowRoot?.querySelector("#cg-scroll-down")?.click();
  });
  await page.waitForFunction(() => window.scrollY > 0, { timeout: 5000 });
  await page.evaluate(() => {
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-scroll-top")?.click();
  });
  await page.waitForFunction(() => window.scrollY === 0, { timeout: 5000 });
  console.log("PASS: user-controlled scroll down and return-to-top actions work.");

  await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    root?.shadowRoot?.querySelector("#cg-select-target")?.click();
  });
  await page.focus("#other-action");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => window.otherActionCount || 0), 0);
  console.log("PASS: Enter activation is blocked while target selection is active.");
  const safeActionPoint = await page.$eval("#safe-action", (element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(safeActionPoint.x, safeActionPoint.y);
  await page.waitForFunction(() =>
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-action-preview")?.textContent?.includes("Selected target: <button>")
  );
  assert.equal(await page.evaluate(() => window.fixtureActionCount || 0), 0);
  await page.evaluate(() => {
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-arm-click")?.click();
  });
  await page.focus("#other-action");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => window.otherActionCount || 0), 0);
  await page.focus("#safe-action");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  assert.equal(await page.evaluate(() => window.fixtureActionCount || 0), 0);
  console.log("PASS: keyboard activation of both other controls and the selected target is blocked while click is armed.");
  await page.mouse.click(safeActionPoint.x, safeActionPoint.y);
  await page.waitForFunction(() => window.fixtureActionCount === 1);
  const actionStatus = await page.evaluate(() =>
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector(".status")?.textContent || ""
  );
  assert.ok(actionStatus.includes("Click confirmed"));
  console.log("PASS: first page click is blocked; the selected target receives a real click only after arming and a second click.");

  await page.evaluate(() => {
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-select-target")?.click();
  });
  const typeTargetPoint = await page.$eval("#type-target", (element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(typeTargetPoint.x, typeTargetPoint.y);
  await page.waitForFunction(() =>
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-action-preview")?.textContent?.includes("Selected target: <input>")
  );
  assert.equal(await page.$eval("#type-target", (element) => element.value), "ORIGINAL");
  assert.equal(await page.evaluate(() => window.typeInputCount || 0), 0);
  await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    const entry = root?.shadowRoot?.querySelector("#cg-type-text");
    if (!entry) throw new Error("Text entry control was not found.");
    entry.value = "CG typed text";
    entry.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(await page.$eval("#cg-companion-root", (host) => host.shadowRoot.querySelector("#cg-arm-typing").disabled), false);
  await page.evaluate(() => {
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-arm-typing")?.click();
  });
  await page.evaluate(() => {
    window.__cgTypeActionEvents = [];
    for (const eventName of ["pointerdown", "mousedown", "mouseup", "click", "focus", "input", "change"]) {
      document.querySelector("#type-target")?.addEventListener(eventName, (event) => {
        window.__cgTypeActionEvents.push({ type: event.type, target: event.target?.id || event.target?.tagName });
      }, true);
    }
  });
  await page.focus("#type-target");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  assert.equal(await page.$eval("#type-target", (element) => element.value), "ORIGINAL");
  assert.equal(await page.evaluate(() => window.typeInputCount || 0), 0);
  console.log("PASS: Enter and Space cannot confirm armed text replacement.");
  await page.mouse.click(typeTargetPoint.x, typeTargetPoint.y);
  try {
    await page.waitForFunction(() => document.querySelector("#type-target")?.value === "CG typed text", { timeout: 10000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => {
      const root = document.getElementById("cg-companion-root");
      const shadow = root?.shadowRoot;
      const field = document.querySelector("#type-target");
      return {
        value: field?.value,
        activeElement: document.activeElement?.id || document.activeElement?.tagName,
        status: shadow?.querySelector(".status")?.textContent,
        preview: shadow?.querySelector("#cg-action-preview")?.textContent,
        typingArmedButtonDisabled: shadow?.querySelector("#cg-arm-typing")?.disabled,
        typingInputDisabled: shadow?.querySelector("#cg-type-text")?.disabled,
        events: window.__cgTypeActionEvents || [],
        page: { hostname: location.hostname, pathname: location.pathname, title: document.title },
      };
    });
    throw new Error(`Standalone text-field action did not complete. Diagnostic: ${JSON.stringify(diagnostic)}. Original: ${error.message}`);
  }
  assert.equal(await page.evaluate(() => window.typeInputCount || 0), 1);
  const typingStatus = await page.evaluate(() =>
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector(".status")?.textContent || ""
  );
  assert.ok(typingStatus.includes("Text entered. The form was not submitted."));
  console.log("PASS: ordinary standalone text field is replaced only after arming and a second click.");

  // Form controls remain blocked even when their labels look harmless.
  await page.evaluate(() => {
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-select-target")?.click();
  });
  const formActionPoint = await page.$eval("#form-action", (element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(formActionPoint.x, formActionPoint.y);
  try {
    await page.waitForFunction(() =>
      document.getElementById("cg-companion-root")?.shadowRoot?.querySelector(".status")?.textContent?.includes("Blocked: this target is inside a form")
    , { timeout: 10000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => {
      const root = document.getElementById("cg-companion-root");
      const shadow = root?.shadowRoot;
      const status = shadow?.querySelector(".status")?.textContent || "";
      const preview = shadow?.querySelector("#cg-action-preview")?.textContent || "";
      const form = document.querySelector("#blocked-form");
      const button = document.querySelector("#form-action");
      const rect = button?.getBoundingClientRect();
      return {
        status,
        preview,
        selectedTarget: preview.match(/Selected target: ([^\\n]+)/)?.[1] || "",
        formContainsButton: Boolean(form && button && form.contains(button)),
        pointElement: rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.outerHTML?.slice(0, 240) : "",
        formActionCount: window.formActionCount || 0,
        typeFormSubmitted: window.typeFormSubmitted || 0,
      };
    });
    throw new Error(`Form action restriction did not report the expected block. Diagnostic: ${JSON.stringify(diagnostic)}. Original: ${error.message}`);
  }
  assert.equal(await page.evaluate(() => window.formActionCount || 0), 0);
  assert.equal(await page.evaluate(() => window.typeFormSubmitted || 0), 0);
  console.log("PASS: form-contained controls are blocked before a page click can occur.");

  // Generic dashboard titles and unlabeled controls must still be blocked
  // when visible page copy identifies account or position activity.
  await page.evaluate(() => {
    const dashboard = document.createElement("section");
    dashboard.id = "generic-financial-dashboard";
    dashboard.style.cssText = "position:fixed;left:24px;top:90px;z-index:100000;background:white;padding:16px;color:black;";
    dashboard.innerHTML = '<p>Account balance: 25000. Available margin: 12000. Open positions: 2.</p><button id="generic-dashboard-action" type="button" onclick="window.dashboardActionCount = (window.dashboardActionCount || 0) + 1">Continue</button>';
    document.body.append(dashboard);
  });
  await page.evaluate(() => {
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-select-target")?.click();
  });
  const dashboardActionPoint = await page.$eval("#generic-dashboard-action", (element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(dashboardActionPoint.x, dashboardActionPoint.y);
  await page.waitForFunction(() =>
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector(".status")?.textContent?.includes("Blocked: this target is inside a form or appears related to financial, trading, order, or payment activity.")
  , { timeout: 10000 });
  assert.equal(await page.evaluate(() => window.dashboardActionCount || 0), 0);
  await page.evaluate(() => document.getElementById("generic-financial-dashboard")?.remove());
  console.log("PASS: generic dashboard actions are blocked by visible financial page context.");

  // Recheck page restrictions at click time, not only pointerdown: the page
  // may change between the two physical events while an action is armed.
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.id = "restriction-race-action";
    button.textContent = "Continue";
    button.style.cssText = "position:fixed;left:24px;top:150px;z-index:100000;";
    button.onclick = () => { window.restrictionRaceActionCount = (window.restrictionRaceActionCount || 0) + 1; };
    button.addEventListener("pointerdown", () => {
      window.restrictionRacePointerCount = (window.restrictionRacePointerCount || 0) + 1;
    });
    button.addEventListener("mousedown", () => {
      window.restrictionRaceMouseCount = (window.restrictionRaceMouseCount || 0) + 1;
    });
    document.body.append(button);
  });
  await page.evaluate(() => {
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-select-target")?.click();
  });
  const raceActionPoint = await page.$eval("#restriction-race-action", (element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(raceActionPoint.x, raceActionPoint.y);
  await page.waitForFunction(() =>
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-action-preview")?.textContent?.includes("Selected target: <button>")
  );
  await page.evaluate(() => {
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-arm-click")?.click();
  });
  await page.mouse.move(raceActionPoint.x, raceActionPoint.y);
  await page.mouse.down();
  await page.evaluate(() => {
    const context = document.createElement("p");
    context.id = "restriction-race-context";
    context.textContent = "Account balance: 25000. Available margin: 12000. Open positions: 2.";
    document.body.append(context);
  });
  await page.mouse.up();
  await page.waitForFunction(() =>
    document.getElementById("cg-companion-root")?.shadowRoot?.querySelector(".status")?.textContent?.includes("became restricted")
  );
  assert.equal(await page.evaluate(() => window.restrictionRaceActionCount || 0), 0);
  assert.equal(await page.evaluate(() => window.restrictionRacePointerCount || 0), 0,
    "page pointerdown handlers must not run while a page action is armed");
  assert.equal(await page.evaluate(() => window.restrictionRaceMouseCount || 0), 0,
    "page mousedown handlers must not run while a page action is armed");
  await page.evaluate(() => {
    document.getElementById("restriction-race-action")?.remove();
    document.getElementById("restriction-race-context")?.remove();
  });
  console.log("PASS: a page that becomes financial between pointerdown and click is blocked at final activation.");

  await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    const shadow = root?.shadowRoot;
    const entry = shadow?.querySelector("#cg-url-entry");
    const navigation = Array.from(shadow?.querySelectorAll("details.tool-group") || []).find((details) => details.querySelector(".navigation-actions"));
    if (!entry || !navigation) throw new Error("URL entry control or Navigation section was not found.");
    // Expand the real user-facing section before interacting with its controls.
    navigation.open = true;
    entry.value = "javascript:alert(1)";
    entry.dispatchEvent(new Event("input", { bubbles: true }));
    root?.shadowRoot?.querySelector("#cg-preview-url")?.click();
  });
  const rejectedUrl = await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    return {
      hidden: root?.shadowRoot?.querySelector("#cg-open-url")?.hidden,
      status: root?.shadowRoot?.querySelector(".status")?.textContent || "",
    };
  });
  assert.equal(rejectedUrl.hidden, true);
  assert.ok(rejectedUrl.status.includes("Only HTTP and HTTPS URLs are allowed."));

  await page.evaluate((url) => {
    const root = document.getElementById("cg-companion-root");
    const entry = root?.shadowRoot?.querySelector("#cg-url-entry");
    if (!entry) throw new Error("URL entry control was not found.");
    entry.value = url;
    entry.dispatchEvent(new Event("input", { bubbles: true }));
    root?.shadowRoot?.querySelector("#cg-preview-url")?.click();
  }, fixtureUrl);
  const urlPreviewState = await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    const shadow = root?.shadowRoot;
    const link = shadow?.querySelector("#cg-open-url");
    return {
      preview: shadow?.querySelector("#cg-url-preview")?.textContent || "",
      href: link?.getAttribute("href") || "",
      target: link?.getAttribute("target") || "",
      rel: link?.getAttribute("rel") || "",
      hidden: Boolean(link?.hidden),
    };
  });
  assert.equal(urlPreviewState.hidden, false);
  assert.equal(urlPreviewState.href, fixtureUrl);
  assert.equal(urlPreviewState.target, "_blank");
  assert.ok(urlPreviewState.rel.includes("noopener") && urlPreviewState.rel.includes("noreferrer"));
  assert.ok(urlPreviewState.preview.includes("Query or fragment: present"));
  assert.ok(!urlPreviewState.preview.includes("PRIVATE_QUERY_VALUE"));
  assert.ok(!urlPreviewState.preview.includes("private-fragment"));
  const openUrlPoint = await page.evaluate(() => {
    const link = document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-open-url");
    if (!link) throw new Error("Validated URL link was not found.");
    link.scrollIntoView({ block: "center" });
    const rect = link.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      visible: rect.width > 0 && rect.height > 0 &&
        rect.left >= 0 && rect.top >= 0 &&
        rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
    };
  });
  assert.equal(openUrlPoint.visible, true,
    "The confirmed URL link must be visible inside the viewport before the real user click.");
  console.log("PASS: URL preview hides query/fragment values and the validated link is visible for a real click.");
  const fixtureOrigin = new URL(fixtureUrl).origin;
  // Poll browser pages rather than relying only on CDP targetcreated events;
  // some Chromium forks do not surface that event for tabs opened by extensions.
  const pagesBeforeOpen = new Set(await browser.pages());
  const targetsBeforeOpen = new Set(browser.targets().filter((target) => target.type() === "page"));
  const previousBlankPages = new Set(
    [...pagesBeforeOpen].filter((candidate) => ["about:blank", "nullblank"].includes(candidate.url())),
  );
  const previousBlankTargets = new Set(
    [...targetsBeforeOpen].filter((target) => {
      if (target.type() !== "page") return false;
      let url = "";
      try { url = target.url(); } catch {}
      return url === "about:blank" || url === "nullblank";
    }),
  );
  await page.bringToFront();
  await page.waitForFunction(
    () => document.visibilityState === "visible" && document.hasFocus(),
    { timeout: 5000 },
  );
  console.log("Fixture focus verified immediately before URL click.");
  // The link can be below the floating panel's clipped scroll viewport even
  // while its rectangle remains inside the browser viewport. Scroll its own
  // shadow-DOM scroll container before calculating a real mouse click point.
  await page.evaluate(() => {
    const link = document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-open-url");
    if (!link) throw new Error("Confirmed URL link disappeared before scrolling into view.");
    const root = document.getElementById("cg-companion-root")?.shadowRoot;
    const body = root?.querySelector(".body");
    if (!body) throw new Error("Companion scroll container disappeared before URL click.");
    // The scroll body extends a few pixels below the clipped panel, so
    // scrollIntoView can consider the anchor visible without scrolling it.
    // Move the body's own scroll position until the full link clears the panel.
    const panel = root.querySelector(".panel");
    const linkRect = link.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const requiredScroll = Math.max(0, linkRect.bottom - panelRect.bottom + 12);
    body.scrollTop = Math.min(
      body.scrollHeight - body.clientHeight,
      body.scrollTop + Math.ceil(requiredScroll),
    );
    window.__cgScrollProbe = {
      bodyScrollTop: body.scrollTop,
      bodyClientHeight: body.clientHeight,
      bodyScrollHeight: body.scrollHeight,
      linkTop: link.getBoundingClientRect().top,
      linkBottom: link.getBoundingClientRect().bottom,
      bodyTop: body.getBoundingClientRect().top,
      bodyBottom: body.getBoundingClientRect().bottom,
      panelBottom: root.querySelector(".panel").getBoundingClientRect().bottom,
    };
  });
  // Recalculate after focus restoration and scrolling: both can change layout.
  const finalOpenUrlPoint = await page.evaluate(() => {
    const host = document.getElementById("cg-companion-root");
    const link = host?.shadowRoot?.querySelector("#cg-open-url");
    if (!link) throw new Error("Confirmed URL link disappeared before the real click.");
    const rect = link.getBoundingClientRect();
    const panelRect = host.shadowRoot.querySelector(".panel").getBoundingClientRect();
    return {
      scrollProbe: window.__cgScrollProbe,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      visible: rect.width > 0 && rect.height > 0 &&
        rect.left >= panelRect.left && rect.top >= panelRect.top &&
        rect.right <= panelRect.right && rect.bottom <= panelRect.bottom &&
        rect.left >= 0 && rect.top >= 0 &&
        rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
      bodyScrollTop: host.shadowRoot.querySelector(".body").scrollTop,
      bodyClientHeight: host.shadowRoot.querySelector(".body").clientHeight,
      bodyScrollHeight: host.shadowRoot.querySelector(".body").scrollHeight,
      bodyRect: (() => { const r = host.shadowRoot.querySelector(".body").getBoundingClientRect(); return {top:r.top,bottom:r.bottom}; })(),
      panelRect: {top:panelRect.top,bottom:panelRect.bottom},
      linkRect: {top:rect.top,bottom:rect.bottom},
    };
  });
  assert.equal(finalOpenUrlPoint.visible, true,
    "The confirmed URL link must be fully visible inside the panel after scrolling and focus restoration. Geometry: " + JSON.stringify(finalOpenUrlPoint));
  await page.evaluate((point) => { window.__cgOpenUrlPoint = point; }, finalOpenUrlPoint);
  await page.evaluate((point) => {
    const link = document.getElementById("cg-companion-root")?.shadowRoot?.querySelector("#cg-open-url");
    if (!link) throw new Error("Confirmed URL link disappeared before diagnostic setup.");
    window.__cgUrlClickDiagnostics = [];
    const record = (phase, event) => window.__cgUrlClickDiagnostics.push({
      phase,
      trusted: event.isTrusted,
      defaultPrevented: event.defaultPrevented,
      button: event.button,
      targetIsLink: event.target === link,
      composedPathIncludesLink: event.composedPath().includes(link),
      hrefOriginPath: (() => { try { const u = new URL(link.href); return u.origin + u.pathname; } catch { return "invalid"; } })(),
      target: link.target,
      connected: link.isConnected,
    });
    link.addEventListener("click", (event) => record("capture", event), true);
    link.addEventListener("click", (event) => queueMicrotask(() => record("bubble-after-handler", event)));
    document.addEventListener("click", (event) => {
      if (event.composedPath().includes(link)) record("document-capture", event);
    }, true);
    const hit = document.elementFromPoint(point.x, point.y);
    const host = document.getElementById("cg-companion-root");
    const panel = host?.shadowRoot?.querySelector(".panel");
    const body = host?.shadowRoot?.querySelector(".body");
    const rect = (element) => {
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return {x:r.x,y:r.y,width:r.width,height:r.height,top:r.top,bottom:r.bottom};
    };
    const shadowHit = host?.shadowRoot?.elementFromPoint(point.x, point.y);
    window.__cgUrlHitTest = {
      hitsCompanionHost: hit?.id === "cg-companion-root",
      hitTag: hit?.tagName || "none",
      shadowHitTag: shadowHit?.tagName || "none",
      shadowHitId: shadowHit?.id || "",
      hostRect: rect(host),
      panelRect: rect(panel),
      bodyRect: rect(body),
      bodyScroll: body ? {top:body.scrollTop,height:body.clientHeight,scrollHeight:body.scrollHeight,overflow:getComputedStyle(body).overflowY} : null,
      linkRect: rect(link),
      outputRect: rect(host?.shadowRoot?.querySelector("#cg-page-output")),
      actionPreviewRect: rect(host?.shadowRoot?.querySelector("#cg-action-preview")),
      statusRect: rect(host?.shadowRoot?.querySelector(".status")),
      layout: (() => {
        const root = host.shadowRoot;
        const ids = ["cg-open-url","cg-url-preview","cg-page-output","cg-action-preview","cg-companion-body"];
        return ids.map((id) => {
          const element = root.getElementById(id);
          if (!element) return {id,missing:true};
          const style = getComputedStyle(element);
          return {id,tag:element.tagName,display:style.display,position:style.position,zIndex:style.zIndex,margin:style.margin,transform:style.transform,offsetTop:element.offsetTop,offsetHeight:element.offsetHeight,scrollHeight:element.scrollHeight,parent:element.parentElement?.className || element.parentElement?.id || element.parentElement?.tagName};
        });
      })(),
      navState: (() => {
        const link = host.shadowRoot.querySelector("#cg-open-url");
        const ancestors = [];
        for (let element = link; element && element !== host.shadowRoot; element = element.parentElement) {
          const r = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          ancestors.push({tag:element.tagName,id:element.id,className:typeof element.className==="string"?element.className:"",open:element.open ?? null,display:style.display,position:style.position,overflow:style.overflow,top:r.top,bottom:r.bottom,offsetTop:element.offsetTop,offsetHeight:element.offsetHeight});
        }
        return {details:[...host.shadowRoot.querySelectorAll("details")].map((element)=>({className:element.className,open:element.open})),ancestors,bodyChildren:[...host.shadowRoot.querySelector(".body").children].map((element)=>({tag:element.tagName,id:element.id,className:typeof element.className==="string"?element.className:"",top:element.getBoundingClientRect().top,bottom:element.getBoundingClientRect().bottom,offsetTop:element.offsetTop,offsetHeight:element.offsetHeight}))};
      })(),
      shadowStack: host?.shadowRoot?.elementsFromPoint(point.x, point.y).slice(0,6).map((element) => ({tag:element.tagName,id:element.id,className:typeof element.className==="string"?element.className:"",pointerEvents:getComputedStyle(element).pointerEvents})),
      viewport: {width:innerWidth,height:innerHeight},
    };
  }, finalOpenUrlPoint);
  await page.mouse.click(finalOpenUrlPoint.x, finalOpenUrlPoint.y);
  console.log("Clicked the validated URL link; waiting for the new tab.");
  // Poll page and target state instead of relying on targetcreated /
  // targetchanged event timing. Chromium can create the tab as about:blank
  // and commit its destination before Puppeteer's target waiter observes it.
  let openedTab;
  try {
    openedTab = await waitForNewPage(
      browser,
      pagesBeforeOpen,
      targetsBeforeOpen,
      previousBlankPages,
      previousBlankTargets,
      (url) => url === fixtureUrl,
      10000,
    );
  } catch (error) {
    const diagnostics = await page.evaluate(() => ({
      clickEvents: window.__cgUrlClickDiagnostics || [],
      hitTest: window.__cgUrlHitTest || null,
      status: document.getElementById("cg-companion-root")?.shadowRoot?.querySelector(".status")?.textContent || "",
      pages: [...document.querySelectorAll("#cg-companion-root")].length,
    }));
    throw new Error(String(error) + " URL click diagnostics (query/fragment omitted): " + JSON.stringify(diagnostics));
  }
  assert.equal(openedTab.url(), fixtureUrl);
  if (typeof openedTab.waitForSelector === "function") {
    await openedTab.waitForSelector("#public-copy", { timeout: 15000 });
    if (!openedTab.isClosed()) await openedTab.close();
  } else {
    assert.equal(openedTab.type(), "page");
    const session = await openedTab.createCDPSession();
    await session.send("Page.enable");
    await session.send("Runtime.enable");
    let readiness = null;
    let loaded = false;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const result = await session.send("Runtime.evaluate", {
        expression: "({readyState: document.readyState, hasPublicCopy: Boolean(document.querySelector('#public-copy'))})",
        returnByValue: true,
      });
      readiness = result.result?.value ?? null;
      if (readiness?.readyState === "complete" && readiness?.hasPublicCopy === true) {
        loaded = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(loaded, true,
      "The newly opened tab must finish loading the fixture document. State: " + JSON.stringify(readiness));
    await session.detach();
  }
  await page.bringToFront();
  console.log("PASS: URL navigation rejects unsafe schemes, hides query/fragment in preview, and opens the exact HTTP(S) URL in a new tab only after a click.");

  await page.evaluate(() => {
    const root = document.getElementById("cg-companion-root");
    root?.shadowRoot?.querySelector("button[aria-label='Close CG Companion']")?.click();
  });
  await page.waitForFunction(() => !document.getElementById("cg-companion-root"));
  console.log("PASS: floating companion closes and removes its page element.");

  // Clicking the webpage closes Chromium's browser-action popup. Reopen it
  // before continuing with the screenshot controls.
  if (directPopupMode && !popup.isClosed()) await popup.close();
  popup = await openExtensionPopup(browser, page, extension);
  await popup.waitForSelector("#capture");
  console.log("PASS: popup reopens after the confirmed page action.");

  await popup.click("#capture");
  await popup.waitForFunction(() => {
    const preview = document.querySelector("#preview");
    const status = document.querySelector("#status");
    return (preview && !preview.hidden && preview.src.startsWith("data:image/png"))
      || (status && status.textContent !== "Page access starts only when you choose an action.");
  }, { timeout: 10000 });
  const screenshotResult = await popup.evaluate(() => ({
    previewReady: Boolean(document.querySelector("#preview")?.src.startsWith("data:image/png")),
    status: document.querySelector("#status")?.textContent ?? "missing status",
  }));
  if (!screenshotResult.previewReady) {
    throw new Error("Vivaldi screenshot capture did not produce a preview: " + screenshotResult.status);
  }
  assert.equal(await popup.$eval("#copy-screenshot", (node) => node.disabled), false);
  console.log("PASS: popup captures the visible tab and displays a local PNG preview.");

  // Grant clipboard-read only to the localhost test fixture so the smoke test
  // can verify the image written by the extension popup. Production requests
  // clipboardWrite only; clipboardRead is not included in the extension.
  await browser.defaultBrowserContext().overridePermissions(new URL(fixtureUrl).origin, ["clipboard-read"]);
  await popup.click("#copy-screenshot");
  await popup.waitForFunction(() => /Screenshot copied as an image/.test(document.querySelector("#status")?.textContent || ""), { timeout: 10000 });
  // Close the extension popup and refocus the fixture before reading the
  // clipboard in the test page; Chromium requires the reader document to focus.
  await popup.close();
  await page.bringToFront();
  await page.evaluate(() => window.focus());
  await page.waitForFunction(() => document.hasFocus());
  const clipboardImage = await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      if (item.types.includes("image/png")) {
        const blob = await item.getType("image/png");
        return { type: blob.type, size: blob.size };
      }
    }
    return null;
  });
  assert.ok(clipboardImage, "The system clipboard should contain a PNG image.");
  assert.equal(clipboardImage.type, "image/png");
  assert.ok(clipboardImage.size > 0);
  console.log(`PASS: explicit screenshot-copy action writes a PNG image to the clipboard (${clipboardImage.size} bytes).`);

  // The clipboard readback closes the action popup; invoke it again on the
  // still-focused fixture tab before continuing the selected-region test.
  popup = await openExtensionPopup(browser, page, extension);
  await popup.waitForSelector("#capture-region");

  const regionTargetPromise = browser.waitForTarget(
    (target) => target.type() === "page" && target.url().startsWith(`chrome-extension://${extension.id}/region-capture.html`),
    { timeout: 10000 },
  );
  await popup.click("#capture-region");
  const regionTarget = await regionTargetPromise;
  const regionPage = await regionTarget.asPage();
  await regionPage.waitForSelector("#status");
  if (directPopupMode && !popup.isClosed()) await popup.close();
  await page.waitForSelector("#cg-companion-selection-overlay");
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  assert.ok(viewport.width > 0 && viewport.height > 0, "Fixture page should have a measurable native viewport.");
  await page.mouse.move(80, 90);
  await page.mouse.down();
  await page.mouse.move(360, 260, { steps: 8 });
  await page.mouse.up();
  await regionPage.waitForFunction(() => {
    const preview = document.querySelector("#preview");
    return preview && !preview.hidden && preview.src.startsWith("data:image/png");
  }, { timeout: 10000 });
  const cropSize = await regionPage.$eval("#preview", (node) => {
    const image = node;
    return new Promise((resolve) => {
      if (image.complete && image.naturalWidth) resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    });
  });
  assert.ok(cropSize.width > 0 && cropSize.height > 0);
  assert.ok(cropSize.width < 1200 && cropSize.height < 900, "Selected crop should be smaller than the full viewport.");
  const cropPixel = await regionPage.$eval("#preview", (node) => {
    const image = node;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not inspect the captured crop.");
    context.drawImage(image, 0, 0);
    const x = Math.floor(image.naturalWidth / 2);
    const y = Math.floor(image.naturalHeight / 2);
    return Array.from(context.getImageData(x, y, 1, 1).data);
  });
  assert.ok(cropPixel[0] > 80 && cropPixel[2] > 80,
    "Cropped pixels should come from the magenta source webpage, not the extension capture page.");
  await page.waitForFunction(() => !document.getElementById("cg-companion-selection-overlay"));
  console.log(`PASS: selected-region capture returns a source-page PNG (${cropSize.width}×${cropSize.height}); center pixel ${cropPixel.join(",")}.`);

  await regionPage.click("#copy-screenshot");
  await regionPage.waitForFunction(() => /Selected region copied as an image/.test(document.querySelector("#status")?.textContent || ""), { timeout: 10000 });
  await page.bringToFront();
  await page.waitForFunction(() => document.hasFocus());
  const regionClipboardImage = await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      if (item.types.includes("image/png")) {
        const blob = await item.getType("image/png");
        return { type: blob.type, size: blob.size };
      }
    }
    return null;
  });
  assert.ok(regionClipboardImage, "The system clipboard should contain the selected-region PNG.");
  assert.equal(regionClipboardImage.type, "image/png");
  assert.ok(regionClipboardImage.size > 0 && regionClipboardImage.size < clipboardImage.size,
    "The selected-region PNG should be smaller than the full viewport PNG.");
  console.log(`PASS: selected-region copy writes a PNG image to the clipboard (${regionClipboardImage.size} bytes).`);

  // Compare Vivaldi's extension screenshot API with a direct Puppeteer/CDP viewport screenshot.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.bringToFront();
  const directScreenshot = await page.screenshot({ type: "png", captureBeyondViewport: false });
  const directScreenshotData = "data:image/png;base64," + directScreenshot.toString("base64");
  const directScreenshotDiagnostics = await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not inspect direct viewport screenshot.");
    context.drawImage(image, 0, 0);
    const x = Math.floor(canvas.width / 2);
    return {
      width: canvas.width, height: canvas.height,
      viewport: { innerWidth, innerHeight, clientWidth: document.documentElement.clientWidth, clientHeight: document.documentElement.clientHeight, dpr: devicePixelRatio },
      samples: [0.1, 0.25, 0.5, 0.75, 0.9].map((fraction) => Array.from(context.getImageData(x, Math.floor(canvas.height * fraction), 1, 1).data)),
    };
  }, directScreenshotData);
  console.log("[CG direct viewport screenshot] " + JSON.stringify(directScreenshotDiagnostics));

  // Verify full-page tile stitching, fixed-header suppression, and scroll restoration.
  await page.evaluate(() => window.scrollTo(0, 123));
  const originalScrollY = await page.evaluate(() => window.scrollY);
  await page.bringToFront();
  const fullPagePopup = await openExtensionPopup(browser, page, extension);
  fullPagePopup.on("console", (message) => { if (message.text().includes("[CG full-page tile]") || message.text().includes("[CG full-page viewport]")) console.log(message.text()); });
  await fullPagePopup.waitForSelector("#capture-full-page");
  await fullPagePopup.click("#capture-full-page");
  try {
    await fullPagePopup.waitForFunction(
      () => /Full page captured locally/.test(document.querySelector("#status")?.textContent || ""),
      { timeout: 20000 },
    );
  } catch {
    const status = await fullPagePopup.$eval("#status", (node) => node.textContent || "");
    throw new Error("Full-page capture did not finish. Status: " + status);
  }
  const fullPageResult = await fullPagePopup.$eval("#preview", (node) => {
    const image = node;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not inspect the stitched full-page image.");
    context.drawImage(image, 0, 0);
    const x = Math.floor(image.naturalWidth / 2);
    const scale = image.naturalHeight / 1800;
    const sample = (cssY) => Array.from(context.getImageData(x, Math.round(cssY * scale), 1, 1).data);
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      top: sample(10),
      magenta: sample(200),
      green: sample(1100),
      blue: sample(1600),
      verticalSamples: Array.from({ length: 19 }, (_, index) => ({
        y: index * 100,
        rgba: sample(index * 100),
      })),
    };
  });
  console.log("Full-page capture diagnostics: " + JSON.stringify(fullPageResult));
  assert.ok(fullPageResult.width > 0 && fullPageResult.height > 1500);
  assert.ok(fullPageResult.top[0] > 180 && fullPageResult.top[2] > 120,
    "Fixed red header should be hidden in the stitched image: " + fullPageResult.top);
  assert.ok(fullPageResult.magenta[0] > 180 && fullPageResult.magenta[2] > 120,
    "Top page band was not stitched correctly: " + fullPageResult.magenta);
  assert.ok(fullPageResult.green[1] > 120 && fullPageResult.green[0] < 80,
    "Middle page band was not stitched correctly: " + fullPageResult.green);
  assert.ok(fullPageResult.blue[2] > 120 && fullPageResult.blue[0] < 80,
    "Bottom page band was not stitched correctly: " + fullPageResult.blue);
  await page.waitForFunction((expected) => Math.abs(window.scrollY - expected) <= 1, {}, originalScrollY);
  console.log("PASS: full-page capture stitched three colour bands (" + fullPageResult.width + "x" + fullPageResult.height + "), suppressed the fixed header, and restored scrollY=" + originalScrollY + ".");

  console.log("Chromium extension runtime smoke tests passed.");
} finally {
  try {
    if (browser) await browser.close();
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}
