import "./style.css";
import { browser } from "wxt/browser";

const attachButton = document.querySelector<HTMLButtonElement>("#attach")!;
const readButton = document.querySelector<HTMLButtonElement>("#read")!;
const captureButton = document.querySelector<HTMLButtonElement>("#capture")!;
const copyButton = document.querySelector<HTMLButtonElement>("#copy")!;
const titleNode = document.querySelector<HTMLElement>("#page-title")!;
const urlNode = document.querySelector<HTMLElement>("#page-url")!;
const statusNode = document.querySelector<HTMLElement>("#status")!;
const contextNode = document.querySelector<HTMLPreElement>("#context")!;
const previewNode = document.querySelector<HTMLImageElement>("#preview")!;

async function getActiveTab() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) {
    throw new Error("Open a regular webpage first. Browser-internal pages cannot be accessed.");
  }
  titleNode.textContent = tab.title || "Current webpage";
  urlNode.textContent = tab.url;
  return tab;
}

function setStatus(message: string) {
  statusNode.textContent = message;
}

async function readPage() {
  const tab = await getActiveTab();
  const results = await browser.scripting.executeScript({
    target: { tabId: tab.id! },
    func: () => {
      const source = document.body;
      if (!source) {
        return { title: document.title, url: location.href, text: "" };
      }

      // Work on a detached copy and remove interactive/private fields before
      // extracting text. Never read input values, editable regions or form data.
      const safeCopy = source.cloneNode(true) as HTMLElement;
      safeCopy.querySelectorAll(
        "input, textarea, select, button, form, [contenteditable='true'], [contenteditable=''], [role='textbox'], script, style, noscript, iframe, object, embed"
      ).forEach((node) => node.remove());

      const text = (safeCopy.innerText || safeCopy.textContent || "")
        .replace(/\\s+/g, " ")
        .trim()
        .slice(0, 12000);

      return { title: document.title, url: location.href, text };
    },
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
    await browser.scripting.executeScript({
      target: { tabId: tab.id! },
      func: () => {
        const existing = document.getElementById("cg-companion-root");
        if (existing) {
          existing.remove();
          return;
        }
        const root = document.createElement("section");
        root.id = "cg-companion-root";
        Object.assign(root.style, {
          position: "fixed", right: "22px", bottom: "22px", zIndex: "2147483647",
          width: "290px", padding: "14px", borderRadius: "16px",
          background: "#101827", color: "#f8fafc", font: "14px/1.45 system-ui,sans-serif",
          boxShadow: "0 12px 40px rgba(0,0,0,.35)", border: "1px solid #334155"
        });
        const header = document.createElement("div");
        header.textContent = "CG Companion";
        Object.assign(header.style, { fontWeight: "700", fontSize: "16px", marginBottom: "8px", cursor: "grab", userSelect: "none" });
        header.title = "Drag to move CG Companion";
        header.addEventListener("pointerdown", (event) => {
          if (event.button !== 0) return;
          const rect = root.getBoundingClientRect();
          const offsetX = event.clientX - rect.left;
          const offsetY = event.clientY - rect.top;
          header.setPointerCapture(event.pointerId);
          const move = (moveEvent: PointerEvent) => {
            root.style.left = Math.max(0, moveEvent.clientX - offsetX) + "px";
            root.style.top = Math.max(0, moveEvent.clientY - offsetY) + "px";
            root.style.right = "auto";
            root.style.bottom = "auto";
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
        const message = document.createElement("p");
        message.textContent = "I'm alongside you. Open the extension to read this page or capture what you see.";
        Object.assign(message.style, { margin: "0 0 10px", color: "#cbd5e1" });
        const close = document.createElement("button");
        close.textContent = "Close";
        Object.assign(close.style, { border: "0", borderRadius: "8px", padding: "7px 12px", cursor: "pointer" });
        close.addEventListener("click", () => root.remove());
        root.append(header, message, close);
        document.documentElement.append(root);
      },
    });
    setStatus("CG has been added to this page. Click the floating panel's Close button to remove it.");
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

getActiveTab().catch(() => {
  titleNode.textContent = "Ready when you are";
  urlNode.textContent = "Open a regular webpage to get started.";
});
