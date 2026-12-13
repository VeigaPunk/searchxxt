// Provider-supplied text must never reach the UI word for word. Everything a
// provider body or stream says goes through here first: control characters and
// bidi/zero-width marks are removed, the user's own API key is redacted, the
// whitespace is collapsed and the result is capped. The caller keeps its own
// sentence in front so a provider cannot invent the notice the user reads.

/** Longest provider detail a notice may carry. */
export const MAX_ERROR_DETAIL = 200;

/**
 * C0/C1 controls, soft hyphen, zero-width and bidi format characters. Rendered
 * text cannot contain them; in a copied answer or an error body they only
 * spoof the reading order or hide text.
 */
const CONTROL_OR_FORMAT =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const WHITESPACE = /\s+/g;
const REDACTED = "[redacted]";
/** A run at least this long from inside the key is treated as the key itself. */
const MIN_FRAGMENT = 8;

/**
 * A safe, short rendering of untrusted provider text.
 *
 * @param {unknown} value
 * @param {{ max?: number, secrets?: Array<string|null|undefined> }} [options]
 *   `max` caps the result in code points; `secrets` are values that must never
 *   appear, in whole or as a long fragment of themselves.
 * @returns {string} plain text, never containing a secret
 */
export function sanitizeDetail(value, options = {}) {
  const max = Number.isFinite(options.max) && options.max > 0 ? Math.trunc(options.max) : MAX_ERROR_DETAIL;
  let text = String(value ?? "").replace(CONTROL_OR_FORMAT, " ");
  text = redactSecrets(text, options.secrets);
  text = text.replace(WHITESPACE, " ").trim();
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join("");
}

/**
 * Our own sentence, followed by a sanitized provider detail when there is one.
 * A detail that merely repeats the sentence is dropped.
 */
export function withDetail(message, detail, options = {}) {
  const base = String(message ?? "").trim();
  const clean = sanitizeDetail(detail, options);
  if (!clean || clean === base || (base && base.includes(clean))) return base;
  return base ? `${base} ${clean}` : clean;
}

/** Replaces every occurrence of each secret, and long fragments of it. */
export function redactSecrets(text, secrets) {
  let result = String(text ?? "");
  for (const secret of secretList(secrets)) {
    result = result.replace(secretPattern(secret), REDACTED);
    const encoded = safeEncode(secret);
    if (encoded !== secret) result = result.replace(secretPattern(encoded), REDACTED);
    if (secret.length >= MIN_FRAGMENT) result = redactFragments(result, secret);
  }
  return result;
}

function secretList(secrets) {
  if (!Array.isArray(secrets)) return [];
  const seen = new Set();
  const list = [];
  for (const value of secrets) {
    const secret = String(value ?? "");
    if (!secret || seen.has(secret)) continue;
    seen.add(secret);
    list.push(secret);
  }
  // Longest first, so a key that contains another secret is removed whole.
  return list.sort((left, right) => right.length - left.length);
}

function secretPattern(secret) {
  return new RegExp(escapeRegExp(secret), "gi");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function safeEncode(secret) {
  try {
    return encodeURIComponent(secret);
  } catch {
    return secret;
  }
}

/**
 * Redacts the longest run starting at each position that also occurs inside
 * [secret]. A run shorter than eight characters is not enough to identify the
 * key, so ordinary words are left alone.
 */
function redactFragments(text, secret) {
  const lowerSecret = secret.toLowerCase();
  let result = "";
  let index = 0;
  while (index < text.length) {
    let matched = 0;
    let end = index + MIN_FRAGMENT;
    while (end <= text.length && lowerSecret.includes(text.slice(index, end).toLowerCase())) {
      matched = end - index;
      end += 1;
    }
    if (matched >= MIN_FRAGMENT) {
      result += REDACTED;
      index += matched;
      continue;
    }
    result += text[index];
    index += 1;
  }
  return result;
}
