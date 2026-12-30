import test from "node:test";
import assert from "node:assert/strict";

import { SearchError } from "../src/lib/contract.js";
import { SseReader, TextChunkDecoder, readSse } from "../src/lib/sse.js";

function collect(...chunks) {
  const payloads = [];
  const reader = new SseReader((payload) => payloads.push(payload));
  for (const chunk of chunks) reader.push(chunk);
  return { payloads, reader };
}

function byteStream(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

test("dispatches one data event on its blank line", () => {
  const { payloads, reader } = collect("data: hello\n");
  assert.deepEqual(payloads, []);

  reader.push("\n");
  assert.deepEqual(payloads, ["hello"]);
});

test("dispatches two events in order", () => {
  const { payloads } = collect("data: one\n\ndata: two\n\n");
  assert.deepEqual(payloads, ["one", "two"]);
});

test("joins multi-line data fields with a newline", () => {
  const { payloads } = collect("data: first line\ndata: second line\n\n");
  assert.deepEqual(payloads, ["first line\nsecond line"]);
});

test("ignores comment lines", () => {
  const { payloads, reader } = collect(": keep-alive\n\n");
  assert.deepEqual(payloads, []);

  reader.push("data: a\n: not a data line\ndata: b\n\n");
  assert.deepEqual(payloads, ["a\nb"]);
});

test("ignores event, id and retry fields", () => {
  const { payloads } = collect("event: answer\nid: 42\nretry: 1000\nping\ndata: payload\n\n");
  assert.deepEqual(payloads, ["payload"]);
});

test("accepts a data field without a space after the colon", () => {
  const { payloads } = collect("data:no-space\n\n");
  assert.deepEqual(payloads, ["no-space"]);
});

test("handles CRLF line endings", () => {
  const { payloads } = collect("data: one\r\n\r\ndata: two\r\n\r\n");
  assert.deepEqual(payloads, ["one", "two"]);
});

test("stops at [DONE] and suppresses everything after it", () => {
  const { payloads, reader } = collect("data: first\n\ndata: [DONE]\n\ndata: after\n\n");
  assert.deepEqual(payloads, ["first"]);
  assert.equal(reader.finished, true);

  reader.push("data: also after\n\n");
  assert.deepEqual(payloads, ["first"]);
});

test("finishes an event that never got its blank line", () => {
  const ended = collect("data: tail\n");
  assert.deepEqual(ended.payloads, []);
  ended.reader.finish();
  assert.deepEqual(ended.payloads, ["tail"]);

  const unterminated = collect("data: tail");
  unterminated.reader.finish();
  assert.deepEqual(unterminated.payloads, ["tail"]);
});

test("completes an incomplete line on a later push", () => {
  const { payloads, reader } = collect("data: hel");
  assert.deepEqual(payloads, []);

  reader.push("lo\n\n");
  assert.deepEqual(payloads, ["hello"]);
});

test("keeps a multi-byte UTF-8 character split across byte chunks intact", () => {
  const bytes = new TextEncoder().encode("data: 你好\n\n");
  // "data: " is six bytes, so 你 (three bytes) straddles all three chunks.
  const chunks = [bytes.slice(0, 7), bytes.slice(7, 8), bytes.slice(8)];

  const payloads = [];
  const decoder = new TextChunkDecoder();
  const reader = new SseReader((payload) => payloads.push(payload));
  for (const chunk of chunks) reader.push(decoder.push(chunk));
  reader.push(decoder.push(new Uint8Array(), true));
  reader.finish();

  assert.deepEqual(payloads, ["你好"]);
});

test("readSse reads a Response body delivered in chunks", async () => {
  const chunks = [
    ": keep-alive\n\ndata: first\n\ndata: sec",
    "ond\n\ndata: [DONE]\n\ndata: never\n\n",
    "data: never either\n\n",
  ];
  const response = new Response(byteStream(chunks), {
    headers: { "content-type": "text/event-stream" },
  });

  const payloads = [];
  await readSse(response, (payload) => payloads.push(payload));

  assert.deepEqual(payloads, ["first", "second"]);
});

test("accepts a single-line event larger than 256 KB, as Parallel's final snapshot needs", () => {
  const text = "a".repeat(600_000);
  const { payloads } = collect(`data: ${JSON.stringify({ text })}\n\n`);
  assert.equal(payloads.length, 1);
  assert.equal(JSON.parse(payloads[0]).text.length, 600_000);
});

test("joins a large line fed in small chunks without losing characters", () => {
  const payloads = [];
  const reader = new SseReader((payload) => payloads.push(payload));
  reader.push("data: ");
  const chunk = "b".repeat(1024);
  for (let index = 0; index < 1024; index += 1) reader.push(chunk);
  assert.deepEqual(payloads, []);
  reader.push("\n\n");
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].length, 1024 * 1024);
});

test("handles a CRLF split between the carriage return and the newline", () => {
  const { payloads } = collect("data: one\r", "\n\r\n");
  assert.deepEqual(payloads, ["one"]);
});

test("throws SearchError when one line exceeds the buffer cap", () => {
  const reader = new SseReader(() => {});
  reader.push("data: ");
  const chunk = "x".repeat(1024 * 1024);
  assert.throws(() => {
    for (let index = 0; index < 9; index += 1) reader.push(chunk);
  }, SearchError);
});

test("throws SearchError when multi-line data accumulates past the cap", () => {
  const reader = new SseReader(() => {});
  const line = `data: ${"y".repeat(1024 * 1024)}\n`;
  assert.throws(() => {
    for (let index = 0; index < 9; index += 1) reader.push(line);
  }, SearchError);
});

test("readSse cancels the response reader when the buffer cap is exceeded", async () => {
  let cancelled = false;
  const piece = new TextEncoder().encode("x".repeat(1024 * 1024));
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: "));
      },
      pull(controller) {
        controller.enqueue(piece);
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

  await assert.rejects(readSse(response, () => {}), SearchError);
  assert.equal(cancelled, true);
});
