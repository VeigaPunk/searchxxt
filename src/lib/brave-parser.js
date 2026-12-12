// Incremental parser for the `delta.content` strings of Brave's Answers stream. Tags may arrive
// whole in one delta, split across several deltas, or glued to ordinary text; text is released as
// soon as it cannot be the start of a tag. Nothing here touches the DOM or `fetch`.

const MAX_SNIPPET = 300;
const MAX_QUERY = 80;

/** A tag whose body is captured verbatim until its closing token arrives. */
const TAGS = ["citation", "usage", "queries", "analyzing", "thinking", "progress", "blindspots"].map((name) => ({
  name,
  open: `<${name}>`,
  close: `</${name}>`,
}));

/** `<answer>` markers carry no meaning for the app: the text between them streams like any other text. */
const MARKERS = ["<answer>", "</answer>"];

const TOKENS = [...TAGS.flatMap((tag) => [tag.open, tag.close]), ...MARKERS];

const HTML_TAG = /<[^>]+>/g;
const WHITESPACE = /\s+/g;
const LINE_BREAK = /\r\n|\r|\n/;
const TITLE_EXTENSION = /\.(html?|php|aspx?|shtml)$/i;

/** One piece of Brave's answer stream: `text`, `citation`, `progress` or `blindspots`. */
export class AnswerStreamParser {
  constructor() {
    this.buffer = "";
    this.capturing = null;
  }

  /** Adds one `delta.content` string; returns the pieces that can now be released, in order. */
  feed(content) {
    this.buffer += content;
    const pieces = [];
    for (;;) {
      const tag = this.capturing;
      if (tag !== null) {
        const end = this.buffer.indexOf(tag.close);
        if (end < 0) break;
        const body = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + tag.close.length);
        this.capturing = null;
        const piece = pieceFor(tag.name, body);
        if (piece !== null) pieces.push(piece);
        continue;
      }
      const opening = this.buffer.indexOf("<");
      if (opening < 0) {
        addText(pieces, this.buffer);
        this.buffer = "";
        break;
      }
      if (opening > 0) {
        addText(pieces, this.buffer.slice(0, opening));
        this.buffer = this.buffer.slice(opening);
      }
      const start = TAGS.find((candidate) => this.buffer.startsWith(candidate.open));
      if (start) {
        this.buffer = this.buffer.slice(start.open.length);
        this.capturing = start;
        continue;
      }
      const marker = MARKERS.find((candidate) => this.buffer.startsWith(candidate));
      if (marker) {
        this.buffer = this.buffer.slice(marker.length);
        continue;
      }
      // A lone "<" (or the head of a tag) may still grow into a tag, so hold it until more text arrives.
      if (TOKENS.some((token) => isProperPrefix(this.buffer, token))) break;
      addText(pieces, "<");
      this.buffer = this.buffer.slice(1);
    }
    return pieces;
  }

  /** End of stream: releases held text; drops an unterminated captured tag. */
  finish() {
    const pieces = [];
    if (this.capturing === null) addText(pieces, this.buffer);
    this.buffer = "";
    this.capturing = null;
    return pieces;
  }
}

/**
 * Host without a leading "www." plus a readable last path segment,
 * e.g. "Lady gaga discography – example.com".
 */
export function readableTitle(url) {
  const value = String(url ?? "");
  let parsed = null;
  try {
    parsed = new URL(value);
  } catch {
    parsed = null;
  }
  const host = parsed?.hostname.replace(/^www\./, "") || value;
  const segment = parsed?.pathname.split("/").filter((part) => part !== "").pop();
  if (!segment) return host;
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment.replace(/\+/g, " "));
  } catch {
    decoded = segment;
  }
  const stem = decoded.replace(TITLE_EXTENSION, "");
  if (!looksLikeWords(stem)) return host;
  const words = stem.replace(/[-_+]/g, " ").replace(WHITESPACE, " ").trim();
  if (words === "") return host;
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} – ${host}`;
}

function looksLikeWords(stem) {
  if ((stem.match(/\p{L}/gu) ?? []).length < 3) return false;
  return !Array.from(stem).every((char) => /\p{Nd}/u.test(char) || /^[a-f]$/.test(char.toLowerCase()));
}

/** Appends [text] to [pieces], merging with a Text piece produced earlier by the same feed/finish call. */
function addText(pieces, text) {
  if (text === "") return;
  const last = pieces[pieces.length - 1];
  if (last?.type === "text") {
    pieces[pieces.length - 1] = { type: "text", text: last.text + text };
  } else {
    pieces.push({ type: "text", text });
  }
}

function isProperPrefix(buffer, token) {
  return buffer.length > 0 && buffer.length < token.length && token.startsWith(buffer);
}

function pieceFor(name, body) {
  switch (name) {
    case "citation":
      return citation(body);
    case "usage":
      return null;
    case "queries":
      return queriesPiece(body);
    case "analyzing":
      return { type: "progress", message: "Reading sources" };
    case "thinking":
      return { type: "progress", message: "Choosing the best sources" };
    case "progress":
      return { type: "progress", message: "Researching" };
    case "blindspots": {
      const text = body.trim();
      return text === "" ? null : { type: "blindspots", text };
    }
    default:
      return null;
  }
}

function citation(body) {
  const value = parseJsonObject(body);
  if (!value) return null;
  const url = stringValue(value, "url");
  if (!url) return null;
  return {
    type: "citation",
    url,
    favicon: stringValue(value, "favicon"),
    snippet: plainSnippet(stringValue(value, "snippet")),
  };
}

function queriesPiece(body) {
  const queries = queriesOf(body);
  let message;
  if (queries.length === 0) {
    message = "Searching the web";
  } else if (queries.length === 1) {
    message = `Searching for “${queries[0].slice(0, MAX_QUERY)}”`;
  } else {
    message = `Searching for “${queries[0].slice(0, MAX_QUERY)}” and ${queries.length - 1} more`;
  }
  return { type: "progress", message };
}

function queriesOf(body) {
  let element;
  try {
    element = JSON.parse(body);
  } catch {
    element = null;
  }
  let values;
  if (Array.isArray(element)) {
    values = stringValues(element);
  } else if (element !== null && typeof element === "object") {
    // Brave has wrapped the list in a named field, so take the first field that holds one.
    values = stringValues(Object.values(element).find(Array.isArray) ?? []);
  } else {
    values = body.split(LINE_BREAK);
  }
  return values.map((value) => value.trim()).filter((value) => value !== "");
}

function stringValues(array) {
  return array.filter((value) => typeof value === "string");
}

function stringValue(object, name) {
  const value = object[name];
  return typeof value === "string" ? value.trim() || null : null;
}

function plainSnippet(snippet) {
  if (snippet === null) return null;
  const text = snippet.replace(HTML_TAG, "").replace(WHITESPACE, " ").trim().slice(0, MAX_SNIPPET);
  return text || null;
}

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
