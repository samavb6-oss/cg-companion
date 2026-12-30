import "./style.css";
import { browser } from "wxt/browser";
import { collectPageContext } from "../../utils/page-context";
import { sanitizePageUrl } from "../../utils/safe-url";
import { cropScreenshotToSelection } from "../../utils/crop-selection";

const attachButton = document.querySelector<HTMLButtonElement>("#attach")!;
const readButton = document.querySelector<HTMLButtonElement>("#read")!;
const captureButton = document.querySelector<HTMLButtonElement>("#capture")!;
const regionButton = document.querySelector<HTMLButtonElement>("#capture-region")!;
const copyButton = document.querySelector<HTMLButtonElement>("#copy")!;
const titleNode = document.querySelector<HTMLElement>("#page-title")!;
const urlNode = document.querySelector<HTMLElement>("#page-url")!;
const statusNode = document.querySelector<HTMLElement>("#status")!;
const contextNode = document.querySelector<HTMLPreElement>("#context")!;
const previewNode = document.querySelector<HTMLImageElement>("#preview")!;

async function getActiveTab() {
  const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
  let tab = activeTab;

  // Puppeteer opens extension action popups as temporary extension pages.
  // In that test-only shape, resolve the most recently focused normal page tab.
  // Do not fall back from browser-internal pages or another website.
  if (!tab || tab.url?.startsWith(browser.runtime.getURL(""))) {
    // Extension action popups can have no active webpage tab in their own
    // temporary window. In that case, find the most recently used HTTP(S)
    // tab across windows so activeTab can target the page that opened us.
    // The action popup can be represented as a separate active tab by
    // automation/browser implementations. Query all tabs: activeTab exposes
    // the invoked webpage's URL only for the tab that received the grant.
    const candidates = await browser.tabs.query({});
    tab = candidates
      .filter((candidate) => candidate.id && candidate.url && /^https?:/.test(candidate.url))
      .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  }

  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) {
    // Keep diagnostics privacy-safe: never include tab URLs, titles, or page content.
    const activeCandidates = await browser.tabs.query({ active: true });
    const diagnostics = activeCandidates.map((candidate) => ({
      hasId: Boolean(candidate.id),
      hasUrl: Boolean(candidate.url),
      protocol: candidate.url ? (() => {
        try { return new URL(candidate.url).protocol; } catch { return "invalid"; }
      })() : "unavailable",
    }));
    throw new Error(
      "Open a regular webpage first. Browser-internal pages cannot be accessed. " +
      "(active candidates: " + diagnostics.length + "; " +
      JSON.stringify(diagnostics) + ")",
    );
  }
  titleNode.textContent = tab.title || "Current webpage";
  urlNode.textContent = sanitizePageUrl(tab.url);
  return tab;
}

function setStatus(message: string) {
  statusNode.textContent = message;
}

async function readPage() {
  const tab = await getActiveTab();
  const results = await browser.scripting.executeScript({
    target: { tabId: tab.id! },
    func: collectPageContext,
  });
  const page = results[0]?.result;
  if (!page) throw new Error("The page did not return readable content.");
  const formatted = "TITLE: " + page.title + "\nURL: " + page.url + "\n\n" + page.text;
  contextNode.textContent = formatted;
  contextNode.hidden = false;
  copyButton.disabled = false;
  previewNode.hidden = true;
  setStatus("Page text collected after your request. Nothing was sent to a server.");
  return formatted;
}

