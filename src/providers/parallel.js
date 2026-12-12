// Parallel.ai Responses API: one streamed research answer plus its URL citations.
// The state machine mirrors ParallelBackend.kt's answer path, without the app's
// language directives, focus tools, history or related questions.

import { EVENT, SearchError, assertPrintableKey, isAbort } from "../lib/contract.js";
import { providerFetch, readErrorText } from "../lib/http.js";
import { readSse } from "../lib/sse.js";
import { applyCitations, pageSource } from "../lib/citations.js";

export const id = "parallel";

const RESPONSES_URL = "https://api.parallel.ai/v1/responses";
const MONITORS_URL = "https://api.parallel.ai/v1/monitors/stats";
const MAX_QUERY_LENGTH = 4000;
const MAX_ERROR_LENGTH = 200;

const STATUS_SEARCHING = "Searching the web";
const STATUS_WRITING = "Writing the answer";

const BASE_INSTRUCTIONS =
  "Answer in clear Markdown. Lead with the direct answer, then add brief supporting detail. " +
  "Use short paragraphs; use headings and lists only when they make the answer easier to scan. " +
  "Do not write citation markers or a list of sources; citations are attached separately.";

const UNAUTHORIZED_MESSAGE = "Your Parallel API key was rejected. Check it in Settings.";
const CHECK_KEY_MESSAGE = "Parallel didn't accept that API key. Check it at platform.parallel.ai.";
const OUT_OF_CREDITS_MESSAGE =
  "Your Parallel account is out of credits. Add credits at platform.parallel.ai and try again.";
const RATE_LIMITED_MESSAGE = "Parallel is rate-limiting requests. Try again in a moment.";
const SERVER_MESSAGE = "Parallel had a server error. Try again in a moment.";
const UNKNOWN_MESSAGE = "Something went wrong talking to Parallel.";
const NETWORK_MESSAGE = "Could not reach Parallel. Check your connection and try again.";
const EMPTY_ANSWER_MESSAGE = "Parallel didn't return an answer. Try again.";
const INCOMPLETE_MESSAGE = "Parallel returned an incomplete answer. Try again.";

/** The answer request, unfetched. */
export function requestFor(query, apiKey) {
  const input = String(query ?? "")
    .trim()
    .slice(0, MAX_QUERY_LENGTH);
  return {
    url: RESPONSES_URL,
    init: {
      method: "POST",
      headers: {
        "x-api-key": String(apiKey ?? ""),
        Accept: "text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "parallel",
        input,
        instructions: BASE_INSTRUCTIONS,
        reasoning: { effort: "medium" },
        stream: true,
      }),
    },
  };
}

/** Streams one answer, emitting status, complete source lists and append-only text. */
export async function streamAsk({ query, apiKey, signal, onEvent, fetchImpl } = {}) {
  const emitter = createEmitter(onEvent);
  await emitter.send({ type: EVENT.STATUS, message: STATUS_SEARCHING });
  let failure = null;
  try {
    const request = requestFor(query, apiKey);
    const init = signal === undefined ? request.init : { ...request.init, signal };
    const response = await providerFetch(fetchImpl ?? globalThis.fetch, request.url, init, "Parallel");
    if (!response.ok) throw await httpFailure(response);
    const state = newAnswerState();
    try {
      await readSse(response, (payload) => handleAnswerPayload(payload, state, emitter));
    } catch (error) {
      if (isAbort(error) || error instanceof SearchError) throw error;
      throw new SearchError("network", NETWORK_MESSAGE);
    }
    flushAnswer(state, emitter);
  } catch (error) {
    failure = error;
  }
  try {
    await emitter.finish();
  } catch (error) {
    if (!failure) failure = error;
  }
  if (failure) throw failure;
}

/** The monitors endpoint costs no credits and answers 401 for a rejected key. */
export async function checkKey({ apiKey, signal, fetchImpl } = {}) {
  assertPrintableKey(apiKey, "Parallel");
  const init = {
    method: "GET",
    headers: {
      "x-api-key": String(apiKey ?? ""),
      Accept: "application/json",
    },
  };
  if (signal !== undefined) init.signal = signal;
  const response = await providerFetch(fetchImpl ?? globalThis.fetch, MONITORS_URL, init, "Parallel");
  if (response.status === 401) throw new SearchError("unauthorized", CHECK_KEY_MESSAGE);
}

function newAnswerState() {
  return {
    text: "",
    citations: [],
    readPages: [],
    readPageUrls: new Set(),
    seenActions: new Set(),
    sourcesSent: false,
    textStarted: false,
    emittedLength: 0,
    emittedCodePoints: 0,
    emittedText: "",
    emittedSources: null,
  };
}

/**
 * Serializes `onEvent` calls without making the synchronous SSE handler async:
 * `readSse` dispatches every event in a chunk synchronously, so awaiting inside
 * the handler would let later events overtake earlier ones.
 */
