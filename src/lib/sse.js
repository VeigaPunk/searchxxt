// Minimal SSE reader over a `fetch` body, matching the app's OkHttp line reader:
// comments and non-`data` fields are ignored, multi-line `data:` payloads are joined
// with "\n", a blank line dispatches the event, and `[DONE]` ends the stream.

const DONE = "[DONE]";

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
 * complete event. It never buffers a partial line across `push` calls.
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

  /** Feeds decoded stream text; a line split across calls is joined back first. */
  push(text) {
    if (this.finished) return;
    const input = this.pending + text;
    this.pending = "";
    let start = 0;
    for (;;) {
      const newline = input.indexOf("\n", start);
      if (newline < 0) break;
      this.#line(input.slice(start, newline));
      start = newline + 1;
      if (this.finished) return;
    }
    this.pending = input.slice(start);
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
