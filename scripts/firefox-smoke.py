#!/usr/bin/env python3
"""Real Firefox runtime smoke test for the built CG Companion extension.

The test installs the extension temporarily, pins its toolbar action in the
generated CI manifest, and clicks the real Firefox toolbar button. This grants
activeTab to the fixture tab. The test-only toolbar placement is restored
before packaging; no additional host permission is added.
"""
from __future__ import annotations

import json
import os
import shutil
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait


ROOT = Path(__file__).resolve().parents[1]
EXTENSION_DIR = ROOT / ".output" / "firefox-mv2"
MANIFEST_PATH = EXTENSION_DIR / "manifest.json"

FIXTURE = """<!doctype html>
<html><head><title>CG Companion Gecko smoke test</title>
<style>html,body{margin:0;background:linear-gradient(to bottom,rgb(250,0,200) 0 900px,rgb(0,180,0) 900px 1350px,rgb(0,0,250) 1350px 1800px);min-height:1800px}#capture-fixed-header{position:fixed;top:0;left:0;right:0;height:36px;background:rgb(255,0,0);z-index:99999}</style></head>
<body>
  <div id="capture-fixed-header">Fixed header should not appear in stitched capture</div>
  <main>
    <h1>Gecko integration fixture</h1>
    <p id="public-copy">This ordinary article text should be readable by CG Companion.</p>
    <button id="safe-action" type="button" onclick="window.fixtureActionCount = (window.fixtureActionCount || 0) + 1">Confirm click target</button>
    <button id="other-action" type="button" onclick="window.otherActionCount = (window.otherActionCount || 0) + 1">Other action</button>
    <section id="ordinary-type-fixture">
      <label>Type target <input id="type-target" type="text" value="ORIGINAL" oninput="window.typeInputCount = (window.typeInputCount || 0) + 1"></label>
      <label>Ordinary textarea <textarea>ORDINARY_TEXTAREA_FIXTURE</textarea></label>
    </section>
    <form id="blocked-form" onsubmit="window.typeFormSubmitted = (window.typeFormSubmitted || 0) + 1; return false;">
      <label>Private test field <input value="DO_NOT_COLLECT_INPUT_VALUE"></label>
      <textarea>DO_NOT_COLLECT_TEXTAREA_VALUE</textarea>
      <button id="form-action" type="button" onclick="window.formActionCount = (window.formActionCount || 0) + 1">Form action</button>
    </form>
    <div contenteditable="true">DO_NOT_COLLECT_EDITABLE_VALUE</div>
  </main>
  <script>document.body.dataset.fixtureScript = "DO_NOT_COLLECT_SCRIPT_VALUE";</script>
</body></html>"""


class FixtureHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        body = FIXTURE.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args: object) -> None:
        pass


