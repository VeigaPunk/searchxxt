// Unit tests for the WebExtension facade: each engine's namespace is faked, so
// the Chrome callback style, Firefox's promises and Android's missing surfaces
// are all covered without a browser.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PANEL_PAGE,
  SELECTION_REQUEST,
  TAB_HASH,
  createBrowserApi,
  resolveNamespace,
} from "../src/lib/browser-api.js";

function eventStub() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    },
  };
}

function areaStub() {
  const data = {};
  return {
    data,
    async get(key) {
      return { [key]: data[key] };
    },
    async set(items) {
      Object.assign(data, items);
    },
    async remove(key) {
      delete data[key];
    },
    async clear() {
      for (const key of Object.keys(data)) delete data[key];
    },
    onChanged: eventStub(),
  };
}

/** A minimal Chromium-shaped namespace: callback contextMenus, sidePanel. */
function chromeNamespace(overrides = {}) {
  const calls = [];
  const ns = {
    calls,
    runtime: {
      lastError: undefined,
      onInstalled: eventStub(),
      onStartup: eventStub(),
      onMessage: eventStub(),
      getURL: (path) => `chrome-extension://id/${path}`,
      async openOptionsPage() {
        calls.push(["openOptionsPage"]);
      },
      async sendMessage(message) {
        calls.push(["sendMessage", message]);
      },
    },
    storage: { local: areaStub(), session: areaStub(), onChanged: eventStub() },
    contextMenus: {
      calls: [],
      create(properties, callback) {
        this.calls.push(["create", properties]);
        callback();
      },
      update(id, properties, callback) {
        this.calls.push(["update", id, properties]);
        // Chrome sets lastError only for the duration of a failing callback.
        ns.runtime.lastError = this.failNext ? { message: "no such menu" } : undefined;
        callback();
        ns.runtime.lastError = undefined;
      },
      removeAll(callback) {
        this.calls.push(["removeAll"]);
        callback();
      },
      onClicked: eventStub(),
    },
    sidePanel: {
      calls: [],
      async open(options) {
        this.calls.push(["open", options]);
      },
      async setPanelBehavior(behavior) {
        this.calls.push(["setPanelBehavior", behavior]);
      },
    },
    action: { onClicked: eventStub() },
    tabs: { onUpdated: eventStub(), onRemoved: eventStub(), async create() {} },
    ...overrides,
  };
  return ns;
}

/** A Firefox-desktop-shaped namespace: promise menus, sidebarAction, no sidePanel. */
function firefoxNamespace() {
  const calls = [];
  return {
    calls,
    runtime: {
      onInstalled: eventStub(),
      onStartup: eventStub(),
      onMessage: eventStub(),
      getURL: (path) => `moz-extension://uuid/${path}`,
      async getBrowserInfo() {
        return { name: "Firefox", version: "162.0" };
      },
      async openOptionsPage() {},
      async sendMessage() {},
    },
    storage: { local: areaStub(), session: areaStub(), onChanged: eventStub() },
    menus: {
      async create(properties) {
        calls.push(["create", properties, arguments.length]);
      },
      async update(id, properties) {
        calls.push(["update", id, properties, arguments.length]);
      },
      async removeAll() {
        calls.push(["removeAll"]);
      },
      onClicked: eventStub(),
    },
    sidebarAction: {
      async open() {
        calls.push(["sidebar.open"]);
      },
      async close() {
        calls.push(["sidebar.close"]);
      },
      async toggle() {
        calls.push(["sidebar.toggle"]);
      },
      async isOpen() {
        return true;
      },
    },
    action: { onClicked: eventStub() },
    tabs: {
      onUpdated: eventStub(),
      onRemoved: eventStub(),
      async create(properties) {
        calls.push(["tabs.create", properties]);
      },
    },
  };
}

/**
 * Safari: `browser` with callback-or-promise APIs, no sidePanel, no
 * sidebarAction, a manifest whose toolbar action is the panel page. macOS has
 * menus; iOS does not (`ios: true`).
 */
function safariNamespace({ ios = false, openPopup = async () => {} } = {}) {
  const calls = [];
  const ns = {
    calls,
    runtime: {
      onInstalled: eventStub(),
      onStartup: eventStub(),
      onMessage: eventStub(),
      getURL: (path) => `safari-web-extension://uuid/${path}`,
      getManifest: () => ({ action: { default_popup: PANEL_PAGE } }),
      async openOptionsPage() {},
      async sendMessage() {},
    },
    storage: { local: areaStub(), session: areaStub(), onChanged: eventStub() },
    action: {
      onClicked: eventStub(),
      async openPopup() {
        calls.push(["action.openPopup"]);
        return openPopup();
      },
    },
    tabs: {
      onUpdated: eventStub(),
      onRemoved: eventStub(),
      async create(properties) {
        calls.push(["tabs.create", properties]);
      },
      async query(query) {
        calls.push(["tabs.query", query]);
        return [{ id: 42 }];
      },
      async sendMessage(tabId, message, options) {
        calls.push(["tabs.sendMessage", tabId, message, options]);
        return { text: "highlighted words" };
      },
    },
  };
  if (!ios) {
    ns.contextMenus = {
      async create() {},
      async update() {},
      async removeAll() {},
      onClicked: eventStub(),
    };
  }
  return ns;
}

