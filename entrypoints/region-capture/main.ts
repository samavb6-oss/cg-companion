import { browser } from "wxt/browser";
import { cropScreenshotToSelection, type SelectionRect } from "../../utils/crop-selection";

const statusNode = document.querySelector<HTMLElement>("#status")!;
const previewNode = document.querySelector<HTMLImageElement>("#preview")!;
const copyScreenshotButton = document.querySelector<HTMLButtonElement>("#copy-screenshot")!;
const params = new URLSearchParams(location.search);
const sourceTabId = Number(params.get("tabId"));

async function selectRegion(): Promise<SelectionRect | null> {
  const results = await browser.scripting.executeScript({
    target: { tabId: sourceTabId },
    func: async () => await new Promise<{
      left: number; top: number; width: number; height: number;
      viewportWidth: number; viewportHeight: number;
    } | null>((resolve) => {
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
      const cleanup = (value: {
        left: number; top: number; width: number; height: number;
        viewportWidth: number; viewportHeight: number;
      } | null) => {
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
        cleanup({ left, top, width, height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight });
      });
      veil.addEventListener("pointercancel", () => cleanup(null));
    }),
  });
  return results[0]?.result ?? null;
}


async function captureFullPage(): Promise<void> {
  const captureTab = await browser.tabs.getCurrent();
  const sourceTab = await browser.tabs.get(sourceTabId);
  if (typeof sourceTab.windowId !== "number") throw new Error("The source browser window could not be identified.");

  let originalScroll: { x: number; y: number } | null = null;
  let stylesHidden = false;
  let stage = "initializing";
  try {
    statusNode.textContent = "Preparing a bounded full-page capture…";
    stage = "activating the source tab";
    await browser.tabs.update(sourceTabId, { active: true });
    stage = "measuring the source page";
    const [measurement] = await browser.scripting.executeScript({
      target: { tabId: sourceTabId },
      func: () => ({
        documentWidth: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
        documentHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        scale: window.devicePixelRatio || 1,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
      }),
    });
    const dimensions = measurement?.result;
    if (!dimensions) throw new Error("Could not measure the webpage.");
    originalScroll = { x: dimensions.scrollX, y: dimensions.scrollY };

    stage = "temporarily hiding fixed and sticky page elements";
    await browser.scripting.executeScript({
      target: { tabId: sourceTabId },
      func: () => {
        const key = "__cgCompanionCaptureHiddenStyles";
        const state = window as typeof window & { [key: string]: Array<[HTMLElement, string, string]> | undefined };
        if (state[key]) return;
        const saved: Array<[HTMLElement, string, string]> = [];
        for (const element of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
          const position = getComputedStyle(element).position;
          if (position === "fixed" || position === "sticky") {
            saved.push([element, element.style.getPropertyValue("visibility"), element.style.getPropertyPriority("visibility")]);
            element.style.setProperty("visibility", "hidden", "important");
          }
        }
        state[key] = saved;
      },
    });
    stylesHidden = true;

    // This extension page becomes backgrounded while the source tab is activated.
    // requestAnimationFrame may be heavily throttled or paused in that background tab.
    // A bounded delay lets the source page paint without depending on the hidden page's RAF.
    const waitForPaint = async () => {
      await new Promise((resolve) => setTimeout(resolve, 180));
    };
    const loadImage = async (dataUrl: string): Promise<HTMLImageElement> => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      return image;
    };
    const scrollTo = async (x: number, y: number) => {
      stage = "scrolling the source page";
      const [result] = await browser.scripting.executeScript({
        target: { tabId: sourceTabId },
        args: [x, y],
        func: (left: number, top: number) => {
          window.scrollTo(left, top);
          return { x: window.scrollX, y: window.scrollY };
        },
      });
      await waitForPaint();
      return result?.result;
    };

    const firstPosition = await scrollTo(0, 0);
    if (!firstPosition || firstPosition.x !== 0 || firstPosition.y !== 0) {
      throw new Error("The webpage could not be positioned for full-page capture.");
    }
    statusNode.textContent = "Capturing page tiles locally…";
    stage = "capturing the first viewport";
    const firstData = await browser.tabs.captureVisibleTab(sourceTab.windowId, { format: "png" });
    const firstImage = await loadImage(firstData);
    const scale = firstImage.naturalWidth / dimensions.viewportWidth;
    if (!Number.isFinite(scale) || scale <= 0) throw new Error("The browser returned an invalid screenshot size.");

    const scaleY = firstImage.naturalHeight / dimensions.viewportHeight;
    if (!Number.isFinite(scaleY) || scaleY <= 0) {
      throw new Error("The browser returned an invalid screenshot height.");
    }
    const { createFullPageCapturePlan } = await import("../../utils/full-page-capture");
    const plan = createFullPageCapturePlan({
      documentWidth: dimensions.documentWidth,
      documentHeight: dimensions.documentHeight,
      viewportWidth: dimensions.viewportWidth,
      viewportHeight: dimensions.viewportHeight,
      scale,
      scaleY,
    });

    const canvas = document.createElement("canvas");
    canvas.width = plan.outputWidth;
    canvas.height = plan.outputHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create the local screenshot canvas.");
    const tileOutputWidth = Math.round(plan.viewportWidth * plan.scale);
    const tileOutputHeight = Math.round(plan.viewportHeight * plan.scaleY);
    const firstDrawWidth = Math.min(tileOutputWidth, canvas.width);
    const firstDrawHeight = Math.min(tileOutputHeight, canvas.height);
    const firstSourceWidth = firstImage.naturalWidth * firstDrawWidth / tileOutputWidth;
    const firstSourceHeight = firstImage.naturalHeight * firstDrawHeight / tileOutputHeight;
    context.drawImage(firstImage, 0, 0, firstSourceWidth, firstSourceHeight, 0, 0, firstDrawWidth, firstDrawHeight);

    for (let index = 1; index < plan.tiles.length; index += 1) {
      const tile = plan.tiles[index];
      if (!tile) throw new Error("The screenshot tile plan is incomplete. Please retry.");
      const actual = await scrollTo(tile.x, tile.y);
      if (!actual || Math.abs(actual.x - tile.x) > 1 || Math.abs(actual.y - tile.y) > 1) {
        throw new Error("The webpage changed its scroll range during capture. Please retry after it finishes loading.");
      }
      // Keep below browser capture API rate limits.
      await new Promise((resolve) => setTimeout(resolve, 600));
      stage = "capturing page tile " + (index + 1) + " of " + plan.tiles.length;
      const data = await browser.tabs.captureVisibleTab(sourceTab.windowId, { format: "png" });
      const image = await loadImage(data);
      if (Math.abs(image.naturalWidth / plan.viewportWidth - plan.scale) > 0.02
        || Math.abs(image.naturalHeight / plan.viewportHeight - plan.scaleY) > 0.02) {
        throw new Error("The browser screenshot dimensions changed during capture.");
      }
      const destinationX = Math.round(tile.x * plan.scale);
      const destinationY = Math.round(tile.y * plan.scaleY);
      const drawWidth = Math.min(tileOutputWidth, canvas.width - destinationX);
      const drawHeight = Math.min(tileOutputHeight, canvas.height - destinationY);
      if (drawWidth > 0 && drawHeight > 0) {
        const sourceWidth = image.naturalWidth * drawWidth / tileOutputWidth;
        const sourceHeight = image.naturalHeight * drawHeight / tileOutputHeight;
        context.drawImage(image, 0, 0, sourceWidth, sourceHeight, destinationX, destinationY, drawWidth, drawHeight);
      }
      statusNode.textContent = `Capturing page tiles locally… ${index + 1}/${plan.tiles.length}`;
    }

    stage = "checking that the page dimensions stayed stable";
    const [finalMeasurement] = await browser.scripting.executeScript({
      target: { tabId: sourceTabId },
      func: () => ({
        width: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
        height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
      }),
    });
    if (!finalMeasurement?.result
      || Math.abs(finalMeasurement.result.width - plan.documentWidth) > 1
      || Math.abs(finalMeasurement.result.height - plan.documentHeight) > 1) {
      throw new Error("The webpage changed size during capture. Let it finish loading, then retry.");
    }

    previewNode.src = canvas.toDataURL("image/png");
    previewNode.hidden = false;
    copyScreenshotButton.disabled = false;
    statusNode.textContent = `Full page captured locally (${plan.outputWidth} × ${plan.outputHeight}px). Copy it when ready.`;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    throw new Error("Full-page capture failed while " + stage + ": " + message);
  } finally {
    if (originalScroll) {
      try {
        await browser.scripting.executeScript({
          target: { tabId: sourceTabId },
          args: [originalScroll.x, originalScroll.y],
          func: (left: number, top: number) => {
            window.scrollTo(left, top);
            const key = "__cgCompanionCaptureHiddenStyles";
            const state = window as typeof window & { [key: string]: Array<[HTMLElement, string, string]> | undefined };
            for (const [element, visibility, priority] of state[key] ?? []) {
              if (!element.isConnected) continue;
              if (visibility) element.style.setProperty("visibility", visibility, priority);
              else element.style.removeProperty("visibility");
            }
            delete state[key];
          },
        });
      } catch {
        // The source page may have navigated or closed during capture.
      }
    } else if (stylesHidden) {
      // Best-effort cleanup if measurement succeeded but scroll restoration data was lost.
      try {
        await browser.scripting.executeScript({
          target: { tabId: sourceTabId },
          func: () => {
            const key = "__cgCompanionCaptureHiddenStyles";
            const state = window as typeof window & { [key: string]: Array<[HTMLElement, string, string]> | undefined };
            for (const [element, visibility, priority] of state[key] ?? []) {
              if (!element.isConnected) continue;
              if (visibility) element.style.setProperty("visibility", visibility, priority);
              else element.style.removeProperty("visibility");
            }
            delete state[key];
          },
        });
      } catch { /* Source page may have closed. */ }
    }
    if (captureTab?.id) {
      try { await browser.tabs.update(captureTab.id, { active: true }); } catch { /* Capture tab was closed. */ }
    }
  }
}

