// The contract every module in this extension shares. Nothing here touches the DOM,
// `chrome.*` or `fetch`, so every provider module can be unit-tested under plain Node.

/** Search and answer providers, in the order the options page lists them. */
export const PROVIDERS = Object.freeze({
  exa: {
    id: "exa",
    label: "Exa",
    baseUrl: "https://api.exa.ai",
    keyHeader: "x-api-key",
    apiKeysUrl: "https://dashboard.exa.ai/api-keys",
  },
  parallel: {
    id: "parallel",
    label: "Parallel",
    baseUrl: "https://api.parallel.ai",
    keyHeader: "x-api-key",
    apiKeysUrl: "https://platform.parallel.ai",
  },
  brave: {
    id: "brave",
    label: "Brave Search",
    baseUrl: "https://api.search.brave.com",
    keyHeader: "X-Subscription-Token",
    apiKeysUrl: "https://api-dashboard.search.brave.com/app/keys",
  },
});

/** Provider ids in display order. */
export const PROVIDER_IDS = Object.freeze(["exa", "parallel", "brave"]);

/** True when [id] names a provider this extension can talk to. */
export function isProviderId(id) {
  return typeof id === "string" && Object.hasOwn(PROVIDERS, id);
}

/**
 * One piece of a provider's answer stream. Providers are streamed through
 * `streamAsk()` and yield only these shapes:
 *
 *   { type: "status",  message }          progress line, e.g. "Searching the web"
 *   { type: "sources", sources }          complete source list so far; index + 1 is the citation number
 *   { type: "text",    text }             markdown to append to the answer
 *
 * A source is `{ url, title, favicon?, image?, publishedDate?, author?, snippet? }`;
 * `url` and `title` are always non-empty strings.
 */
export const EVENT = Object.freeze({
  STATUS: "status",
  SOURCES: "sources",
  TEXT: "text",
});

/** User-facing message when no provider is configured yet. */
export const NO_PROVIDER_MESSAGE = "Add an API key in Settings to start searching.";

/** Body of an ask: one question, no follow-up turns. */
export function askRequest(query) {
  return { query: String(query ?? "").trim() };
}

/**
 * Thrown by a provider module when a request cannot produce an answer.
 * [kind] is one of `unauthorized`, `out_of_credits`, `rate_limited`, `network`,
 * `server`, `cancelled`, `unknown`; [message] is user-presentable.
 */
export class SearchError extends Error {
  constructor(kind, message, options) {
    super(message, options);
    this.name = "SearchError";
    this.kind = kind;
  }
}

/** `fetch` rejects with `AbortError` when the caller aborts; that is a Stop, not a failure. */
export function isAbort(error) {
  return error?.name === "AbortError";
}

/**
 * Every provider module in `src/providers/` exports exactly this interface, so the
 * side panel and the options page never branch on a provider:
 *
 *   export const id                        // "exa" | "parallel" | "brave"
 *   export function requestFor(query, apiKey)
 *          -> { url, init }                // pure; the answer request, unfetched
 *   export async function streamAsk({ query, apiKey, signal, onEvent, fetchImpl })
 *          -> Promise<void>                // emits EVENT.* events, rejects with SearchError
 *   export async function checkKey({ apiKey, signal, fetchImpl })
 *          -> Promise<void>                // resolves when usable, rejects with SearchError
 *
 * `onEvent` is called in stream order and may be async. `fetchImpl` defaults to
 * `globalThis.fetch` and exists so unit tests can answer with fixtures.
 */

/**
 * Rejects a pasted key that cannot be one: the app refuses any character outside
 * printable ASCII before it asks a provider.
 */
export function assertPrintableKey(key, label) {
  const value = String(key ?? "");
  if (!value || Array.from(value).some((char) => char <= " " || char > "~")) {
    throw new SearchError("unauthorized", `That doesn't look like a valid ${label} API key.`);
  }
}

/** Masked form of [key] for display: never more than its last 4 characters, fewer for short keys. */
export function keyPreview(key) {
  const value = String(key ?? "");
  return `••••${value.slice(-Math.min(4, Math.floor(value.length / 4)))}`;
}
