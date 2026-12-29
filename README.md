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
- No background page collection and no transmission of page content to a server.

This is an early foundation, not a connected ChatGPT assistant yet. The extension currently displays and captures context locally; an approved, reliable assistant handoff is a separate milestone.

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

The first slice requests `activeTab` and `scripting`. The popup uses the active-tab grant from the user opening the extension; it does not request broad permanent host access. It does not request permanent access to every website, read password/payment fields, or send page content to a remote service. The Firefox build explicitly declares `required: ["none"]` for Mozilla's built-in data-collection consent system.

## Automated validation

The GitHub Actions workflow runs the dependency audit gate, TypeScript checks, Chromium and Firefox builds, manifest validation, Mozilla `web-ext lint` for Firefox, and ZIP packaging. High or critical npm audit findings fail the workflow. A successful run is required before treating either package as build-verified. CI also runs focused tests for page-text filtering, editable-field exclusion, URL query/fragment redaction (including the popup's displayed URL), credential removal, and the 12,000-character extraction limit. It also launches the Chromium extension in a real browser to exercise popup page reading, privacy filtering, floating-panel insertion/removal, and visible-tab screenshot capture. Browser-specific runtime compatibility still requires testing in the actual target browsers.

## Planned milestones

1. Verify and package the Chromium and Firefox builds in CI.
2. Add selected-region and full-page capture where supported.
3. Add browser-native voice input/output with explicit start/stop controls.
4. Prototype a safe handoff into the user's existing ChatGPT workflow without pretending an unsupported private API exists.
5. Add permission-gated browser actions with confirmation before consequential operations.
6. Run automated and manual compatibility checks across the supported browser matrix.

## Project status

Early development. Browser installation and runtime behaviour must be verified before calling any browser supported.