function createEmitter(onEvent) {
  let tail = Promise.resolve();
  let failure = null;
  return {
    send(event) {
      tail = tail
        .then(() => {
          if (failure) return undefined;
          return onEvent(event);
        })
        .catch((error) => {
          if (!failure) failure = error;
        });
      return tail;
    },
    async finish() {
      await tail;
      if (failure) throw failure;
    },
  };
}

function handleAnswerPayload(payload, state, emitter) {
  if (!payload || payload === "[DONE]" || !payload.trim()) return;
  const event = parseObject(payload);
  if (!event) return;

  switch (event.type) {
    case "response.output_item.added": {
      const item = event.item;
      if (!isObject(item)) return;
      if (item.type === "message") {
        if (!state.textStarted) {
          state.textStarted = true;
          emitter.send({ type: EVENT.STATUS, message: STATUS_WRITING });
        }
      } else {
        handleWebAction(item, state, emitter);
      }
      return;
    }

    case "response.output_item.done": {
      const item = event.item;
      if (isObject(item)) handleWebAction(item, state, emitter);
      return;
    }

    case "response.output_text.delta": {
      if (typeof event.delta === "string") state.text += event.delta;
      return;
    }

    case "response.output_text.annotation.added": {
      const annotation = event.annotation;
      if (isObject(annotation)) {
        addCitation(annotation, state.citations, state.emittedCodePoints);
      }
      return;
    }

    case "response.output_text.done": {
      // The done event repeats the whole part; only use it when no delta streamed.
      if (state.text.length === state.emittedLength && typeof event.text === "string") {
        state.text += event.text;
      }
      if (state.text.length > 0) flushAnswer(state, emitter);
      return;
    }

    case "response.completed":
    case "response.incomplete": {
      extractCompletedOutput(isObject(event.response) ? event.response : null, state);
      if (event.type === "response.incomplete") {
        if (state.text.length > 0) flushAnswer(state, emitter);
        throw new SearchError("server", INCOMPLETE_MESSAGE);
      }
      flushAnswer(state, emitter);
      return;
    }

    case "response.failed": {
      const response = isObject(event.response) ? event.response : null;
      const error = response && isObject(response.error) ? response.error : null;
      throw streamFailure(primitiveText(error?.code), nonBlank(error?.message));
    }

    case "error": {
      const nested = isObject(event.error) ? event.error : null;
      throw streamFailure(
        primitiveText(event.code) ?? primitiveText(nested?.code),
        nonBlank(event.message) ?? nonBlank(nested?.message),
      );
    }

    default:
      return;
  }
}

/**
 * Search progress and read pages. Once the answer is being written, actions
 * reported late only extend the source list.
 */
function handleWebAction(item, state, emitter) {
  if (item.type !== "web_search_call") return;
  const action = item.action;
  if (!isObject(action)) return;
  const actionId = typeof item.id === "string" ? item.id : null;
  if (actionId !== null) {
    if (state.seenActions.has(actionId)) return;
    state.seenActions.add(actionId);
  }

  if (action.type === "search") {
    const query = firstQuery(action) ?? nonBlank(action.query);
    if (!query) return;
    if (!state.textStarted) {
      emitter.send({ type: EVENT.STATUS, message: `Searching for “${query}”` });
    }
    return;
  }

  if (action.type === "open_page") {
    const url = nonBlank(action.url);
    if (!url) return;
    if (!state.readPageUrls.has(url)) {
      state.readPageUrls.add(url);
      state.readPages.push(pageSource(url));
    }
    emitter.send({ type: EVENT.SOURCES, sources: state.readPages.slice() });
    state.sourcesSent = true;
    if (!state.textStarted) {
      emitter.send({ type: EVENT.STATUS, message: readingStatus(state.readPages.length) });
    }
  }
}

function firstQuery(action) {
  if (!Array.isArray(action.queries) || action.queries.length === 0) return null;
  const first = action.queries[0];
  if (typeof first !== "string") return null;
  return first.trim() || null;
}

function readingStatus(count) {
  return count === 1 ? "Reading 1 source" : `Reading ${count} sources`;
}

function addCitation(annotation, citations, partOffset) {
  if (annotation.type !== "url_citation") return;
  const url = nonBlank(annotation.url);
  if (!url) return;
  const start = integerValue(annotation.start_index);
  const end = integerValue(annotation.end_index);
  if (start === null || end === null) return;
  citations.push({
    url,
    title: nonBlank(annotation.title),
    startIndex: partOffset + start,
    endIndex: partOffset + end,
  });
}

/**
 * Fills in a final snapshot's text and annotations. A snapshot repeats what was
 * already streamed, so it may only extend the delivered prefix and may only add
 * annotations that end after what was already emitted.
 */
