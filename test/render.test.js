import test from "node:test";
import assert from "node:assert/strict";

import { answerPlainText, parseAnswer } from "../src/lib/render.js";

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

test("groups consecutive quoted lines into one blockquote", () => {
  assert.deepEqual(parseAnswer("> Storage is\n> the default [1].\n\nAfter.", 1), [
    {
      type: "quote",
      inline: [text("Storage is the default "), { type: "citation", number: 1 }, text(".")],
    },
    paragraph(text("After.")),
  ]);
});

test("a finished answer drops markers whose sources never arrived", () => {
  const options = { citations: "drop" };
  const [block] = parseAnswer("Claim [1], missing [3], zero [0].", 1, options);
  assert.deepEqual(block.inline, [
    text("Claim "),
    { type: "citation", number: 1 },
    text(", missing, zero [0]."),
  ]);
  const [stopped] = parseAnswer("A pilot project [1]. Next [2][3].", 0, options);
  assert.deepEqual(stopped.inline, [text("A pilot project. Next.")]);
});

test("a marker has one to three digits, so years and long numbers stay text", () => {
  for (const options of [undefined, { citations: "pending" }, { citations: "drop" }]) {
    const [block] = parseAnswer("Published in [2024] and [1234].", 2, options);
    assert.deepEqual(block.inline, [text("Published in [2024] and [1234].")], JSON.stringify(options));
  }
});

test("a marker glued to a word cites when its source exists", () => {
  for (const options of [undefined, { citations: "pending" }, { citations: "drop" }]) {
    const [block] = parseAnswer("Grid storage[1] is cheap.", 2, options);
    assert.deepEqual(
      block.inline,
      [text("Grid storage"), { type: "citation", number: 1 }, text(" is cheap.")],
      JSON.stringify(options),
    );
    const [one] = parseAnswer("See arr[1].", 1, options);
    assert.deepEqual(one.inline, [text("See arr"), { type: "citation", number: 1 }, text(".")], JSON.stringify(options));
  }
});

test("a glued marker with no source is text once the answer ends", () => {
  for (const options of [undefined, { citations: "drop" }]) {
    const [index] = parseAnswer("See arr[3] and x[1].", 2, options);
    assert.deepEqual(index.inline, [text("See arr[3] and x"), { type: "citation", number: 1 }, text(".")], JSON.stringify(options));
    const [none] = parseAnswer("Grid storage[1] is cheap.", 0, options);
    assert.deepEqual(none.inline, [text("Grid storage[1] is cheap.")], JSON.stringify(options));
  }
  // While streaming its source may still arrive, so it holds a pending pill.
  const [streaming] = parseAnswer("Grid storage[1] is cheap.", 0, { citations: "pending" });
  assert.deepEqual(streaming.inline, [
    text("Grid storage"),
    { type: "citation", number: 1, pending: true },
    text(" is cheap."),
  ]);
});

test("an uncited marker that stands apart is dropped when the answer ends", () => {
  const [block] = parseAnswer("Fact [3] here, [2] there.", 2, { citations: "drop" });
  assert.deepEqual(block.inline, [text("Fact here, "), { type: "citation", number: 2 }, text(" there.")]);
});

test("nothing inside code is a marker", () => {
  for (const options of [undefined, { citations: "pending" }, { citations: "drop" }]) {
    const [inline, fenced] = parseAnswer("Use `arr[1]` and `[2]` here.\n\n```\nx = y[1] + [2]\n```", 2, options);
    assert.deepEqual(
      inline.inline,
      [text("Use "), { type: "code", value: "arr[1]" }, text(" and "), { type: "code", value: "[2]" }, text(" here.")],
      JSON.stringify(options),
    );
    assert.deepEqual(fenced, { type: "code", text: "x = y[1] + [2]" });
  }
});

test("a grouped marker cites each number", () => {
  const [block] = parseAnswer("Both [1, 2] agree.", 2);
  assert.deepEqual(block.inline, [
    text("Both "),
    { type: "citation", number: 1 },
    { type: "citation", number: 2 },
    text(" agree."),
  ]);
  const [partly] = parseAnswer("Both [1, 3] agree.", 2, { citations: "drop" });
  assert.deepEqual(partly.inline, [text("Both "), { type: "citation", number: 1 }, text(" agree.")]);
  const [literal] = parseAnswer("Both [1, 3] agree.", 2);
  assert.deepEqual(literal.inline, [text("Both [1, 3] agree.")]);
});

test("a dropped marker that opens the text leaves no stray space", () => {
  const [block] = parseAnswer("[5] Starts the line.", 2, { citations: "drop" });
  assert.deepEqual(block.inline, [text("Starts the line.")]);
});

test("a streaming answer draws markers beyond the sources as pending", () => {
  const [block] = parseAnswer("Fact [1][2].", 1, { citations: "pending" });
  assert.deepEqual(block.inline, [
    text("Fact "),
    { type: "citation", number: 1 },
    { type: "citation", number: 2, pending: true },
    text("."),
  ]);
  const [none] = parseAnswer("Fact [3] and [0].", 0, { citations: "pending" });
  assert.deepEqual(none.inline, [text("Fact "), { type: "citation", number: 3, pending: true }, text(" and [0].")]);
});

test("a marker right after a link label is not a citation", () => {
  const [block] = parseAnswer("See [docs][1] and ![img][2].", 2);
  assert.deepEqual(block.inline, [text("See [docs][1] and ![img][2].")]);
});

test("copies the answer as plain text with its numbered sources", () => {
  const markdown = [
    "# Title",
    "Some **bold** and `code` [1] with [a link](https://example.com/a) and a lost [4].",
    "- one\n- two",
    "1. first\n2. second",
    "```\nx = 1\n```",
    "| A | B |\n| --- | --- |\n| 1 | 2 |",
    "> quoted",
    "---",
  ].join("\n\n");
  const sources = [
    { url: "https://www.example.com/page", title: "Example page" },
    { url: "javascript:alert(1)", title: "Unsafe" },
  ];
  assert.equal(
    answerPlainText(markdown, sources),
    [
      "Title",
      "Some bold and code [1] with a link (https://example.com/a) and a lost.",
      "- one\n- two",
      "1. first\n2. second",
      "x = 1",
      "A\tB\n1\t2",
      "> quoted",
      "---",
      "Sources:\n[1] Example page — https://www.example.com/page\n[2] Unsafe",
    ].join("\n\n"),
  );
  assert.equal(answerPlainText("", []), "");
});
