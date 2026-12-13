import test from "node:test";
import assert from "node:assert/strict";

import { parseAnswer } from "../src/lib/render.js";

const text = (value) => ({ type: "text", value });
const paragraph = (...inline) => ({ type: "paragraph", inline });

test("splits paragraphs on blank lines", () => {
  assert.deepEqual(parseAnswer("First paragraph.\n\nSecond paragraph.", 0), [
    paragraph(text("First paragraph.")),
    paragraph(text("Second paragraph.")),
  ]);
});

test("recognizes headings of every level", () => {
  const markdown = Array.from({ length: 6 }, (_, index) => `${"#".repeat(index + 1)} Level ${index + 1}`).join(
    "\n\n",
  );
  const blocks = parseAnswer(markdown, 0);
  assert.deepEqual(
    blocks.map((block) => block.type),
    Array.from({ length: 6 }, () => "heading"),
  );
  blocks.forEach((block, index) => {
    assert.equal(block.level, index + 1);
    assert.deepEqual(block.inline, [text(`Level ${index + 1}`)]);
  });
});

test("groups bullet items and ordered items into separate lists", () => {
  assert.deepEqual(parseAnswer("- one\n- two\n+ three", 0), [
    {
      type: "list",
      ordered: false,
      items: [[text("one")], [text("two")], [text("three")]],
    },
  ]);
  assert.deepEqual(parseAnswer("1. first\n2. second", 0), [
    {
      type: "list",
      ordered: true,
      items: [[text("first")], [text("second")]],
    },
  ]);
});

test("keeps fenced code verbatim and drops the language tag", () => {
  const markdown = '```js\nif (a < b) {\n  return "<tag>";\n}\n```';
  assert.deepEqual(parseAnswer(markdown, 0), [
    { type: "code", text: 'if (a < b) {\n  return "<tag>";\n}' },
  ]);
});

test("parses pipe tables with a divider row", () => {
  const markdown = "| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |";
  assert.deepEqual(parseAnswer(markdown, 0), [
    {
      type: "table",
      header: ["Name", "Value"],
      rows: [
        ["Alpha", "1"],
        ["Beta", "2"],
      ],
    },
  ]);
});

test("parses a horizontal rule", () => {
  assert.deepEqual(parseAnswer("---", 0), [{ type: "rule" }]);
});

test("parses inline bold, italic and code", () => {
  const [block] = parseAnswer(
    "This is **bold**, *italic*, _also italic_, and `code`.",
    0,
  );
  assert.deepEqual(block.inline, [
    text("This is "),
    { type: "strong", children: [text("bold")] },
    text(", "),
    { type: "em", children: [text("italic")] },
    text(", "),
    { type: "em", children: [text("also italic")] },
    text(", and "),
    { type: "code", value: "code" },
    text("."),
  ]);
});

test("links only https destinations", () => {
  const [linked] = parseAnswer("Read [the docs](https://example.com/docs).", 0);
  assert.deepEqual(linked.inline, [
    text("Read "),
    {
      type: "link",
      href: "https://example.com/docs",
      children: [text("the docs")],
    },
    text("."),
  ]);

  const [unsafe] = parseAnswer("[click](javascript:alert(1))", 0);
  assert.deepEqual(unsafe.inline, [text("[click](javascript:alert(1))")]);

  const [plaintext] = parseAnswer("[click](http://example.com/)", 0);
  assert.deepEqual(plaintext.inline, [text("[click](http://example.com/)")]);
});

test("a link with embedded credentials keeps the literal construct as text", () => {
  for (const markdown of [
    "[click](https://user:pass@example.com/)",
    "[click](https://user@example.com/)",
    "[click](data:text/html,hi)",
    "[click](blob:https://example.com/1234)",
    "[click](file:///etc/passwd)",
  ]) {
    const [block] = parseAnswer(markdown, 0);
    assert.deepEqual(block.inline, [text(markdown)], markdown);
  }
});

test("turns citation markers within range into citations", () => {
  const [block] = parseAnswer("Claim [1] and [2][3].", 3);
  assert.deepEqual(block.inline, [
    text("Claim "),
    { type: "citation", number: 1 },
    text(" and "),
    { type: "citation", number: 2 },
    { type: "citation", number: 3 },
    text("."),
  ]);
});

test("keeps out-of-range and zero citations as text", () => {
  const [mixed] = parseAnswer("[1][2] [3] [0]", 2);
  assert.deepEqual(mixed.inline, [
    { type: "citation", number: 1 },
    { type: "citation", number: 2 },
    text(" [3] [0]"),
  ]);

  const [zero] = parseAnswer("[0]", 3);
  assert.deepEqual(zero.inline, [text("[0]")]);

  const [noSources] = parseAnswer("[1]", 0);
  assert.deepEqual(noSources.inline, [text("[1]")]);
});

test("keeps raw HTML as a single literal text node", () => {
  assert.deepEqual(parseAnswer("<script>alert(1)</script>", 5), [
    paragraph(text("<script>alert(1)</script>")),
  ]);
});

test("returns no blocks for an empty answer", () => {
  assert.deepEqual(parseAnswer("", 3), []);
  assert.deepEqual(parseAnswer("   \n\n", 3), []);
});
