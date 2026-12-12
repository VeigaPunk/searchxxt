// Ports every case of the app's AnswerStreamParserTest, plus the title rule the fallback listing uses.

import test from "node:test";
import assert from "node:assert/strict";

import { AnswerStreamParser, readableTitle } from "../src/lib/brave-parser.js";

const text = (value) => ({ type: "text", text: value });
const progress = (message) => ({ type: "progress", message });

test("plain text passes through", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("Hello, world"), [text("Hello, world")]);
  assert.deepEqual(parser.finish(), []);
});

test("a whole citation chunk becomes a citation", () => {
  const parser = new AnswerStreamParser();
  const chunk =
    '<citation>{"start_index":0,"end_index":5,"number":1,"url":"https://a.com",' +
    '"favicon":"https://a.com/favicon.ico","snippet":"<b>Hi</b>  there"}</citation>';

  assert.deepEqual(parser.feed(chunk), [
    {
      type: "citation",
      url: "https://a.com",
      favicon: "https://a.com/favicon.ico",
      snippet: "Hi there",
    },
  ]);
});

test("a citation split across three feeds", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("<cita"), []);
  assert.deepEqual(parser.feed('tion>{"url":"https://a.com","sni'), []);
  assert.deepEqual(parser.feed('ppet":"x"}</citation>'), [
    { type: "citation", url: "https://a.com", favicon: null, snippet: "x" },
  ]);
  assert.deepEqual(parser.finish(), []);
});

test("a citation glued between text is split out", () => {
  const parser = new AnswerStreamParser();
  const chunk = 'Paris.<citation>{"url":"https://a.com"}</citation> Next';

  assert.deepEqual(parser.feed(chunk), [
    text("Paris."),
    { type: "citation", url: "https://a.com", favicon: null, snippet: null },
    text(" Next"),
  ]);
});

test("a usage tag produces no piece", () => {
  const parser = new AnswerStreamParser();
  const chunk = '<usage>{"X-Request-Requests":1,"X-Request-Total-Cost":0.015}</usage>';

  assert.deepEqual(parser.feed(chunk), []);
  assert.deepEqual(parser.finish(), []);
});

test("ordinary angle brackets pass through unchanged", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("a < b and <b>bold</b>"), [text("a < b and <b>bold</b>")]);
  assert.deepEqual(parser.finish(), []);
});

test("a partial tag prefix is held until disambiguated", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("x <ci"), [text("x ")]);
  assert.deepEqual(parser.feed("ty"), [text("<city")]);
});

test("answer markers are removed around streamed content", () => {
  const parser = new AnswerStreamParser();
  const chunk = '<answer>Paris is <citation>{"url":"https://a.com","snippet":"s"}</citation> nice.</answer>';

  assert.deepEqual(parser.feed(chunk), [
    text("Paris is "),
    { type: "citation", url: "https://a.com", favicon: null, snippet: "s" },
    text(" nice."),
  ]);
  assert.deepEqual(parser.finish(), []);
});

test("text around a dropped marker is merged", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("a</answer>b"), [text("ab")]);
});

test("research tags become progress pieces", () => {
  const parser = new AnswerStreamParser();
  const chunk = "<analyzing>{}</analyzing><thinking>{}</thinking><progress>{}</progress>";

  assert.deepEqual(parser.feed(chunk), [
    progress("Reading sources"),
    progress("Choosing the best sources"),
    progress("Researching"),
  ]);
});

test("a queries array with one item names it", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed('<queries>["kotlin coroutines"]</queries>'), [
    progress("Searching for “kotlin coroutines”"),
  ]);
});

test("a queries array with several items counts the rest", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed('<queries>["first","second","third"]</queries>'), [
    progress("Searching for “first” and 2 more"),
  ]);
});

test("a queries object uses its first array valued field", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed('<queries>{"plain":"ignored","queries":["alpha","beta"]}</queries>'), [
    progress("Searching for “alpha” and 1 more"),
  ]);
});

test("queries plain lines are used when the body is not JSON", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("<queries>\n first query \n\n second query\n</queries>"), [
    progress("Searching for “first query” and 1 more"),
  ]);
});

test("no queries means searching the web", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("<queries>[]</queries>"), [progress("Searching the web")]);
  assert.deepEqual(parser.feed("<queries>\n \n</queries>"), [progress("Searching the web")]);
});

test("blindspots keep their text when it has content", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("<blindspots>  gap one\ngap two  </blindspots>"), [
    { type: "blindspots", text: "gap one\ngap two" },
  ]);
  assert.deepEqual(parser.feed("<blindspots>   </blindspots>"), []);
});

test("invalid citation bodies are dropped", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("<citation>{oops</citation>"), []);
  assert.deepEqual(parser.feed('<citation>{"favicon":"https://a.com/f.png"}</citation>'), []);
  assert.deepEqual(parser.feed('<citation>{"url":"   "}</citation>'), []);
  assert.deepEqual(parser.feed('<citation>{"url":5}</citation>'), []);
});

test("a citation snippet is plain text capped at three hundred characters", () => {
  const parser = new AnswerStreamParser();
  const long = "x".repeat(400);
  const chunk = `<citation>{"url":"https://a.com","snippet":"<p>Hi</p>\\n\\n there ${long}"}</citation>`;

  const pieces = parser.feed(chunk);
  assert.equal(pieces.length, 1);
  const citation = pieces[0];
  assert.equal(citation.type, "citation");
  assert.equal(citation.url, "https://a.com");
  assert.equal(citation.favicon, null);
  assert.equal(citation.snippet.length, 300);
  assert.ok(citation.snippet.startsWith("Hi there x"));
  assert.ok(!citation.snippet.includes("<"));
});

test("finish releases held text", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed("x <ci"), [text("x ")]);
  assert.deepEqual(parser.finish(), [text("<ci")]);
  assert.deepEqual(parser.finish(), []);
});

test("finish drops an unterminated captured tag", () => {
  const parser = new AnswerStreamParser();

  assert.deepEqual(parser.feed('<citation>{"url":"https://a.com"}'), []);
  assert.deepEqual(parser.finish(), []);
  assert.deepEqual(parser.feed("plain"), [text("plain")]);
});

test("readableTitle uses the host when the path has nothing readable", () => {
  assert.equal(readableTitle("https://example.com/"), "example.com");
  assert.equal(readableTitle("https://example.com"), "example.com");
  assert.equal(readableTitle("https://example.com/0123abcd"), "example.com");
  assert.equal(readableTitle("https://example.com/12345"), "example.com");
});

test("readableTitle strips www and uses the last path segment", () => {
  assert.equal(
    readableTitle("https://www.example.com/news/lady-gaga-discography.html"),
    "Lady gaga discography – example.com",
  );
  assert.equal(readableTitle("https://example.com/faq"), "Faq – example.com");
  assert.equal(readableTitle("https://example.com/a/b/hello-world.php"), "Hello world – example.com");
});

test("readableTitle decodes and spaces a slug", () => {
  assert.equal(readableTitle("https://example.com/hello%20there"), "Hello there – example.com");
  assert.equal(readableTitle("https://example.com/under_score+plus"), "Under score plus – example.com");
});
