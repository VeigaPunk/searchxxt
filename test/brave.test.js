// End-to-end tests of the Brave provider over recorded stream, error and search shapes.

import test from "node:test";
import assert from "node:assert/strict";

import { checkKey, streamAsk } from "../src/providers/brave.js";
import { SearchError } from "../src/lib/contract.js";

const encoder = new TextEncoder();
const STATUS = { type: "status", message: "Searching the web" };
const FALLBACK_INTRO =
  "Your Brave Search API key's plan doesn't include Answers, so here are the top search results instead.";

const PLAN_REFUSAL = {
  type: "ErrorResponse",
  error: {
    id: "e",
    status: 400,
    code: "OPTION_NOT_IN_PLAN",
    detail: "The option is not included in the plan.",
    meta: { component: "authentication" },
  },
};

/** SSE text for one answer made of `content` deltas. */
function sseBody(deltas, { done = false } = {}) {
  const parts = deltas.map((content) => {
    const chunk = {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "brave",
      choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
    };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  });
  if (done) parts.push("data: [DONE]\n\n");
  return parts.join("");
}

/** A streaming response whose body arrives as the given raw text chunks. */
function sseResponse(chunks, status = 200) {
  const text = Array.isArray(chunks) ? chunks : [chunks];
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of text) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { "content-type": "text/event-stream" } });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fetchRecorder(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length - 1);
  };
  return { calls, fetchImpl };
}

function citation(tagBody) {
  return `<citation>${JSON.stringify(tagBody)}</citation>`;
}

async function ask(handler, query = "What is Brave?") {
  const events = [];
  const { calls, fetchImpl } = fetchRecorder(handler);
  await streamAsk({
    query,
    apiKey: "test-key",
    onEvent: (event) => events.push(event),
    fetchImpl,
  });
  return { events, calls };
}

test("text, citation and usage tags become one ordered answer", async () => {
  const url = "https://www.example.com/news/lady-gaga-discography.html";
  const answerCitation = citation({
    start_index: 0,
    end_index: 10,
    number: 1,
    url,
    favicon: "https://imgs.search.brave.com/lady.png",
    snippet: "Lady Gaga <b>discography</b> on Wikipedia",
  });
  const usage = '<usage>{"X-Request-Requests":1,"X-Request-Total-Cost":0.01567}</usage>';
  const deltas = [
    "<answer>Paris is the capital.",
    answerCitation,
    " It is also the largest city.</answer>",
    usage,
  ];

  const { events, calls } = await ask(() => sseResponse(sseBody(deltas, { done: true })));

  assert.deepEqual(events, [
    STATUS,
    { type: "text", text: "Paris is the capital." },
    {
      type: "sources",
      sources: [
        {
          url,
          title: "Lady gaga discography – example.com",
          favicon: "https://imgs.search.brave.com/lady.png",
          snippet: "Lady Gaga discography on Wikipedia",
        },
      ],
    },
    { type: "text", text: "[1]" },
    { type: "text", text: " It is also the largest city." },
  ]);

  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.equal(request.url, "https://api.search.brave.com/res/v1/chat/completions");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.headers["X-Subscription-Token"], "test-key");
  assert.equal(request.init.headers.Accept, "text/event-stream");
  assert.equal(request.init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(request.init.body), {
    model: "brave",
    stream: true,
    messages: [{ role: "user", content: "What is Brave?" }],
    enable_citations: true,
    web_search_options: { search_context_size: "medium" },
  });
});

test("split citation deltas match whole ones and numbers are reused", async () => {
  const firstUrl = "https://example.com/a";
  const secondUrl = "https://example.org/second-article";
  const first = citation({
    start_index: 0,
    end_index: 5,
    number: 1,
    url: firstUrl,
    favicon: "https://imgs.search.brave.com/a.png",
    snippet: "First source",
  });
  const second = citation({ number: 2, url: secondUrl });
  const glued = `Text.${first} Next`;
  const cut = glued.indexOf('"favicon"') + 5;

  const whole = await ask(() => sseResponse(sseBody([glued, first, second])));
  const split = await ask(() =>
    sseResponse(sseBody([glued.slice(0, cut), glued.slice(cut), first, second])),
  );

  const firstSource = {
    url: firstUrl,
    title: "example.com",
    favicon: "https://imgs.search.brave.com/a.png",
    snippet: "First source",
  };
  const secondSource = { url: secondUrl, title: "Second article – example.org" };
  assert.deepEqual(whole.events, [
    STATUS,
    { type: "text", text: "Text." },
    { type: "sources", sources: [firstSource] },
    { type: "text", text: "[1]" },
    { type: "text", text: " Next" },
    { type: "text", text: "[1]" },
    { type: "sources", sources: [firstSource, secondSource] },
    { type: "text", text: "[2]" },
  ]);
  assert.deepEqual(split.events, whole.events);
});

