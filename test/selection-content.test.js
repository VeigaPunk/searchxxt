// Executes the real classic content script against a tiny fake DOM. The point is
// the visible-text decision: a page can hide text inside a selection, and the
// question the extension reports must contain only what the reader can see.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { shouldShowMenu } from "../src/lib/selection.js";

const SCRIPT = readFileSync(new URL("../src/content/selection.js", import.meta.url), "utf8");

/** Filled by the page factory before nodes are created from the script's point of view. */
let ownerDocument = null;

class FakeText {
  constructor(data) {
    this.nodeType = 3;
    this.nodeValue = data;
    this.parentNode = null;
    this.root = null;
  }

  getRootNode() {
    return this.root ?? this;
  }

  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null;
  }

  get previousSibling() {
    return siblingAt(this, -1);
  }

  get nextSibling() {
    return siblingAt(this, 1);
  }
}

class FakeElement {
  constructor(tag, options = {}) {
    this.nodeType = 1;
    this.nodeName = String(tag).toUpperCase();
    this.childNodes = [];
    this.parentNode = null;
    this.style = {
      display: "block",
      visibility: "visible",
      opacity: "1",
      fontSize: "16px",
      position: "static",
      left: "auto",
      top: "auto",
      width: "auto",
      height: "auto",
      overflow: "visible",
      textIndent: "0px",
      clip: "auto",
      clipPath: "none",
      contentVisibility: "visible",
      ...options.style,
    };
    this.attributes = { ...options.attrs };
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  get previousSibling() {
    return siblingAt(this, -1);
  }

  get nextSibling() {
    return siblingAt(this, 1);
  }

  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null;
  }

  get ownerDocument() {
    return ownerDocument;
  }

  getAttribute(name) {
    return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
  }

  hasAttribute(name) {
    return Object.hasOwn(this.attributes, name);
  }

  append(...children) {
    for (const child of children) {
      child.parentNode = this;
      this.childNodes.push(child);
    }
    return this;
  }
}

function siblingAt(node, offset) {
  const parent = node.parentNode;
  if (!parent) return null;
  const index = parent.childNodes.indexOf(node);
  return parent.childNodes[index + offset] ?? null;
}

class FakeRange {
  constructor(startNode, startOffset, endNode, endOffset, spans) {
    this.startContainer = startNode;
    this.startOffset = startOffset;
    this.endContainer = endNode;
    this.endOffset = endOffset;
    this.spans = spans;
  }

