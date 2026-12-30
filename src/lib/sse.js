// Minimal SSE reader over a `fetch` body, matching the app's OkHttp line reader:
// comments and non-`data` fields are ignored, multi-line `data:` payloads are joined
// with "\n", a blank line dispatches the event, and `[DONE]` ends the stream.

import { SearchError } from "./contract.js";

const DONE = "[DONE]";
/**
 * Longest partial line or buffered event payload, in characters. Sized well above
 * a full response.completed snapshot of a 400,000-character answer (JSON escapes
 * and sources included), yet bounded so a broken stream cannot grow without limit.
 */
const MAX_BUFFER_CHARS = 8 * 1024 * 1024;
const TOO_LARGE_MESSAGE = "The provider's response is too large to read. Try again.";

/**
 * Splits a chunked byte stream into text, without ever holding back a partial
 * UTF-8 sequence at a chunk boundary.
 */
export class TextChunkDecoder {
  constructor() {
    this.decoder = new TextDecoder();
  }

  /** Decodes the next chunk; pass `true` on the last call. */
  push(chunk, final = false) {
    return this.decoder.decode(chunk, { stream: !final });
  }
}

/**
 * Incremental SSE line reader. Feed it decoded text; it calls `onPayload` once per
 * complete event. A partial line is held until its newline arrives, capped in size.
 */
export class SseReader {
  /**
   * @param {(payload: string) => void} onPayload called with each event's `data:` payload
   * @param {{ done?: string }} [options] payload that ends the stream early
   */
  constructor(onPayload, options = {}) {
    this.onPayload = onPayload;
    this.done = options.done ?? DONE;
    this.data = "";
    this.pending = "";
    this.finished = false;
  }

  /** Feeds decoded stream text; scans only [text], merging held text into its line. */
  push(text) {
    if (this.finished) return;
    let start = 0;
    for (;;) {
      const newline = text.indexOf("\n", start);
      if (newline < 0) break;
      const line = this.pending + text.slice(start, newline);
      this.pending = "";
      this.#line(line);
      if (this.finished) return;
      start = newline + 1;
    }
    this.pending += text.slice(start);
    this.#assertWithinCap();
  }

  /** Ends the stream: dispatches a trailing line and any event that never got its blank line. */
  finish() {
    if (this.finished) return;
    if (this.pending) {
      const line = this.pending;
      this.pending = "";
      this.#line(line);
    }
    if (this.finished) return;
    this.#dispatch();
    this.finished = true;
  }

  #line(rawLine) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      this.#dispatch();
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon >= 0 ? line.slice(0, colon) : line;
    if (field !== "data") return;
    let value = colon >= 0 ? line.slice(colon + 1) : "";
    if (value.startsWith(" ")) value = value.slice(1);
    this.data += this.data ? `\n${value}` : value;
    this.#assertWithinCap();
  }

  #assertWithinCap() {
    if (this.pending.length > MAX_BUFFER_CHARS || this.data.length > MAX_BUFFER_CHARS) {
      throw new SearchError("server", TOO_LARGE_MESSAGE);
    }
  }

  #dispatch() {
    if (!this.data) return;
    const payload = this.data;
    this.data = "";
    if (payload === this.done) {
      this.finished = true;
      return;
    }
    this.onPayload(payload);
  }
}

/**
 * Reads a `fetch` response body as SSE and calls `onPayload` per event.
 * Resolves when the stream ends; the caller aborts through its own `AbortSignal`.
 */
export async function readSse(response, onPayload) {
  if (!response.body) throw new Error("The response has no body to stream.");
  const reader = response.body.getReader();
  const decoder = new TextChunkDecoder();
  const sse = new SseReader(onPayload);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sse.push(decoder.push(value));
      if (sse.finished) break;
    }
    sse.push(decoder.push(new Uint8Array(), true));
  } finally {
    // Releases the connection when the consumer stops early (e.g. `[DONE]` or a failure).
    reader.cancel().catch(() => {});
  }
  sse.finish();
}