def main() -> None:
    if not MANIFEST_PATH.is_file():
        raise SystemExit(f"Gecko build manifest not found: {MANIFEST_PATH}")

    original_manifest = MANIFEST_PATH.read_bytes()
    manifest = json.loads(original_manifest)
    if manifest.get("manifest_version") != 2:
        raise AssertionError("This Firefox runtime test expects the generated MV2 manifest.")

    # Make the extension action visible on Gecko browser toolbar so Selenium can
    # click the real browser button in chrome context and grant activeTab.
    server = HTTPServer(("127.0.0.1", 0), FixtureHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    fixture_url = (
        f"http://127.0.0.1:{server.server_port}/article"
        "?session=PRIVATE_QUERY_VALUE#private-fragment"
    )

    driver = None
    try:
        manifest.setdefault("browser_action", {})["default_area"] = "navbar"
        MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

        browser_name = os.environ.get("CG_BROWSER_NAME", "Firefox")
        binary_path = os.environ.get("CG_BROWSER_BINARY")
        options = webdriver.FirefoxOptions()
        if binary_path:
            options.binary_location = binary_path
        options.add_argument("-width=1280")
        options.add_argument("-height=900")
        # Fake microphone input and automatic permission acceptance are
        # isolated to CI; real users still receive the browser permission prompt.
        options.set_preference("media.navigator.streams.fake", True)
        options.set_preference("media.navigator.permission.disabled", True)
        # Reuse Firefox's resolved GeckoDriver for Waterfox. Selenium Manager
        # does not identify Waterfox's product version reliably, even though
        # the same GeckoDriver works with its Gecko/WebDriver implementation.
        geckodriver_path = os.environ.get("CG_GECKODRIVER_PATH")
        service = Service(
            executable_path=geckodriver_path,
            service_args=["--allow-system-access"],
        )
        driver = webdriver.Firefox(options=options, service=service)
        resolved_driver_path = shutil.which(driver.service.path) or driver.service.path
        if not Path(resolved_driver_path).is_file():
            raise AssertionError(f"GeckoDriver executable not found: {resolved_driver_path}")
        print(f"Using GeckoDriver: {resolved_driver_path}")
        driver_path_file = os.environ.get("CG_GECKODRIVER_PATH_FILE")
        if driver_path_file:
            Path(driver_path_file).write_text(resolved_driver_path, encoding="utf-8")
        extension = driver.install_web_extension(str(EXTENSION_DIR), permanent=False)
        print(f"Installed temporary {browser_name} extension: {extension.id}")

        driver.set_context(driver.CONTEXT_CHROME)
        extension_base = driver.execute_script(
            """
            const { ExtensionParent } = ChromeUtils.importESModule(
              "resource://gre/modules/ExtensionParent.sys.mjs"
            );
            const installed = ExtensionParent.GlobalManager.getExtension(arguments[0]);
            return installed?.baseURI?.spec || null;
            """,
            extension.id,
        )
        driver.set_context(driver.CONTEXT_CONTENT)
        if not extension_base or not extension_base.startswith("moz-extension://"):
            raise AssertionError(f"Could not resolve Firefox extension URL: {extension_base!r}")

        driver.get(fixture_url)
        fixture_handle = driver.current_window_handle
        assert driver.title == "CG Companion Gecko smoke test"
        print(f"Loaded {browser_name} fixture: {driver.current_url}")

        # Click the actual Firefox toolbar button, not a synthetic keyboard
        # event or a test-only host permission. This is the activeTab gesture.
        driver.set_context(driver.CONTEXT_CHROME)
        toolbar_button = WebDriverWait(driver, 12).until(
            lambda d: d.find_element(
                By.CSS_SELECTOR,
                f'toolbarbutton.webextension-browser-action[data-extensionid="{extension.id}"]',
            )
        )
        toolbar_button.click()
        driver.set_context(driver.CONTEXT_CONTENT)
        print(f"PASS: clicked the real {browser_name} toolbar action to grant activeTab.")

        # Waterfox does not implement WebDriver openWindow(); a new tab is sufficient
        # for the isolated extension-popup page and is supported by GeckoDriver.
        driver.switch_to.new_window("tab")
        driver.get(extension_base + "popup.html")
        wait = WebDriverWait(driver, 12)
        wait.until(lambda d: d.find_element(By.ID, "read").is_displayed())

        driver.find_element(By.ID, "read").click()
        wait.until(
            lambda d: d.find_element(By.ID, "context").is_displayed()
            or "Open a regular webpage first" in d.find_element(By.ID, "status").text
        )
        context = driver.find_element(By.ID, "context").text
        status = driver.find_element(By.ID, "status").text
        if "Gecko integration fixture" not in context or "ordinary article text" not in context:
            raise AssertionError(f"{browser_name} page-read/activeTab test failed: {status}; {context[:500]}")
        for private_value in (
            "PRIVATE_QUERY_VALUE",
            "private-fragment",
            "DO_NOT_COLLECT_INPUT_VALUE",
            "DO_NOT_COLLECT_TEXTAREA_VALUE",
            "DO_NOT_COLLECT_EDITABLE_VALUE",
            "DO_NOT_COLLECT_SCRIPT_VALUE",
        ):
            assert private_value not in context, f"Private fixture value leaked: {private_value}"
        print(f"PASS: {browser_name} popup reads the activeTab-authorized fixture and filters private content.")

        driver.find_element(By.ID, "start-recording").click()
        wait.until(lambda d: "Microphone is active" in d.find_element(By.ID, "voice-status").text)
        time.sleep(0.6)
        driver.find_element(By.ID, "stop-recording").click()
        wait.until(lambda d: "Recording ready" in d.find_element(By.ID, "voice-status").text)
        audio_info = driver.execute_script(
            """
            const preview = document.querySelector("#audio-preview");
            return {
              src: preview?.src || "",
              hidden: Boolean(preview?.hidden),
              saveEnabled: !document.querySelector("#save-recording")?.disabled,
            };
            """
        )
        audio_size = driver.execute_async_script(
            """
            const done = arguments[arguments.length - 1];
            fetch(document.querySelector("#audio-preview").src)
              .then(response => response.blob())
              .then(blob => done({ size: blob.size, type: blob.type }))
              .catch(error => done({ error: String(error) }));
            """
        )
        if not audio_info["src"].startswith("blob:") or audio_info["hidden"] or not audio_info["saveEnabled"]:
            raise AssertionError(f"{browser_name} local microphone preview failed: {audio_info}")
        if audio_size.get("size", 0) <= 0 or not audio_size.get("type", "").startswith("audio/"):
            raise AssertionError(f"{browser_name} microphone recording was empty: {audio_size}")
        print(f"PASS: {browser_name} records microphone audio locally ({audio_size['type']}, {audio_size['size']} bytes).")

        driver.execute_script(
            """
            class MockLocalRecognition {
              constructor() { this.processLocally = false; }
              start() {
                window.__cgSpeechProcessLocally = this.processLocally;
                this.onresult?.({
                  resultIndex: 0,
                  results: [{ isFinal: true, 0: { transcript: "local dictation verified" } }],
                });
              }
              stop() { this.onend?.(); }
            }
            MockLocalRecognition.available = async options => {
              window.__cgSpeechOptions = options;
              return "available";
            };
            MockLocalRecognition.install = async () => true;
            Object.defineProperty(window, "SpeechRecognition", {
              configurable: true, value: MockLocalRecognition
            });
            """
        )
        driver.find_element(By.ID, "start-dictation").click()
        wait.until(lambda d: "local dictation verified" in d.find_element(By.ID, "transcript-output").get_attribute("value"))
        local_dictation = driver.execute_script(
            """
            return {
              transcript: document.querySelector("#transcript-output")?.value || "",
              requestedLocal: window.__cgSpeechOptions?.processLocally,
              recognitionLocal: window.__cgSpeechProcessLocally,
            };
            """
        )
        if "local dictation verified" not in local_dictation["transcript"] or local_dictation["requestedLocal"] is not True or local_dictation["recognitionLocal"] is not True:
            raise AssertionError(f"{browser_name} did not enforce on-device speech recognition: {local_dictation}")
        driver.find_element(By.ID, "stop-dictation").click()
        wait.until(lambda d: "Dictation stopped" in d.find_element(By.ID, "dictation-status").text)
        print(f"PASS: {browser_name} enforces local-only dictation and stops cleanly (mocked recognition engine).")

        driver.find_element(By.ID, "attach").click()
        driver.switch_to.window(driver.window_handles[0])
        wait.until(lambda d: d.find_elements(By.ID, "cg-companion-root"))
        print(f"PASS: {browser_name} injects the floating companion into the authorized page.")

        driver.execute_script(
            """
            const root = document.getElementById('cg-companion-root');
            const read = [...(root?.shadowRoot?.querySelectorAll('button') || [])]
              .find(button => button.textContent.trim() === 'Read page');
            if (!read) throw new Error('Floating panel Read page button not found');
            read.click();
            """
        )
        wait.until(
            lambda d: "ordinary article text"
            in d.execute_script(
                "return document.getElementById('cg-companion-root')?.shadowRoot?.querySelector('#cg-page-output')?.textContent || ''"
            )
        )
        panel_text = driver.execute_script(
            "return document.getElementById('cg-companion-root')?.shadowRoot?.querySelector('#cg-page-output')?.textContent || ''"
        )
        assert "DO_NOT_COLLECT_INPUT_VALUE" not in panel_text
        assert "DO_NOT_COLLECT_EDITABLE_VALUE" not in panel_text
        print(f"PASS: {browser_name} floating panel reads page text without collecting private fields.")

        speech_state = driver.execute_script(
            """
            const root = document.getElementById("cg-companion-root");
            const buttons = [...(root?.shadowRoot?.querySelectorAll("button") || [])];
            const speak = buttons.find(button => button.textContent.trim() === "Read aloud");
            const stop = buttons.find(button => button.textContent.trim() === "Stop voice");
            const status = root?.shadowRoot?.querySelector(".status");
            if (!speak || !stop || !status) throw new Error("Speech controls were not found.");
            speak.click();
            const afterStart = status.textContent || "";
            stop.click();
            return { afterStart, afterStop: status.textContent || "" };
            """
        )
        if "Voice playback queued locally" not in speech_state["afterStart"] or speech_state["afterStop"] != "Voice stopped.":
            raise AssertionError(f"{browser_name} native speech controls failed: {speech_state}")
        print(f"PASS: {browser_name} starts native speech output and stops it on request.")

        panel_host = driver.find_element(By.ID, "cg-companion-root")
        panel_shadow = panel_host.shadow_root
        page_action_groups = panel_shadow.find_elements(By.CSS_SELECTOR, "details.tool-group")
        if not page_action_groups:
            raise AssertionError(f"{browser_name} page-actions accordion was not found.")
        page_action_groups[0].find_element(By.TAG_NAME, "summary").click()
        panel_shadow.find_element(By.ID, "cg-scroll-down").click()
        wait.until(lambda d: d.execute_script("return window.scrollY > 0"))
        panel_shadow.find_element(By.ID, "cg-scroll-top").click()
        wait.until(lambda d: d.execute_script("return window.scrollY === 0"))
        print(f"PASS: {browser_name} user-controlled scroll down and return-to-top actions work.")

        panel_shadow.find_element(By.ID, "cg-select-target").click()
        driver.execute_script("document.getElementById('other-action').focus()")
        ActionChains(driver).send_keys(Keys.ENTER).perform()
        if driver.execute_script("return window.otherActionCount || 0") != 0:
            raise AssertionError(f"{browser_name} keyboard activation was not blocked during selection.")
        print(f"PASS: {browser_name} blocks Enter activation while target selection is active.")
        safe_target = driver.find_element(By.ID, "safe-action")
        ActionChains(driver).move_to_element(safe_target).click().perform()
        wait.until(
            lambda d: "Selected target: <button>"
            in panel_shadow.find_element(By.ID, "cg-action-preview").text
        )
        first_click_count = driver.execute_script("return window.fixtureActionCount || 0")
        if first_click_count != 0:
            raise AssertionError(f"{browser_name} first click was not blocked: {first_click_count}")
        panel_shadow.find_element(By.ID, "cg-arm-click").click()
        driver.execute_script("document.getElementById('other-action').focus()")
        ActionChains(driver).send_keys(Keys.ENTER).perform()
        if driver.execute_script("return window.otherActionCount || 0") != 0:
            raise AssertionError(f"{browser_name} keyboard activation was not blocked while armed.")
        print(f"PASS: {browser_name} blocks Enter activation of other page controls while click is armed.")
        ActionChains(driver).move_to_element(safe_target).click().perform()
        wait.until(lambda d: d.execute_script("return window.fixtureActionCount === 1"))
        action_status = panel_shadow.find_element(By.CSS_SELECTOR, ".status").text
        if "Click confirmed" not in action_status:
            raise AssertionError(f"{browser_name} click confirmation status was missing: {action_status}")
        print(f"PASS: {browser_name} blocks the first page click and permits the real click only after arming and a second click.")

        panel_shadow.find_element(By.ID, "cg-select-target").click()
        type_target = driver.find_element(By.ID, "type-target")
        ActionChains(driver).move_to_element(type_target).click().perform()
        wait.until(
            lambda d: "Selected target: <input>"
            in panel_shadow.find_element(By.ID, "cg-action-preview").text
        )
        if driver.execute_script("return document.getElementById('type-target').value") != "ORIGINAL":
            raise AssertionError(f"{browser_name} first text-field click changed its value.")
        if driver.execute_script("return window.typeInputCount || 0") != 0:
            raise AssertionError(f"{browser_name} first text-field click was not blocked.")
        panel_shadow.find_element(By.ID, "cg-type-text").send_keys("CG typed text")
        if not panel_shadow.find_element(By.ID, "cg-arm-typing").is_enabled():
            raise AssertionError(f"{browser_name} Arm typing stayed disabled for a text input.")
        panel_shadow.find_element(By.ID, "cg-arm-typing").click()
        ActionChains(driver).move_to_element(type_target).click().perform()
        wait.until(lambda d: d.execute_script("return document.getElementById('type-target').value === 'CG typed text'"))
        if driver.execute_script("return window.typeInputCount || 0") != 1:
            raise AssertionError(f"{browser_name} text entry did not dispatch one input event.")
        if driver.execute_script("return window.typeFormSubmitted || 0") != 0:
            raise AssertionError(f"{browser_name} text entry unexpectedly submitted the form.")
        typing_status = panel_shadow.find_element(By.CSS_SELECTOR, ".status").text
        if "Text entered. The form was not submitted." not in typing_status:
            raise AssertionError(f"{browser_name} text-entry status was missing: {typing_status}")
        print(f"PASS: {browser_name} replaces the selected text field only after arming and a second click; form not submitted.")

        navigation_groups = panel_shadow.find_elements(By.CSS_SELECTOR, "details.tool-group")
        navigation_group = next(
            (group for group in navigation_groups if group.find_elements(By.ID, "cg-url-entry")),
            None,
        )
        if navigation_group is None:
            raise AssertionError(f"{browser_name} Navigation accordion was not found.")
        navigation_group.find_element(By.TAG_NAME, "summary").click()
        url_entry = panel_shadow.find_element(By.ID, "cg-url-entry")
        url_entry.click()
        url_entry.send_keys("javascript:alert(1)")
        panel_shadow.find_element(By.ID, "cg-preview-url").click()
        rejected_link_state = driver.execute_script(
            """
            const link = arguments[0];
            return {
              hidden: link.hidden,
              hasHref: link.hasAttribute("href"),
              href: link.getAttribute("href"),
              computedDisplay: getComputedStyle(link).display,
            };
            """,
            panel_shadow.find_element(By.ID, "cg-open-url"),
        )
        if not rejected_link_state["hidden"] or rejected_link_state["hasHref"] or rejected_link_state["href"]:
            raise AssertionError(
                f"{browser_name} exposed an unsafe javascript: URL: {rejected_link_state}"
            )
        if "Only HTTP and HTTPS URLs are allowed." not in panel_shadow.find_element(By.CSS_SELECTOR, ".status").text:
            raise AssertionError(f"{browser_name} did not explain the rejected URL scheme.")
        url_entry.clear()
        url_entry.send_keys(fixture_url)
        panel_shadow.find_element(By.ID, "cg-preview-url").click()
        url_preview = panel_shadow.find_element(By.ID, "cg-url-preview").text
        open_link = panel_shadow.find_element(By.ID, "cg-open-url")
        if not open_link.is_displayed() or open_link.get_attribute("href") != fixture_url:
            raise AssertionError(f"{browser_name} did not expose the exact validated URL.")
        if open_link.get_attribute("target") != "_blank":
            raise AssertionError(f"{browser_name} URL link did not open in a new tab.")
        if "noopener" not in open_link.get_attribute("rel") or "noreferrer" not in open_link.get_attribute("rel"):
            raise AssertionError(f"{browser_name} URL link lacks safe rel attributes.")
        if "PRIVATE_QUERY_VALUE" in url_preview or "private-fragment" in url_preview:
            raise AssertionError(f"{browser_name} URL preview exposed query or fragment data: {url_preview}")
        if "Query or fragment: present" not in url_preview:
            raise AssertionError(f"{browser_name} URL preview did not indicate hidden query/fragment data.")
        original_handle = driver.current_window_handle
        handles_before = set(driver.window_handles)
        open_link.click()
        wait.until(lambda d: len(d.window_handles) == len(handles_before) + 1)
        opened_handle = next(handle for handle in driver.window_handles if handle not in handles_before)
        driver.switch_to.window(opened_handle)
        wait.until(lambda d: d.find_element(By.ID, "public-copy"))
        if driver.current_url != fixture_url:
            raise AssertionError(f"{browser_name} opened an unexpected URL: {driver.current_url}")
        driver.close()
        driver.switch_to.window(original_handle)
        print(f"PASS: {browser_name} rejects unsafe URL schemes, hides query/fragment in preview, and opens the exact HTTP(S) URL only after a click.")

        driver.execute_script(
            "document.getElementById('cg-companion-root')?.shadowRoot?.querySelector(\"button[aria-label='Close CG Companion']\")?.click()"
        )
        wait.until(lambda d: not d.find_elements(By.ID, "cg-companion-root"))
        print(f"PASS: {browser_name} floating companion closes cleanly.")

        driver.switch_to.window(driver.window_handles[-1])
        driver.find_element(By.ID, "capture").click()
        try:
            wait.until(
                lambda d: d.find_element(By.ID, "preview").is_displayed()
                and (d.find_element(By.ID, "preview").get_attribute("src") or "").startswith("data:image/png")
            )
        except Exception as error:
            diagnostic = driver.execute_script(
                """
                const image = document.querySelector("#preview");
                return {
                  url: location.href,
                  title: document.title,
                  status: document.querySelector("#status")?.textContent || "",
                  previewHidden: Boolean(image?.hidden),
                  previewSrc: image?.getAttribute("src") || "",
                  previewDisplay: image ? getComputedStyle(image).display : null,
                  handles: window.name,
                };
                """
            )
            raise AssertionError(f"{browser_name} visible-tab capture did not produce a PNG preview: {diagnostic}") from error
        screenshot_pixel = driver.execute_script(
            """
            const image = document.querySelector("#preview");
            const canvas = document.createElement("canvas");
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Could not inspect the Firefox screenshot.");
            context.drawImage(image, 0, 0);
            return Array.from(context.getImageData(
              Math.floor(image.naturalWidth / 2),
              Math.floor(image.naturalHeight / 2),
              1, 1
            ).data);
            """
        )
        if screenshot_pixel[0] < 200 or screenshot_pixel[2] < 150:
            raise AssertionError(f"{browser_name} screenshot did not come from the magenta fixture: {screenshot_pixel}")
        print(f"PASS: {browser_name} captures the fixture window and displays a source-page PNG (center pixel {screenshot_pixel}).")

        # Exercise full-page tile stitching and scroll restoration in Gecko.
        fixture_handle = driver.window_handles[0]
        popup_handle = driver.current_window_handle
        driver.switch_to.window(fixture_handle)
        driver.execute_script("window.scrollTo(0, 123)")
        original_scroll_y = driver.execute_script("return window.scrollY")
        driver.switch_to.window(popup_handle)
        driver.find_element(By.ID, "capture-full-page").click()
        try:
            wait.until(lambda d: "Full page captured locally" in d.find_element(By.ID, "status").text)
        except Exception as error:
            status = driver.find_element(By.ID, "status").text
            raise AssertionError(f"{browser_name} full-page capture did not finish: {status}") from error
        full_page_result = driver.execute_script(
            """
            const image = document.querySelector("#preview");
            const canvas = document.createElement("canvas");
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Could not inspect the stitched full-page image.");
            context.drawImage(image, 0, 0);
            const x = Math.floor(image.naturalWidth / 2);
            const scale = image.naturalHeight / 1800;
            const sample = cssY => Array.from(context.getImageData(x, Math.round(cssY * scale), 1, 1).data);
            return {
              width: image.naturalWidth,
              height: image.naturalHeight,
              top: sample(10),
              magenta: sample(200),
              green: sample(1100),
              blue: sample(1600),
            };
            """
        )
        if full_page_result["width"] <= 0 or full_page_result["height"] <= 1500:
            raise AssertionError(f"{browser_name} full-page image dimensions were incorrect: {full_page_result}")
        if full_page_result["top"][0] <= 180 or full_page_result["top"][2] <= 120:
            raise AssertionError(f"{browser_name} fixed header was not suppressed: {full_page_result['top']}")
        if full_page_result["magenta"][0] <= 180 or full_page_result["magenta"][2] <= 120:
            raise AssertionError(f"{browser_name} top page band was not stitched: {full_page_result['magenta']}")
        if full_page_result["green"][1] <= 120 or full_page_result["green"][0] >= 80:
            raise AssertionError(f"{browser_name} middle page band was not stitched: {full_page_result['green']}")
        if full_page_result["blue"][2] <= 120 or full_page_result["blue"][0] >= 80:
            raise AssertionError(f"{browser_name} bottom page band was not stitched: {full_page_result['blue']}")
        driver.switch_to.window(fixture_handle)
        wait.until(lambda d: abs(d.execute_script("return window.scrollY") - original_scroll_y) <= 1)
        print(f"PASS: {browser_name} full-page capture stitched three colour bands ({full_page_result['width']}x{full_page_result['height']}), suppressed the fixed header, and restored scrollY={original_scroll_y}.")
        driver.switch_to.window(popup_handle)

        # Exercise selected-region capture through the extension's current
        # extension-page flow. This verifies activeTab/captureVisibleTab in Gecko.
        handles_before_region = set(driver.window_handles)
        driver.switch_to.window(popup_handle)
        driver.find_element(By.ID, "capture-region").click()
        wait.until(lambda d: len(set(d.window_handles) - handles_before_region) == 1)
        region_handle = next(handle for handle in driver.window_handles if handle not in handles_before_region)
        driver.switch_to.window(fixture_handle)
        wait.until(
            lambda d: d.execute_script(
                "return Boolean(document.getElementById('cg-companion-selection-overlay'))"
            )
        )
        viewport = driver.execute_script("return {width: window.innerWidth, height: window.innerHeight}")
        overlay = driver.find_element(By.ID, "cg-companion-selection-overlay")
        veil = overlay.shadow_root.find_element(By.CSS_SELECTOR, ".veil")
        ActionChains(driver).move_to_element_with_offset(
            veil,
            100 - viewport["width"] // 2,
            100 - viewport["height"] // 2,
        ).click_and_hold().move_by_offset(240, 140).release().perform()
        scroll_after_drag = driver.execute_script("return window.scrollY")
        if abs(scroll_after_drag - original_scroll_y) > 1:
            raise AssertionError(
                f"{browser_name} region selection changed page scroll before capture: {scroll_after_drag}"
            )
        driver.switch_to.window(region_handle)
        try:
            wait.until(
                lambda d: "Selected region captured and cropped locally"
                in d.find_element(By.ID, "status").text
            )
        except Exception as error:
            status = driver.find_element(By.ID, "status").text
            raise AssertionError(f"{browser_name} selected-region capture did not finish: {status}") from error
        region_dimensions = driver.execute_script(
            """
            const image = document.querySelector("#preview");
            return {width: image.naturalWidth, height: image.naturalHeight, visible: !image.hidden};
            """
        )
        if not region_dimensions["visible"] or region_dimensions["width"] < 100 or region_dimensions["height"] < 80:
            raise AssertionError(f"{browser_name} selected-region preview dimensions were incorrect: {region_dimensions}")
        if region_dimensions["width"] >= 1200 or region_dimensions["height"] >= 1000:
            raise AssertionError(f"{browser_name} selected-region preview unexpectedly contains most of the viewport: {region_dimensions}")
        region_pixel = driver.execute_script(
            """
            const image = document.querySelector("#preview");
            const canvas = document.createElement("canvas");
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Could not inspect the selected-region crop.");
            context.drawImage(image, 0, 0);
            return Array.from(context.getImageData(
              Math.floor(image.naturalWidth / 2),
              Math.floor(image.naturalHeight / 2),
              1, 1
            ).data);
            """
        )
        if region_pixel[0] <= 180 or region_pixel[1] >= 80 or region_pixel[2] <= 120:
            raise AssertionError(
                f"{browser_name} selected-region crop did not contain source-page pixels: {region_pixel}"
            )
        print(
            f"PASS: {browser_name} crops source-page pixels ({region_dimensions['width']}x"
            f"{region_dimensions['height']}), center={region_pixel}; selection preserved scrollY={scroll_after_drag}."
        )

        print(f"{browser_name} extension runtime smoke tests passed.")
    finally:
        try:
            if driver is not None:
                driver.quit()
        finally:
            try:
                server.shutdown()
            finally:
                try:
                    server.server_close()
                finally:
                    MANIFEST_PATH.write_bytes(original_manifest)


if __name__ == "__main__":
    main()