attachButton.addEventListener("click", async () => {
  try {
    const tab = await getActiveTab();
    const injection = await browser.scripting.executeScript({
      target: { tabId: tab.id! },
      func: () => {
        const existing = document.getElementById("cg-companion-root");
        if (existing) {
          existing.remove();
          return "removed";
        }

        // Keep the companion's UI isolated from the host page's CSS.
        const host = document.createElement("div");
        host.id = "cg-companion-root";
        host.style.cssText = "position:fixed;right:22px;bottom:22px;z-index:2147483647;width:min(360px,calc(100vw - 32px));";
        const shadow = host.attachShadow({ mode: "open" });

        const style = document.createElement("style");
        style.textContent = `
          * { box-sizing: border-box; }
          .panel { overflow: hidden; border: 1px solid #334155; border-radius: 16px; background: #101827; color: #f8fafc; box-shadow: 0 12px 40px rgba(0,0,0,.38); font: 14px/1.45 system-ui,sans-serif; }
          .header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:13px 14px; border-bottom:1px solid #263449; cursor:grab; user-select:none; }
          .header:active { cursor:grabbing; }
          .brand { font-weight:750; font-size:15px; letter-spacing:.01em; }
          button { border:1px solid #475569; border-radius:9px; background:#1e293b; color:#f8fafc; padding:8px 10px; font:inherit; cursor:pointer; }
          button:hover { background:#334155; }
          button:focus-visible { outline:2px solid #60a5fa; outline-offset:2px; }
          .close { padding:4px 9px; }
          .body { padding:12px 14px 14px; }
          .message { margin:0 0 11px; color:#cbd5e1; }
          .actions { display:flex; flex-wrap:wrap; gap:7px; }
          .primary { background:#2563eb; border-color:#3b82f6; }
          .primary:hover { background:#1d4ed8; }
          .status { min-height:20px; margin:10px 0 0; color:#93c5fd; font-size:12px; overflow-wrap:anywhere; }
          pre { max-height:230px; overflow:auto; margin:10px 0 0; padding:10px; border:1px solid #334155; border-radius:9px; background:#0b1220; color:#e2e8f0; white-space:pre-wrap; overflow-wrap:anywhere; font:12px/1.45 ui-monospace,monospace; }
          pre:empty { display:none; }
        `;

        const panel = document.createElement("section");
        panel.className = "panel";
        panel.setAttribute("aria-label", "CG Companion page assistant");

        const header = document.createElement("header");
        header.className = "header";
        const brand = document.createElement("span");
        brand.className = "brand";
        brand.textContent = "CG Companion";
        const close = document.createElement("button");
        close.className = "close";
        close.type = "button";
        close.textContent = "×";
        close.setAttribute("aria-label", "Close CG Companion");
        close.addEventListener("click", () => host.remove());
        header.append(brand, close);

        header.addEventListener("pointerdown", (event) => {
          if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
          const rect = host.getBoundingClientRect();
          const offsetX = event.clientX - rect.left;
          const offsetY = event.clientY - rect.top;
          header.setPointerCapture(event.pointerId);
          const move = (moveEvent: PointerEvent) => {
            host.style.left = Math.max(0, Math.min(window.innerWidth - host.offsetWidth, moveEvent.clientX - offsetX)) + "px";
            host.style.top = Math.max(0, Math.min(window.innerHeight - host.offsetHeight, moveEvent.clientY - offsetY)) + "px";
            host.style.right = "auto";
            host.style.bottom = "auto";
          };
          const stop = () => {
            header.removeEventListener("pointermove", move);
            header.removeEventListener("pointerup", stop);
            header.removeEventListener("pointercancel", stop);
          };
          header.addEventListener("pointermove", move);
          header.addEventListener("pointerup", stop);
          header.addEventListener("pointercancel", stop);
        });

        const body = document.createElement("div");
        body.className = "body";
        const message = document.createElement("p");
        message.className = "message";
        message.textContent = "Read this page or copy the text you select. Nothing is sent anywhere.";
        const actions = document.createElement("div");
        actions.className = "actions";
        const read = document.createElement("button");
        read.className = "primary";
        read.type = "button";
        read.textContent = "Read page";
        const copy = document.createElement("button");
        copy.type = "button";
        copy.textContent = "Copy context";
        const selection = document.createElement("button");
        selection.type = "button";
        selection.textContent = "Copy selection";
        const status = document.createElement("p");
        status.className = "status";
        status.setAttribute("role", "status");
        status.textContent = "Ready when you are.";
        const output = document.createElement("pre");

        let pageContext = "";
        read.addEventListener("click", () => {
          const source = document.body;
          if (!source) {
            status.textContent = "This page has no readable body.";
            return;
          }
          const safeCopy = source.cloneNode(true) as HTMLElement;
          safeCopy.querySelectorAll("input, textarea, select, button, form, [contenteditable]:not([contenteditable='false']), [role='textbox'], script, style, noscript, iframe, object, embed").forEach((node) => node.remove());
          const text = (safeCopy.innerText || safeCopy.textContent || "").replace(/\s+/g, " ").trim().slice(0, 12000);
          const safeUrl = location.origin + location.pathname;
          pageContext = "TITLE: " + document.title + "\nURL: " + safeUrl + "\n\n" + text;
          output.textContent = pageContext;
          status.textContent = "Page text collected locally. Interactive fields were excluded.";
        });

        copy.addEventListener("click", async () => {
          if (!pageContext) {
            status.textContent = "Read the page first.";
            return;
          }
          try {
            await navigator.clipboard.writeText(pageContext);
            status.textContent = "Page context copied. Paste it into your ChatGPT conversation.";
          } catch {
            status.textContent = "Clipboard access was blocked. Use the extension popup's copy action instead.";
          }
        });

        selection.addEventListener("click", async () => {
          const selectedText = window.getSelection()?.toString().trim();
          if (!selectedText) {
            status.textContent = "Select some page text first.";
            return;
          }
          try {
            await navigator.clipboard.writeText(selectedText);
            status.textContent = "Selected text copied.";
          } catch {
            status.textContent = "Clipboard access was blocked by this page or browser.";
          }
        });

        actions.append(read, copy, selection);
        body.append(message, actions, status, output);
        panel.append(header, body);
        shadow.append(style, panel);
        document.documentElement.append(host);
        return "added";
      },
    });
    const action = injection[0]?.result;
    setStatus(
      action === "removed"
        ? "CG Companion has been removed from this page."
        : "CG has been added to this page. Click the floating panel's Close button to remove it."
    );
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not attach CG to this page.");
  }
});