/** Firefox for Android: no sidebar, no context menus, no side panel. */
function androidNamespace() {
  const ns = firefoxNamespace();
  delete ns.sidebarAction;
  delete ns.menus;
  return ns;
}

test("the namespace resolver prefers browser over chrome", () => {
  const browser = { name: "browser" };
  const chrome = { name: "chrome" };
  assert.equal(resolveNamespace({ browser, chrome }), browser);
  assert.equal(resolveNamespace({ chrome }), chrome);
  assert.equal(resolveNamespace({}), null);
  assert.equal(createBrowserApi(browser) && true, true);
});

test("Chromium: menus use the callback form and surface lastError", async () => {
  const ns = chromeNamespace();
  const api = createBrowserApi(ns);
  assert.equal(api.isFirefox, false);
  assert.equal(api.hasSidePanel, true);
  assert.equal(api.hasSidebar, false);

  await api.contextMenus.create({ id: "x", visible: false });
  assert.deepEqual(ns.contextMenus.calls[0], ["create", { id: "x", visible: false }]);

  await api.contextMenus.update("x", { visible: true });
  assert.deepEqual(ns.contextMenus.calls[1], ["update", "x", { visible: true }]);

  ns.contextMenus.failNext = true;
  await assert.rejects(api.contextMenus.update("x", { visible: false }), /no such menu/);
});

test("Chromium: the update callback still reports failures via runtime.lastError", async () => {
  const ns = chromeNamespace();
  const api = createBrowserApi(ns);
  ns.contextMenus.failNext = true;
  let seen;
  await api.contextMenus.update("x", { visible: false }, () => {
    seen = api.runtime.lastError?.message;
  });
  assert.equal(seen, "no such menu");
  assert.equal(api.runtime.lastError, undefined);

  let okSeen = "unset";
  ns.contextMenus.failNext = false;
  await api.contextMenus.update("x", { visible: true }, () => {
    okSeen = api.runtime.lastError;
  });
  assert.equal(okSeen, undefined);
});

test("Chromium: openPanel and the action behaviour go through sidePanel", async () => {
  const ns = chromeNamespace();
  const api = createBrowserApi(ns);
  await api.openPanel({ windowId: 7 });
  assert.deepEqual(ns.sidePanel.calls[0], ["open", { windowId: 7 }]);
  assert.equal(await api.openPanelOnActionClick(), true);
  assert.deepEqual(ns.sidePanel.calls[1], ["setPanelBehavior", { openPanelOnActionClick: true }]);
});

test("Firefox: menus return promises and are called without a callback", async () => {
  const ns = firefoxNamespace();
  const api = createBrowserApi(ns);
  assert.equal(api.isFirefox, true);
  assert.equal(api.hasSidePanel, false);
  assert.equal(api.hasSidebar, true);
  assert.equal(api.hasMenus, true);

  await api.contextMenus.create({ id: "x" });
  await api.contextMenus.update("x", { visible: true });
  // The third element is the argument count: 1 for create, 2 for update, so no
  // trailing Chrome-style callback was appended.
  assert.deepEqual(ns.calls[0], ["create", { id: "x" }, 1]);
  assert.deepEqual(ns.calls[1], ["update", "x", { visible: true }, 2]);
  await api.contextMenus.removeAll();
  assert.deepEqual(ns.calls[2], ["removeAll"]);
});

test("Firefox: openPanel opens the sidebar, not a side panel", async () => {
  const ns = firefoxNamespace();
  const api = createBrowserApi(ns);
  await api.openPanel({ windowId: 3 });
  assert.deepEqual(ns.calls, [["sidebar.open"]]);
  assert.equal(await api.openPanelOnActionClick(), false);
  assert.equal(await api.sidebarAction.isOpen(), true);
  await api.sidebarAction.toggle();
  assert.deepEqual(ns.calls[1], ["sidebar.toggle"]);
});

