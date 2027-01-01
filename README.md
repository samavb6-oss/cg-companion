# CG Companion

A free browser companion for Chrome, Brave, Vivaldi, Edge, Chromium, Firefox and Waterfox.

**One codebase. Two browser build targets. No paid API required for the extension shell.**

## Current status
The first vertical slice provides:
- A browser-action popup.
- A draggable floating CG panel with Shadow DOM styling isolated from the host webpage.
- Panel actions to read page text, copy page context, and copy text explicitly selected by the user.
- User-triggered extraction of visible page text.
- User-triggered capture of the visible tab.
- User-triggered selected-region capture, with real-browser smoke coverage.
- User-triggered full-page capture using bounded viewport tiles stitched locally; fixed/sticky elements are temporarily hidden and restored, and the source page scroll position is restored after capture.
- User-triggered PNG clipboard handoff for captured viewport screenshots, selected-region crops and full-page images, so the user can paste either image into ChatGPT.
- Native speech output in the floating panel using the browser or operating-system voice, with an explicit Stop control.
- Local microphone recording in the extension popup using `getUserMedia` and `MediaRecorder`; users can preview and save the recording as WebM or Ogg.
- User-controlled Scroll down and Top controls for the current page.
- A two-step page-click flow: the first click selects and blocks a target; the user reviews its label and risk, arms the action, then physically clicks the highlighted target again. Other page clicks and keyboard activation of other controls are blocked while armed; Enter/Space activation is blocked during target selection.
- Confirmed text entry for supported text inputs and textareas: the user selects a field, enters replacement text in the panel, arms typing, then clicks the highlighted field again. The current field value is never read and the form is not submitted.
- Accessible labels and captions from images, SVGs, figures, and labelled chart/canvas elements included in page context when present; SVG text labels are included where exposed by the page.
- No background page collection and no transmission of page content or screenshots to a CG Companion server.

Accessible visual labels are metadata supplied by the webpage, not computer vision or chart-data extraction. Screenshots are captured locally; the new clipboard handoff copies the image to the operating-system clipboard only after an explicit click. The user then pastes it into ChatGPT. The popup can also open a blank ChatGPT tab on explicit request; page context is never placed in the URL, and the user must copy and paste it manually. CG Companion does not access a private ChatGPT API or upload the screenshot. Voice output passes the selected page text to the browser or operating-system speech engine and depends on available system voices. CG Companion does not upload that text itself, but it cannot guarantee that a browser or system voice processes speech locally; voice-engine privacy depends on the browser, operating system and selected voice. Microphone recording starts only after the user clicks Start mic and accepts the browser permission prompt. The recording stays in the extension popup until the user saves it; nothing is uploaded. Local speech-to-text is now available in browsers that expose the on-device `SpeechRecognition` API: the user chooses a BCP 47 language tag, starts dictation explicitly, and the extension sets `processLocally: true` for both availability checks and recognition. If local recognition or its language pack is unavailable, there is no remote fallback. Language packs may require a one-time browser download. The transcript stays in the popup until the user copies it; no audio or transcript is uploaded automatically. The automated smoke tests mock the recognition engine to verify the local-only contract and controls; they do not yet verify real acoustic transcription or language-pack installation on each browser. This is an early foundation, not a connected ChatGPT assistant yet.

## Browser targets
- Chromium family: Chrome, Brave, Vivaldi, Edge and Chromium.
- Gecko family: Firefox desktop 140+ (CI tested on 162.0.2) and Waterfox 6.7.11 (CI tested). Earlier Waterfox versions and Firefox for Android are not currently verified.

## Development
Requires Node.js 20+ and npm.

Use `npm ci` for a reproducible install from the committed lockfile. If you intentionally change dependencies, use `npm install` and commit both `package.json` and `package-lock.json` together.

```sh
npm ci
npm run dev
npm run build
npm run build:firefox
```

Build output is generated under `.output/`.

