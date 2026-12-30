# CG Companion

A free, open-source browser companion for Chrome, Brave, Vivaldi, Edge, Chromium, Firefox and Waterfox.

**One codebase. Two browser build targets. No paid API required for the extension shell.**

## Current status
The first vertical slice provides:
- A browser-action popup.
- A draggable floating CG panel with Shadow DOM styling isolated from the host webpage.
- Panel actions to read page text, copy page context, and copy text explicitly selected by the user.
- User-triggered extraction of visible page text.
- User-triggered capture of the visible tab.
- User-triggered selected-region capture, with a real-Chromium smoke test.
- User-triggered PNG clipboard handoff for both captured viewport screenshots and selected-region crops, so the user can paste either image into ChatGPT.
- Accessible labels and captions from images, SVGs, figures, and labelled chart/canvas elements included in page context when present; SVG text labels are included where exposed by the page.
- No background page collection and no transmission of page content or screenshots to a CG Companion server.

Accessible visual labels are metadata supplied by the webpage, not computer vision or chart-data extraction. Screenshots are captured locally; the new clipboard handoff copies the image to the operating-system clipboard only after an explicit click. The user then pastes it into ChatGPT. CG Companion does not automatically open ChatGPT, access a private ChatGPT API, or upload the screenshot. This is an early foundation, not a connected ChatGPT assistant yet.

## Browser targets
- Chromium family: Chrome, Brave, Vivaldi, Edge and Chromium.
- Firefox family: Firefox desktop 140+ and Waterfox 6.6+ (Gecko ESR 140 or newer). Firefox for Android is not currently a supported target.

## Development
Requires Node.js 20+ and npm.

```sh
npm install
npm run dev
npm run build
npm run build:firefox
```

Build output is generated under `.output/`.

## Permissions and privacy
The first slice requests `activeTab`, `scripting` and `clipboardWrite`. The popup uses the active-tab grant from the user opening the extension; it does not request broad permanent host access. Clipboard writing is used only after the user clicks the screenshot-copy button; the extension does not request clipboard-read access. It does not request permanent access to every website, read password/payment fields, or send page content or screenshots to a remote service. The Firefox build explicitly declares `required: ["none"]` for Mozilla's built-in data-collection consent system.

## Automated validation
The GitHub Actions workflow runs the dependency audit gate, TypeScript checks, Chromium and Firefox builds, manifest validation, Mozilla `web-ext lint` for Firefox, and ZIP packaging. High or critical npm audit findings fail the workflow. A successful run is required before treating either package as build-verified. Focused tests cover page-text privacy filters, editable-field exclusion, URL query/fragment redaction, credential removal, extraction limits, and accessible visual-label extraction. The real-Chromium smoke test exercises popup page reading, privacy filtering, floating-panel insertion/removal, visible-tab screenshot capture, viewport and selected-region PNG clipboard handoff, and selected-region PNG cropping.

Browser-specific runtime compatibility still requires testing in the actual target browsers.

## Planned milestones
1. Verify and package the Chromium and Firefox builds in CI. **Complete.**
2. Add selected-region and full-page capture where supported. **Selected-region capture complete; full-page capture remains open.**
3. Add accessible visual labels and SVG text to page context. **Initial metadata extraction complete; pixel-based image/chart interpretation remains open.**
4. Add browser-native voice input/output with explicit start/stop controls.
5. Prototype a safe handoff into the user's existing ChatGPT workflow without pretending an unsupported private API exists. **Manual, user-controlled PNG clipboard handoff implemented; automatic integration remains open.**
6. Add permission-gated browser actions with confirmation before consequential operations.
7. Run automated and manual compatibility checks across the supported browser matrix.

## Project status
Early development. Browser installation and runtime behaviour must be verified before calling any browser supported.
