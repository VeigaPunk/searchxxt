// Exa's answer route: `POST /answer` streams SSE. This is the Android app's
// ApiExaBackend without the state this extension does not keep: language
// detection, focus, history, Discover, related questions and the 401 retry with
// a refreshed credential.

import { EVENT, SearchError, assertPrintableKey } from "../lib/contract.js";
import { withDetail } from "../lib/errors.js";
import { providerFetch, readJsonObject } from "../lib/http.js";
import { readSse } from "../lib/sse.js";

export const id = "exa";

const ANSWER_URL = "https://api.exa.ai/answer";
const KEY_CHECK_URL = "https://api.exa.ai/websets/v0/teams/me";
const LABEL = "Exa";
const ACCEPT_SSE = "text/event-stream";
const ACCEPT_JSON = "application/json";
const SEARCHING = "Searching the web";
const MAX_QUERY_LENGTH = 4000;
const MAX_SNIPPET = 300;
const SYSTEM_PROMPT =
  "Answer in clear Markdown. Lead with the direct answer, then add brief supporting detail. " +
  "Use short paragraphs; use headings and lists only when they make the answer easier to scan.";
const NO_ANSWER_MESSAGE = "Exa didn't return an answer. Try again.";
const UNAUTHORIZED_MESSAGE = "Exa didn't accept your API key. Check it in Settings.";
const OUT_OF_CREDITS_MESSAGE = "Your Exa account is out of credits. Add credits and try again.";
const RATE_LIMITED_MESSAGE = "Exa is rate-limiting requests. Try again in a moment.";
const SERVER_MESSAGE = "Exa had a server error. Try again in a moment.";
const UNKNOWN_MESSAGE = "Something went wrong talking to Exa.";
const KEY_REJECTED_MESSAGE = "Exa didn't accept that API key. Check it at dashboard.exa.ai/api-keys.";
const KEY_FORBIDDEN_MESSAGE =
  "This API key isn't allowed to use Exa's API. Check its team at dashboard.exa.ai.";

/** The answer request, unfetched; pure so the panel can inspect it without a network. */
export function requestFor(query, apiKey) {
  const text = String(query ?? "").trim().slice(0, MAX_QUERY_LENGTH);
  return {
    url: ANSWER_URL,
    init: {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        Accept: ACCEPT_SSE,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: text, stream: true, model: "exa", systemPrompt: SYSTEM_PROMPT }),
    },
  };
}

export async function streamAsk({ query, apiKey, signal, onEvent, fetchImpl = fetch }) {
  await onEvent({ type: EVENT.STATUS, message: SEARCHING });

  const { url, init } = requestFor(query, apiKey);
  const response = await providerFetch(fetchImpl, url, { ...init, signal }, LABEL);
  if (!response.ok) throw await httpFailure(response, apiKey);

  // `readSse` dispatches payloads synchronously, so the events reach `onEvent` in
  // stream order; a promise it returns is awaited once the stream ends.
  const pending = [];
  const emit = (event) => {
    const result = onEvent(event);
    if (result && typeof result.then === "function") pending.push(result);
  };

  let textSeen = false;
  let failure = null;
  try {
    await readSse(response, (payload) => {
      textSeen = handleAnswerPayload(payload, textSeen, emit, apiKey);
    });
  } catch (error) {
    failure = error;
  }
  await Promise.all(pending);
  if (failure) throw failure;
  if (!textSeen) throw new SearchError("server", NO_ANSWER_MESSAGE);
}

export async function checkKey({ apiKey, signal, fetchImpl = fetch }) {
  assertPrintableKey(apiKey, LABEL);
  const response = await providerFetch(
    fetchImpl,
    KEY_CHECK_URL,
    {
      method: "GET",
      headers: { "x-api-key": apiKey, Accept: ACCEPT_JSON },
      signal,
    },
    LABEL,
  );
  // A valid key may not have access to this endpoint, so every other answer counts as usable.
  if (response.status === 401) throw new SearchError("unauthorized", KEY_REJECTED_MESSAGE);
  if (response.status === 403) throw new SearchError("unauthorized", KEY_FORBIDDEN_MESSAGE);
}

/** Feeds one SSE payload; returns whether answer text has been emitted so far. */
function handleAnswerPayload(payload, textSeen, emit, apiKey) {
  if (!payload.trim()) return textSeen;
  const chunk = parseJsonObject(payload);
  if (!chunk) return textSeen;
  if (chunk.tag === "ERROR") throw errorChunkFailure(chunk, apiKey);

  let seen = textSeen;
  if (Array.isArray(chunk.choices)) {
    for (const choice of chunk.choices) {
      const content = stringField(choice?.delta, "content");
      if (content) {
        emit({ type: EVENT.TEXT, text: content });
        // Whitespace is not an answer; a stream of only padding must still fail.
        if (content.trim()) seen = true;
      }
    }
  }
  if (Array.isArray(chunk.citations)) {
    const sources = chunk.citations.map(citationSource).filter((source) => source !== null);
    emit({ type: EVENT.SOURCES, sources });
  }
  return seen;
}

function citationSource(element) {
  if (!element || typeof element !== "object" || Array.isArray(element)) return null;
  const url = nonBlank(element, "url");
  if (!url) return null;
  const title = nonBlank(element, "title") ?? url;
  const text = stringField(element, "text")?.trim() ?? "";
  const snippet = text.slice(0, MAX_SNIPPET) || undefined;

  const source = { url, title };
  const favicon = nonBlank(element, "favicon");
  if (favicon) source.favicon = favicon;
  const image = nonBlank(element, "image");
  if (image) source.image = image;
  const publishedDate = nonBlank(element, "publishedDate");
  if (publishedDate) source.publishedDate = publishedDate;
  const author = nonBlank(element, "author");
  if (author) source.author = author;
  if (snippet) source.snippet = snippet;
  return source;
}

function errorChunkFailure(chunk, apiKey) {
  const error = chunk.payload?.error;
  const code = Number.isInteger(error?.code) ? error.code : null;
  const detail = stringField(error, "message");
  const options = { secrets: [apiKey] };
  // A rejection is always the fixed sentence; a server or unknown stream failure
  // carries a short sanitized detail so the user has something to act on.
  if (code === 401) return new SearchError("unauthorized", UNAUTHORIZED_MESSAGE);
  if (code === 402) return new SearchError("out_of_credits", OUT_OF_CREDITS_MESSAGE);
  if (code === 429) return new SearchError("rate_limited", RATE_LIMITED_MESSAGE);
  if (code !== null && code >= 500 && code <= 599) {
    return new SearchError("server", withDetail(SERVER_MESSAGE, detail, options));
  }
  return new SearchError("unknown", withDetail(UNKNOWN_MESSAGE, detail, options));
}

async function httpFailure(response, apiKey) {
  if (response.status === 401) return new SearchError("unauthorized", UNAUTHORIZED_MESSAGE);
  if (response.status === 402) return new SearchError("out_of_credits", OUT_OF_CREDITS_MESSAGE);
  if (response.status === 429) return new SearchError("rate_limited", RATE_LIMITED_MESSAGE);
  if (response.status >= 500 && response.status <= 599) {
    return new SearchError("server", SERVER_MESSAGE);
  }
  const body = await readJsonObject(response);
  return new SearchError(
    "unknown",
    withDetail(UNKNOWN_MESSAGE, stringField(body, "error"), { secrets: [apiKey] }),
  );
}

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function stringField(object, name) {
  const value = object?.[name];
  return typeof value === "string" ? value : undefined;
}

function nonBlank(object, name) {
  const value = stringField(object, name)?.trim();
  return value ? value : undefined;
}