function extractCompletedOutput(response, state) {
  const output = response?.output;
  if (!Array.isArray(output)) return;

  let finalText = "";
  const finalCitations = [];
  let partOffset = 0;
  for (const element of output) {
    if (!isObject(element) || element.type !== "message") continue;
    const content = element.content;
    if (!Array.isArray(content)) continue;
    for (const partElement of content) {
      if (!isObject(partElement) || partElement.type !== "output_text") continue;
      if (typeof partElement.text !== "string") continue;
      finalText += partElement.text;
      if (Array.isArray(partElement.annotations)) {
        for (const annotation of partElement.annotations) {
          if (isObject(annotation)) addCitation(annotation, finalCitations, partOffset);
        }
      }
      partOffset += codePointCount(partElement.text);
    }
  }

  if (
    finalText.length < state.text.length ||
    !finalText.startsWith(state.text.slice(0, state.emittedLength))
  ) {
    return;
  }
  state.text = state.text.slice(0, state.emittedLength) + finalText.slice(state.emittedLength);
  for (const citation of finalCitations) {
    if (state.emittedLength === 0 || citation.endIndex > state.emittedCodePoints) {
      state.citations.push(citation);
    }
  }
}

function flushAnswer(state, emitter) {
  // A stream of only whitespace is as empty as a stream with no deltas. Check
  // before the no-op return so an already-emitted blank answer still fails.
  if (state.text.trim().length === 0) {
    throw new SearchError("server", EMPTY_ANSWER_MESSAGE);
  }
  if (state.emittedLength !== 0 && state.emittedLength === state.text.length) return;

  const cited = applyCitations(state.text, state.citations, state.readPages);
  if (
    (cited.sources.length > 0 || state.sourcesSent) &&
    !sourcesEqual(cited.sources, state.emittedSources)
  ) {
    emitter.send({ type: EVENT.SOURCES, sources: cited.sources });
  }
  // Text events are append-only. A marker at a word boundary may move when later
  // text arrives; when the rendered prefix changed, append the new raw text.
  const delta = cited.text.startsWith(state.emittedText)
    ? cited.text.slice(state.emittedText.length)
    : state.text.slice(state.emittedLength);
  emitter.send({ type: EVENT.TEXT, text: delta });

  state.emittedCodePoints += codePointCount(state.text.slice(state.emittedLength));
  state.emittedLength = state.text.length;
  state.emittedText += delta;
  state.emittedSources = cited.sources;
}

function streamFailure(code, message) {
  const normalized = typeof code === "string" ? code.toLowerCase() : "";
  const serverMessage = typeof message === "string" ? message.trim().slice(0, MAX_ERROR_LENGTH) : "";
  if (normalized.includes("429") || normalized.includes("rate_limit")) {
    return new SearchError("rate_limited", RATE_LIMITED_MESSAGE);
  }
  if (
    normalized === "402" ||
    normalized.includes("insufficient") ||
    normalized.includes("credit") ||
    normalized.includes("quota") ||
    normalized.includes("payment")
  ) {
    return new SearchError("out_of_credits", OUT_OF_CREDITS_MESSAGE);
  }
  if (normalized === "401" || normalized.includes("invalid_api_key")) {
    return new SearchError("unauthorized", UNAUTHORIZED_MESSAGE);
  }
  return serverMessage
    ? new SearchError("server", `Parallel could not finish this answer: ${serverMessage}`)
    : new SearchError("server", SERVER_MESSAGE);
}

async function httpFailure(response) {
  const body = await readErrorText(response);
  switch (response.status) {
    case 401:
      return new SearchError("unauthorized", UNAUTHORIZED_MESSAGE);
    case 402:
      return new SearchError("out_of_credits", OUT_OF_CREDITS_MESSAGE);
    case 429:
      return new SearchError("rate_limited", RATE_LIMITED_MESSAGE);
    case 408:
      return new SearchError("server", SERVER_MESSAGE);
    default:
      break;
  }
  if (response.status >= 500 && response.status <= 599) {
    return new SearchError("server", SERVER_MESSAGE);
  }
  const message = parseErrorMessage(body);
  return message
    ? new SearchError("unknown", `Parallel rejected the request: ${message}`)
    : new SearchError("unknown", UNKNOWN_MESSAGE);
}

function parseErrorMessage(body) {
  const root = parseObject(body);
  if (!root) return null;
  const nested = isObject(root.error) ? root.error : null;
  const message = nonBlank(nested?.message) ?? nonBlank(root.message) ?? nonBlank(root.error);
  return message ? message.slice(0, MAX_ERROR_LENGTH) : null;
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A trimmed non-empty string, or null for anything else. */
function nonBlank(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/** Kotlin's JsonPrimitive.content, restricted to the primitives JSON can carry. */
function primitiveText(value) {
  if (typeof value === "string") return value === "null" ? null : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function integerValue(value) {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function codePointCount(text) {
  return Array.from(text).length;
}

const SOURCE_FIELDS = [
  "url",
  "title",
  "favicon",
  "image",
  "publishedDate",
  "author",
  "snippet",
];

function sourcesEqual(left, right) {
  if (left === right) return true;
  if (!right || left.length !== right.length) return false;
  return left.every((source, index) => {
    const other = right[index];
    if (source === other) return true;
    return SOURCE_FIELDS.every(
      (field) => (source?.[field] ?? null) === (other?.[field] ?? null),
    );
  });
}
