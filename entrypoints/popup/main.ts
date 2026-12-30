import "./style.css";
import { browser } from "wxt/browser";
import { collectPageContext } from "../../utils/page-context";
import { sanitizePageUrl } from "../../utils/safe-url";

const attachButton = document.querySelector<HTMLButtonElement>("#attach")!;
const readButton = document.querySelector<HTMLButtonElement>("#read")!;
const captureButton = document.querySelector<HTMLButtonElement>("#capture")!;
const copyScreenshotButton = document.querySelector<HTMLButtonElement>("#copy-screenshot")!;
const regionButton = document.querySelector<HTMLButtonElement>("#capture-region")!;
const copyButton = document.querySelector<HTMLButtonElement>("#copy")!;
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

let audioStream: MediaStream | null = null;
let audioRecorder: MediaRecorder | null = null;
let recordingChunks: Blob[] = [];
let recordingBlob: Blob | null = null;
let recordingUrl: string | null = null;

async function getActiveTab() {
  // The popup can itself become the active tab/window after the action opens.
  // Always inspect all tab IDs; do not assume the popup's active tab is the
  // webpage on which the user invoked the extension.
  const candidates = await browser.tabs.query({});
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
        close.addEventListener("click", () => {
          window.speechSynthesis?.cancel();
          host.remove();
        });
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
        const speak = document.createElement("button");
        speak.type = "button";
        speak.textContent = "Read aloud";
        const stopSpeech = document.createElement("button");
        stopSpeech.type = "button";
        stopSpeech.textContent = "Stop voice";
        stopSpeech.disabled = true;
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

        actions.append(read, copy, selection, speak, stopSpeech);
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
    const tab = await getActiveTab();
    // The popup may be running in a tab or separate window during automation.
    // Activate the intended webpage before capturing its window's visible tab.
    await browser.tabs.update(tab.id!, { active: true });
    const image = await browser.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    previewNode.src = image;
    previewNode.hidden = false;
    contextNode.hidden = true;
    copyScreenshotButton.disabled = false;
    setStatus("Visible viewport captured locally. Copy it to paste into ChatGPT when you're ready.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not capture the visible tab.");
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

window.addEventListener("pagehide", () => {
  if (audioRecorder?.state === "recording") audioRecorder.stop();
  audioStream?.getTracks().forEach((track) => track.stop());
  audioStream = null;
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
});

getActiveTab().catch(() => {
  titleNode.textContent = "Ready when you are";
  urlNode.textContent = "Open a regular webpage to get started.";
});
