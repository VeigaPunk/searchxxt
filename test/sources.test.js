import test from "node:test";
import assert from "node:assert/strict";

import { presentSource, safeSourceUrl } from "../src/lib/sources.js";

test("https URLs without credentials are kept and normalized", () => {
  assert.equal(safeSourceUrl("https://example.com/a?b=1#c"), "https://example.com/a?b=1#c");
  assert.equal(safeSourceUrl("  https://example.com/x/  "), "https://example.com/x/");
});

test("non-https schemes are refused", () => {
  for (const value of [
    "http://example.com/",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "blob:https://example.com/1234",
    "file:///etc/passwd",
    "chrome-extension://abc/src/sidepanel.html",
    "ftp://example.com/file",
  ]) {
    assert.equal(safeSourceUrl(value), null, value);
  }
});

test("URLs carrying credentials are refused", () => {
  assert.equal(safeSourceUrl("https://user:pass@example.com/"), null);
  assert.equal(safeSourceUrl("https://user@example.com/"), null);
  assert.equal(safeSourceUrl("https://:pass@example.com/"), null);
});

test("relative, blank and non-string values are refused", () => {
  for (const value of ["", "   ", "/relative", "example.com", null, undefined, 42, {}, "https://"]) {
    assert.equal(safeSourceUrl(value), null, String(value));
  }
});

test("the displayed host is punycode, defeating a homograph", () => {
  // The first label starts with a Cyrillic "а" (U+0430), not an ASCII "a".
  assert.equal(presentSource({ url: "https://аpple.com/" }).host, "xn--pple-43d.com");
  assert.equal(presentSource({ url: "https://bücher.example/" }).host, "xn--bcher-kva.example");
  assert.equal(presentSource({ url: "https://www.eia.gov/x" }).host, "eia.gov");
  assert.equal(presentSource({ url: "https://www./x" }).host, "www.");
  assert.equal(presentSource({ url: "javascript:alert(1)" }).host, "");
  assert.equal(presentSource({ url: "http://example.com/" }).host, "");
});

test("a refused URL keeps the title and drops the link and host", () => {
  const shown = presentSource({
    url: "javascript:alert(document.cookie)",
    title: "Totally safe source",
    favicon: "https://example.com/favicon.ico",
  });
  assert.equal(shown.url, null);
  assert.equal(shown.host, "");
  assert.equal(shown.title, "Totally safe source");
  // The favicon is an independent resource and is still held to https.
  assert.equal(shown.favicon, "https://example.com/favicon.ico");
});

test("an accepted URL yields a link, host and https favicon", () => {
  const shown = presentSource({
    url: "https://bücher.example/page",
    title: "  Example   page ",
    favicon: "https://bücher.example/favicon.ico",
  });
  assert.equal(shown.url, "https://xn--bcher-kva.example/page");
  assert.equal(shown.host, "xn--bcher-kva.example");
  assert.equal(shown.title, "Example page");
  assert.equal(shown.favicon, "https://xn--bcher-kva.example/favicon.ico");
});

test("a hostile favicon is dropped and a refused URL still names its host when the title is blank", () => {
  for (const favicon of [
    "javascript:alert(1)",
    "http://example.com/favicon.ico",
    "https://user:pass@example.com/favicon.ico",
  ]) {
    assert.equal(presentSource({ url: "https://example.com/", favicon }).favicon, null, favicon);
  }

  assert.deepEqual(presentSource({ url: "https://example.com/a", title: "   " }), {
    url: "https://example.com/a",
    host: "example.com",
    title: "example.com",
    favicon: null,
  });
  assert.deepEqual(presentSource({ url: "javascript:alert(1)", title: "" }), {
    url: null,
    host: "",
    title: "javascript:alert(1)",
    favicon: null,
  });
});

test("a title's bidi controls cannot reverse its display", () => {
  const shown = presentSource({
    url: "https://example.com/",
    title: "Infected\u202Egnp.exe",
  });
  assert.equal(shown.title, "Infected gnp.exe");
  assert.ok(!shown.title.includes("\u202E"));
});
