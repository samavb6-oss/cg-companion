/**
 * This function is intentionally self-contained because browser.scripting
 * serializes it and executes it in the active page's isolated world.
 * It returns readable page text and accessible visual labels only after
 * excluding interactive/private UI. It does not inspect image pixels.
 */
export function collectPageContext() {
  const source = document.body;
  const safeUrl = location.origin + location.pathname;
  if (!source) {
    return { title: document.title, url: safeUrl, text: "" };
  }

  const excludedContentSelector =
    "input, textarea, select, button, [role='button'], form, [contenteditable]:not([contenteditable='false']), [role='textbox'], [inert], [aria-hidden='true'], [hidden], script, style, noscript, iframe, object, embed";

  const safeCopy = source.cloneNode(true) as HTMLElement;

  // innerText on a detached clone can fall back to textContent and include
  // content hidden by page CSS. Pair source and clone descendants before
  // removing anything, then exclude elements hidden in the live document.
  const isVisuallyHidden = (element: Element) => {
    if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return false;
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
  safeCopy.querySelectorAll(excludedContentSelector).forEach((node) => node.remove());

  const text = (safeCopy.innerText || safeCopy.textContent || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 12000);

  const visualLabels: string[] = [];
  const seenLabels = new Set<string>();
  const addLabel = (value: string | null | undefined) => {
    const label = (value || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!label || seenLabels.has(label) || visualLabels.length >= 40) return;
    seenLabels.add(label);
    visualLabels.push(label);
  };
  const readSafeText = (element: Element) => {
    if (element.matches(excludedContentSelector) || isVisuallyHidden(element)) return "";
    const copy = element.cloneNode(true) as HTMLElement;
    const sourceChildren = Array.from(element.querySelectorAll("*"));
    const copyChildren = Array.from(copy.querySelectorAll("*"));
    sourceChildren.forEach((child, index) => {
      const copyChild = copyChildren[index];
      if (!copyChild) return;
      if (isVisuallyHidden(child)) copyChild.remove();
    });
    copy.querySelectorAll(excludedContentSelector).forEach((node) => node.remove());
    return copy.textContent || "";
  };

  const visualNodes = source.querySelectorAll(
    "img[alt], img[title], figure, svg[aria-label], svg title, svg text, [role='img'][aria-label], [role='figure'][aria-label], canvas[aria-label], canvas[title]"
  );
  visualNodes.forEach((node) => {
    // Visual labels are collected from the live DOM in a separate pass, so
    // apply the same privacy and computed-visibility exclusions as article text.
    if (node.closest(excludedContentSelector) || isVisuallyHidden(node)) return;

    const tag = node.tagName.toLowerCase();
    if (tag === "figure") {
      const caption = node.querySelector("figcaption");
      if (caption) addLabel("Figure: " + readSafeText(caption));
      return;
    }
    if (tag === "title" && node.closest("svg")) {
      addLabel("SVG: " + readSafeText(node));
      return;
    }
    if (tag === "text" && node.closest("svg")) {
      // SVG text may be chart labels, diagram labels, or decorative text.
      // Keep the label neutral rather than assuming every SVG is a chart.
      addLabel("SVG text: " + readSafeText(node));
      return;
    }
    const label = node.getAttribute("aria-label");
    const alt = node.getAttribute("alt");
    const title = node.getAttribute("title");
    if (tag === "img") addLabel("Image: " + (alt || title || ""));
    else if (tag === "canvas") addLabel("Canvas: " + (label || title || ""));
    else addLabel("Visual: " + (label || title || ""));
  });

  const visualText = visualLabels.length
    ? "\n\nACCESSIBLE VISUAL LABELS (not pixel analysis):\n" + visualLabels.map((label) => "- " + label).join("\n")
    : "";

  return { title: document.title, url: safeUrl, text: text + visualText };
}