test("research progress is reported only before the answer text", async () => {
  const deltas = [
    '<queries>["brave search api"]</queries>',
    "<progress>{}</progress><analyzing>{}</analyzing>",
    "<answer>Brave is a search engine.</answer>",
    "<thinking>{}</thinking><progress>{}</progress>",
  ];

  const { events } = await ask(() => sseResponse(sseBody(deltas)));

  assert.deepEqual(events, [
    STATUS,
    { type: "status", message: "Searching for “brave search api”" },
    { type: "status", message: "Researching" },
    { type: "status", message: "Reading sources" },
    { type: "text", text: "Brave is a search engine." },
  ]);
});

test("blindspots are appended under a knowledge gaps heading", async () => {
  const deltas = [
    "<answer>Answer.</answer><blindspots>gap one</blindspots>",
    "<blindspots> gap two </blindspots>",
  ];

  const { events } = await ask(() => sseResponse(sseBody(deltas)));

  assert.deepEqual(events, [
    STATUS,
    { type: "text", text: "Answer." },
    { type: "text", text: "\n\n## Knowledge gaps\n\ngap one\n\ngap two" },
  ]);
});

test("a plan refusal falls back to a web search digest", async () => {
  const webBody = {
    type: "search",
    query: { original: "What is Brave?", more_results_available: true },
    web: {
      type: "search",
      family_friendly: true,
      results: [
        {
          type: "search_result",
          title: "Brave search &amp; answers",
          url: "https://example.com/brave",
          description: "<strong>Brave</strong> is &amp; fast",
          meta_url: { favicon: "https://imgs.search.brave.com/favicon" },
          thumbnail: { src: "https://imgs.search.brave.com/thumb" },
        },
        {
          type: "search_result",
          title: "Second [*result*]",
          url: "https://example.org/second",
          description: "",
        },
        {
          type: "search_result",
          title: "   ",
          url: "https://example.org/article-about-search",
        },
      ],
    },
  };

  const { events, calls } = await ask((url) =>
    url.endsWith("/chat/completions") ? jsonResponse(PLAN_REFUSAL, 403) : jsonResponse(webBody),
  );

  const listing = [
    "1. **Brave search & answers** — Brave is & fast [1]",
    "2. **Second result** [2]",
    "3. **Article about search – example.org** [3]",
  ].join("\n");
  assert.deepEqual(events, [
    STATUS,
    {
      type: "sources",
      sources: [
        {
          url: "https://example.com/brave",
          title: "Brave search & answers",
          favicon: "https://imgs.search.brave.com/favicon",
          image: "https://imgs.search.brave.com/thumb",
          snippet: "Brave is & fast",
        },
        { url: "https://example.org/second", title: "Second [*result*]" },
        {
          url: "https://example.org/article-about-search",
          title: "Article about search – example.org",
        },
      ],
    },
    { type: "text", text: `${FALLBACK_INTRO}\n\n${listing}` },
  ]);

  assert.equal(calls.length, 2);
  const fallback = new URL(calls[1].url);
  assert.equal(fallback.origin + fallback.pathname, "https://api.search.brave.com/res/v1/web/search");
  assert.equal(fallback.searchParams.get("q"), "What is Brave?");
  assert.equal(fallback.searchParams.get("count"), "10");
  assert.equal(fallback.searchParams.get("text_decorations"), "false");
  assert.equal(fallback.searchParams.get("result_filter"), "web");
  assert.equal(calls[1].init.method, "GET");
  assert.equal(calls[1].init.headers["X-Subscription-Token"], "test-key");
  assert.equal(calls[1].init.headers.Accept, "application/json");
});