copyButton.addEventListener("click", async () => {
  try {
    if (!contextNode.textContent) throw new Error("Read the page first.");
    await navigator.clipboard.writeText(contextNode.textContent);
    setStatus("Page context copied. You can paste it into your ChatGPT conversation.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not copy page context.");
  }
});

readButton.addEventListener("click", async () => {
  try {
    await readPage();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not read this page.");
  }
});

captureButton.addEventListener("click", async () => {
  try {
    await getActiveTab();
    const image = await browser.tabs.captureVisibleTab(undefined, { format: "png" });
    previewNode.src = image;
    previewNode.hidden = false;
    contextNode.hidden = true;
    setStatus("Visible viewport captured locally. This is a screenshot, not extracted chart data.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not capture the visible tab.");
  }
});


regionButton.addEventListener("click", async () => {
  regionButton.disabled = true;
  try {
    const tab = await getActiveTab();
    setStatus("Drag across the page to select a region. Press Escape to cancel.");
    const selected = await browser.scripting.executeScript({
      target: { tabId: tab.id! },
      func: async () => {
        if (document.getElementById("cg-companion-selection-overlay")) {
          throw new Error("A region selection is already active.");
        }
        return await new Promise<{
          left: number; top: number; width: number; height: number;
          viewportWidth: number; viewportHeight: number;
        } | null>((resolve) => {
          const host = document.createElement("div");
          host.id = "cg-companion-selection-overlay";
          host.style.cssText = "position:fixed;inset:0;z-index:2147483647;";
          const shadow = host.attachShadow({ mode: "open" });
          const style = document.createElement("style");
          style.textContent = ":host{all:initial}.veil{position:absolute;inset:0;cursor:crosshair;background:rgba(2,6,23,.22);touch-action:none}.selection{position:absolute;border:2px solid #38bdf8;background:rgba(56,189,248,.16);box-shadow:0 0 0 9999px rgba(2,6,23,.24);pointer-events:none}";
          const veil = document.createElement("div");
          veil.className = "veil";
          const box = document.createElement("div");
          box.className = "selection";
          box.hidden = true;
          veil.append(box);
          shadow.append(style, veil);
          document.documentElement.append(host);

          let startX = 0;
          let startY = 0;
          let dragging = false;
          const cleanup = (value: {
            left: number; top: number; width: number; height: number;
            viewportWidth: number; viewportHeight: number;
          } | null) => {
            document.removeEventListener("keydown", onKey);
            host.remove();
            resolve(value);
          };
          const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") cleanup(null);
          };
          document.addEventListener("keydown", onKey);
          veil.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            dragging = true;
            startX = Math.max(0, Math.min(window.innerWidth, event.clientX));
            startY = Math.max(0, Math.min(window.innerHeight, event.clientY));
            box.hidden = false;
            veil.setPointerCapture(event.pointerId);
          });
          veil.addEventListener("pointermove", (event) => {
            if (!dragging) return;
            const x = Math.max(0, Math.min(window.innerWidth, event.clientX));
            const y = Math.max(0, Math.min(window.innerHeight, event.clientY));
            box.style.left = Math.min(startX, x) + "px";
            box.style.top = Math.min(startY, y) + "px";
            box.style.width = Math.abs(x - startX) + "px";
            box.style.height = Math.abs(y - startY) + "px";
          });
          veil.addEventListener("pointerup", (event) => {
            if (!dragging) return;
            dragging = false;
            const endX = Math.max(0, Math.min(window.innerWidth, event.clientX));
            const endY = Math.max(0, Math.min(window.innerHeight, event.clientY));
            const left = Math.min(startX, endX);
            const top = Math.min(startY, endY);
            const width = Math.abs(endX - startX);
            const height = Math.abs(endY - startY);
            if (width < 8 || height < 8) {
              cleanup(null);
              return;
            }
            cleanup({
              left, top, width, height,
              viewportWidth: window.innerWidth,
              viewportHeight: window.innerHeight,
            });
          });
          veil.addEventListener("pointercancel", () => cleanup(null));
        });
      },
    });
    const selection = selected[0]?.result;
    if (!selection) {
      setStatus("Region capture cancelled or selection was too small.");
      return;
    }
    const screenshot = await browser.tabs.captureVisibleTab(undefined, { format: "png" });
    const cropped = await cropScreenshotToSelection(screenshot, selection);
    previewNode.src = cropped;
    previewNode.hidden = false;
    contextNode.hidden = true;
    setStatus("Selected region captured and cropped locally. Nothing was sent to a server.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not capture the selected region.");
  } finally {
    regionButton.disabled = false;
  }
});

getActiveTab().catch(() => {
  titleNode.textContent = "Ready when you are";
  urlNode.textContent = "Open a regular webpage to get started.";
});
