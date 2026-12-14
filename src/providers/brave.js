// Brave Search Answers over `POST /res/v1/chat/completions` (SSE), with the web search fallback a
// key whose plan lacks Answers needs. The key travels straight from the extension to Brave.

import { SearchError, assertPrintableKey } from "../lib/contract.js";
import { withDetail } from "../lib/errors.js";
import { providerFetch, readJsonObject, readErrorText } from "../lib/http.js";
import { readSse } from "../lib/sse.js";
import { AnswerStreamParser, readableTitle } from "../lib/brave-parser.js";

export const id = "brave";

const BASE_URL = "https://api.search.brave.com";
const ANSWERS_PATH = "/res/v1/chat/completions";
const WEB_SEARCH_PATH = "/res/v1/web/search";
const SUBSCRIPTION_HEADER = "X-Subscription-Token";
const STATUS_SEARCHING = "Searching the web";
const FALLBACK_RESULTS = 10;
const MAX_QUERY_LENGTH = 4000;
const MAX_SEARCH_QUERY_LENGTH = 400;
const MAX_QUERY_WORDS = 50;
const MAX_SNIPPET = 300;

const FALLBACK_INTRO =
  "Your Brave Search API key's plan doesn't include Answers, so here are the top search results instead.";
const FALLBACK_REFUSED_MESSAGE =
  "Your Brave Search API plan doesn't include this request. Compare plans at api-dashboard.search.brave.com.";
const FALLBACK_NO_RESULTS = "Brave Search found no results for this question.";
const UNAUTHORIZED_MESSAGE = "Brave Search didn't accept your API key. Check it in Settings.";
const INVALID_KEY_MESSAGE =
  "Brave Search didn't accept that API key. Check it at api-dashboard.search.brave.com.";
const NO_PLAN_MESSAGE =
  "Your Brave Search API key has no plan. Add one at api-dashboard.search.brave.com.";
const KEY_FORBIDDEN_MESSAGE =
  "This API key isn't allowed to use Brave Search. Check its plan at api-dashboard.search.brave.com.";
const OUT_OF_CREDITS_MESSAGE =
  "Your Brave Search API plan has used up its credits or usage limit. Add credits or raise the limit, then try again.";
const RATE_LIMITED_MESSAGE = "Brave Search is rate-limiting requests. Try again in a moment.";
const SERVER_MESSAGE = "Brave Search had a server error. Try again in a moment.";
const UNKNOWN_MESSAGE = "Something went wrong talking to Brave Search.";
const NO_ANSWER_MESSAGE = "Brave Search didn't return an answer. Try again.";

const HTML_TAG = /<[^>]+>/g;
const WHITESPACE = /\s+/g;
const LISTING_MARKS = ["[", "]", "*"];

/**
 * Marks a plan refusal on the Answers endpoint. Only `streamAsk` handles it, by asking the web
 * search endpoint instead; the app remembers the refused key, but the extension asks per request.
 */
class PlanRefusal {}

/** The answer request: one user message, Search mode (the app's default). */
export function requestFor(query, apiKey) {
  return {
    url: `${BASE_URL}${ANSWERS_PATH}`,
    init: {
      method: "POST",
      headers: {
        [SUBSCRIPTION_HEADER]: String(apiKey ?? ""),
        Accept: "text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "brave",
        stream: true,
        messages: [{ role: "user", content: String(query ?? "").trim().slice(0, MAX_QUERY_LENGTH) }],
        enable_citations: true,
        web_search_options: { search_context_size: "medium" },
      }),
    },
  };
}

