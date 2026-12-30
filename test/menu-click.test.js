import { test } from "node:test";
import assert from "node:assert/strict";

import { runMenuClick } from "../src/lib/menu-click.js";
import { MENU_ID } from "../src/lib/menu-ids.js";
import { PENDING_QUERY_KEY } from "../src/lib/session.js";
import { normalizeSettings } from "../src/lib/storage.js";

function fakeChrome({ openRejects = false } = {}) {
  const calls = [];
  return {
    calls,
    api: {
      runtime: {
        lastError: undefined,
        openOptionsPage: () => {
          calls.push(["openOptionsPage"]);
          return Promise.resolve();
        },
      },
      contextMenus: {
        update: (id, properties, callback) => {
          calls.push(["contextMenus.update", id, properties]);
          callback?.();
          return undefined;
        },
      },
      sidePanel: {
        open: (options) => {
          calls.push(["sidePanel.open", options]);
          return openRejects ? Promise.reject(new Error("no gesture")) : Promise.resolve();
        },
      },
      storage: {
        session: {
          set: (items) => {
            calls.push(["storage.session.set", items]);
            return Promise.resolve();
          },
        },
      },
    },
  };
}

const settings = (overrides = {}) =>
  normalizeSettings({
    keys: { exa: "exa-key", brave: "brave-key" },
    defaultProvider: "exa",
    minSelectionLength: 9,
    ...overrides,
  });

const click = (selectionText) => ({ menuItemId: MENU_ID, selectionText });

test("a click on another menu item is ignored", () => {
  const { calls, api } = fakeChrome();
  assert.equal(runMenuClick({ menuItemId: "other", selectionText: "long enough text" }, { windowId: 3 }, { settings: settings(), chrome: api }), "ignored");
  assert.deepEqual(calls, []);
});

test("a selection under the minimum hides the menu and does nothing else", () => {
  const { calls, api } = fakeChrome();
  const outcome = runMenuClick(click("abcdefgh"), { windowId: 3 }, { settings: settings(), chrome: api });
  assert.equal(outcome, "ignored");
  assert.deepEqual(calls, [["contextMenus.update", MENU_ID, { visible: false }]]);
});

test("a click with no usable provider opens the settings page", () => {
  const { calls, api } = fakeChrome();
  const outcome = runMenuClick(click("a long enough selection"), { windowId: 3 }, {
    settings: settings({ keys: {}, defaultProvider: null }),
    chrome: api,
  });
  assert.equal(outcome, "options");
  assert.deepEqual(calls, [["openOptionsPage"]]);
});

test("a click whose default provider lost its key opens the settings page", () => {
  const { calls, api } = fakeChrome();
  const outcome = runMenuClick(click("a long enough selection"), { windowId: 3 }, {
    settings: settings({ keys: { brave: "brave-key" }, defaultProvider: "exa" }),
    chrome: api,
  });
  assert.equal(outcome, "options");
  assert.deepEqual(calls, [["openOptionsPage"]]);
});

test("a search click opens the side panel first, then queues the question", () => {
  const { calls, api } = fakeChrome();
  const outcome = runMenuClick(click("  the highlighted text  "), { windowId: 7 }, { settings: settings(), chrome: api });
  assert.equal(outcome, "search");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ["sidePanel.open", { windowId: 7 }]);
  const [name, items] = calls[1];
  assert.equal(name, "storage.session.set");
  const pending = items[PENDING_QUERY_KEY];
  assert.equal(pending.query, "the highlighted text");
  assert.equal(pending.provider, "exa");
  assert.equal(pending.windowId, 7);
  assert.equal(typeof pending.id, "string");
});

test("the page's cleaned selection replaces the browser's raw selectionText", () => {
  const { calls, api } = fakeChrome();
  // Chrome's info carries every visible character plus a hidden span's text.
  const outcome = runMenuClick(
    click("Visible hidden text that is long enough"),
    { windowId: 7 },
    { settings: settings(), chrome: api, selection: "Visible text that is long enough" },
  );
  assert.equal(outcome, "search");
  assert.equal(calls[1][1][PENDING_QUERY_KEY].query, "Visible text that is long enough");
});

test("a cleaned selection under the threshold hides the menu even when the raw text is long", () => {
  const { calls, api } = fakeChrome();
  const outcome = runMenuClick(click("123456789 plus hidden text"), { windowId: 7 }, {
    settings: settings(),
    chrome: api,
    selection: "12345678",
  });
  assert.equal(outcome, "ignored");
  assert.deepEqual(calls, [["contextMenus.update", MENU_ID, { visible: false }]]);
});

test("without a page report the click falls back to the browser's selectionText", () => {
  for (const selection of [undefined, null]) {
    const { calls, api } = fakeChrome();
    const outcome = runMenuClick(click("  a long enough selection  "), { windowId: 7 }, {
      settings: settings(),
      chrome: api,
      selection,
    });
    assert.equal(outcome, "search", String(selection));
    assert.equal(calls[1][1][PENDING_QUERY_KEY].query, "a long enough selection");
  }
});

test("an empty page report wins over the browser's raw selectionText", () => {
  const { calls, api } = fakeChrome();
  // Only hidden text was selected, so the page reports nothing even though
  // Chrome's info carried the full raw text.
  const outcome = runMenuClick(click("Hidden paragraph that is plenty long"), { windowId: 7 }, {
    settings: settings(),
    chrome: api,
    selection: "",
  });
  assert.equal(outcome, "ignored");
  assert.deepEqual(calls, [["contextMenus.update", MENU_ID, { visible: false }]]);
});

test("the question is still queued when the side panel refuses to open", async () => {
  const { calls, api } = fakeChrome({ openRejects: true });
  const logged = [];
  const outcome = runMenuClick(click("a long enough selection"), { windowId: 7 }, {
    settings: settings(),
    chrome: api,
    log: (message) => logged.push(message),
  });
  assert.equal(outcome, "search");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls[1][0], "storage.session.set");
  assert.equal(logged.length, 1);
  assert.match(logged[0], /side panel/);
});

test("the queued provider is the effective one, not any stored key", () => {
  const { calls, api } = fakeChrome();
  runMenuClick(click("a long enough selection"), { windowId: 7 }, {
    settings: settings({ defaultProvider: "brave" }),
    chrome: api,
  });
  assert.equal(calls[1][1][PENDING_QUERY_KEY].provider, "brave");
});

test("a click without a window id still queues an untargeted question", () => {
  const { calls, api } = fakeChrome();
  runMenuClick(click("a long enough selection"), undefined, { settings: settings(), chrome: api });
  assert.equal(calls[1][1][PENDING_QUERY_KEY].windowId, null);
});
