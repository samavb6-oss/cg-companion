import { browser } from "wxt/browser";
import { cropScreenshotToSelection, type SelectionRect } from "../../utils/crop-selection";

const statusNode = document.querySelector<HTMLElement>("#status")!;
const previewNode = document.querySelector<HTMLImageElement>("#preview")!;
const copyScreenshotButton = document.querySelector<HTMLButtonElement>("#copy-screenshot")!;
const params = new URLSearchParams(location.search);
const sourceTabId = Number(params.get("tabId"));

type RegionSelection = SelectionRect & { scrollX: number; scrollY: number };

async function selectRegion(): Promise<RegionSelection | null> {
  const results = await browser.scripting.executeScript({
    target: { tabId: sourceTabId },
    func: async () => await new Promise<RegionSelection | null>((resolve) => {
      if (document.getElementById("cg-companion-selection-overlay")) {
        resolve(null);
        return;
      }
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
      const cleanup = (value: RegionSelection | null) => {
        window.removeEventListener("keydown", onKey, true);
        host.remove();
        resolve(value);
      };
      const onKey = (event: KeyboardEvent) => {
        if (event.key === "Escape") cleanup(null);
      };
      window.addEventListener("keydown", onKey, true);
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
          scrollX: window.scrollX,
          scrollY: window.scrollY,
        });
      });
      veil.addEventListener("pointercancel", () => cleanup(null));
    }),
  });
  return results[0]?.result ?? null;
}


async function run() {
  if (!Number.isInteger(sourceTabId) || sourceTabId < 0) {
    throw new Error("The source webpage could not be identified. Reopen region capture from the extension popup.");
  }
  const captureTab = await browser.tabs.getCurrent();
  const sourceTab = await browser.tabs.get(sourceTabId);
  if (typeof sourceTab.windowId !== "number") throw new Error("The source browser window could not be identified.");

  let originalScroll: { x: number; y: number } | null = null;
  try {
    statusNode.textContent = "Switching to the webpage. Drag to select a region; press Escape to cancel.";
    await browser.tabs.update(sourceTabId, { active: true });
    const selection = await selectRegion();
    if (!selection) {
      statusNode.textContent = "Region capture cancelled or selection was too small. You can try again from the extension popup.";
      return;
    }
    originalScroll = { x: selection.scrollX, y: selection.scrollY };
    statusNode.dataset.originalScroll = JSON.stringify(originalScroll);

    statusNode.textContent = "Capturing the selected area locally…";
    const screenshot = await browser.tabs.captureVisibleTab(sourceTab.windowId, { format: "png" });
    const cropped = await cropScreenshotToSelection(screenshot, selection);
    previewNode.src = cropped;
    previewNode.hidden = false;
    copyScreenshotButton.disabled = false;
    statusNode.textContent = "Selected region captured and cropped locally. Copy it to paste into ChatGPT when you are ready.";
  } finally {
    // Install a one-shot restore before switching tabs. Gecko can reset the
    // source page's scroll position as it becomes hidden; restore when it is
    // visible again, rather than racing the browser's tab-activation lifecycle.
    if (originalScroll) {
      try {
        const [restoreResult] = await browser.scripting.executeScript({
          target: { tabId: sourceTabId },
          args: [originalScroll.x, originalScroll.y],
          func: (left: number, top: number) => {
            const debug = { target: { x: left, y: top }, phase: "listener-installed", actual: null as { x: number; y: number } | null };
            const writeDebug = () => {
              document.documentElement.setAttribute("data-cg-companion-scroll-restore-debug", JSON.stringify(debug));
            };
            writeDebug();
            const restoreScroll = () => {
              const root = document.documentElement;
              const body = document.body;
              const rootBehavior = root.style.scrollBehavior;
              const bodyBehavior = body?.style.scrollBehavior ?? "";
              root.style.scrollBehavior = "auto";
              if (body) body.style.scrollBehavior = "auto";
              window.scrollTo(left, top);
              if (document.scrollingElement) document.scrollingElement.scrollTop = top;
              root.style.scrollBehavior = rootBehavior;
              if (body) body.style.scrollBehavior = bodyBehavior;
              debug.phase = "restored-" + document.visibilityState;
              debug.actual = { x: window.scrollX, y: window.scrollY };
              writeDebug();
            };
            const restoreWhenVisible = () => {
              debug.phase = "visibility-" + document.visibilityState + "-focus-" + document.hasFocus();
              writeDebug();
              if (document.visibilityState !== "visible" && !document.hasFocus()) return;
              document.removeEventListener("visibilitychange", restoreWhenVisible);
              window.removeEventListener("focus", restoreWhenVisible);
              restoreScroll();
            };
            document.addEventListener("visibilitychange", restoreWhenVisible);
            window.addEventListener("focus", restoreWhenVisible);
            window.setTimeout(restoreScroll, 350);
            return debug;
          },
        });
        statusNode.dataset.restoreScriptResult = JSON.stringify(restoreResult?.result ?? null);
      } catch (error) {
        statusNode.dataset.restoreScriptError = error instanceof Error ? error.message : String(error);
      }
    }
    // Return focus to the persistent extension page after success, cancellation,
    // or capture failure so the user can see the result or retry instructions.
    if (captureTab?.id) {
      try {
        await browser.tabs.update(captureTab.id, { active: true });
      } catch {
        // The user may have closed the capture tab while selection was active.
      }
    }
  }
}

copyScreenshotButton.addEventListener("click", async () => {
  try {
    if (previewNode.hidden || !previewNode.src.startsWith("data:image/png")) {
      throw new Error("Capture a region first.");
    }
    const response = await fetch(previewNode.src);
    if (!response.ok) throw new Error("Could not prepare the selected image.");
    const imageBlob = await response.blob();
    if (imageBlob.type !== "image/png") throw new Error("The selected image is not a PNG.");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": imageBlob })]);
    statusNode.textContent = "Selected region copied as an image. Open ChatGPT and press Ctrl+V. Nothing was uploaded by CG Companion.";
  } catch (error) {
    statusNode.textContent = error instanceof Error
      ? error.message + " You can still save the preview image and attach it manually."
      : "Could not copy the selected image. You can still save the preview image and attach it manually.";
  }
});

run().catch((error: unknown) => {
  statusNode.textContent = error instanceof Error ? error.message : "Could not capture the selected region.";
});
