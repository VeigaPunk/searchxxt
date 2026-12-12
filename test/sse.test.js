import test from "node:test";
import assert from "node:assert/strict";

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
