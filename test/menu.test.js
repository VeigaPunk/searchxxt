import test from "node:test";
import assert from "node:assert/strict";

import { decideClick, decideSelectionState, reportedSelectionFor } from "../src/lib/menu.js";

function settingsWith(overrides = {}) {
  return {
    keys: { exa: "exa-key" },
    defaultProvider: "exa",
    minSelectionLength: 9,
    ...overrides,
  };
}

function selection(text, context = "document") {
  return { text, context };
}

test("decideSelectionState hides eight characters and shows nine", () => {
  const eight = decideSelectionState(selection("12345678"), settingsWith());
  assert.deepEqual(eight, {
    visible: false,
    title: "Search “%s” with Exa",
    selectionLength: 8,
    minimum: 9,
    provider: "exa",
  });

  const nine = decideSelectionState(selection("123456789"), settingsWith());
  assert.equal(nine.visible, true);
  assert.equal(nine.selectionLength, 9);
});

test("decideSelectionState counts a whitespace-padded selection without its padding", () => {
  const state = decideSelectionState(selection("  123456789  "), settingsWith());
  assert.equal(state.visible, true);
  assert.equal(state.selectionLength, 9);
});

test("decideSelectionState hides a whitespace-only selection", () => {
  const state = decideSelectionState(selection(" \n\t  "), settingsWith());
  assert.equal(state.visible, false);
  assert.equal(state.selectionLength, 0);
});

test("decideSelectionState respects a custom minimum of twelve", () => {
  const settings = settingsWith({ minSelectionLength: 12 });

  const eleven = decideSelectionState(selection("12345678901"), settings);
  assert.equal(eleven.visible, false);
  assert.equal(eleven.selectionLength, 11);
  assert.equal(eleven.minimum, 12);

  const twelve = decideSelectionState(selection("123456789012"), settings);
  assert.equal(twelve.visible, true);
  assert.equal(twelve.selectionLength, 12);
});

test("decideSelectionState hides link and image contexts even with a long selection", () => {
  for (const context of ["link", "image"]) {
    const state = decideSelectionState(selection("a long enough selection", context), settingsWith());
    assert.equal(state.visible, false, context);
    assert.equal(state.selectionLength, "a long enough selection".length);
  }
});

test("reportedSelectionFor prefers the exact frame's fresh report", () => {
  const reported = new Map([
    ["3:0", { text: "main frame text", at: 1000 }],
    ["3:7", { text: "iframe text", at: 900 }],
  ]);
  assert.equal(reportedSelectionFor(reported, 3, 7, { now: 1100 }), "iframe text");
  assert.equal(reportedSelectionFor(reported, 3, 0, { now: 1100 }), "main frame text");
});

test("reportedSelectionFor uses the tab's newest frame only when no frame is named", () => {
  const reported = new Map([
    ["3:0", { text: "older", at: 1000 }],
    ["3:7", { text: "newer", at: 1200 }],
    ["4:0", { text: "another tab", at: 1300 }],
  ]);
  assert.equal(reportedSelectionFor(reported, 3, undefined, { now: 1300 }), "newer");
  // A named frame with no report of its own must not borrow the other frame's
  // text: that would search a different selection than the click was made on.
  assert.equal(reportedSelectionFor(reported, 3, 3, { now: 1300 }), null);
  assert.equal(reportedSelectionFor(reported, 4, 0, { now: 1300 }), "another tab");
});

test("reportedSelectionFor ignores stale reports and missing tabs", () => {
  const reported = new Map([["3:0", { text: "stale", at: 1000 }]]);
  assert.equal(reportedSelectionFor(reported, 3, 0, { now: 1000 + 30_001 }), null);
  assert.equal(reportedSelectionFor(reported, undefined, 0, { now: 1100 }), null);
  assert.equal(reportedSelectionFor(null, 3, 0, { now: 1100 }), null);
  assert.equal(reportedSelectionFor(new Map(), 3, 0, { now: 1100 }), null);
});

test("reportedSelectionFor returns an empty report rather than null", () => {
  const reported = new Map([["3:0", { text: "", at: 1000 }]]);
  // An empty report means "the page has no visible selection"; it must not be
  // confused with "the page never reported".
  assert.equal(reportedSelectionFor(reported, 3, 0, { now: 1100 }), "");
});

test("decideSelectionState titles the menu for each provider label", () => {
  const cases = [
    ["exa", "Exa"],
    ["parallel", "Parallel"],
    ["brave", "Brave Search"],
  ];
  for (const [id, label] of cases) {
    const state = decideSelectionState(
      selection("123456789"),
      settingsWith({ keys: { [id]: "key" }, defaultProvider: id }),
    );
    assert.equal(state.title, `Search “%s” with ${label}`);
    assert.equal(state.provider, id);
  }
});

test("decideSelectionState uses the generic title when no provider is usable", () => {
  const state = decideSelectionState(selection("123456789"), {
    keys: {},
    defaultProvider: null,
    minSelectionLength: 9,
  });
  assert.equal(state.title, "Search “%s”");
  assert.equal(state.provider, null);
});

test("decideClick ignores a selection under the minimum", () => {
  assert.deepEqual(decideClick({ selectionText: "12345678" }, settingsWith()), {
    action: "ignore",
  });
});

test("decideClick ignores a whitespace-only selection", () => {
  assert.deepEqual(decideClick({ selectionText: "         " }, settingsWith()), {
    action: "ignore",
  });
});

test("decideClick opens options when no provider has a key", () => {
  assert.deepEqual(
    decideClick({ selectionText: "123456789" }, {
      keys: {},
      defaultProvider: null,
      minSelectionLength: 9,
    }),
    { action: "options" },
  );
});

test("decideClick searches with a trimmed query and the effective provider", () => {
  assert.deepEqual(decideClick({ selectionText: "   hello world  " }, settingsWith()), {
    action: "search",
    query: "hello world",
    provider: "exa",
  });
});

test("decideClick counts a padded selection without its padding", () => {
  assert.deepEqual(decideClick({ selectionText: "  123456789  " }, settingsWith()), {
    action: "search",
    query: "123456789",
    provider: "exa",
  });
});

test("decideClick falls back to options when the default provider's key was deleted", () => {
  assert.deepEqual(
    decideClick({ selectionText: "123456789" }, {
      keys: {},
      defaultProvider: "exa",
      minSelectionLength: 9,
    }),
    { action: "options" },
  );
});
