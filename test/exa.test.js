// Fixtures mirror Exa's recorded stream shape: one JSON object per SSE event,
// answer text in `choices[].delta.content`, citations in their own chunk.

import test from "node:test";
import assert from "node:assert/strict";

import { SearchError } from "../src/lib/contract.js";
import { checkKey, id, requestFor, streamAsk } from "../src/providers/exa.js";

const encoder = new TextEncoder();

const BASE_PROMPT =
  "Answer in clear Markdown. Lead with the direct answer, then add brief supporting detail. " +
  "Use short paragraphs; use headings and lists only when they make the answer easier to scan.";

const CITATION_FULL = {
  title: "  Exa  ",
  url: " https://exa.ai ",
  favicon: " https://exa.ai/favicon.ico ",
  image: "https://exa.ai/card.png",
  publishedDate: "2026-11-20T00:00:00.000Z",
  author: "Exa",
  text: "  A search engine for AI.  ",
};
const SOURCE_FULL = {
  url: "https://exa.ai",
  title: "Exa",
  favicon: "https://exa.ai/favicon.ico",
  image: "https://exa.ai/card.png",
  publishedDate: "2026-11-20T00:00:00.000Z",
  author: "Exa",
  snippet: "A search engine for AI.",
};
const CITATION_LONG = { title: "Docs", url: "https://docs.exa.ai", text: "x".repeat(400) };
const SOURCE_LONG = { url: "https://docs.exa.ai", title: "Docs", snippet: "x".repeat(300) };
const CITATION_BLANK_URL = { title: "No URL", url: "   ", text: "dropped" };
const CITATION_NO_TITLE = {
  url: "https://example.com/untitled",
  favicon: "   ",
  image: 42,
  author: null,
  text: "   ",
};
// The body captured from POST https://api.exa.ai/answer with a fake key (HTTP 401, 2026-12-12).
const REAL_401_BODY =
  '{"requestId":"628f0dafbd8b37f62dfd30b183d9eb5f","error":"Invalid API key. Provide a valid key using \'Authorization: Bearer <key>\' or \'x-api-key: <key>\'. Create a key at https://dashboard.exa.ai/api-keys","tag":"INVALID_API_KEY"}';
const LEAK_KEY = "sk-exa-leak-0f4c8a2e";
const LEAK_BODY = JSON.stringify({
  requestId: "req-leak",
  error: `Invalid query for key ${LEAK_KEY}`,
  tag: "BAD_REQUEST",
});
const SOURCE_NO_TITLE = {
  url: "https://example.com/untitled",
  title: "https://example.com/untitled",
};

function textChunk(text) {
  return JSON.stringify({
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
  });
}

function citationsChunk(citations) {
  return JSON.stringify({ citations });
}

function errorChunk(code, message) {
  const error = { code };
  if (message !== undefined) error.message = message;
  return JSON.stringify({ tag: "ERROR", payload: { error, requestId: "r" } });
}

function sseBody(...payloads) {
  return payloads.map((payload) => `data: ${payload}\n\n`).join("");
}

