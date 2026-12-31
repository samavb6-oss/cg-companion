# Installing a CG Companion test build

These instructions install a locally built test version. They do not publish the extension to a browser store or connect it automatically to ChatGPT.

## 1. Download and extract the build archive

Download the `cg-companion-builds.zip` artifact from the project's GitHub Actions run. Extract the outer ZIP into a folder you can find again.

The extracted folder contains:
- `chrome-mv3/` — unpacked Chromium-family extension.
- `firefox-mv2/` — unpacked Firefox-family extension.
- `cg-companion-0.1.0-chrome.zip` and `cg-companion-0.1.0-firefox.zip` — packaged copies of those builds.
- `cg-companion-0.1.0-sources.zip` — source snapshot.

Use the unpacked folders for the browser installation steps below. Do not select the outer ZIP or the source ZIP.

## 2. Chromium, Chrome, Brave, Vivaldi and Edge

Repeat these steps separately in each browser you want to test:

1. Open the browser's extensions page:
   - Chrome / Chromium: `chrome://extensions`
   - Brave: `brave://extensions`
   - Vivaldi: `vivaldi://extensions`
   - Edge: `edge://extensions`
2. Turn on **Developer mode**.
3. Choose **Load unpacked**.
4. Select the extracted `chrome-mv3` folder — the folder containing `manifest.json`.
5. Confirm that CG Companion appears in the extensions list. Pin it to the toolbar if you want convenient access.

To remove the test build, return to the extensions page and choose **Remove** on CG Companion.

## 3. Firefox and Waterfox

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **This Firefox** (or the equivalent current-browser section in Waterfox).
3. Choose **Load Temporary Add-on…**.
4. Open the extracted `firefox-mv2` folder and select its `manifest.json`.
5. Confirm that CG Companion appears in the temporary extensions list.

A temporary add-on is removed when the browser closes. Load it again after restarting the browser. This build is not a signed, permanent Firefox installation package; permanent distribution requires the appropriate Mozilla signing process.

## 4. First safe test

Use an ordinary public webpage with no account, private messages, payment details or other sensitive information.

1. Open the page, then open CG Companion from the browser toolbar.
2. Try **Read page** and confirm the page title/text appears in the popup.
3. Try **Add floating panel**, confirm it appears on the page, then use the same action to remove it.
4. Try **Capture visible tab**. Review the preview, then choose the copy button only if you want the image on your system clipboard. Paste it manually into a text editor to verify the handoff.
5. Try **Full page capture** on a long, ordinary page. Check that the original page scroll position is restored.
6. Try selected-region capture and verify the preview before copying.
7. Test microphone recording only if you want to: choose Start mic, review the browser's permission prompt, record a short non-sensitive sample, stop, preview and save it. No recording is automatically uploaded.
8. Test local dictation only if the browser exposes on-device speech recognition and has the selected language pack available. If it is unavailable, there is no remote transcription fallback.

Stop if a permission prompt or behaviour differs from what you expect. You can remove the extension using the browser steps above.

## 5. What this test build does not do

- It does not automatically open ChatGPT, sign in to ChatGPT, call a private ChatGPT API, or upload page content, screenshots or microphone audio.
- It does not read cookies, passwords, payment fields or clipboard contents.
- It does not submit forms or perform trading/order actions.
- Accessible image/chart labels are webpage-provided text metadata, not computer vision or extraction of underlying chart data.

## 6. Record compatibility results

Use the [manual browser validation checklist](MANUAL-TESTING.md) to record results consistently across browsers.

Automated CI browser tests are not a substitute for checking the actual browser profile and desktop environment. Record the browser name/version and whether each feature worked, especially microphone permission, local dictation, screenshot clipboard paste and full-page capture. Do not report a browser as manually verified until those checks have been completed in that browser.
