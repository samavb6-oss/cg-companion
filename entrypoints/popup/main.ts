import "./style.css";
import { browser } from "wxt/browser";
import { collectPageContext } from "../../utils/page-context";
import { sanitizePageUrl } from "../../utils/safe-url";
import { createOnDeviceSpeechOptions, isValidSpeechLanguageTag } from "../../utils/local-speech";
import { createFullPageCapturePlan } from "../../utils/full-page-capture";

const attachButton = document.querySelector<HTMLButtonElement>("#attach")!;
const readButton = document.querySelector<HTMLButtonElement>("#read")!;
const captureButton = document.querySelector<HTMLButtonElement>("#capture")!;
const copyScreenshotButton = document.querySelector<HTMLButtonElement>("#copy-screenshot")!;
const regionButton = document.querySelector<HTMLButtonElement>("#capture-region")!;
const fullPageButton = document.querySelector<HTMLButtonElement>("#capture-full-page")!;
const copyButton = document.querySelector<HTMLButtonElement>("#copy")!;
const openChatGPTButton = document.querySelector<HTMLButtonElement>("#open-chatgpt")!;
const handoffChatGPTButton = document.querySelector<HTMLButtonElement>("#handoff-chatgpt")!;
const titleNode = document.querySelector<HTMLElement>("#page-title")!;
const urlNode = document.querySelector<HTMLElement>("#page-url")!;
const statusNode = document.querySelector<HTMLElement>("#status")!;
const contextNode = document.querySelector<HTMLPreElement>("#context")!;
const previewNode = document.querySelector<HTMLImageElement>("#preview")!;
const startRecordingButton = document.querySelector<HTMLButtonElement>("#start-recording")!;
const stopRecordingButton = document.querySelector<HTMLButtonElement>("#stop-recording")!;
const saveRecordingButton = document.querySelector<HTMLButtonElement>("#save-recording")!;
const audioPreview = document.querySelector<HTMLAudioElement>("#audio-preview")!;
const voiceStatusNode = document.querySelector<HTMLElement>("#voice-status")!;

const startDictationButton = document.querySelector<HTMLButtonElement>("#start-dictation")!;
const stopDictationButton = document.querySelector<HTMLButtonElement>("#stop-dictation")!;
const copyTranscriptButton = document.querySelector<HTMLButtonElement>("#copy-transcript")!;
const dictationLanguageInput = document.querySelector<HTMLInputElement>("#dictation-language")!;
const transcriptOutput = document.querySelector<HTMLTextAreaElement>("#transcript-output")!;
const dictationStatusNode = document.querySelector<HTMLElement>("#dictation-status")!;