function streamResponse(body) {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function chunkedStreamResponse(body, chunkSize) {
  const bytes = encoder.encode(body);
  const stream = new ReadableStream({
    start(controller) {
      for (let start = 0; start < bytes.length; start += chunkSize) {
        controller.enqueue(bytes.slice(start, start + chunkSize));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function stubFetch(response) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return response;
  };
  return { calls, fetchImpl };
}

/** Starts an ask against [response]; [events] collects every emitted event. */
function startAsk(response, { onEvent, signal, apiKey = "test-key" } = {}) {
  const events = [];
  const { calls, fetchImpl } = stubFetch(response);
  const promise = streamAsk({
    query: "What is Exa?",
    apiKey,
    signal,
    onEvent: onEvent ?? ((event) => events.push(event)),
    fetchImpl,
  });
  return { promise, events, calls };
}

/** The key, and every 8-character run inside it, must be absent from what the user reads. */
function assertHidesKey(message, key) {
  assert.ok(!message.includes(key), `message echoes the API key: ${message}`);
  for (let start = 0; start + 8 <= key.length; start += 1) {
    const fragment = key.slice(start, start + 8);
    assert.ok(!message.includes(fragment), `message echoes key fragment ${fragment}: ${message}`);
  }
}

async function failureOf(promise) {
  return promise.then(
    () => assert.fail("expected the call to reject"),
    (error) => error,
  );
}

function assertSearchError(error, kind, message) {
  assert.ok(error instanceof SearchError, `expected SearchError, got ${String(error)}`);
  assert.equal(error.kind, kind);
  assert.equal(error.message, message);
}

// The app's recorded stream: a comment, citations before any text, metadata and
// role-only chunks that carry no answer, then two deltas, `[DONE]` and noise.
const FULL_STREAM =
  ": keep-alive\n\n" +
  sseBody(
    citationsChunk([
      CITATION_FULL,
      CITATION_LONG,
      CITATION_BLANK_URL,
      CITATION_NO_TITLE,
      "not a citation",
      null,
    ]),
    JSON.stringify({ costDollars: { totalDollars: 0.003 }, requestId: "r1" }),
    JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] }),
    textChunk(""),
    textChunk("Exa is "),
    textChunk("great."),
    "[DONE]",
    textChunk("after done"),
  );
const FULL_EVENTS = [
  { type: "status", message: "Searching the web" },
  { type: "sources", sources: [SOURCE_FULL, SOURCE_LONG, SOURCE_NO_TITLE] },
  { type: "text", text: "Exa is " },
  { type: "text", text: "great." },
];

test("id names the exa provider", () => {
  assert.equal(id, "exa");
});

test("requestFor posts the answer request with the base prompt", () => {
  const { url, init } = requestFor("  What is Exa?  ", "exa-key");
  assert.equal(url, "https://api.exa.ai/answer");
  assert.deepEqual(Object.keys(init).sort(), ["body", "headers", "method"]);
  assert.equal(init.method, "POST");
  assert.deepEqual(init.headers, {
    "x-api-key": "exa-key",
    Accept: "text/event-stream",
    "Content-Type": "application/json",
  });
  assert.deepEqual(JSON.parse(init.body), {
    query: "What is Exa?",
    stream: true,
    model: "exa",
    systemPrompt: BASE_PROMPT,
  });
});

test("requestFor caps the query at 4000 characters", () => {
  const body = JSON.parse(requestFor(`  ${"a".repeat(3999)}b  `, "exa-key").init.body);
  assert.equal(body.query.length, 4000);
  assert.ok(body.query.startsWith("a"));
  assert.ok(body.query.endsWith("b"));
});

test("streams status, citations and text in order", async () => {
  const controller = new AbortController();
  const { promise, events, calls } = startAsk(streamResponse(FULL_STREAM), {
    signal: controller.signal,
  });
  await promise;

  assert.deepEqual(events, FULL_EVENTS);
  assert.equal(events[1].sources[1].snippet.length, 300);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.exa.ai/answer");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.signal, controller.signal);
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.headers.Accept, "text/event-stream");
  assert.equal(calls[0].init.headers["x-api-key"], "test-key");
});

test("parses the same stream split across arbitrary byte chunks", async () => {
  const { promise, events } = startAsk(chunkedStreamResponse(FULL_STREAM, 7));
  await promise;

  assert.deepEqual(events, FULL_EVENTS);
});

test("keeps multi-byte UTF-8 text intact across byte chunks", async () => {
  const body = sseBody(
    textChunk("café "),
    textChunk("naïve — 日本語"),
    citationsChunk([CITATION_FULL]),
    "[DONE]",
  );
  const { promise, events } = startAsk(chunkedStreamResponse(body, 5));
  await promise;

  assert.deepEqual(events, [
    { type: "status", message: "Searching the web" },
    { type: "text", text: "café " },
    { type: "text", text: "naïve — 日本語" },
    { type: "sources", sources: [SOURCE_FULL] },
  ]);
});