test("a plan refusal with no web results reports the empty digest", async () => {
  const { events } = await ask((url) =>
    url.endsWith("/chat/completions")
      ? jsonResponse(PLAN_REFUSAL, 403)
      : jsonResponse({ web: { results: [] } }),
  );

  assert.deepEqual(events, [
    STATUS,
    { type: "text", text: `${FALLBACK_INTRO}\n\nBrave Search found no results for this question.` },
  ]);
});

test("a plan refusal on the fallback request shows the fallback intro", async () => {
  const failure = await streamAsk({
    query: "What is Brave?",
    apiKey: "test-key",
    onEvent: () => {},
    fetchImpl: async (url) =>
      String(url).endsWith("/chat/completions")
        ? jsonResponse(PLAN_REFUSAL, 403)
        : jsonResponse({ error: { status: 403, code: "RESOURCE_NOT_ALLOWED" } }, 403),
  }).catch((error) => error);

  assert.ok(failure instanceof SearchError);
  assert.equal(failure.kind, "unknown");
  assert.equal(failure.message, FALLBACK_INTRO);
});

test("http errors map to the app's failure kinds", async () => {
  const cases = [
    {
      name: "401 status",
      status: 401,
      body: { error: { status: 401, code: "INVALID_TOKEN", detail: "bad" } },
      kind: "unauthorized",
      message: "Your Brave Search API key was rejected. Check it in Settings.",
    },
    {
      name: "422 invalid token",
      status: 422,
      body: {
        error: {
          status: 422,
          code: "SUBSCRIPTION_TOKEN_INVALID",
          detail: "The provided subscription token is invalid.",
        },
      },
      kind: "unauthorized",
      message: "Your Brave Search API key was rejected. Check it in Settings.",
    },
    {
      name: "429 rate limited",
      status: 429,
      body: { error: { status: 429, code: "RATE_LIMITED", detail: "Request rate limit exceeded" } },
      kind: "rate_limited",
      message: "Brave Search is rate-limiting requests. Try again in a moment.",
    },
    {
      name: "402 quota limited",
      status: 402,
      body: { error: { status: 402, code: "QUOTA_LIMITED", detail: "Quota reached" } },
      kind: "out_of_credits",
      message:
        "Your Brave Search API plan has used up its credits or usage limit. Add credits or raise the limit, then try again.",
    },
    {
      name: "quota code on 429",
      status: 429,
      body: { error: { code: "QUOTA_LIMITED", detail: "Quota reached" } },
      kind: "out_of_credits",
      message:
        "Your Brave Search API plan has used up its credits or usage limit. Add credits or raise the limit, then try again.",
    },
    {
      name: "500 server error",
      status: 500,
      body: { error: { status: 500, code: "INTERNAL_ERROR", detail: "boom" } },
      kind: "server",
      message: "Brave Search had a server error. Try again in a moment.",
    },
    {
      name: "unrecognised detail",
      status: 400,
      body: { error: { status: 400, code: "VALIDATION", detail: "x".repeat(300) } },
      kind: "unknown",
      message: "x".repeat(200),
    },
  ];

  for (const entry of cases) {
    const events = [];
    const { fetchImpl } = fetchRecorder(() => jsonResponse(entry.body, entry.status));
    const failure = await streamAsk({
      query: "What is Brave?",
      apiKey: "test-key",
      onEvent: (event) => events.push(event),
      fetchImpl,
    }).catch((error) => error);

    assert.ok(failure instanceof SearchError, entry.name);
    assert.equal(failure.kind, entry.kind, entry.name);
    assert.equal(failure.message, entry.message, entry.name);
    assert.deepEqual(events, [STATUS], entry.name);
  }
});

test("an in-stream error without a status is a server failure", async () => {
  const errorChunk = `data: ${JSON.stringify({
    type: "ErrorResponse",
    error: { code: "INTERNAL_ERROR", detail: "boom" },
  })}\n\n`;
  const events = [];
  const failure = await streamAsk({
    query: "What is Brave?",
    apiKey: "test-key",
    onEvent: (event) => events.push(event),
    fetchImpl: async () => sseResponse(sseBody(["partial"]) + errorChunk),
  }).catch((error) => error);

  assert.ok(failure instanceof SearchError);
  assert.equal(failure.kind, "server");
  assert.equal(failure.message, "Brave Search had a server error. Try again in a moment.");
  assert.deepEqual(events, [STATUS, { type: "text", text: "partial" }]);
});