async function run() {
  if (!Number.isInteger(sourceTabId) || sourceTabId < 0) {
    throw new Error("The source webpage could not be identified. Reopen region capture from the extension popup.");
  }
  const captureTab = await browser.tabs.getCurrent();
  const sourceTab = await browser.tabs.get(sourceTabId);
  if (typeof sourceTab.windowId !== "number") throw new Error("The source browser window could not be identified.");

  if (params.get("mode") === "fullpage") {
    await captureFullPage();
    return;
  }
  try {
    statusNode.textContent = "Switching to the webpage. Drag to select a region; press Escape to cancel.";
    await browser.tabs.update(sourceTabId, { active: true });
    const selection = await selectRegion();
    if (!selection) {
      statusNode.textContent = "Region capture cancelled or selection was too small. You can try again from the extension popup.";
      return;
    }

    statusNode.textContent = "Capturing the selected area locally…";
    const screenshot = await browser.tabs.captureVisibleTab(sourceTab.windowId, { format: "png" });
    const cropped = await cropScreenshotToSelection(screenshot, selection);
    previewNode.src = cropped;
    previewNode.hidden = false;
    copyScreenshotButton.disabled = false;
    statusNode.textContent = "Selected region captured and cropped locally. Copy it to paste into ChatGPT when you are ready.";
  } finally {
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
    statusNode.textContent = params.get("mode") === "fullpage"
      ? "Full-page image copied. Open ChatGPT and press Ctrl+V. Nothing was uploaded by CG Companion."
      : "Selected region copied as an image. Open ChatGPT and press Ctrl+V. Nothing was uploaded by CG Companion.";
  } catch (error) {
    statusNode.textContent = error instanceof Error
      ? error.message + " You can still save the preview image and attach it manually."
      : "Could not copy the selected image. You can still save the preview image and attach it manually.";
  }
});

run().catch((error: unknown) => {
  statusNode.textContent = error instanceof Error ? error.message : "Could not capture the selected region.";
});
