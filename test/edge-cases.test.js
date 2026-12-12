// Cross-provider release edge cases. These exercise the public `streamAsk`
// contract with real Response/ReadableStream objects, without a browser.

import test from "node:test";
import assert from "node:assert/strict";

import * as exa from "../src/providers/exa.js";
import * as parallel from "../src/providers/parallel.js";
import * as brave from "../src/providers/brave.js";
import { parseAnswer } from "../src/lib/render.js";

const encoder = new TextEncoder();
const PROVIDERS = [
  { module: exa, label: "Exa", emptyMessage: "Exa didn't return an answer. Try again." },
  { module: parallel, label: "Parallel", emptyMessage: "Parallel didn't return an answer. Try again." },
  { module: brave, label: "Brave Search", emptyMessage: "Brave Search didn't return an answer. Try again." },
];

function sse(value) {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function streamResponse(body) {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

async function ask(module, responseOrFetch) {
  const events = [];
  let error = null;
  const fetchImpl = typeof responseOrFetch === "function" ? responseOrFetch : async () => responseOrFetch;
  try {
    await module.streamAsk({
      query: "test question",
      apiKey: "test-key",
      fetchImpl,
      onEvent: (event) => events.push(event),
    });
  } catch (caught) {
    error = caught;
  }
  return { events, error };
}

function answerText(events) {
  return events.filter((event) => event.type === "text").map((event) => event.text).join("");
}

test("Exa accepts a complete stream that ends without [DONE]", async () => {
  const body =
    sse({ choices: [{ delta: { content: "A complete answer [1]." } }] }) +
    sse({ citations: [{ url: "https://example.com/a", title: "Example" }] });

  const { events, error } = await ask(exa, streamResponse(body));

  assert.equal(error, null);
  assert.equal(answerText(events), "A complete answer [1].");
  assert.deepEqual(events.at(-1).sources, [{ url: "https://example.com/a", title: "Example" }]);
});

test("Parallel flushes a complete delta when the stream ends without [DONE] or response.completed", async () => {
  const body = sse({ type: "response.output_text.delta", delta: "A complete answer." });

  const { events, error } = await ask(parallel, streamResponse(body));

  assert.equal(error, null);
  assert.equal(answerText(events), "A complete answer.");
});

test("Brave releases its answer when the stream ends without [DONE]", async () => {
  const body = sse({ choices: [{ delta: { content: "<answer>Paris is the capital.</answer>" } }] });

  const { events, error } = await ask(brave, streamResponse(body));

  assert.equal(error, null);
  assert.equal(answerText(events), "Paris is the capital.");
});

test("an empty 200 stream is a clear provider error, not a successful blank answer", async () => {
  for (const provider of PROVIDERS) {
    const { error } = await ask(provider.module, streamResponse(""));
    assert.equal(error?.name, "SearchError", provider.label);
    assert.equal(error?.kind, "server", provider.label);
    assert.equal(error?.message, provider.emptyMessage, provider.label);
  }
});

test("a whitespace-only answer is rejected by every provider", async () => {
  const bodies = [
    [exa, sse({ choices: [{ delta: { content: " \n " } }] }) + "data: [DONE]\n\n"],
    [parallel, sse({ type: "response.output_text.delta", delta: " \n " }) + "data: [DONE]\n\n"],
    [brave, sse({ choices: [{ delta: { content: "<answer> \n </answer>" } }] }) + "data: [DONE]\n\n"],
  ];

  for (const [module, body] of bodies) {
    const { events, error } = await ask(module, streamResponse(body));
    assert.equal(error?.name, "SearchError", module.id);
    assert.equal(error?.kind, "server", module.id);
    assert.match(error?.message ?? "", /didn't return an answer/, module.id);
    assert.equal(answerText(events).trim(), "", module.id);
  }
});

test("402 and 429 have distinct kinds and actionable wording for every provider", async () => {
  const messages = new Set();
  for (const provider of PROVIDERS) {
    const failures = [];
    for (const status of [402, 429]) {
      const response = new Response(JSON.stringify({ error: { status, message: "provider detail" } }), {
        status,
        headers: { "content-type": "application/json" },
      });
      const { error } = await ask(provider.module, response);
      assert.equal(error?.kind, status === 402 ? "out_of_credits" : "rate_limited", provider.label);
      assert.ok(error?.message, provider.label);
      failures.push(error.message);
      messages.add(error.message);
    }
    assert.notEqual(failures[0], failures[1], provider.label);
    assert.match(failures[0], /credit|usage limit/i, provider.label);
    assert.match(failures[1], /rate-limiting/i, provider.label);
  }
  assert.equal(messages.size, 6);
});

test("an abort in the middle of a UTF-8 token propagates without replacement characters", async () => {
  for (const provider of PROVIDERS) {
    const payload =
      provider.module === parallel
        ? { type: "response.output_text.delta", delta: "Hello €" }
        : { choices: [{ delta: { content: "Hello €" } }] };
    const bytes = encoder.encode(sse(payload));
    const tokenStart = bytes.indexOf(encoder.encode("€")[0]);
    assert.ok(tokenStart > 0, provider.label);

    const abort = new DOMException("The operation was aborted.", "AbortError");
    const body = new ReadableStream({
      start(controller) {
        // Only the first byte of the three-byte euro sign reaches the decoder.
        controller.enqueue(bytes.slice(0, tokenStart + 1));
        controller.error(abort);
      },
    });
    const { events, error } = await ask(provider.module, streamResponse(body));

    assert.equal(error, abort, provider.label);
    assert.ok(!answerText(events).includes(String.fromCharCode(0xfffd)), provider.label);
  }
});

test("an offline fetch reports a network error naming the selected provider", async () => {
  for (const provider of PROVIDERS) {
    const offline = async () => {
      throw new TypeError("Failed to fetch");
    };
    const { error } = await ask(provider.module, offline);
    assert.equal(error?.name, "SearchError", provider.label);
    assert.equal(error?.kind, "network", provider.label);
    assert.equal(
      error?.message,
      `Could not reach ${provider.label}. Check your connection and try again.`,
      provider.label,
    );
  }
});

test("a citation marker with no matching source remains literal text", () => {
  const [block] = parseAnswer("Supported [1], missing [2], zero [0].", 1);
  assert.deepEqual(block.inline, [
    { type: "text", value: "Supported " },
    { type: "citation", number: 1 },
    { type: "text", value: ", missing [2], zero [0]." },
  ]);
});