test("an empty stream fails instead of completing", async () => {
  const events = [];
  const failure = await streamAsk({
    query: "What is Brave?",
    apiKey: "test-key",
    onEvent: (event) => events.push(event),
    fetchImpl: async () => sseResponse(["data: [DONE]\n\n"]),
  }).catch((error) => error);

  assert.ok(failure instanceof SearchError);
  assert.equal(failure.kind, "server");
  assert.equal(failure.message, "Brave Search didn't return an answer. Try again.");
  assert.deepEqual(events, [STATUS]);
});

test("an unreachable host is a network failure", async () => {
  const failure = await streamAsk({
    query: "What is Brave?",
    apiKey: "test-key",
    onEvent: () => {},
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  }).catch((error) => error);

  assert.ok(failure instanceof SearchError);
  assert.equal(failure.kind, "network");
  assert.equal(failure.message, "Could not reach Brave Search. Check your connection and try again.");
});

test("an abort is passed through unchanged", async () => {
  const abort = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
  const failure = await streamAsk({
    query: "What is Brave?",
    apiKey: "test-key",
    onEvent: () => {},
    fetchImpl: async () => {
      throw abort;
    },
  }).catch((error) => error);

  assert.equal(failure, abort);
});

test("an abort while reading the stream is passed through unchanged", async () => {
  const abort = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
  let pulled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      if (pulled === 1) controller.enqueue(encoder.encode(sseBody(["partial"])));
      else controller.error(abort);
    },
  });
  const events = [];
  const failure = await streamAsk({
    query: "What is Brave?",
    apiKey: "test-key",
    onEvent: (event) => events.push(event),
    fetchImpl: async () => new Response(stream, { status: 200 }),
  }).catch((error) => error);

  assert.equal(failure, abort);
  assert.deepEqual(events, [STATUS, { type: "text", text: "partial" }]);
});

test("checkKey accepts any answer but an invalid subscription token", async () => {
  const accepted = fetchRecorder(() => jsonResponse({ web: { results: [] } }));
  await checkKey({ apiKey: "test-key", fetchImpl: accepted.fetchImpl });

  assert.equal(accepted.calls.length, 1);
  assert.equal(
    accepted.calls[0].url,
    "https://api.search.brave.com/res/v1/web/search?q=brave&count=1",
  );
  assert.equal(accepted.calls[0].init.method, "GET");
  assert.equal(accepted.calls[0].init.headers["X-Subscription-Token"], "test-key");
  assert.equal(accepted.calls[0].init.headers.Accept, "application/json");

  // The same endpoint can refuse a valid key by plan; only the invalid-token code rejects.
  const refused = fetchRecorder(() =>
    jsonResponse({ error: { code: "OPTION_NOT_IN_PLAN" } }, 403),
  );
  await checkKey({ apiKey: "test-key", fetchImpl: refused.fetchImpl });

  const invalid = fetchRecorder(() =>
    jsonResponse({ error: { code: "SUBSCRIPTION_TOKEN_INVALID" } }, 422),
  );
  await assert.rejects(
    checkKey({ apiKey: "test-key", fetchImpl: invalid.fetchImpl }),
    (error) => {
      assert.ok(error instanceof SearchError);
      assert.equal(error.kind, "unauthorized");
      assert.equal(
        error.message,
        "Brave Search didn't accept that API key. Check it at api-dashboard.search.brave.com.",
      );
      return true;
    },
  );
});

test("checkKey refuses an unprintable key before asking Brave", async () => {
  const { calls, fetchImpl } = fetchRecorder(() => jsonResponse({}));
  await assert.rejects(checkKey({ apiKey: "bad key", fetchImpl }), (error) => {
    assert.ok(error instanceof SearchError);
    assert.equal(error.kind, "unauthorized");
    return true;
  });
  assert.equal(calls.length, 0);
});