test("Firefox: the sidePanel shim used by the click handler opens the sidebar", async () => {
  const ns = firefoxNamespace();
  const api = createBrowserApi(ns);
  // menu-click.js calls api.sidePanel.open({windowId}); on Firefox that routes
  // to the sidebar, preserving the user-gesture ordering of the click handler.
  await api.sidePanel.open({ windowId: 3 });
  assert.deepEqual(ns.calls.at(-1), ["sidebar.open"]);
  // setPanelBehavior is a no-op where there is no native side panel.
  await api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

test("Android Firefox: the panel falls back to a normal tab", async () => {
  const ns = androidNamespace();
  const api = createBrowserApi(ns);
  assert.equal(api.isFirefox, true);
  assert.equal(api.hasMenus, false);
  assert.equal(api.hasSidebar, false);
  assert.equal(api.hasSidePanel, false);
  assert.equal(api.sidebarAction, null);
  // sidePanel is a cross-engine shim, so it is present even here.
  assert.notEqual(api.sidePanel, null);

  await api.openPanel();
  assert.deepEqual(ns.calls, [["tabs.create", { url: `moz-extension://uuid/${PANEL_PAGE}` }]]);
  // menu-click.js's api.sidePanel.open also lands in a tab on Android.
  await api.sidePanel.open();
  assert.deepEqual(ns.calls.at(-1), ["tabs.create", { url: `moz-extension://uuid/${PANEL_PAGE}` }]);
  await assert.rejects(api.contextMenus.create({ id: "x" }), /no context-menu API/);
});

test("Safari: the panel is the toolbar popup, opened by action.openPopup", async () => {
  const ns = safariNamespace();
  const api = createBrowserApi(ns);
  assert.equal(api.hasPopup, true);
  assert.equal(api.hasSidePanel, false);
  assert.equal(api.hasSidebar, false);
  assert.equal(api.hasMenus, true);
  // The context-menu click handler goes through the sidePanel shim.
  await api.sidePanel.open({ windowId: 3 });
  assert.deepEqual(ns.calls, [["action.openPopup"]]);
  assert.equal(await api.openPanelOnActionClick(), false);
});

test("Safari: a refused openPopup opens the same page in a tab, marked as a tab", async () => {
  const ns = safariNamespace({ openPopup: () => Promise.reject(new Error("not allowed")) });
  const api = createBrowserApi(ns);
  await api.openPanel();
  assert.deepEqual(ns.calls, [
    ["action.openPopup"],
    ["tabs.create", { url: `safari-web-extension://uuid/${PANEL_PAGE}${TAB_HASH}` }],
  ]);

  const legacy = safariNamespace();
  delete legacy.action.openPopup;
  await createBrowserApi(legacy).openPanel();
  assert.deepEqual(legacy.calls, [["tabs.create", { url: `safari-web-extension://uuid/${PANEL_PAGE}${TAB_HASH}` }]]);
});

test("Safari on iOS: no menus, and the popup reads the active tab's top-frame selection", async () => {
  const ns = safariNamespace({ ios: true });
  const api = createBrowserApi(ns);
  assert.equal(api.hasMenus, false);
  assert.equal(await api.activeSelection(), "highlighted words");
  assert.deepEqual(ns.calls, [
    ["tabs.query", { active: true, currentWindow: true }],
    ["tabs.sendMessage", 42, { type: SELECTION_REQUEST }, { frameId: 0 }],
  ]);
});

test("activeSelection is empty when the tab has no content script", async () => {
  const ns = safariNamespace({ ios: true });
  ns.tabs.sendMessage = async () => {
    throw new Error("Could not establish connection. Receiving end does not exist.");
  };
  assert.equal(await createBrowserApi(ns).activeSelection(), "");

  const noTab = safariNamespace({ ios: true });
  noTab.tabs.query = async () => [];
  assert.equal(await createBrowserApi(noTab).activeSelection(), "");
});

test("only a manifest with a toolbar popup and no side panel or sidebar has the popup surface", () => {
  const chrome = chromeNamespace();
  chrome.runtime.getManifest = () => ({ action: {} });
  assert.equal(createBrowserApi(chrome).hasPopup, false);
  assert.equal(createBrowserApi(firefoxNamespace()).hasPopup, false);
  assert.equal(createBrowserApi(androidNamespace()).hasPopup, false);
});

test("storage areas stay promise-based on both engines", async () => {
  for (const ns of [chromeNamespace(), firefoxNamespace()]) {
    const api = createBrowserApi(ns);
    await api.storage.local.set({ "search.settings": { keys: {} } });
    assert.deepEqual(await api.storage.local.get("search.settings"), {
      "search.settings": { keys: {} },
    });
    await api.storage.session.set({ pending: 1 });
    await api.storage.session.remove("pending");
    assert.deepEqual(await api.storage.session.get("pending"), { pending: undefined });
  }
});

test("setAccessLevel is used when present and skipped when absent", async () => {
  const firefox = createBrowserApi(firefoxNamespace());
  assert.equal(await firefox.restrictStorage(), false);

  const ns = chromeNamespace();
  const levels = [];
  ns.storage.local.setAccessLevel = async (level) => levels.push(level);
  const chrome = createBrowserApi(ns);
  assert.equal(await chrome.restrictStorage(), true);
  assert.deepEqual(levels, [{ accessLevel: "TRUSTED_CONTEXTS" }]);
});

test("listeners are the browser's own objects, so registration stays synchronous", () => {
  const ns = chromeNamespace();
  const api = createBrowserApi(ns);
  assert.equal(api.runtime.onInstalled, ns.runtime.onInstalled);
  assert.equal(api.runtime.onMessage, ns.runtime.onMessage);
  assert.equal(api.storage.onChanged, ns.storage.onChanged);
  assert.equal(api.contextMenus.onClicked, ns.contextMenus.onClicked);
  assert.equal(api.tabs.onUpdated, ns.tabs.onUpdated);
  assert.equal(api.action.onClicked, ns.action.onClicked);
});