## Permissions and privacy
The first slice requests `activeTab`, `scripting` and `clipboardWrite`. Page actions never dispatch synthetic clicks: the first click is intercepted, the target and risk are previewed, and a second physical click is required after arming. Other page clicks and keyboard activations are blocked while armed; Enter/Space is blocked during target selection. Cancel (or Escape while armed) removes the pending action. Text entry is limited to text, email, search, URL, telephone and textarea controls; password and file fields are excluded. The existing field value is not read, replacement is capped at 2,000 characters, and the form is not submitted. The page receives standard input/change events, but some sites may ignore scripted input events. Target previews do not display form values, and link destinations are shown without query strings or fragments. For conservative action blocking, the extension may inspect static HTML attributes such as an element's `value` attribute locally alongside labels and page text. It does not read the live value currently typed into a field, include field values in page context or target previews, or transmit them. It does not request a microphone permission in the manifest: microphone access is requested from the extension popup only after the user clicks Start mic, using the browser's standard permission prompt. Recording is held locally in the popup and is not sent to a server. The popup stops the stream when recording ends or the popup closes. The popup uses the active-tab grant from the user opening the extension; it does not request broad permanent host access. Clipboard writing is used only after the user clicks the screenshot-copy button; the extension does not request clipboard-read access. It does not request permanent access to every website, read password/payment fields, or send page content, screenshots or microphone audio to a remote service. The Firefox build explicitly declares `required: ["none"]` for Mozilla's built-in data-collection consent system.

## Manual browser validation
Use [MANUAL-TESTING.md](MANUAL-TESTING.md) to record hands-on checks in each installed browser. Automated CI checks do not replace real-profile testing.

## Automated validation
The GitHub Actions workflow runs the dependency audit gate, TypeScript checks, Chromium and Firefox builds, manifest validation, Mozilla `web-ext lint` for Firefox, and ZIP packaging. High or critical npm audit findings fail the workflow. A successful run is required before treating either package as build-verified. Focused tests cover page-text privacy filters, editable-field exclusion, URL query/fragment redaction, credential removal, extraction limits, and accessible visual-label extraction. Real-browser CI smoke tests exercise Chromium, Google Chrome, Brave, Vivaldi, Microsoft Edge, Firefox 162.0.2 and Waterfox 6.7.11. The Chromium, Firefox and Waterfox suites cover popup page reading, privacy filtering, real toolbar-action `activeTab` grants, floating-panel insertion/removal, native speech output controls, fake-device microphone recording, scroll controls, two-step confirmed page clicks and keyboard guards, confirmed text entry without form submission, visible-tab screenshot capture, viewport and selected-region PNG clipboard handoff, selected-region PNG cropping, and full-page tile stitching with colour-band, fixed-header and scroll-restoration assertions. The Chrome, Brave, Vivaldi and Edge CI smoke tests verify extension installation and core browser runtime behaviour; they do not replace hands-on compatibility checks. Firefox and Waterfox tests use a CI-only toolbar placement that is restored before packaging; production manifests retain the normal least-privilege permissions.

These are automated runtime checks. Manual compatibility checks are still needed in Chrome, Brave, Vivaldi and Edge before claiming full support for those browsers.

## Planned milestones
1. Verify and package the Chromium and Firefox builds in CI. **Complete.**
2. Add selected-region and full-page capture where supported. **Selected-region capture is verified in Chromium, Firefox and Waterfox, including actual source-page crop dimensions and pixels. Full-page capture is now verified end-to-end in Chromium, Firefox and Waterfox: bounded tile stitching, fixed/sticky element suppression, scale-aware image dimensions, and original scroll-position restoration.**
3. Add accessible visual labels and SVG text to page context. **Initial metadata extraction complete; pixel-based image/chart interpretation remains open.**
4. Add browser-native voice input/output with explicit start/stop controls. **Native speech output, local microphone recording and local-only speech-to-text controls implemented. Real acoustic transcription and language-pack installation still need hands-on verification.**
5. Prototype a safe handoff into the user's existing ChatGPT workflow without pretending an unsupported private API exists. **Manual, user-controlled PNG clipboard handoff implemented; automatic integration remains open.**
6. Add permission-gated browser actions with confirmation before consequential operations. **Scroll controls, two-step click confirmation, confirmed text-field replacement, and validated HTTP(S) navigation complete; broader form workflows remain open. Navigation previews hide query/fragment values and open the exact destination in a new tab only after a user click.**
7. Run automated and manual compatibility checks across the supported browser matrix. **Automated real-browser CI tests pass in Chromium, Chrome, Brave, Vivaldi, Edge, Firefox and Waterfox. Hands-on manual compatibility checks in Chrome, Brave, Vivaldi and Edge remain open.**

## Project status
Early development. Browser installation and runtime behaviour must be verified before calling any browser supported.
