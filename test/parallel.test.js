import test from "node:test";
import assert from "node:assert/strict";

import { EVENT, SearchError } from "../src/lib/contract.js";
import { checkKey, id, requestFor, streamAsk } from "../src/providers/parallel.js";

const encoder = new TextEncoder();
const SEARCHING = { type: EVENT.STATUS, message: "Searching the web" };
const WRITING = { type: EVENT.STATUS, message: "Writing the answer" };

const BASE_INSTRUCTIONS =
  "Answer in clear Markdown. Lead with the direct answer, then add brief supporting detail. " +
  "Use short paragraphs; use headings and lists only when they make the answer easier to scan. " +
  "Do not write citation markers or a list of sources; citations are attached separately.";

// The recorded rejection body: platform.parallel.ai answers a bad key with code 16.
const REAL_401_BODY = JSON.stringify({ code: 16, message: "Invalid API key (C.1)" });
const LEAK_KEY = "sk-parallel-leak-9f3a2b1c";

function sseEvent(type, payload = {}) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: 0, ...payload })}\n\n`;
}

function sseResponse(events, status = 200) {
  const stream = new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

function messageAdded() {
  return sseEvent("response.output_item.added", {
    item: { id: "msg_1", type: "message", status: "in_progress" },
  });
}

function textDone(text) {
  return sseEvent("response.output_text.done", { item_id: "msg_1", text });
}

async function collect({ response, fetchImpl, signal, apiKey = "test-key" } = {}) {
  const events = [];
  let error = null;
  try {
    await streamAsk({
      query: "What is Parallel?",
      apiKey,
      signal,
      onEvent: (event) => {
        events.push(event);
      },
      fetchImpl: fetchImpl ?? (async () => response),
    });
  } catch (caught) {
    error = caught;
  }
  return { events, error };
}

function expectSearchError(error, kind, message) {
  assert.ok(error instanceof SearchError, `expected a SearchError, got ${error}`);
  assert.equal(error.kind, kind);
  assert.equal(error.message, message);
}

/** The key, and every 8-character run inside it, must be absent from what the user reads. */
function expectNoKeyLeak(message, key) {
  assert.ok(!message.includes(key), `message echoes the API key: ${message}`);
  for (let start = 0; start + 8 <= key.length; start += 1) {
    const fragment = key.slice(start, start + 8);
    assert.ok(!message.includes(fragment), `message echoes key fragment ${fragment}: ${message}`);
  }
}

test("the recorded event stream emits ordered statuses, sources and cited text", async () => {
  const completedOutput = {
    id: "resp_1",
    object: "response",
    status: "completed",
    output: [
      {
        id: "msg_1",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: "Parallel search works.",
            annotations: [
              {
                type: "url_citation",
                url: "https://docs.parallel.ai",
                title: "Parallel Docs",
                start_index: 0,
                end_index: 8,
              },
            ],
          },
        ],
      },
    ],
  };
  const response = sseResponse([
    sseEvent("response.output_item.added", {
      item: {
        id: "ws_1",
        type: "web_search_call",
        status: "in_progress",
        action: {
          type: "search",
          query: "parallel ai",
          queries: ["parallel ai", "parallel search"],
          sources: null,
        },
      },
    }),
    sseEvent("response.output_item.added", {
      item: {
        id: "ws_2",
        type: "web_search_call",
        status: "in_progress",
        action: { type: "open_page", url: "https://example.com/report" },
      },
    }),
    messageAdded(),
    sseEvent("response.output_text.delta", { delta: "Parallel " }),
    sseEvent("response.output_text.delta", { delta: "search works." }),
    sseEvent("response.output_text.annotation.added", {
      annotation: {
        type: "url_citation",
        url: "https://docs.parallel.ai",
        title: "Parallel Docs",
        start_index: 0,
        end_index: 8,
      },
    }),
    textDone("Parallel search works."),
    sseEvent("response.completed", { response: completedOutput }),
  ]);

  const { events, error } = await collect({ response });

  assert.equal(error, null);
  assert.deepEqual(events, [
    SEARCHING,
    { type: EVENT.STATUS, message: "Searching for “parallel ai”" },
    {
      type: EVENT.SOURCES,
      sources: [{ url: "https://example.com/report", title: "example.com" }],
    },
    { type: EVENT.STATUS, message: "Reading 1 source" },
    WRITING,
    {
      type: EVENT.SOURCES,
      sources: [
        { url: "https://docs.parallel.ai", title: "Parallel Docs" },
        { url: "https://example.com/report", title: "example.com" },
      ],
    },
    { type: EVENT.TEXT, text: "Parallel[1] search works." },
  ]);
  assert.equal(events.filter((event) => event.type === EVENT.TEXT).map((event) => event.text).join(""), "Parallel[1] search works.");
});

test("a completed snapshot alone provides the text and citations", async () => {
  const response = sseResponse([
    sseEvent("response.completed", {
      response: {
        id: "resp_1",
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "Completed text.",
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://example.com/completed",
                    title: "Completed",
                    start_index: 0,
                    end_index: 9,
                  },
                ],
              },
            ],
          },
        ],
      },
    }),
  ]);

  const { events, error } = await collect({ response });

  assert.equal(error, null);
  assert.deepEqual(events, [
    SEARCHING,
    {
      type: EVENT.SOURCES,
      sources: [{ url: "https://example.com/completed", title: "Completed" }],
    },
    { type: EVENT.TEXT, text: "Completed[1] text." },
  ]);
});

test("an incomplete response flushes its final text and then fails", async () => {
  const response = sseResponse([
    messageAdded(),
    sseEvent("response.output_text.delta", { delta: "Par" }),
    sseEvent("response.incomplete", {
      response: {
        status: "incomplete",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Partial." }],
          },
        ],
      },
    }),
  ]);

  const { events, error } = await collect({ response });

  expectSearchError(error, "server", "Parallel returned an incomplete answer. Try again.");
  assert.deepEqual(events, [SEARCHING, WRITING, { type: EVENT.TEXT, text: "Partial." }]);
});

test("in-stream failures map to the documented errors after flushing prior text", async () => {
  const scenarios = [
    {
      name: "response.failed server error",
      event: sseEvent("response.failed", {
        response: {
          status: "failed",
          error: { code: "server_error", message: "The research failed" },
        },
      }),
      kind: "server",
      message: "Parallel had a server error. Try again in a moment. The research failed",
    },
    {
      name: "response.failed insufficient quota",
      event: sseEvent("response.failed", {
        response: {
          status: "failed",
          error: { code: "insufficient_quota", message: "No credits" },
        },
      }),
      kind: "out_of_credits",
      message:
        "Your Parallel account is out of credits. Add credits at platform.parallel.ai and try again.",
    },
    {
      name: "error rate limit",
      event: sseEvent("error", { code: "rate_limit_exceeded", message: "Slow down" }),
      kind: "rate_limited",
      message: "Parallel is rate-limiting requests. Try again in a moment.",
    },
    {
      name: "error invalid api key",
      event: sseEvent("error", { code: "invalid_api_key", message: "Invalid API key" }),
      kind: "unauthorized",
      message: "Parallel didn't accept your API key. Check it in Settings.",
    },
  ];

  for (const scenario of scenarios) {
    const response = sseResponse([messageAdded(), textDone("Partial."), scenario.event]);
    const { events, error } = await collect({ response });

    expectSearchError(error, scenario.kind, scenario.message);
    assert.deepEqual(
      events,
      [SEARCHING, WRITING, { type: EVENT.TEXT, text: "Partial." }],
      scenario.name,
    );
  }
});

test("HTTP failures map to the documented kinds and messages", async () => {
  const scenarios = [
    {
      status: 401,
      body: REAL_401_BODY,
      kind: "unauthorized",
      message: "Parallel didn't accept your API key. Check it in Settings.",
    },
    {
      status: 402,
      body: JSON.stringify({ error: { message: "boom" } }),
      kind: "out_of_credits",
      message:
        "Your Parallel account is out of credits. Add credits at platform.parallel.ai and try again.",
    },
    {
      status: 429,
      body: JSON.stringify({ error: { message: "boom" } }),
      kind: "rate_limited",
      message: "Parallel is rate-limiting requests. Try again in a moment.",
    },
    {
      status: 500,
      body: JSON.stringify({ error: { message: "boom" } }),
      kind: "server",
      message: "Parallel had a server error. Try again in a moment.",
    },
    {
      status: 418,
      body: JSON.stringify({ error: { message: "boom" } }),
      kind: "unknown",
      message: "Something went wrong talking to Parallel. boom",
    },
  ];

  for (const scenario of scenarios) {
    const response = new Response(scenario.body, {
      status: scenario.status,
      headers: { "content-type": "application/json" },
    });
    const { events, error } = await collect({ response });

    expectSearchError(error, scenario.kind, scenario.message);
    assert.deepEqual(events, [SEARCHING]);
  }
});

test("a rejected request hides the API key the provider echoes", async () => {
  const response = new Response(
    JSON.stringify({ error: { message: `invalid request for key ${LEAK_KEY}` } }),
    { status: 400, headers: { "content-type": "application/json" } },
  );

  const { error } = await collect({ response, apiKey: LEAK_KEY });

  expectSearchError(
    error,
    "unknown",
    "Something went wrong talking to Parallel. invalid request for key [redacted]",
  );
  expectNoKeyLeak(error.message, LEAK_KEY);
});

test("an in-stream failure hides the API key the provider echoes", async () => {
  const response = sseResponse([
    messageAdded(),
    sseEvent("response.failed", {
      response: {
        status: "failed",
        error: { code: "server_error", message: `research failed for ${LEAK_KEY}` },
      },
    }),
  ]);

  const { error } = await collect({ response, apiKey: LEAK_KEY });

  expectSearchError(
    error,
    "server",
    "Parallel had a server error. Try again in a moment. research failed for [redacted]",
  );
  expectNoKeyLeak(error.message, LEAK_KEY);
});

test("a non-JSON error body falls back to the generic message", async () => {
  const response = new Response("nope", { status: 400 });

  const { events, error } = await collect({ response });

  expectSearchError(error, "unknown", "Something went wrong talking to Parallel.");
  assert.deepEqual(events, [SEARCHING]);
});

test("an empty stream fails instead of completing", async () => {
  const response = new Response("", { status: 200 });

  const { events, error } = await collect({ response });

  expectSearchError(error, "server", "Parallel didn't return an answer. Try again.");
  assert.deepEqual(events, [SEARCHING]);
});

test("a fetch TypeError becomes a network error", async () => {
  const fetchImpl = async () => {
    throw new TypeError("fetch failed");
  };

  const { events, error } = await collect({ response: null, fetchImpl });

  expectSearchError(error, "network", "Could not reach Parallel. Check your connection and try again.");
  assert.deepEqual(events, [SEARCHING]);
});

test("an abort is propagated unchanged", async () => {
  const abort = new DOMException("The operation was aborted.", "AbortError");
  const fetchImpl = async () => {
    throw abort;
  };

  const { events, error } = await collect({ response: null, fetchImpl });

  assert.equal(error, abort);
  assert.deepEqual(events, [SEARCHING]);
});

test("requestFor builds the documented request", () => {
  assert.equal(id, "parallel");
  const request = requestFor("  What is Parallel?  ", "test-key");

  assert.equal(request.url, "https://api.parallel.ai/v1/responses");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.headers["x-api-key"], "test-key");
  assert.equal(request.init.headers.Accept, "text/event-stream");
  assert.equal(request.init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(request.init.body), {
    model: "parallel",
    input: "What is Parallel?",
    instructions: BASE_INSTRUCTIONS,
    reasoning: { effort: "medium" },
    stream: true,
  });
});

test("requestFor caps the query at 4000 characters", () => {
  const request = requestFor("x".repeat(5000), "test-key");
  const body = JSON.parse(request.init.body);

  assert.equal(body.input.length, 4000);
});

test("streamAsk forwards the caller's abort signal", async () => {
  const controller = new AbortController();
  let received = null;
  const fetchImpl = async (url, init) => {
    received = init;
    return sseResponse([textDone("answer")]);
  };

  await streamAsk({
    query: "What is Parallel?",
    apiKey: "test-key",
    signal: controller.signal,
    onEvent: () => {},
    fetchImpl,
  });

  assert.equal(received.signal, controller.signal);
});

test("checkKey accepts any answer other than 401", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };

  await checkKey({ apiKey: "test-key", fetchImpl });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.parallel.ai/v1/monitors/stats");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers["x-api-key"], "test-key");
  assert.equal(calls[0].init.headers.Accept, "application/json");
});

test("checkKey rejects a 401 with its own message", async () => {
  const fetchImpl = async () => new Response(REAL_401_BODY, { status: 401 });

  await assert.rejects(
    checkKey({ apiKey: "test-key", fetchImpl }),
    (error) => {
      expectSearchError(
        error,
        "unauthorized",
        "Parallel didn't accept that API key. Check it at platform.parallel.ai.",
      );
      return true;
    },
  );
});

test("checkKey rejects a key with whitespace before fetching", async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return new Response("{}", { status: 200 });
  };

  await assert.rejects(
    checkKey({ apiKey: "bad key", fetchImpl }),
    (error) => {
      assert.ok(error instanceof SearchError);
      assert.equal(error.kind, "unauthorized");
      return true;
    },
  );
  assert.equal(called, false);
});
