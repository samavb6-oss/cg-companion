# CG Companion manual browser validation

Use this checklist to record hands-on results in the actual browser and desktop environment. Automated CI coverage does not replace these checks.

## Test setup

- The local safe test fixture is inside `cg-companion-0.1.0-sources.zip`, not the unpacked browser-build folders. Extract that source ZIP into a separate folder; the fixture is at `manual-test/fixture.html` inside it. You can also use a non-sensitive public webpage.
- Do not use pages containing private messages, account details, payment information, passwords, or trading/order controls.
- To serve the fixture, open a terminal in the extracted source folder (the folder containing `manual-test/`) and run:

  ```sh
  python3 -m http.server 8000 --bind 127.0.0.1 --directory manual-test
  ```

  Then open `http://127.0.0.1:8000/fixture.html` in the browser being tested. The server is bound to loopback only; it does not expose the fixture to your local network. Stop it with Ctrl+C when finished.
- The fixture has no external dependencies or network calls. Its button only increments a local counter; it has no form submission. All field values are synthetic sentinels.
- Record the browser version and operating system. Test each browser independently.
- Install the unpacked build using [INSTALLATION.md](INSTALLATION.md). Firefox and Waterfox temporary add-ons must be reloaded after a browser restart.
- Stop if a permission prompt or behaviour differs from the explanation in the UI.

## Results

For each browser, record **Pass**, **Fail**, or **Not tested**. Add a short note for failures; do not mark a feature as passed based only on CI.

| Browser | Version | OS / desktop | Install | Page context | Floating panel | Screenshots | Voice / dictation | Confirmed actions | Overall |
|---|---|---|---|---|---|---|---|---|---|
| Chrome | | | | | | | | | |
| Brave | | | | | | | | | |
| Vivaldi | | | | | | | | | |
| Edge | | | | | | | | | |
| Chromium | | | | | | | | | |
| Firefox | | | | | | | | | |
| Waterfox | | | | | | | | | |

## Feature checklist

### Installation and permissions

- [ ] Extension loads without manifest or runtime errors.
- [ ] The toolbar action opens the popup.
- [ ] The extension does not request permanent access to all websites.
- [ ] Microphone permission is requested only after the user starts microphone recording or dictation.
- [ ] Removing the extension through the browser's extension manager succeeds.

### Page context and floating panel

- [ ] Read page context on the local fixture.
- [ ] Confirm the visible article text and page title are included.
- [ ] Confirm the dummy password, email, text-input, textarea and editable-region values are not included in extracted context.
- [ ] Copy page context only after clicking Copy; paste into a local text editor to verify.
- [ ] Add the floating panel, move/use its controls, and remove it.
- [ ] Confirm no page content is sent automatically.

### Screenshots and clipboard

- [ ] Capture the visible tab and inspect the preview.
- [ ] Copy the screenshot only after clicking the copy button; paste into a local image-capable app.
- [ ] Select a small region and confirm the crop dimensions and visible content.
- [ ] Capture the long fixture page and confirm the stitched image is complete.
- [ ] Confirm the original page scroll position is restored after full-page capture.
- [ ] Confirm the sticky header does not create repeated overlays in the stitched image.

### Voice

- [ ] Speech output starts and the Stop control stops it.
- [ ] Start microphone recording only after reviewing the browser permission prompt.
- [ ] Record a short non-sensitive sample, stop, preview, and save it locally.
- [ ] Confirm recording is not uploaded automatically.
- [ ] If on-device speech recognition is available, test a language pack and verify a short transcript.
- [ ] If local recognition or its language pack is unavailable, confirm the extension reports that limitation and does not fall back to remote transcription.

### Page controls and confirmed actions

Use the fixture's harmless button and plain text input. Do not test against controls that send messages, submit forms, place orders, make purchases, or change account settings.

- [ ] Scroll down and Top controls operate on the current page.
- [ ] First click selects the fixture's harmless button and displays its label/risk preview without incrementing the counter.
- [ ] While a click action is armed, press Enter and Space with the selected button focused; neither key may increment the counter.
- [ ] The counter increments only after explicitly arming the action and confirming with a second physical click.
- [ ] Cancel/Escape clears a pending action.
- [ ] Keyboard activation of other controls is blocked while an action is armed.
- [ ] While text replacement is armed, press Enter and Space with the selected text field focused; neither key may replace its value.
- [ ] Confirmed text replacement works only after the required physical click on the harmless text input.
- [ ] Existing field content is not exposed in the panel and no form is submitted.
- [ ] URL preview hides query strings and fragments; opening the example.com HTTP(S) destination requires a user click.

## Reporting a failure

Include:
- Browser name and exact version.
- Operating system and desktop environment.
- The feature and exact steps used.
- Expected result and actual result.
- Any visible error text.
- Whether the issue reproduces after removing and reloading the test extension.

Do not attach screenshots or page context containing private information. Automated test results belong in the linked GitHub Actions run; this file is for manual checks only.