type LocalSpeechResultEvent = Event & {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};
type LocalSpeechRecognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally: boolean;
  onresult: ((event: LocalSpeechResultEvent) => void) | null;
  onerror: ((event: Event & { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type LocalSpeechRecognitionConstructor = {
  new (): LocalSpeechRecognition;
  available?: (options: { langs: string[]; processLocally: true; quality: "dictation" }) => Promise<string>;
  install?: (options: { langs: string[]; processLocally: true; quality: "dictation" }) => Promise<boolean>;
};
const localSpeechApi = window as Window & { SpeechRecognition?: LocalSpeechRecognitionConstructor };
let localRecognition: LocalSpeechRecognition | null = null;

let audioStream: MediaStream | null = null;
let audioRecorder: MediaRecorder | null = null;
let recordingChunks: Blob[] = [];
let recordingBlob: Blob | null = null;
let recordingUrl: string | null = null;

async function getActiveTab() {
  // Keep lookup scoped to the window where the user opened the extension.
  // In a real action popup, the source webpage is the active tab. In the
  // Gecko smoke-test harness, the extension page may be active, so retain
  // the last-accessed fallback within this same window.
  const candidates = await browser.tabs.query({ lastFocusedWindow: true });
  const ordered = [...candidates].sort(
    (a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0),
  );
  for (const candidate of ordered) {
    if (!candidate.id || candidate.url?.startsWith(browser.runtime.getURL(""))) continue;
    try {
      const [probe] = await browser.scripting.executeScript({
        target: { tabId: candidate.id },
        func: () => ({ url: location.href, title: document.title }),
      });
      const page = probe?.result;
      if (page?.url && /^https?:/.test(page.url)) {
        return { ...candidate, url: page.url, title: page.title };
      }
    } catch {
      // No temporary host permission for this tab; try the next ID.
    }
  }
  throw new Error("Open a regular webpage first. Browser-internal pages cannot be accessed.");
}

async function captureFullPage(tab: Awaited<ReturnType<typeof getActiveTab>>): Promise<void> {
  if (!tab.id || typeof tab.windowId !== "number") throw new Error("The source browser window could not be identified.");
  const popupTab = await browser.tabs.getCurrent();
  const shouldRestorePopup = Boolean(popupTab?.id && !tab.active);
  let originalScroll: { x: number; y: number } | null = null;
  let stylesHidden = false;
  let stage = "initializing";
  try {
    // In a real action popup, the source webpage is already the active tab.
    // The update is only needed by the tab-based automated smoke-test harness.
    if (!tab.active) {
      stage = "activating the source webpage";
      await browser.tabs.update(tab.id, { active: true });
    }
    stage = "measuring the source webpage";
    const [measurement] = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        documentWidth: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
        documentHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        documentClientWidth: document.documentElement.clientWidth,
        documentClientHeight: document.documentElement.clientHeight,
        devicePixelRatio: window.devicePixelRatio,
        outerWidth: window.outerWidth,
        outerHeight: window.outerHeight,
        visualViewportWidth: window.visualViewport?.width ?? null,
        visualViewportHeight: window.visualViewport?.height ?? null,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
      }),
    });
    const dimensions = measurement?.result;
    if (!dimensions) throw new Error("Could not measure the webpage.");
    originalScroll = { x: dimensions.scrollX, y: dimensions.scrollY };
    console.info("[CG full-page viewport]", JSON.stringify(dimensions));

    stage = "temporarily hiding fixed and sticky page elements";
    await browser.scripting.executeScript({
      target: { tabId: tab.id },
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

    const waitForPaint = async () => new Promise((resolve) => setTimeout(resolve, 180));
    const loadImage = async (dataUrl: string): Promise<HTMLImageElement> => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      return image;
    };
    const scrollTo = async (x: number, y: number) => {
      stage = "scrolling the source webpage";
      const [result] = await browser.scripting.executeScript({
        target: { tabId: tab.id! },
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
    setStatus("Capturing page tiles locally…");
    stage = "capturing the first viewport";
    const firstData = await browser.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const firstImage = await loadImage(firstData);
    const logTilePixels = (label: string, image: HTMLImageElement, scrollX: number, scrollY: number) => {
      const diagnostic = document.createElement("canvas");
      diagnostic.width = image.naturalWidth;
      diagnostic.height = image.naturalHeight;
      const diagnosticContext = diagnostic.getContext("2d");
      if (!diagnosticContext) return;
      diagnosticContext.drawImage(image, 0, 0);
      const x = Math.floor(image.naturalWidth / 2);
      const ys = [0.1, 0.25, 0.5, 0.75, 0.9].map((fraction) =>
        Array.from(diagnosticContext.getImageData(x, Math.floor(image.naturalHeight * fraction), 1, 1).data));
      console.info("[CG full-page tile]", JSON.stringify({
        label, scrollX, scrollY, width: image.naturalWidth, height: image.naturalHeight,
        sourceViewport: {
          innerWidth: dimensions.viewportWidth, innerHeight: dimensions.viewportHeight,
          clientWidth: dimensions.documentClientWidth, clientHeight: dimensions.documentClientHeight,
          devicePixelRatio: dimensions.devicePixelRatio, outerWidth: dimensions.outerWidth,
          outerHeight: dimensions.outerHeight,
          visualWidth: dimensions.visualViewportWidth, visualHeight: dimensions.visualViewportHeight,
        },
        samples: ys,
      }));
    };
    logTilePixels("first", firstImage, 0, 0);
    const scale = firstImage.naturalWidth / dimensions.viewportWidth;
    const scaleY = firstImage.naturalHeight / dimensions.viewportHeight;
    if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(scaleY) || scaleY <= 0) {
      throw new Error("The browser returned invalid screenshot dimensions.");
    }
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
      await new Promise((resolve) => setTimeout(resolve, 600));
      stage = "capturing page tile " + (index + 1) + " of " + plan.tiles.length;
      const data = await browser.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      const image = await loadImage(data);
      logTilePixels("tile-" + (index + 1), image, actual.x, actual.y);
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
      setStatus("Capturing page tiles locally… " + (index + 1) + "/" + plan.tiles.length);
    }

    stage = "checking that the page dimensions stayed stable";
    const [finalMeasurement] = await browser.scripting.executeScript({
      target: { tabId: tab.id },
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
    contextNode.hidden = true;
    copyScreenshotButton.disabled = false;
    setStatus("Full page captured locally (" + plan.outputWidth + " × " + plan.outputHeight + "px). Copy it when ready.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    throw new Error("Full-page capture failed while " + stage + ": " + message);
  } finally {
    if (originalScroll) {
      try {
        await browser.scripting.executeScript({
          target: { tabId: tab.id },
          args: [originalScroll.x, originalScroll.y],
          func: (left: number, top: number) => {
            window.scrollTo(left, top);
            const key = "__cgCompanionCaptureHiddenStyles";
            const state = window as typeof window & { [key: string]: Array<[HTMLElement, string, string]> | undefined };
            for (const [element, visibility, priority] of state[key] ?? []) {
              if (visibility) element.style.setProperty("visibility", visibility, priority);
              else element.style.removeProperty("visibility");
            }
            delete state[key];
          },
        });
      } catch {
        // The source page may have navigated or closed during capture.
      }
    }
    if (stylesHidden && !originalScroll) {
      // A failed initial measurement cannot occur after styles are hidden, but
      // keep this guard so future changes cannot leave the page visually altered.
      try {
        await browser.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const key = "__cgCompanionCaptureHiddenStyles";
            const state = window as typeof window & { [key: string]: Array<[HTMLElement, string, string]> | undefined };
            for (const [element, visibility, priority] of state[key] ?? []) {
              if (visibility) element.style.setProperty("visibility", visibility, priority);
              else element.style.removeProperty("visibility");
            }
            delete state[key];
          },
        });
      } catch {
        // The source page may have navigated or closed during capture.
      }
    }
    if (shouldRestorePopup && popupTab?.id) {
      try { await browser.tabs.update(popupTab.id, { active: true }); } catch { /* Popup tab may have closed. */ }
    }
  }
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
  const safeUrl = sanitizePageUrl(page.url);
  titleNode.textContent = page.title || "Current webpage";
  urlNode.textContent = safeUrl;
  const formatted = "TITLE: " + page.title + "\nURL: " + safeUrl + "\n\n" + page.text;
  contextNode.textContent = formatted;
  contextNode.hidden = false;
  copyButton.disabled = false;
  previewNode.hidden = true;
  copyScreenshotButton.disabled = true;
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
          .panel { max-height:80vh; overflow: hidden; border: 1px solid #334155; border-radius: 16px; background: #101827; color: #f8fafc; box-shadow: 0 12px 40px rgba(0,0,0,.38); font: 14px/1.45 system-ui,sans-serif; }
          .header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:13px 14px; border-bottom:1px solid #263449; cursor:grab; user-select:none; }
          .header:active { cursor:grabbing; }
          .brand { font-weight:750; font-size:15px; letter-spacing:.01em; }
          button { border:1px solid #475569; border-radius:9px; background:#1e293b; color:#f8fafc; padding:8px 10px; font:inherit; cursor:pointer; }
          button:hover { background:#334155; }
          button:focus-visible { outline:2px solid #60a5fa; outline-offset:2px; }
          .header-controls { display:flex; align-items:center; gap:6px; }
          .minimize { padding:4px 9px; }
          .close { padding:4px 9px; }
          .body { max-height:calc(80vh - 52px); overflow-y:auto; padding:12px 14px 14px; overscroll-behavior:contain; }
          .tool-group { margin-top:10px; border:1px solid #263449; border-radius:10px; background:#0d1727; }
          .tool-group summary { padding:9px 10px; color:#cbd5e1; font-size:12px; font-weight:750; cursor:pointer; }
          .tool-group[open] summary { border-bottom:1px solid #263449; }
          .tool-group-content { padding:0 10px 10px; }
          .tool-group:not([open]) > .tool-group-content { display:none; }
          .message { margin:0 0 11px; color:#cbd5e1; }
          .actions { display:flex; flex-wrap:wrap; gap:7px; }
          .primary { background:#2563eb; border-color:#3b82f6; }
          .primary:hover { background:#1d4ed8; }
          .status { min-height:20px; margin:10px 0 0; color:#93c5fd; font-size:12px; overflow-wrap:anywhere; }
          pre { max-height:230px; overflow:auto; margin:10px 0 0; padding:10px; border:1px solid #334155; border-radius:9px; background:#0b1220; color:#e2e8f0; white-space:pre-wrap; overflow-wrap:anywhere; font:12px/1.45 ui-monospace,monospace; }
          pre:empty { display:none; }
          .hands-label { margin:12px 0 6px; color:#cbd5e1; font-size:12px; font-weight:750; }
          .hands-actions { display:flex; flex-wrap:wrap; gap:7px; }
          .hands-actions button { flex:1; min-width:82px; }
          .type-entry { display:block; width:100%; min-height:64px; margin:8px 0; padding:9px; resize:vertical; border:1px solid #475569; border-radius:9px; background:#0f172a; color:#f8fafc; font:inherit; font-size:12px; }
          .type-entry:focus-visible { outline:2px solid #60a5fa; outline-offset:2px; }
          .navigation-label { margin:12px 0 6px; color:#cbd5e1; font-size:12px; font-weight:750; }
          .navigation-actions { display:flex; flex-wrap:wrap; gap:7px; align-items:center; }
          .url-entry { flex:1; min-width:170px; padding:9px; border:1px solid #475569; border-radius:9px; background:#0f172a; color:#f8fafc; font:inherit; font-size:12px; }
          .url-open { display:inline-flex; align-items:center; justify-content:center; padding:9px 12px; border-radius:9px; background:#1d4ed8; color:#fff; font-weight:700; text-decoration:none; }
        #cg-open-url[hidden], #cg-url-preview[hidden] { display:none !important; }
          .url-preview { color:#bfdbfe; }
          .action-preview { border-color:#92400e; background:#1c1917; color:#fed7aa; }
        `;

        const panel = document.createElement("section");
        panel.className = "panel";
        panel.setAttribute("aria-label", "CG Companion page assistant");

        const header = document.createElement("header");
        header.className = "header";
        const brand = document.createElement("span");
        brand.className = "brand";
        brand.textContent = "CG Companion";
        const headerControls = document.createElement("div");
        headerControls.className = "header-controls";
        const minimize = document.createElement("button");
        minimize.className = "minimize";
        minimize.type = "button";
        minimize.textContent = "Minimise";
        minimize.setAttribute("aria-expanded", "true");
        minimize.setAttribute("aria-controls", "cg-companion-body");
        minimize.addEventListener("click", () => {
          body.hidden = !body.hidden;
          minimize.textContent = body.hidden ? "Expand" : "Minimise";
          minimize.setAttribute("aria-expanded", String(!body.hidden));
        });
        const close = document.createElement("button");
        close.className = "close";
        close.type = "button";
        close.textContent = "×";
        close.setAttribute("aria-label", "Close CG Companion");
        close.addEventListener("click", () => {
          cancelTargetAction("Pending page action cancelled.");
          window.speechSynthesis?.cancel();
          host.remove();
        });
        headerControls.append(minimize, close);
        header.append(brand, headerControls);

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
        message.textContent = "Read or copy page content. Page clicks require a second confirmation. Nothing is sent anywhere.";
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
        const speak = document.createElement("button");
        speak.type = "button";
        speak.textContent = "Read aloud";
        const stopSpeech = document.createElement("button");
        stopSpeech.type = "button";
        stopSpeech.textContent = "Stop voice";
        stopSpeech.disabled = true;
        const pageActionsGroup = document.createElement("details");
        pageActionsGroup.className = "tool-group";
        const pageActionsSummary = document.createElement("summary");
        pageActionsSummary.textContent = "Page actions · confirmation required";
        const pageActionsContent = document.createElement("div");
        pageActionsContent.className = "tool-group-content";
        const handsLabel = document.createElement("p");
        handsLabel.className = "hands-label";
        handsLabel.textContent = "Page actions · confirm before clicking";
        const handsActions = document.createElement("div");
        handsActions.className = "hands-actions";
        const selectTargetButton = document.createElement("button");
        selectTargetButton.type = "button";
        selectTargetButton.id = "cg-select-target";
        selectTargetButton.textContent = "Select target";
        const armClickButton = document.createElement("button");
        armClickButton.type = "button";
        armClickButton.id = "cg-arm-click";
        armClickButton.textContent = "Arm click";
        armClickButton.disabled = true;
        const cancelActionButton = document.createElement("button");
        cancelActionButton.type = "button";
        cancelActionButton.id = "cg-cancel-action";
        cancelActionButton.textContent = "Cancel";
        cancelActionButton.disabled = true;
        const typeEntry = document.createElement("textarea");
        typeEntry.id = "cg-type-text";
        typeEntry.className = "type-entry";
        typeEntry.rows = 2;
        typeEntry.maxLength = 2000;
        typeEntry.setAttribute("aria-label", "Text to enter into the selected field");
        typeEntry.placeholder = "Text to enter (replaces field contents; max 2,000 characters)";
        typeEntry.hidden = true;
        const armTypingButton = document.createElement("button");
        armTypingButton.type = "button";
        armTypingButton.id = "cg-arm-typing";
        armTypingButton.textContent = "Arm typing";
        armTypingButton.disabled = true;
        const scrollDownButton = document.createElement("button");
        scrollDownButton.type = "button";
        scrollDownButton.id = "cg-scroll-down";
        scrollDownButton.textContent = "Scroll down";
        const scrollTopButton = document.createElement("button");
        scrollTopButton.type = "button";
        scrollTopButton.id = "cg-scroll-top";
        scrollTopButton.textContent = "Top";
        const navigationGroup = document.createElement("details");
        navigationGroup.className = "tool-group";
        const navigationSummary = document.createElement("summary");
        navigationSummary.textContent = "Navigation · preview before opening";
        const navigationContent = document.createElement("div");
        navigationContent.className = "tool-group-content";
        const navigationLabel = document.createElement("p");
        navigationLabel.className = "navigation-label";
        navigationLabel.textContent = "Navigate · HTTP(S) only; opens a new tab after confirmation";
        const navigationActions = document.createElement("div");
        navigationActions.className = "navigation-actions";
        const urlEntry = document.createElement("input");
        urlEntry.type = "url";
        urlEntry.id = "cg-url-entry";
        urlEntry.className = "url-entry";
        urlEntry.maxLength = 2048;
        urlEntry.setAttribute("aria-label", "HTTP or HTTPS URL to open in a new tab");
        urlEntry.placeholder = "https://example.com";
        const previewUrlButton = document.createElement("button");
        previewUrlButton.type = "button";
        previewUrlButton.id = "cg-preview-url";
        previewUrlButton.textContent = "Preview URL";
        const openUrlLink = document.createElement("a");
        openUrlLink.id = "cg-open-url";
        openUrlLink.className = "url-open";
        openUrlLink.target = "_blank";
        openUrlLink.rel = "noopener noreferrer";
        openUrlLink.textContent = "Open in new tab";
        openUrlLink.hidden = true;
        const urlPreview = document.createElement("pre");
        urlPreview.id = "cg-url-preview";
        urlPreview.className = "url-preview";
        urlPreview.hidden = true;
        const actionPreview = document.createElement("pre");
        actionPreview.id = "cg-action-preview";
        actionPreview.className = "action-preview";
        actionPreview.hidden = true;

        const status = document.createElement("p");
        status.className = "status";
        status.setAttribute("role", "status");
        status.textContent = "Ready when you are.";
        const output = document.createElement("pre");
        output.id = "cg-page-output";

        let pageContext = "";
        let selectedElement: Element | null = null;
        let armedMode: "click" | "type" | null = null;
        let selectionOverlay: HTMLDivElement | null = null;
        let hoveredElement: Element | null = null;
        let actionObserver: MutationObserver | null = null;
        let selectionHandlers: {
          pointermove: (event: PointerEvent) => void;
          click: (event: MouseEvent) => void;
          escape: (event: KeyboardEvent) => void;
        } | null = null;
        let armedHandlers: {
          pointer: (event: PointerEvent | MouseEvent) => void;
          click: (event: MouseEvent) => void;
          escape: (event: KeyboardEvent) => void;
        } | null = null;
        const savedOutlines = new Map<Element, { outline: string; outlineOffset: string }>();

        // Fail closed for form controls and obvious financial/order actions.
        // Page-action controls are convenience features, never trading or payment automation.
        const restrictedActionPattern =
          /\b(?:buy|sell|trade|trading|order|orders|place order|submit|cancel|modify|market|limit|stop loss|take profit|position|square off|exit position|withdraw|deposit|transfer|payment|checkout|purchase|quantity|qty|shares|lots|symbol|trigger price|limit price)\b/i;
        const restrictedPagePattern =
          /\b(?:broker|brokerage|trading|trade|stocks?|equities|demat|portfolio|marketwatch|holdings|positions?|orders?|funds|forex|crypto|exchange|account\s+balance|available\s+margin|open\s+positions|profit\s+and\s+loss|p&l|buying\s+power|available\s+funds|net\s+liquidation|margin\s+used)\b/i;
        const isRestrictedActionTarget = (element: Element) => {
          // Include a bounded sample of rendered page text so generic dashboard
          // titles and unlabeled controls still inherit a conservative page-level
          // block when account/position context identifies financial activity.
          const pageContext = [
            location.hostname,
            location.pathname,
            document.title,
            document.body?.innerText?.slice(0, 20000),
          ].filter(Boolean).join(" ");
          const targetContext = [
            element.textContent,
            element.getAttribute("aria-label"),
            element.getAttribute("title"),
            element.getAttribute("name"),
            element.getAttribute("id"),
            element.getAttribute("data-testid"),
            element.getAttribute("value"),
            element.getAttribute("placeholder"),
            element.closest("label")?.textContent,
            element.closest("[role='group'], fieldset")?.textContent?.slice(0, 300),
          ].filter(Boolean).join(" ");
          return Boolean(element.closest("form")) ||
            restrictedPagePattern.test(pageContext) ||
            restrictedActionPattern.test(targetContext);
        };

        const isTextEntryTarget = (element: Element | null): element is HTMLInputElement | HTMLTextAreaElement => {
          if (!element || isRestrictedActionTarget(element)) return false;
          if (element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly;
          if (element instanceof HTMLInputElement) {
            return ["text", "email", "search", "url", "tel"].includes(element.type) &&
              !element.disabled && !element.readOnly;
          }
          return false;
        };

        const isSelectedTarget = (target: EventTarget | null) =>
          selectedElement !== null &&
          target instanceof Node &&
          (target === selectedElement || selectedElement.contains(target));

        const highlightElement = (element: Element) => {
          const style = (element as HTMLElement).style;
          if (!savedOutlines.has(element)) {
            savedOutlines.set(element, { outline: style.outline, outlineOffset: style.outlineOffset });
          }
          style.outline = "3px solid #f59e0b";
          style.outlineOffset = "2px";
        };

        const restoreOutline = (element: Element | null) => {
          if (!element) return;
          const saved = savedOutlines.get(element);
          if (!saved) return;
          const style = (element as HTMLElement).style;
          style.outline = saved.outline;
          style.outlineOffset = saved.outlineOffset;
          savedOutlines.delete(element);
        };

        const findPageElement = (x: number, y: number) => {
          return document.elementsFromPoint(x, y).find((element) =>
            element !== selectionOverlay &&
            !host.contains(element) &&
            element !== document.documentElement &&
            element !== document.body
          ) || null;
        };

        const describeTarget = (element: Element) => {
          const tag = element.tagName.toLowerCase();
          const role = element.getAttribute("role") || "";
          const type = element instanceof HTMLButtonElement || element instanceof HTMLInputElement
            ? element.type
            : element.getAttribute("type") || "";
          const editable = element.matches("input, textarea, select, [contenteditable='true']") ||
            Boolean(element.closest("[contenteditable='true']")) ||
            Boolean(element.querySelector("input, textarea, select, [contenteditable='true']"));
          const label = element.getAttribute("aria-label") ||
            element.getAttribute("title") ||
            element.getAttribute("placeholder") ||
            (editable
              ? "Editable or form control (value not read)"
              : (element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120)) ||
            "No visible label";
          const isSubmit = (element instanceof HTMLButtonElement && element.type === "submit") ||
            (element instanceof HTMLInputElement && (element.type === "submit" || element.type === "image"));
          const inForm = Boolean(element.closest("form"));
          const risk = isSubmit
            ? "May submit a form"
            : element instanceof HTMLAnchorElement
              ? "May navigate to another page"
              : inForm
                ? "Inside a form; may change or submit data"
                : "May trigger a page action";
          let safeHref = "";
          if (element instanceof HTMLAnchorElement) {
            try {
              const url = new URL(element.href);
              safeHref = url.origin + url.pathname;
            } catch {
              safeHref = "Link destination unavailable";
            }
          }
          return "Selected target: <" + tag + ">" +
            (role ? "\nRole: " + role : "") +
            "\nLabel: " + label +
            (type ? "\nType: " + type : "") +
            (safeHref ? "\nDestination: " + safeHref : "") +
            "\nRisk: " + risk;
        };

        const cleanupSelectionOverlay = () => {
          if (selectionOverlay && selectionHandlers) {
            selectionOverlay.removeEventListener("pointermove", selectionHandlers.pointermove, true);
            selectionOverlay.removeEventListener("click", selectionHandlers.click, true);
            document.removeEventListener("keydown", selectionHandlers.escape, true);
          }
          selectionOverlay?.remove();
          selectionOverlay = null;
          selectionHandlers = null;
          restoreOutline(hoveredElement);
          hoveredElement = null;
        };

        const cleanupArmedClick = () => {
          if (!armedHandlers) {
            if (armedMode === "type") typeEntry.disabled = false;
            armedMode = null;
            return;
          }
          document.removeEventListener("pointerdown", armedHandlers.pointer, true);
          document.removeEventListener("mousedown", armedHandlers.pointer, true);
          document.removeEventListener("click", armedHandlers.click, true);
          document.removeEventListener("keydown", armedHandlers.escape, true);
          armedHandlers = null;
          if (armedMode === "type") typeEntry.disabled = false;
          armedMode = null;
        };

        const cancelTargetAction = (message: string) => {
          cleanupSelectionOverlay();
          cleanupArmedClick();
          restoreOutline(selectedElement);
          selectedElement = null;
          armClickButton.disabled = true;
          armTypingButton.disabled = true;
          cancelActionButton.disabled = true;
          typeEntry.hidden = true;
          typeEntry.disabled = false;
          typeEntry.value = "";
          actionPreview.hidden = true;
          actionPreview.textContent = "";
          actionObserver?.disconnect();
          actionObserver = null;
          status.textContent = message;
        };
        const performTyping = () => {
          const target = selectedElement;
          const text = typeEntry.value;
          if (!target || !isTextEntryTarget(target) || isRestrictedActionTarget(target) || text.length === 0) {
            cancelTargetAction("This field is inside a form or appears related to financial, order, or payment activity. CG Companion will not type into it.");
            return;
          }
          try {
            target.focus();
            const prototype = target instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
            const valueSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
            if (!valueSetter) throw new Error("This field cannot be updated safely.");
            valueSetter.call(target, text);
            target.dispatchEvent(new InputEvent("input", {
              bubbles: true,
              inputType: "insertText",
              data: text,
            }));
            target.dispatchEvent(new Event("change", { bubbles: true }));
            cleanupArmedClick();
            restoreOutline(target);
            selectedElement = null;
            armClickButton.disabled = true;
            armTypingButton.disabled = true;
            cancelActionButton.disabled = true;
            typeEntry.hidden = true;
            typeEntry.disabled = false;
            typeEntry.value = "";
            actionPreview.textContent += "\n\nText entered into the selected field. The form was not submitted.";
            status.textContent = "Text entered. The form was not submitted.";
            actionObserver?.disconnect();
            actionObserver = null;
          } catch (error) {
            status.textContent = error instanceof Error
              ? "Could not enter text: " + error.message
              : "Could not enter text into the selected field.";
          }
        };

        typeEntry.addEventListener("input", () => {
          armTypingButton.disabled = !isTextEntryTarget(selectedElement) || typeEntry.value.length === 0;
        });

        const hideUrlPreview = () => {
          openUrlLink.hidden = true;
          urlPreview.hidden = true;
          openUrlLink.removeAttribute("href");
          urlPreview.textContent = "";
        };

        urlEntry.addEventListener("input", hideUrlPreview);
        // Keep the user's confirmed click as a normal browser link navigation.
        // The isolated-world injected function does not need extension messaging;
        // the browser itself opens target=_blank links from this shadow-root UI.
        openUrlLink.addEventListener("click", (event) => {
          try {
            const url = new URL(openUrlLink.href);
            if (
              (url.protocol !== "http:" && url.protocol !== "https:") ||
              url.username || url.password
            ) {
              throw new Error("Only safe HTTP(S) URLs can be opened.");
            }
            openUrlLink.href = url.href;
            status.textContent = "Opening the confirmed URL in a new tab…";
          } catch (error) {
            event.preventDefault();
            status.textContent = error instanceof Error
              ? error.message
              : "Could not open the confirmed URL.";
          }
        });
        previewUrlButton.addEventListener("click", () => {
          try {
            const url = new URL(urlEntry.value.trim());
            if (url.protocol !== "http:" && url.protocol !== "https:") {
              throw new Error("Only HTTP and HTTPS URLs are allowed.");
            }
            if (url.username || url.password) {
              throw new Error("URLs containing embedded usernames or passwords are not allowed.");
            }
            openUrlLink.href = url.href;
            urlPreview.textContent = "Destination: " + url.origin + url.pathname +
              "\nQuery or fragment: " + (url.search || url.hash ? "present (retained in the link, hidden in this preview)" : "none") +
              "\nNo page opens until you click Open in new tab.";
            openUrlLink.hidden = false;
            urlPreview.hidden = false;
            status.textContent = "URL validated. Review the destination, then click Open in new tab.";
          } catch (error) {
            hideUrlPreview();
            status.textContent = error instanceof Error
              ? error.message
              : "Enter a valid HTTP or HTTPS URL.";
          }
        });

        read.addEventListener("click", () => {
          const source = document.body;
          if (!source) {
            status.textContent = "This page has no readable body.";
            return;
          }
          const safeCopy = source.cloneNode(true) as HTMLElement;
          // Read visibility from the live page: innerText on this detached clone
          // can otherwise fall back to textContent and include CSS-hidden text.
          const isVisuallyHidden = (element: Element) => {
            let current: Element | null = element;
            while (current) {
              const style = window.getComputedStyle(current);
              if (style.display === "none" || style.contentVisibility === "hidden" || style.opacity === "0") return true;
              current = current.parentElement;
            }
            const ownStyle = window.getComputedStyle(element);
            return ownStyle.visibility === "hidden" || ownStyle.visibility === "collapse";
          };
          const sourceElements = Array.from(source.querySelectorAll("*"));
          const copyElements = Array.from(safeCopy.querySelectorAll("*"));
          sourceElements.forEach((element, index) => {
            const copy = copyElements[index];
            if (!copy) return;
            if (isVisuallyHidden(element)) copy.remove();
          });
          if (isVisuallyHidden(source)) safeCopy.replaceChildren();
          safeCopy.querySelectorAll("input, textarea, select, button, [role='button'], form, [contenteditable]:not([contenteditable='false']), [role='textbox'], [inert], [aria-hidden='true'], [hidden], script, style, noscript, iframe, object, embed").forEach((node) => node.remove());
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

        speak.addEventListener("click", () => {
          if (!pageContext) {
            status.textContent = "Read the page first.";
            return;
          }
          if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
            status.textContent = "Speech output is not available in this browser.";
            return;
          }
          try {
            const speech = window.speechSynthesis;
            speech.cancel();
            const utterance = new SpeechSynthesisUtterance(pageContext.slice(0, 8000));
            utterance.lang = document.documentElement.lang || navigator.language || "en-US";
            utterance.onstart = () => {
              status.textContent = "Reading page aloud using your browser or system voice.";
            };
            utterance.onend = () => {
              status.textContent = "Finished reading aloud.";
              stopSpeech.disabled = true;
            };
            utterance.onerror = (event) => {
              status.textContent = "Speech output failed: " + event.error;
              stopSpeech.disabled = true;
            };
            stopSpeech.disabled = false;
            status.textContent = "Voice playback queued locally. Click Stop voice to cancel.";
            speech.speak(utterance);
          } catch (error) {
            stopSpeech.disabled = true;
            status.textContent = error instanceof Error
              ? "Speech output could not start: " + error.message
              : "Speech output could not start.";
          }
        });

        stopSpeech.addEventListener("click", () => {
          window.speechSynthesis?.cancel();
          stopSpeech.disabled = true;
          status.textContent = "Voice stopped.";
        });

        scrollDownButton.addEventListener("click", () => {
          window.scrollBy({ top: Math.max(300, window.innerHeight * 0.75), behavior: "smooth" });
          status.textContent = "Scrolled down.";
        });

        scrollTopButton.addEventListener("click", () => {
          window.scrollTo({ top: 0, behavior: "smooth" });
          status.textContent = "Scrolled to the top.";
        });

        selectTargetButton.addEventListener("click", () => {
          cancelTargetAction("Previous target cleared.");
          selectionOverlay = document.createElement("div");
          selectionOverlay.setAttribute("aria-label", "Select a page element. The first click will not activate it.");
          selectionOverlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:rgba(59,130,246,.035);cursor:crosshair;touch-action:none;";
          const onPointerMove = (event: PointerEvent) => {
            const candidate = findPageElement(event.clientX, event.clientY);
            if (!candidate || candidate === hoveredElement) return;
            restoreOutline(hoveredElement);
            hoveredElement = candidate;
            highlightElement(candidate);
          };
          const onSelectClick = (event: MouseEvent) => {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            const candidate = findPageElement(event.clientX, event.clientY);
            if (!candidate) {
              status.textContent = "Choose a visible page element, not the page background.";
              return;
            }
            const interactive = candidate.closest("a, button, input, select, textarea, [role='button'], [role='link'], [onclick]");
            selectedElement = interactive && !host.contains(interactive) ? interactive : candidate;
            if (isRestrictedActionTarget(selectedElement)) {
              const blockedTarget = selectedElement;
              selectedElement = null;
              cleanupSelectionOverlay();
              restoreOutline(blockedTarget);
              armClickButton.disabled = true;
              armTypingButton.disabled = true;
              cancelActionButton.disabled = true;
              typeEntry.hidden = true;
              typeEntry.value = "";
              actionPreview.hidden = true;
              status.textContent = "Blocked: this target is inside a form or appears related to financial, trading, order, or payment activity. CG Companion will not click or type here.";
              return;
            }
            cleanupSelectionOverlay();
            highlightElement(selectedElement);
            armClickButton.disabled = false;
            typeEntry.hidden = !isTextEntryTarget(selectedElement);
            armTypingButton.disabled = !isTextEntryTarget(selectedElement) || typeEntry.value.length === 0;
            cancelActionButton.disabled = false;
            actionPreview.textContent = describeTarget(selectedElement) +
              "\n\nThe first click was blocked. Click Arm click, then click the highlighted target again to confirm.";
            if (isTextEntryTarget(selectedElement)) {
              actionPreview.textContent += "\n\nYou can enter text below, arm typing, then click this field again. Its current value is not read; it will be replaced and the form will not be submitted.";
            }
            actionPreview.hidden = false;
            status.textContent = isTextEntryTarget(selectedElement)
              ? "Text field selected. Enter text below or arm a normal click."
              : selectedElement instanceof HTMLInputElement && ["password", "file"].includes(selectedElement.type)
                ? "Password and file fields are not supported for automatic typing."
                : "Target selected. No page action has been triggered.";
          };
          const onEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancelTargetAction("Selection cancelled. The page was not clicked.");
              return;
            }
            if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
            if (event.target instanceof Node && host.contains(event.target)) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            status.textContent = "Keyboard activation is blocked while selecting. Click a target or press Escape.";
          };
          selectionHandlers = { pointermove: onPointerMove, click: onSelectClick, escape: onEscape };
          selectionOverlay.addEventListener("pointermove", onPointerMove, true);
          selectionOverlay.addEventListener("click", onSelectClick, true);
          document.addEventListener("keydown", onEscape, true);
          document.documentElement.append(selectionOverlay);
          actionObserver = new MutationObserver(() => {
            if (!host.isConnected) {
              cancelTargetAction("CG Companion was removed; pending page action cancelled.");
            } else if (selectedElement && !selectedElement.isConnected) {
              cancelTargetAction("The selected target disappeared; pending page action cancelled.");
            }
          });
          actionObserver.observe(document.documentElement, { childList: true, subtree: true });
          cancelActionButton.disabled = false;
          status.textContent = "Move over a page element and click once to select it. That first click will be blocked.";
        });

        const armPageAction = (mode: "click" | "type") => {
          if (!selectedElement || !selectedElement.isConnected) {
            cancelTargetAction("The selected target is no longer available.");
            return;
          }
          if (isRestrictedActionTarget(selectedElement)) {
            cancelTargetAction("This target appears related to financial, trading, order, or payment activity. CG Companion will not interact with it.");
            return;
          }
          if (mode === "type" && (!isTextEntryTarget(selectedElement) || typeEntry.value.length === 0)) {
            status.textContent = "Select a supported text field and enter text first.";
            return;
          }
          cleanupArmedClick();
          armedMode = mode;
          armClickButton.disabled = true;
          armTypingButton.disabled = true;
          if (mode === "type") typeEntry.disabled = true;
          status.textContent = mode === "type"
            ? "Typing armed. Click the highlighted field again to replace its contents; the form will not be submitted."
            : "Armed. Click the highlighted target again to confirm; other page clicks are blocked.";

          const guardPointer = (event: PointerEvent | MouseEvent) => {
            if (event.target instanceof Node && host.contains(event.target)) return;
            if (isSelectedTarget(event.target)) {
              if (selectedElement && isRestrictedActionTarget(selectedElement)) {
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation();
                cancelTargetAction("This target is now restricted because it appears related to financial, trading, order, or payment activity.");
                return;
              }
              // Suppress page pointer handlers for every armed action. A
              // pointerdown handler can trigger a side effect before the
              // final click guard gets a chance to revalidate the target.
              event.stopPropagation();
              event.stopImmediatePropagation();
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            status.textContent = "Only the highlighted target is armed. Click it again or Cancel.";
          };
          const guardEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancelTargetAction("Armed action cancelled. The page was not changed.");
              return;
            }
            if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
            if (event.target instanceof Node && host.contains(event.target)) return;
            if (isSelectedTarget(event.target)) {
              // Confirmation is deliberately a second physical click, never a
              // keyboard activation. Keep the target armed until that click.
              event.preventDefault();
              event.stopPropagation();
              event.stopImmediatePropagation();
              status.textContent = armedMode === "type"
                ? "Typing is armed. Click the highlighted field to confirm; keyboard activation is disabled."
                : "Click is armed. Click the highlighted target to confirm; keyboard activation is disabled.";
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            status.textContent = "Only the highlighted target is armed. Click it again or Cancel.";
          };
          const guardClick = (event: MouseEvent) => {
            if (event.target instanceof Node && host.contains(event.target)) return;
            if (isSelectedTarget(event.target)) {
              // Revalidate at the final activation boundary too. Page content can
              // change after pointerdown (including between pointerdown and click).
              if (selectedElement && isRestrictedActionTarget(selectedElement)) {
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation();
                cancelTargetAction("This target became restricted because the page now appears related to financial, trading, order, or payment activity.");
                return;
              }
              if (armedMode === "type") {
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation();
                performTyping();
                return;
              }
              cleanupArmedClick();
              restoreOutline(selectedElement);
              selectedElement = null;
              armClickButton.disabled = true;
              armTypingButton.disabled = true;
              cancelActionButton.disabled = true;
              typeEntry.hidden = true;
              typeEntry.value = "";
              actionPreview.textContent += "\n\nConfirmed. The page received your real click.";
              status.textContent = "Click confirmed. The page received the action.";
              actionObserver?.disconnect();
              actionObserver = null;
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            status.textContent = "Only the highlighted target is armed. Click it again or Cancel.";
          };
          armedHandlers = { pointer: guardPointer, click: guardClick, escape: guardEscape };
          document.addEventListener("pointerdown", guardPointer, true);
          document.addEventListener("mousedown", guardPointer, true);
          document.addEventListener("click", guardClick, true);
          document.addEventListener("keydown", guardEscape, true);
        };

        armClickButton.addEventListener("click", () => armPageAction("click"));

        armTypingButton.addEventListener("click", () => {
          if (!selectedElement || !isTextEntryTarget(selectedElement)) {
            status.textContent = "Select a supported text field first.";
            return;
          }
          if (typeEntry.value.length === 0) {
            status.textContent = "Enter the text to replace the field contents.";
            return;
          }
          actionPreview.textContent += "\n\nThe text above is locked for confirmation. The selected field will be replaced; the form will not be submitted.";
          armPageAction("type");
        });

        cancelActionButton.addEventListener("click", () => {
          cancelTargetAction("Page action cancelled. The selected element was not clicked.");
        });

        actions.append(read, copy, selection, speak, stopSpeech);
        handsActions.append(scrollDownButton, scrollTopButton, selectTargetButton, armClickButton, armTypingButton, cancelActionButton);
        pageActionsContent.append(handsLabel, handsActions, typeEntry);
        pageActionsGroup.append(pageActionsSummary, pageActionsContent);
        navigationActions.append(urlEntry, previewUrlButton, openUrlLink);
        navigationContent.append(navigationLabel, navigationActions, urlPreview);
        navigationGroup.append(navigationSummary, navigationContent);
        body.id = "cg-companion-body";
        body.append(message, actions, pageActionsGroup, navigationGroup, status, output, actionPreview);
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

openChatGPTButton.addEventListener("click", async () => {
  try {
    await browser.tabs.create({ url: "https://chatgpt.com/", active: true });
    setStatus("ChatGPT opened in a new tab. Copy page context separately and paste it yourself; nothing was sent.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not open ChatGPT.");
  }
});

handoffChatGPTButton.addEventListener("click", async () => {
  try {
    const context = await readPage();
    await navigator.clipboard.writeText(context);
    await browser.tabs.create({ url: "https://chatgpt.com/", active: true });
    setStatus("Page context copied. Paste it into ChatGPT when ready; nothing was sent automatically.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not copy page context and open ChatGPT.");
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
  const tab = await getActiveTab().catch((error) => {
    setStatus(error instanceof Error ? error.message : "Could not identify the webpage to capture.");
    return null;
  });
  if (!tab) return;

  // In a real action popup, the webpage remains the active tab behind the
  // popup. In the Gecko smoke-test harness, the popup is opened as an ordinary
  // extension tab, so activate the authorised source tab before capture and
  // restore the test popup afterwards.
  const popupTab = await browser.tabs.getCurrent();
  const shouldRestorePopup = Boolean(popupTab?.id && !tab.active);
  try {
    if (!tab.id || typeof tab.windowId !== "number") {
      throw new Error("The source browser window could not be identified.");
    }
    if (!tab.active) await browser.tabs.update(tab.id, { active: true });
    const image = await browser.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    previewNode.src = image;
    previewNode.hidden = false;
    contextNode.hidden = true;
    copyScreenshotButton.disabled = false;
    setStatus("Visible viewport captured locally. Copy it to paste into ChatGPT when you're ready.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not capture the visible tab.");
  } finally {
    if (shouldRestorePopup && popupTab?.id) {
      try { await browser.tabs.update(popupTab.id, { active: true }); } catch { /* Popup tab may have closed. */ }
    }
  }
});

copyScreenshotButton.addEventListener("click", async () => {
  try {
    if (previewNode.hidden || !previewNode.src.startsWith("data:image/png")) {
      throw new Error("Capture the visible tab first.");
    }
    const response = await fetch(previewNode.src);
    if (!response.ok) throw new Error("Could not prepare the screenshot image.");
    const imageBlob = await response.blob();
    if (imageBlob.type !== "image/png") throw new Error("The captured image is not a PNG.");
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": imageBlob }),
    ]);
    setStatus("Screenshot copied as an image. Open ChatGPT and press Ctrl+V to attach it. Nothing was uploaded by CG Companion.");
  } catch (error) {
    setStatus(error instanceof Error
      ? error.message + " You can still save the preview image and attach it manually."
      : "Could not copy the screenshot. You can still save the preview image and attach it manually.");
  }
});

fullPageButton.addEventListener("click", async () => {
  fullPageButton.disabled = true;
  try {
    const tab = await getActiveTab();
    await captureFullPage(tab);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not capture the full webpage.");
  } finally {
    fullPageButton.disabled = false;
  }
});

regionButton.addEventListener("click", async () => {
  try {
    const tab = await getActiveTab();
    const captureUrl = browser.runtime.getURL("/region-capture.html") + "?tabId=" + encodeURIComponent(String(tab.id));
    await browser.tabs.create({ url: captureUrl, active: true });
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not open region capture.");
  }
});

if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
  startRecordingButton.disabled = true;
  voiceStatusNode.textContent = "Local microphone recording is not supported in this browser.";
}

startRecordingButton.addEventListener("click", async () => {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    voiceStatusNode.textContent = "Local microphone recording is not supported in this browser.";
    return;
  }

  try {
    audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordingChunks = [];
    recordingBlob = null;
    saveRecordingButton.disabled = true;
    audioPreview.hidden = true;
    audioPreview.removeAttribute("src");
    audioPreview.load();
    if (recordingUrl) URL.revokeObjectURL(recordingUrl);
    recordingUrl = null;

    const supportedMimeType = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/ogg",
    ].find((mimeType) => MediaRecorder.isTypeSupported(mimeType));
    audioRecorder = supportedMimeType
      ? new MediaRecorder(audioStream, { mimeType: supportedMimeType })
      : new MediaRecorder(audioStream);

    audioRecorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) recordingChunks.push(event.data);
    });

    audioRecorder.addEventListener("stop", () => {
      const mimeType = audioRecorder?.mimeType || recordingChunks[0]?.type || "audio/webm";
      recordingBlob = new Blob(recordingChunks, { type: mimeType });
      recordingUrl = URL.createObjectURL(recordingBlob);
      audioPreview.src = recordingUrl;
      audioPreview.hidden = false;
      saveRecordingButton.disabled = recordingBlob.size === 0;
      voiceStatusNode.textContent = recordingBlob.size > 0
        ? `Recording ready (${recordingBlob.size.toLocaleString()} bytes). Audio stays on this device.`
        : "No audio data was captured.";
      audioStream?.getTracks().forEach((track) => track.stop());
      audioStream = null;
      startRecordingButton.disabled = false;
      stopRecordingButton.disabled = true;
    });

    audioRecorder.start(250);
    startRecordingButton.disabled = true;
    stopRecordingButton.disabled = false;
    voiceStatusNode.textContent = "Microphone is active. Click Stop when finished.";
  } catch (error) {
    audioStream?.getTracks().forEach((track) => track.stop());
    audioStream = null;
    startRecordingButton.disabled = false;
    stopRecordingButton.disabled = true;
    const errorName = error instanceof DOMException ? error.name : "";
    voiceStatusNode.textContent = errorName === "NotAllowedError" || errorName === "SecurityError"
      ? "Microphone permission was denied. Check this extension's microphone permission in your browser."
      : errorName === "NotFoundError"
        ? "No microphone was found."
        : error instanceof Error
          ? error.message
          : "Could not start microphone recording.";
  }
});

stopRecordingButton.addEventListener("click", () => {
  if (audioRecorder?.state !== "recording") return;
  voiceStatusNode.textContent = "Finishing recording…";
  audioRecorder.stop();
});

saveRecordingButton.addEventListener("click", () => {
  if (!recordingBlob || !recordingUrl || recordingBlob.size === 0) {
    voiceStatusNode.textContent = "Record some audio first.";
    return;
  }
  const extension = recordingBlob.type.includes("ogg") ? "ogg" : "webm";
  const anchor = document.createElement("a");
  anchor.href = recordingUrl;
  anchor.download = `cg-companion-recording-${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`;
  anchor.click();
  voiceStatusNode.textContent = "Audio saved locally. Attach the file to ChatGPT when you're ready.";
});



startDictationButton.addEventListener("click", async () => {
  const Recognition = localSpeechApi.SpeechRecognition;
  const language = dictationLanguageInput.value.trim();
  if (!Recognition || typeof Recognition.available !== "function" || typeof Recognition.install !== "function") {
    dictationStatusNode.textContent = "On-device speech recognition is not supported here. No online fallback is used.";
    return;
  }
  if (!isValidSpeechLanguageTag(language)) {
    dictationStatusNode.textContent = "Enter a valid language tag, such as en-IN or en-US.";
    return;
  }
  if (localRecognition) {
    dictationStatusNode.textContent = "Dictation is already active. Stop it before starting again.";
    return;
  }

  startDictationButton.disabled = true;
  dictationStatusNode.textContent = "Checking on-device language availability…";
  try {
    const options = createOnDeviceSpeechOptions(language);
    const availability = await Recognition.available(options);
    if (availability === "unavailable") {
      dictationStatusNode.textContent = "On-device dictation for " + language + " is not available. No audio was sent anywhere.";
      startDictationButton.disabled = false;
      return;
    }
    if (availability !== "available") {
      dictationStatusNode.textContent = "Installing the " + language + " on-device language pack…";
      const installed = await Recognition.install(options);
      dictationStatusNode.textContent = installed
        ? language + " language pack installed on this device. Click Start local dictation again."
        : "Could not install the " + language + " language pack. No online fallback was used.";
      startDictationButton.disabled = false;
      return;
    }

    const recognition = new Recognition();
    recognition.lang = language;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.processLocally = true;
    localRecognition = recognition;
    recognition.onresult = (event) => {
      let finalText = transcriptOutput.value;
      let interimText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result) continue;
        const phrase = result[0]?.transcript?.trim();
        if (!phrase) continue;
        if (result.isFinal) finalText += (finalText && !finalText.endsWith(" ") ? " " : "") + phrase;
        else interimText += (interimText ? " " : "") + phrase;
      }
      transcriptOutput.value = finalText;
      dictationStatusNode.textContent = interimText
        ? "Listening locally… " + interimText
        : "Listening locally. Audio is processed on this device.";
      copyTranscriptButton.disabled = finalText.trim().length === 0;
    };
    recognition.onerror = (event) => {
      dictationStatusNode.textContent = "Local speech recognition error: " + (event.error || "unknown error") + ". No online fallback was used.";
    };
    recognition.onend = () => {
      if (localRecognition === recognition) localRecognition = null;
      startDictationButton.disabled = false;
      stopDictationButton.disabled = true;
      dictationStatusNode.textContent = transcriptOutput.value.trim()
        ? "Dictation stopped. Transcript remains on this device."
        : "Dictation stopped. No transcript was produced.";
    };
    recognition.start();
    stopDictationButton.disabled = false;
    dictationStatusNode.textContent = "Listening in " + language + ". On-device processing only.";
  } catch (error) {
    localRecognition = null;
    startDictationButton.disabled = false;
    stopDictationButton.disabled = true;
    dictationStatusNode.textContent = error instanceof Error
      ? "Could not start local dictation: " + error.message + ". No online fallback was used."
      : "Could not start local dictation. No online fallback was used.";
  }
});

stopDictationButton.addEventListener("click", () => {
  if (!localRecognition) return;
  dictationStatusNode.textContent = "Stopping local dictation…";
  localRecognition.stop();
});

copyTranscriptButton.addEventListener("click", async () => {
  if (!transcriptOutput.value.trim()) {
    dictationStatusNode.textContent = "There is no transcript to copy yet.";
    return;
  }
  try {
    await navigator.clipboard.writeText(transcriptOutput.value);
    dictationStatusNode.textContent = "Transcript copied locally. Paste it into ChatGPT when ready.";
  } catch {
    dictationStatusNode.textContent = "Clipboard access was unavailable. You can select and copy the transcript manually.";
  }
});

window.addEventListener("pagehide", () => {
  if (audioRecorder?.state === "recording") audioRecorder.stop();
  localRecognition?.stop();
  localRecognition = null;
  audioStream?.getTracks().forEach((track) => track.stop());
  audioStream = null;
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
});

getActiveTab().catch(() => {
  titleNode.textContent = "Ready when you are";
  urlNode.textContent = "Open a regular webpage to get started.";
});
