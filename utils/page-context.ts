/**
 * This function is intentionally self-contained because browser.scripting
 * serializes it and executes it in the active page's isolated world.
 * It returns readable page text only after excluding interactive/private UI.
 */
export function collectPageContext() {
  const source = document.body;
  const safeUrl = `${location.origin}${location.pathname}`;
  if (!source) {
    return { title: document.title, url: safeUrl, text: "" };
  }

  const safeCopy = source.cloneNode(true) as HTMLElement;
  safeCopy.querySelectorAll(
    "input, textarea, select, button, form, [contenteditable]:not([contenteditable='false']), [role='textbox'], script, style, noscript, iframe, object, embed"
  ).forEach((node) => node.remove());

  const text = (safeCopy.innerText || safeCopy.textContent || "")
    .replace(/\\s+/g, " ")
    .trim()
    .slice(0, 12000);

  return { title: document.title, url: safeUrl, text };
}
