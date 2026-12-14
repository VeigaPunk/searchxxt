// What a provider-supplied source is allowed to become in the UI. Titles are
// plain text; links and favicons are fetched by the browser, so only a plain
// https origin without credentials is accepted. http is refused as well: answer
// and source text is untrusted, every source the three providers return is
// https, and a plaintext destination is a downgrade with no upside. The host
// shown next to a source comes from `URL.hostname`, which is punycode, so
// `аpple.com` with a Cyrillic "а" cannot pose as `apple.com`.

import { sanitizeDetail } from "./errors.js";

/** Longest source title kept; provider titles are untrusted text. */
export const MAX_SOURCE_TITLE = 300;
const MAX_URL_LENGTH = 4096;

/**
 * An absolute https URL with no embedded credentials, normalized by the URL
 * parser, or null.
 */
export function safeSourceUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
  return url.href;
}

/**
 * The display shape of a source: a safe link or null, the punycode host, a
 * plain-text title, and a safe favicon or null. A refused link keeps its title;
 * only the link and host are dropped. The favicon is checked on its own because
 * it is a separate resource.
 *
 * @param {{ url?: unknown, title?: unknown, favicon?: unknown } | null | undefined} source
 * @returns {{ url: string|null, host: string, title: string, favicon: string|null }}
 */
export function presentSource(source) {
  const rawUrl = typeof source?.url === "string" ? source.url.trim() : "";
  const url = safeSourceUrl(rawUrl);
  // Shown as the app shows it: without a leading "www.".
  const host = url ? new URL(url).hostname.replace(/^www\.(?=.)/, "") : "";
  const title =
    sanitizeDetail(source?.title, { max: MAX_SOURCE_TITLE }) ||
    host ||
    sanitizeDetail(rawUrl, { max: MAX_SOURCE_TITLE });
  return { url, host, title, favicon: safeSourceUrl(source?.favicon) };
}
