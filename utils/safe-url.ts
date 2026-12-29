/**
 * Display only the origin and path of a webpage URL.
 * Query strings and fragments can contain credentials or private state.
 */
export function sanitizePageUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only regular HTTP(S) page URLs are supported.");
  }
  return parsed.origin + parsed.pathname;
}