/** Streams one answer, falling back to a web search digest when the key's plan refuses Answers. */
export async function streamAsk({ query, apiKey, signal, onEvent, fetchImpl = globalThis.fetch }) {
  await onEvent({ type: "status", message: STATUS_SEARCHING });

  // `readSse` calls back synchronously, so events are queued: an async `onEvent` still sees them
  // in stream order, and the final await surfaces its failure.
  let writing = Promise.resolve();
  const emit = (event) => {
    writing = writing.then(() => onEvent(event));
    // One of the awaits below reports the failure; this only keeps it from being unhandled first.
    writing.catch(() => {});
  };

  /** The app's web search digest, used when the key's plan refuses Answers. */
  const searchFallback = async () => {
    const answer = await fallbackAnswer({ query, apiKey, signal, fetchImpl });
    if (answer.sources.length > 0) emit({ type: "sources", sources: answer.sources });
    emit({ type: "text", text: answer.text });
    await writing;
  };

  const { url, init } = requestFor(query, apiKey);
  const response = await providerFetch(fetchImpl, url, { ...init, signal }, "Brave Search");
  if (!response.ok) {
    const outcome = classify(braveError(await readErrorText(response)), response.status, apiKey);
    if (outcome.planRefusal) {
      await searchFallback();
      return;
    }
    throw outcome.error;
  }

  const parser = new AnswerStreamParser();
  const sources = [];
  const urlNumbers = new Map();
  const blindspots = [];
  let textSeen = false;

  const handlePiece = (piece) => {
    if (piece.type === "text") {
      if (piece.text === "") return;
      if (piece.text.trim() !== "") textSeen = true;
      emit({ type: "text", text: piece.text });
      return;
    }
    if (piece.type === "citation") {
      let number = urlNumbers.get(piece.url);
      if (number === undefined) {
        sources.push(sourceFor(piece));
        number = sources.length;
        urlNumbers.set(piece.url, number);
        emit({ type: "sources", sources: sources.slice() });
      }
      emit({ type: "text", text: `[${number}]` });
      return;
    }
    if (piece.type === "progress") {
      if (!textSeen) emit({ type: "status", message: piece.message });
      return;
    }
    blindspots.push(piece.text);
  };

  const handlePayload = (payload) => {
    if (payload.trim() === "" || payload === "[DONE]") return;
    const chunk = parseJsonObject(payload);
    if (!chunk) return;
    if (isObject(chunk.error)) throwStreamFailure(chunk.error, apiKey);
    if (!Array.isArray(chunk.choices)) return;
    for (const element of chunk.choices) {
      const delta = isObject(element) ? element.delta : null;
      if (!isObject(delta)) continue;
      const content = delta.content;
      if (typeof content !== "string" || content === "") continue;
      for (const piece of parser.feed(content)) handlePiece(piece);
    }
  };

  let failure = null;
  try {
    await readSse(response, handlePayload);
  } catch (error) {
    failure = error;
  }
  if (failure instanceof PlanRefusal) {
    await writing;
    await searchFallback();
    return;
  }
  await writing;
  if (failure) throw failure;

  for (const piece of parser.finish()) handlePiece(piece);
  if (blindspots.length > 0) {
    const heading = "## Knowledge gaps";
    const prefix = textSeen ? `\n\n${heading}\n\n` : `${heading}\n\n`;
    emit({ type: "text", text: prefix + blindspots.join("\n\n") });
  }
  await writing;
  if (!textSeen) throw new SearchError("server", NO_ANSWER_MESSAGE);
}

/**
 * Checks a pasted key with the cheapest authenticated read. A plan-limited key is still a key,
 * so only Brave's invalid-token, no-subscription and not-authorized answers reject it.
 */
export async function checkKey({ apiKey, signal, fetchImpl = globalThis.fetch }) {
  assertPrintableKey(apiKey, "Brave Search");
  const response = await providerFetch(
    fetchImpl,
    `${BASE_URL}${WEB_SEARCH_PATH}?q=brave&count=1`,
    {
      method: "GET",
      headers: { [SUBSCRIPTION_HEADER]: String(apiKey ?? ""), Accept: "application/json" },
      signal,
    },
    "Brave Search",
  );
  const body = await readJsonObject(response);
  const error = isObject(body?.error) ? body.error : null;
  const code = stringValue(error?.code);
  if (code === "SUBSCRIPTION_NOT_FOUND" || response.status === 404) {
    throw new SearchError("unauthorized", NO_PLAN_MESSAGE);
  }
  if (code === "RESOURCE_NOT_ALLOWED") {
    throw new SearchError("unauthorized", KEY_FORBIDDEN_MESSAGE);
  }
  if (
    code === "SUBSCRIPTION_TOKEN_INVALID" ||
    response.status === 401 ||
    response.status === 422
  ) {
    throw new SearchError("unauthorized", INVALID_KEY_MESSAGE);
  }
}

/** Web search over `GET /res/v1/web/search`: the fallback request and its parsed digest. */
async function fallbackAnswer({ query, apiKey, signal, fetchImpl }) {
  const response = await providerFetch(
    fetchImpl,
    fallbackUrl(query),
    {
      method: "GET",
      headers: { [SUBSCRIPTION_HEADER]: String(apiKey ?? ""), Accept: "application/json" },
      signal,
    },
    "Brave Search",
  );
  if (!response.ok) {
    const outcome = classify(braveError(await readErrorText(response)), response.status, apiKey);
    if (outcome.planRefusal) throw new SearchError("unknown", FALLBACK_REFUSED_MESSAGE);
    throw outcome.error;
  }
  const sources = parseWebSources(await readJsonObject(response));
  return { sources, text: fallbackText(sources) };
}

function sourceFor(citation) {
  const source = { url: citation.url, title: readableTitle(citation.url) };
  if (citation.favicon) source.favicon = citation.favicon;
  if (citation.snippet) source.snippet = citation.snippet;
  return source;
}

function fallbackUrl(query) {
  const url = new URL(`${BASE_URL}${WEB_SEARCH_PATH}`);
  url.searchParams.set("q", searchQuery(query));
  url.searchParams.set("count", String(FALLBACK_RESULTS));
  url.searchParams.set("text_decorations", "false");
  url.searchParams.set("result_filter", "web");
  return url.toString();
}

/** The first 50 words of the question, at most 400 characters: what a web search takes. */
function searchQuery(query) {
  const words = String(query ?? "").trim().split(WHITESPACE).filter((word) => word !== "").slice(0, MAX_QUERY_WORDS);
  return words.join(" ").slice(0, MAX_SEARCH_QUERY_LENGTH);
}

