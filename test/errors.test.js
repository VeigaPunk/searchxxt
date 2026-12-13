import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_ERROR_DETAIL,
  redactSecrets,
  sanitizeDetail,
  withDetail,
} from "../src/lib/errors.js";

const KEY = "sk-exa-leak-0f4c8a2e";

test("control characters and invisible format marks are removed", () => {
  const detail = sanitizeDetail("Bad\u0000 request\u0007 from\u202E client\u200B,x");
  assert.equal(detail, "Bad request from client ,x");
});

test("whitespace is collapsed and the ends are trimmed", () => {
  assert.equal(sanitizeDetail("  a \n\t b   c  "), "a b c");
  assert.equal(sanitizeDetail("\n\n"), "");
  assert.equal(sanitizeDetail(null), "");
  assert.equal(sanitizeDetail(undefined), "");
});

test("the detail is capped in code points", () => {
  const long = "😀".repeat(MAX_ERROR_DETAIL + 20);
  const clean = sanitizeDetail(long);
  assert.equal(Array.from(clean).length, MAX_ERROR_DETAIL);
  assert.equal(sanitizeDetail("abcdef", { max: 3 }), "abc");
});

test("the API key is redacted from a body that echoes it", () => {
  const clean = sanitizeDetail(`bad key ${KEY} rejected`, { secrets: [KEY] });
  assert.ok(!clean.includes(KEY));
  assert.ok(!clean.includes("0f4c8a2e"));
  assert.match(clean, /\[redacted\]/);
});

test("a long fragment of the key is redacted even without the whole key", () => {
  const clean = sanitizeDetail("request for key exa-leak-0f4c8a2e failed", { secrets: [KEY] });
  assert.ok(!clean.includes("exa-leak"));
  assert.ok(!clean.includes("0f4c8a2e"));
});

test("a URL-encoded key is redacted too", () => {
  const secret = "sk-test/with+specials";
  const encoded = encodeURIComponent(secret);
  const clean = sanitizeDetail(`bad ${encoded}`, { secrets: [secret] });
  assert.ok(!clean.includes(encoded));
  assert.ok(!clean.includes("with"));
});

test("redaction is case-insensitive and leaves ordinary prose alone", () => {
  assert.equal(redactSecrets("KEY IS SK-EXA-LEAK-0F4C8A2E", [KEY]), "KEY IS [redacted]");
  assert.equal(redactSecrets("the request was malformed", [KEY]), "the request was malformed");
});

test("short secrets only redact their exact value", () => {
  assert.equal(redactSecrets("abc and abcd", ["abc"]), "[redacted] and [redacted]d");
});

test("withDetail keeps our sentence first and drops a redundant detail", () => {
  assert.equal(withDetail("Exa failed.", "", {}), "Exa failed.");
  assert.equal(withDetail("Exa failed.", "Exa failed.", {}), "Exa failed.");
  assert.equal(withDetail("Exa failed.", "invalid input", {}), "Exa failed. invalid input");
  assert.equal(withDetail("", "invalid input", {}), "invalid input");
});