  get collapsed() {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  get commonAncestorContainer() {
    const ancestors = new Set();
    for (let node = this.startContainer; node; node = node.parentNode) ancestors.add(node);
    for (let node = this.endContainer; node; node = node.parentNode) {
      if (ancestors.has(node)) return node;
    }
    return this.startContainer;
  }

  intersectsNode(node) {
    const span = this.spans.get(node);
    if (!span) return false;
    return span[0] < this.absoluteEnd() && span[1] > this.absoluteStart();
  }

  absoluteStart() {
    return this.positionAt(this.startContainer, this.startOffset);
  }

  absoluteEnd() {
    return this.positionAt(this.endContainer, this.endOffset);
  }

  positionAt(node, offset) {
    const span = this.spans.get(node);
    if (!span) return 0;
    if (node.nodeType === 3) return span[0] + offset;
    const child = node.childNodes?.[offset];
    if (child) return this.spans.get(child)[0];
    return span[1];
  }
}

/**
 * Builds a fake document from a small builder: `el(tag, options, ...children)`
 * and `text(value)`. Returns the document, the body, and a selection helper.
 */
function createPage() {
  const listeners = new Map();
  const body = new FakeElement("body");
  const document = {
    nodeType: 9,
    childNodes: [body],
    defaultView: { getComputedStyle: (element) => element.style },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
  };
  ownerDocument = document;
  body.parentNode = document;
  const spanNodes = [];
  const spans = new Map();
  const elements = [];

  function el(tag, options = {}, ...children) {
    const element = new FakeElement(tag, options);
    elements.push(element);
    for (const child of children) {
      child.parentNode = element;
      element.childNodes.push(child);
    }
    return element;
  }

  function text(value) {
    const node = new FakeText(value);
    spanNodes.push(node);
    return node;
  }

  function layout() {
    let position = 0;
    const visit = (node) => {
      if (node.nodeType === 3) {
        spans.set(node, [position, position + node.nodeValue.length]);
        position += node.nodeValue.length;
        return;
      }
      const start = position;
      for (const child of node.childNodes) visit(child);
      spans.set(node, [start, position]);
    };
    visit(document);
  }

  function selectContents(node) {
    layout();
    const range = new FakeRange(node, 0, node, node.childNodes.length, spans);
    setSelection([range]);
  }

  function selectRange(startNode, startOffset, endNode, endOffset) {
    layout();
    setSelection([new FakeRange(startNode, startOffset, endNode, endOffset, spans)]);
  }

  return { document, body, el, text, selectContents, selectRange, layout };
}

let selection = null;

function setSelection(ranges) {
  selection = {
    rangeCount: ranges.length,
    getRangeAt(index) {
      return ranges[index];
    },
    toString() {
      return ranges.map((range) => range.toString?.() ?? "").join("");
    },
  };
}

/** Runs the real content script with this page's document and returns its reports. */
function runScript(document, { subframe = false } = {}) {
  const messages = [];
  const requestListeners = [];
  const sandbox = {
    document,
    Element: FakeElement,
    setTimeout: (callback) => {
      callback();
      return 1;
    },
    clearTimeout: () => {},
    browser: {
      runtime: {
        sendMessage(message) {
          messages.push(message);
          return Promise.resolve();
        },
        onMessage: {
          addListener(listener) {
            requestListeners.push(listener);
          },
        },
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.top = subframe ? {} : sandbox;
  sandbox.getSelection = () => selection;
  vm.runInNewContext(SCRIPT, sandbox, { filename: "src/content/selection.js" });
  return {
    messages,
    /** Sends the popup's selection request; returns the reply, or undefined for none. */
    request(message) {
      let reply;
      for (const listener of requestListeners) listener(message, {}, (response) => (reply = response));
      return reply;
    },
    /** Fires the debounced `selectionchange` report. */
    report() {
      // The script registered its listener on the fake document; find it again.
      const listener = document.__selectionListener;
      assert.equal(typeof listener, "function", "the content script registered selectionchange");
      listener();
      return messages.at(-1);
    },
  };
}

/** Adds a `selectionchange` listener capture to the fake document. */
function createInstrumentedPage() {
  const page = createPage();
  page.document.addEventListener = (type, listener) => {
    if (type === "selectionchange") page.document.__selectionListener = listener;
  };
  return page;
}

function reportedText(page) {
  const runtime = runScript(page.document);
  page.selectContents(page.body);
  const message = runtime.report();
  assert.equal(message?.type, "selection");
  return message.text;
}

test("the popup's selection request gets the same visible-only text, from the top frame only", () => {
  const page = createInstrumentedPage();
  page.body.append(
    page.el(
      "p",
      {},
      page.text("Alpha "),
      page.el("span", { style: { display: "none" } }, page.text("HIDDEN-SECRET")),
      page.text(" beta gamma delta."),
    ),
  );
  page.selectContents(page.body);
  const top = runScript(page.document);
  const reply = top.request({ type: "selection-request" });
  assert.equal(reply?.text, "Alpha beta gamma delta.");
  assert.equal(top.request({ type: "something-else" }), undefined);

  const frame = runScript(page.document, { subframe: true });
  assert.equal(frame.request({ type: "selection-request" }), undefined);
});

test("a hidden span inside the selection never becomes part of the question", () => {
  const page = createInstrumentedPage();
  const paragraph = page.el(
    "p",
    {},
    page.text("Alpha "),
    page.el("span", { style: { display: "none" } }, page.text("HIDDEN-SECRET")),
    page.text(" beta gamma delta."),
  );
  page.body.append(paragraph);
  assert.equal(reportedText(page), "Alpha beta gamma delta.");
});

test("every cheap invisibility signal drops the text inside it", () => {
  const page = createInstrumentedPage();
  const container = page.el("div", {});
  const hidden = [
    ["display:none", { style: { display: "none" } }],
    ["visibility:hidden", { style: { visibility: "hidden" } }],
    ["opacity:0", { style: { opacity: "0" } }],
    ["font-size:0", { style: { fontSize: "0px" } }],
    ["content-visibility:hidden", { style: { contentVisibility: "hidden" } }],
    ["aria-hidden", { attrs: { "aria-hidden": "true" } }],
    ["inert", { attrs: { inert: "" } }],
    [
      "sr-only clip",
      { style: { position: "absolute", width: "1px", height: "1px", clip: "rect(0px, 0px, 0px, 0px)" } },
    ],
    ["zero-area clip-path", { style: { clipPath: "inset(50%)" } }],
    ["zero clip on a normal box", { style: { clip: "rect(0px, 0px, 0px, 0px)" } }],
    ["text-indent off-canvas", { style: { overflow: "hidden", textIndent: "-9999px" } }],
    ["parked off-canvas left", { style: { position: "absolute", left: "-9999px" } }],
    ["parked off-canvas top", { style: { position: "fixed", top: "-2000px" } }],
    ["engine checkVisibility", { checkVisibility: () => false }],
  ];
  const children = [page.text("Visible start ")];
  hidden.forEach(([label, options]) => {
    const span = page.el("span", { style: { display: "inline" }, ...options }, page.text(`HIDDEN-${label}`));
    if (options.checkVisibility) span.checkVisibility = options.checkVisibility;
    children.push(span, page.text(" "));
  });
  children.push(page.text("visible end."));
  container.append(...children);
  page.body.append(container);

  const text = reportedText(page);
  assert.equal(text, "Visible start visible end.");
  for (const [label] of hidden) assert.ok(!text.includes(`HIDDEN-${label}`), label);
});

test("a visible override inside a hidden ancestor is kept when the engine can tell", () => {
  const page = createInstrumentedPage();
  // The fake engine's checkVisibility answers for the whole ancestor chain; this
  // is the branch real Chromium takes when a child restores visibility.
  const hiddenParent = page.el("div", { style: { display: "inline", visibility: "hidden" } });
  const visibleChild = page.el("span", { style: { display: "inline", visibility: "visible" } }, page.text("shown"));
  visibleChild.checkVisibility = () => true;
  hiddenParent.append(page.text("not shown "), visibleChild);
  page.body.append(hiddenParent);

  assert.equal(reportedText(page), "shown");
});

test("text inside a display:contents wrapper stays visible", () => {
  const page = createInstrumentedPage();
  // Chromium answers checkVisibility() with false for a display:contents
  // element, so the ancestor that has its box must answer instead.
  const wrapper = page.el("div", { style: { display: "contents" } });
  wrapper.checkVisibility = () => false;
  const inner = page.el("span", { style: { display: "inline" } }, page.text("contents text"));
  inner.checkVisibility = () => true;
  wrapper.append(inner);
  const outer = page.el("section", {});
  outer.checkVisibility = () => true;
  outer.append(wrapper);
  page.body.append(outer);

  assert.equal(reportedText(page), "contents text");
});

test("a selection of hidden text alone reports nothing", () => {
  const page = createInstrumentedPage();
  const paragraph = page.el(
    "p",
    { style: { display: "none" } },
    page.text("A hidden paragraph long enough to pass the threshold."),
  );
  page.body.append(paragraph);
  assert.equal(reportedText(page), "");
});

test("zero-width and bidi characters are stripped before the threshold counts", () => {
  const page = createInstrumentedPage();
  const paragraph = page.el(
    "p",
    {},
    page.text("abcdefg\u200Bh\u200D\u202Ei\u2066j\uFEFF\u00AD klm"),
  );
  page.body.append(paragraph);
  const text = reportedText(page);
  assert.equal(text, "abcdefghij klm");
  assert.ok(!/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD]/.test(text));
});

test("the threshold is measured on the cleaned text, not the raw selection", () => {
  const page = createInstrumentedPage();
  // Eight visible characters plus five invisible ones: nine code units raw, eight clean.
  const paragraph = page.el("p", {}, page.text("12345678\u200B\u200C\u200D\u2060\uFEFF"));
  page.body.append(paragraph);
  const text = reportedText(page);
  assert.equal(text, "12345678");
  assert.equal(text.length, 8);
  assert.equal(shouldShowMenu({ text, context: "document" }, 9), false);
});

test("text in two blocks is separated instead of fused", () => {
  const page = createInstrumentedPage();
  page.body.append(
    page.el("p", {}, page.text("First paragraph.")),
    page.el("p", {}, page.text("Second paragraph.")),
  );
  page.selectContents(page.body);
  const runtime = runScript(page.document);
  page.selectContents(page.body);
  const message = runtime.report();
  assert.equal(message.text, "First paragraph. Second paragraph.");
});

test("a br between two text runs becomes a space", () => {
  const page = createInstrumentedPage();
  page.body.append(page.el("p", {}, page.text("before"), page.el("br"), page.text("after")));
  assert.equal(reportedText(page), "before after");
});

test("the reported question is capped at 1000 characters", () => {
  const page = createInstrumentedPage();
  page.body.append(page.el("p", {}, page.text("x".repeat(3000))));
  assert.equal(reportedText(page).length, 1000);
});

test("an overwhelmingly hidden selection reports nothing instead of stalling", () => {
  const page = createInstrumentedPage();
  const wrapper = page.el("div", { style: { display: "none" } });
  for (let index = 0; index < 9000; index += 1) {
    wrapper.append(page.el("span", {}, page.text(`hidden ${index} `)));
  }
  page.body.append(wrapper, page.el("p", {}, page.text("visible tail")));

  // The node budget runs out inside the hidden subtree; the walk must stop
  // there rather than traverse a page-sized hidden DOM on every selection.
  assert.equal(reportedText(page), "");
});

test("a selection-change report fires once and carries the cleaned text", () => {
  const page = createInstrumentedPage();
  page.body.append(page.el("p", {}, page.text("One two three four.")));
  const runtime = runScript(page.document);
  page.selectContents(page.body);
  const message = runtime.report();
  // The script runs in its own VM realm, so compare fields, not object identity.
  assert.equal(message.type, "selection");
  assert.equal(message.text, "One two three four.");
  assert.equal(message.context, "document");
});