test("citations after the deltas emit sources after the text", async () => {
  const body = sseBody(
    textChunk("Exa is "),
    textChunk("great."),
    citationsChunk([CITATION_FULL, CITATION_LONG]),
    "[DONE]",
  );
  const { promise, events } = startAsk(streamResponse(body));
  await promise;

  assert.deepEqual(events, [
    { type: "status", message: "Searching the web" },
    { type: "text", text: "Exa is " },
    { type: "text", text: "great." },
    { type: "sources", sources: [SOURCE_FULL, SOURCE_LONG] },
  ]);
});

test("awaits an async onEvent in stream order", async () => {
  const events = [];
  const onEvent = async (event) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    events.push(event);
  };
  const { promise } = startAsk(streamResponse(sseBody(textChunk("one"), textChunk("two"))), {
    onEvent,
  });
  await promise;

  assert.deepEqual(events, [
    { type: "status", message: "Searching the web" },
    { type: "text", text: "one" },
    { type: "text", text: "two" },
  ]);
});

test("in-stream ERROR chunks map like the app", async () => {
  const cases = [
    {
      code: 401,
      message: "Bad key",
      kind: "unauthorized",
      text: "Exa didn't accept your API key. Check it in Settings.",
    },
    {
      code: 402,
      message: "The team is out of credits",
      kind: "out_of_credits",
      text: "Your Exa account is out of credits. Add credits and try again.",
    },
    {
      code: 402,
      message: undefined,
      kind: "out_of_credits",
      text: "Your Exa account is out of credits. Add credits and try again.",
    },
    {
      code: 429,
      message: "Slow down",
      kind: "rate_limited",
      text: "Exa is rate-limiting requests. Try again in a moment.",
    },
    {
      code: 429,
      message: undefined,
      kind: "rate_limited",
      text: "Exa is rate-limiting requests. Try again in a moment.",
    },
    {
      code: 500,
      message: "Upstream model failed",
      kind: "server",
      text: "Exa had a server error. Try again in a moment. Upstream model failed",
    },
    {
      code: 503,
      message: undefined,
      kind: "server",
      text: "Exa had a server error. Try again in a moment.",
    },
    {
      code: 418,
      message: "Teapot",
      kind: "unknown",
      text: "Something went wrong talking to Exa. Teapot",
    },
    {
      code: 418,
      message: undefined,
      kind: "unknown",
      text: "Something went wrong talking to Exa.",
    },
  ];

  for (const item of cases) {
    const body = sseBody(textChunk("partial"), errorChunk(item.code, item.message));
    const { promise, events } = startAsk(streamResponse(body));
    const error = await failureOf(promise);

    assertSearchError(error, item.kind, item.text);
    assert.deepEqual(events, [
      { type: "status", message: "Searching the web" },
      { type: "text", text: "partial" },
    ]);
  }
});

