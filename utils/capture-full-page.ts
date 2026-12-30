import { browser } from "wxt/browser";

export async function captureFullPageImage(
  sourceTabId: number,
  onProgress: (message: string) => void = () => {},
): Promise<{ dataUrl: string; width: number; height: number }> {
  const sourceTab = await browser.tabs.get(sourceTabId);
  if (typeof sourceTab.windowId !== "number") throw new Error("The source browser window could not be identified.");

  let originalScroll: { x: number; y: number } | null = null;
  let stylesHidden = false;
  let stage = "initializing";
  try {
    onProgress("Preparing a bounded full-page capture…");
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
    onProgress("Capturing page tiles locally…");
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
      onProgress(`Capturing page tiles locally… ${index + 1}/${plan.tiles.length}`);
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

    return {
      dataUrl: canvas.toDataURL("image/png"),
      width: plan.outputWidth,
      height: plan.outputHeight,
    };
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
  }
}

