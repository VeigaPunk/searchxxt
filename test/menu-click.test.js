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
  assert.equal(typeof pending.id, "string");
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
