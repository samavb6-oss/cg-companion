export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== "object" || message.type !== "CG_OPEN_CONFIRMED_URL") {
      return;
    }

    try {
      const url = new URL(typeof message.url === "string" ? message.url : "");
      if (
        (url.protocol !== "http:" && url.protocol !== "https:") ||
        url.username ||
        url.password
      ) {
        return { ok: false };
      }

      return browser.tabs.create({ url: url.href, active: true })
        .then(() => ({ ok: true }))
        .catch(() => ({ ok: false }));
    } catch {
      return { ok: false };
    }
  });
});