function parseWebSources(body) {
  const results = isObject(body?.web) && Array.isArray(body.web.results) ? body.web.results : [];
  const sources = [];
  for (const element of results) {
    if (sources.length >= FALLBACK_RESULTS) break;
    if (!isObject(element)) continue;
    const url = nonBlankString(element.url);
    if (!url) continue;
    const metaUrl = isObject(element.meta_url) ? element.meta_url : null;
    const thumbnail = isObject(element.thumbnail) ? element.thumbnail : null;
    const source = {
      url,
      title: clean(element.title) ?? readableTitle(url),
    };
    const favicon = metaUrl ? nonBlankString(metaUrl.favicon) : null;
    if (favicon) source.favicon = favicon;
    const image = thumbnail ? nonBlankString(thumbnail.src) : null;
    if (image) source.image = image;
    const snippet = clean(element.description)?.slice(0, MAX_SNIPPET);
    if (snippet) source.snippet = snippet;
    sources.push(source);
  }
  return sources;
}

/** The app's own listing of the fallback results, which is the answer when the plan has no Answers. */
function fallbackText(sources) {
  if (sources.length === 0) return `${FALLBACK_INTRO}\n\n${FALLBACK_NO_RESULTS}`;
  const lines = sources.map((source, index) => {
    const number = index + 1;
    const title = stripListingMarks(source.title) || readableTitle(source.url);
    const snippet = source.snippet ? ` — ${source.snippet}` : "";
    return `${number}. **${title}**${snippet} [${number}]`;
  });
  return `${FALLBACK_INTRO}\n\n${lines.join("\n")}`;
}

function stripListingMarks(title) {
  let value = title;
  for (const mark of LISTING_MARKS) value = value.replaceAll(mark, "");
  return value.trim();
}

/** Removes HTML tags and decodes the entities Brave emits; null when nothing readable is left. */
function clean(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const text = value
    .replace(HTML_TAG, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replace(WHITESPACE, " ")
    .trim();
  return text || null;
}

function throwStreamFailure(error, apiKey) {
  const outcome = classify(
    {
      status: intValue(error.status),
      code: stringValue(error.code),
      detail: stringValue(error.detail),
    },
    null,
    apiKey,
    true,
  );
  if (outcome.planRefusal) throw new PlanRefusal();
  throw outcome.error;
}

/**
 * Maps a Brave error to a plan refusal or to the user-facing failure. A code outranks the HTTP
 * status: the Answers and Web Search tables give OPTION_NOT_IN_PLAN for a plan without the
 * endpoint, 422 SUBSCRIPTION_TOKEN_INVALID for a key Brave does not know, 404
 * SUBSCRIPTION_NOT_FOUND for a key without a plan, and 403 RESOURCE_NOT_ALLOWED for a key that is
 * not authorized for the resource. Only OPTION_NOT_IN_PLAN is a plan refusal; every other 403 is
 * an authorization failure.
 */
function classify(error, httpStatus, apiKey, defaultServer = false) {
  const code = typeof error.code === "string" ? error.code.trim() : "";
  if (code === "OPTION_NOT_IN_PLAN") return { planRefusal: true };
  if (code === "SUBSCRIPTION_NOT_FOUND") {
    return { error: new SearchError("unauthorized", NO_PLAN_MESSAGE) };
  }
  if (code === "RESOURCE_NOT_ALLOWED") {
    return { error: new SearchError("unauthorized", UNAUTHORIZED_MESSAGE) };
  }
  let status = error.status ?? httpStatus;
  if (code === "SUBSCRIPTION_TOKEN_INVALID") status = 401;
  else if (
    code === "QUOTA_LIMITED" ||
    code === "USAGE_LIMIT_EXCEEDED" ||
    code === "CREDIT_EXHAUSTED"
  ) {
    status = 402;
  } else if (code === "RATE_LIMITED") status = 429;
  if (status === 401 || status === 403 || status === 422) {
    return { error: new SearchError("unauthorized", UNAUTHORIZED_MESSAGE) };
  }
  if (status === 402) return { error: new SearchError("out_of_credits", OUT_OF_CREDITS_MESSAGE) };
  if (status === 429) return { error: new SearchError("rate_limited", RATE_LIMITED_MESSAGE) };
  if (defaultServer || (status !== null && status >= 500 && status <= 599)) {
    return { error: new SearchError("server", SERVER_MESSAGE) };
  }
  return { error: new SearchError("unknown", unknownMessage(error.detail, apiKey)) };
}

function unknownMessage(detail, apiKey) {
  return withDetail(UNKNOWN_MESSAGE, detail, { secrets: [apiKey] });
}

function braveError(body) {
  const root = parseJsonObject(body);
  if (!root) return { status: null, code: null, detail: null };
  if (isObject(root.error)) {
    const error = root.error;
    return {
      status: intValue(error.status),
      code: stringValue(error.code) ?? stringValue(root.code),
      detail: stringValue(error.detail) ?? stringValue(root.detail),
    };
  }
  return {
    status: intValue(root.status),
    code: stringValue(root.code),
    detail: stringValue(root.detail),
  };
}

function intValue(value) {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function stringValue(value) {
  return typeof value === "string" ? value : null;
}

function nonBlankString(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}