test("HTTP failures map to user-facing errors", async () => {
  const cases = [
    {
      status: 401,
      body: REAL_401_BODY,
      kind: "unauthorized",
      message: "Exa didn't accept your API key. Check it in Settings.",
    },
    {
      status: 402,
      body: '{"requestId":"r","error":"boom","tag":"ERROR"}',
      kind: "out_of_credits",
      message: "Your Exa account is out of credits. Add credits and try again.",
    },
    {
      status: 429,
      body: '{"requestId":"r","error":"Rate limit exceeded for this API key"}',
      kind: "rate_limited",
      message: "Exa is rate-limiting requests. Try again in a moment.",
    },
    {
      status: 500,
      body: "upstream exploded",
      kind: "server",
      message: "Exa had a server error. Try again in a moment.",
    },
    {
      status: 503,
      body: "",
      kind: "server",
      message: "Exa had a server error. Try again in a moment.",
    },
    {
      status: 418,
      body: '{"requestId":"r","error":"  I am a teapot  ","tag":"ERROR"}',
      kind: "unknown",
      message: "Something went wrong talking to Exa. I am a teapot",
    },
    {
      status: 400,
      body: '{"requestId":"r","error":"Query is too weird","tag":"BAD_REQUEST"}',
      kind: "unknown",
      message: "Something went wrong talking to Exa. Query is too weird",
    },
    {
      status: 400,
      body: "not json",
      kind: "unknown",
      message: "Something went wrong talking to Exa.",
    },
    {
      status: 400,
      body: '{"error":42}',
      kind: "unknown",
      message: "Something went wrong talking to Exa.",
    },
    {
      status: 400,
      body: JSON.stringify({ error: "e".repeat(500) }),
      kind: "unknown",
      message: `Something went wrong talking to Exa. ${"e".repeat(200)}`,
    },
  ];

  for (const item of cases) {
    const { promise, events } = startAsk(
      new Response(item.body, {
        status: item.status,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const error = await failureOf(promise);

    assertSearchError(error, item.kind, item.message);
    assert.deepEqual(events, [{ type: "status", message: "Searching the web" }]);
  }
});

test("a 401 with the recorded body is the fixed rejection sentence, not provider text", async () => {
  const { promise, events } = startAsk(new Response(REAL_401_BODY, { status: 401 }));
  const error = await failureOf(promise);

  assertSearchError(error, "unauthorized", "Exa didn't accept your API key. Check it in Settings.");
  assert.ok(!error.message.includes("Invalid API key"));
  assert.deepEqual(events, [{ type: "status", message: "Searching the web" }]);
});

test("an unknown status shows our sentence plus a short detail without the API key", async () => {
  const { promise } = startAsk(new Response(LEAK_BODY, { status: 400 }), { apiKey: LEAK_KEY });
  const error = await failureOf(promise);

  assertSearchError(
    error,
    "unknown",
    "Something went wrong talking to Exa. Invalid query for key [redacted]",
  );
  assertHidesKey(error.message, LEAK_KEY);
});

test("an unknown in-stream error detail is sanitized and hides the API key", async () => {
  const body = sseBody(textChunk("partial"), errorChunk(418, `Teapot for ${LEAK_KEY}`));
  const { promise } = startAsk(streamResponse(body), { apiKey: LEAK_KEY });
  const error = await failureOf(promise);

  assertSearchError(
    error,
    "unknown",
    "Something went wrong talking to Exa. Teapot for [redacted]",
  );
  assertHidesKey(error.message, LEAK_KEY);
});

test("a stream without text fails instead of completing", async () => {
  const withSources = startAsk(streamResponse(sseBody(citationsChunk([CITATION_FULL]), "[DONE]")));
  const sourcesError = await failureOf(withSources.promise);
  assertSearchError(sourcesError, "server", "Exa didn't return an answer. Try again.");
  assert.deepEqual(withSources.events, [
    { type: "status", message: "Searching the web" },
    { type: "sources", sources: [SOURCE_FULL] },
  ]);

  const empty = startAsk(streamResponse(""));
  const emptyError = await failureOf(empty.promise);
  assertSearchError(emptyError, "server", "Exa didn't return an answer. Try again.");
  assert.deepEqual(empty.events, [{ type: "status", message: "Searching the web" }]);
});

test("a network failure becomes a network SearchError", async () => {
  const events = [];
  const error = await failureOf(
    streamAsk({
      query: "What is Exa?",
      apiKey: "test-key",
      onEvent: (event) => events.push(event),
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    }),
  );

  assertSearchError(error, "network", "Could not reach Exa. Check your connection and try again.");
  assert.deepEqual(events, [{ type: "status", message: "Searching the web" }]);
});

test("a redirect becomes a network SearchError", async () => {
  const responses = [
    new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/" } }),
    { type: "opaqueredirect", status: 0 },
  ];

  for (const response of responses) {
    const events = [];
    const error = await failureOf(
      streamAsk({
        query: "What is Exa?",
        apiKey: "test-key",
        onEvent: (event) => events.push(event),
        fetchImpl: async () => response,
      }),
    );

    assertSearchError(error, "network", "Exa redirected the request. Try again later.");
    assert.deepEqual(events, [{ type: "status", message: "Searching the web" }]);
  }
});

test("an aborted fetch propagates its AbortError unchanged", async () => {
  const controller = new AbortController();
  controller.abort();
  const abortError = controller.signal.reason;
  assert.equal(abortError.name, "AbortError");

  const error = await failureOf(
    streamAsk({
      query: "What is Exa?",
      apiKey: "test-key",
      signal: controller.signal,
      onEvent: () => {},
      fetchImpl: async () => {
        throw abortError;
      },
    }),
  );

  assert.equal(error, abortError);
});

test("an AbortError thrown by onEvent propagates unchanged", async () => {
  const abortError = new DOMException("The operation was aborted.", "AbortError");
  const events = [];
  const error = await failureOf(
    streamAsk({
      query: "What is Exa?",
      apiKey: "test-key",
      onEvent: (event) => {
        if (event.type === "text") throw abortError;
        events.push(event);
      },
      fetchImpl: async () => streamResponse(sseBody(textChunk("partial"), textChunk("never"))),
    }),
  );

  assert.equal(error, abortError);
  assert.deepEqual(events, [{ type: "status", message: "Searching the web" }]);
});

test("an AbortError from the stream body propagates unchanged", async () => {
  const abortError = new DOMException("The operation was aborted.", "AbortError");
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(sseBody(textChunk("partial"))));
    },
    pull(controller) {
      controller.error(abortError);
    },
  });
  const events = [];

  const error = await failureOf(
    streamAsk({
      query: "What is Exa?",
      apiKey: "test-key",
      onEvent: (event) => events.push(event),
      fetchImpl: async () => new Response(body, { status: 200 }),
    }),
  );

  assert.equal(error, abortError);
  assert.deepEqual(events, [
    { type: "status", message: "Searching the web" },
    { type: "text", text: "partial" },
  ]);
});

