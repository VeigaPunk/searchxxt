import test from "node:test";
import assert from "node:assert/strict";

import { applyCitations, pageSource } from "../src/lib/citations.js";

function citation(url, end, { start = 0, title = null } = {}) {
  return { url, title, startIndex: start, endIndex: end };
}

test("inserts the marker before a closing period", () => {
  const answer = applyCitations(
    "Jensen Huang is CEO.",
    [citation("https://nvidia.com", 19)],
    [],
  );

  assert.equal(answer.text, "Jensen Huang is CEO[1].");
  assert.deepEqual(answer.sources.map((source) => source.url), ["https://nvidia.com"]);
  assert.equal(answer.sources.length, 1);
  assert.equal(answer.sources[0].title, "nvidia.com");
});

test("two urls on the same span get consecutive numbers", () => {
  const answer = applyCitations(
    "Paris is big.",
    [citation("https://a.example", 12), citation("https://b.example", 12)],
    [],
  );

  assert.equal(answer.text, "Paris is big[1][2].");
  assert.deepEqual(answer.sources.map((source) => source.url), [
    "https://a.example",
    "https://b.example",
  ]);
});

test("the same url cited twice reuses one number", () => {
  const answer = applyCitations(
    "Cats are great. Dogs are too.",
    [citation("https://cats.example", 14), citation("https://cats.example", 29)],
    [],
  );

  assert.equal(answer.text, "Cats are great[1]. Dogs are too.[1]");
  assert.deepEqual(answer.sources.map((source) => source.url), ["https://cats.example"]);
});

test("numbering follows text position, not list order", () => {
  const answer = applyCitations(
    "alpha beta gamma delta.",
    [citation("https://delta.example", 22), citation("https://gamma.example", 16)],
    [],
  );

  assert.equal(answer.text, "alpha beta gamma[1] delta[2].");
  assert.deepEqual(answer.sources.map((source) => source.url), [
    "https://gamma.example",
    "https://delta.example",
  ]);
});

test("a span ending in a newline keeps the marker before the newline", () => {
  const answer = applyCitations(
    "First line\nSecond line.",
    [citation("https://first.example", 11)],
    [],
  );

  assert.equal(answer.text, "First line[1]\nSecond line.");
});

test("an end inside a word snaps to the word end", () => {
  const answer = applyCitations(
    "Hello wonderful world.",
    [citation("https://wonderful.example", 10)],
    [],
  );

  assert.equal(answer.text, "Hello wonderful[1] world.");
});

test("an end beyond the text clamps to the end", () => {
  const answer = applyCitations("Short.", [citation("https://short.example", 999)], []);

  assert.equal(answer.text, "Short.[1]");
});

test("negative and oversized indices do not throw", () => {
  const answer = applyCitations(
    "Safe text.",
    [
      citation("https://start.example", -5, { start: Number.MIN_SAFE_INTEGER }),
      citation("https://end.example", Number.MAX_SAFE_INTEGER, { start: 0 }),
    ],
    [],
  );

  assert.equal(answer.text, "[1]Safe text.[2]");
  assert.deepEqual(answer.sources.map((source) => source.url), [
    "https://start.example",
    "https://end.example",
  ]);
});

test("a blank url is ignored", () => {
  const answer = applyCitations("Hello world.", [citation("   ", 5)], []);

  assert.equal(answer.text, "Hello world.");
  assert.deepEqual(answer.sources, []);
});

test("code-point indices land after an emoji", () => {
  const answer = applyCitations(
    "😀 Paris is big.",
    [citation("https://paris.example", 14)],
    [],
  );

  assert.equal(answer.text, "😀 Paris is big[1].");
});

test("uncited read pages are appended without duplicating cited urls", () => {
  const other = { url: "https://other.example/y", title: "Other" };
  const answer = applyCitations(
    "Read this.",
    [citation("https://nature.com/x", 9)],
    [
      { url: "https://nature.com/x/", title: "Nature slash" },
      other,
      { url: "https://other.example/y", title: "Other duplicate" },
    ],
  );

  assert.equal(answer.text, "Read this[1].");
  assert.deepEqual(answer.sources.map((source) => source.url), [
    "https://nature.com/x",
    "https://other.example/y",
  ]);
  assert.deepEqual(answer.sources.map((source) => source.title), ["nature.com", "Other"]);
  assert.equal(answer.sources[1], other);
});

test("no citations leaves the text unchanged and keeps read pages", () => {
  const pages = [{ url: "https://a.example", title: "A" }];
  const answer = applyCitations("Hello.", [], pages);

  assert.equal(answer.text, "Hello.");
  assert.deepEqual(answer.sources, pages);
});

test("empty text with citations keeps sources but writes no marker", () => {
  const answer = applyCitations(
    "",
    [citation("https://a.example", 5), citation("https://b.example", 6)],
    [],
  );

  assert.equal(answer.text, "");
  assert.deepEqual(answer.sources.map((source) => source.url), [
    "https://a.example",
    "https://b.example",
  ]);
});

test("the cited title is the first non-blank trimmed title", () => {
  const answer = applyCitations(
    "Titled answer.",
    [
      citation("https://titled.example", 6, { title: "  " }),
      citation("https://titled.example", 13, { title: "  Example  " }),
    ],
    [],
  );

  assert.equal(answer.text, "Titled[1] answer[1].");
  assert.equal(answer.sources.length, 1);
  assert.equal(answer.sources[0].title, "Example");
});

test("pageSource uses the host without www and falls back to the url", () => {
  assert.equal(pageSource("https://www.nature.com/x").title, "nature.com");
  assert.equal(pageSource("https://www.nature.com/x").url, "https://www.nature.com/x");
  assert.equal(pageSource("not a url").title, "not a url");
  assert.equal(pageSource("  not a url  ").title, "not a url");
});