test("checkKey sends a GET to the teams endpoint", async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  };

  await checkKey({ apiKey: "exa-key", signal, fetchImpl });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.exa.ai/websets/v0/teams/me");
  assert.equal(calls[0].init.method, "GET");
  assert.deepEqual(calls[0].init.headers, {
    "x-api-key": "exa-key",
    Accept: "application/json",
  });
  assert.equal(calls[0].init.signal, signal);
});

test("checkKey accepts answers other than 401 and 403", async () => {
  for (const status of [200, 201, 400, 404, 500]) {
    await checkKey({
      apiKey: "exa-key",
      fetchImpl: async () => new Response("nope", { status }),
    });
  }
});

test("checkKey rejects the keys the API refuses", async () => {
  const rejected = await failureOf(
    checkKey({
      apiKey: "exa-key",
      fetchImpl: async () => new Response(REAL_401_BODY, { status: 401 }),
    }),
  );
  assertSearchError(
    rejected,
    "unauthorized",
    "Exa didn't accept that API key. Check it at dashboard.exa.ai/api-keys.",
  );

  const forbidden = await failureOf(
    checkKey({
      apiKey: "exa-key",
      fetchImpl: async () => new Response("{}", { status: 403 }),
    }),
  );
  assertSearchError(
    forbidden,
    "unauthorized",
    "This API key isn't allowed to use Exa's API. Check its team at dashboard.exa.ai.",
  );
});

test("checkKey rejects an unpasteable key before any request", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(null, { status: 200 });
  };

  for (const apiKey of ["", "bad key", "café"]) {
    const error = await failureOf(checkKey({ apiKey, fetchImpl }));
    assertSearchError(error, "unauthorized", "That doesn't look like a valid Exa API key.");
  }
  assert.equal(calls, 0);
});

test("checkKey reports network failures and redirects", async () => {
  const network = await failureOf(
    checkKey({
      apiKey: "exa-key",
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    }),
  );
  assertSearchError(network, "network", "Could not reach Exa. Check your connection and try again.");

  const redirect = await failureOf(
    checkKey({
      apiKey: "exa-key",
      fetchImpl: async () => new Response(null, { status: 302 }),
    }),
  );
  assertSearchError(redirect, "network", "Exa redirected the request. Try again later.");
});
