// The service worker: it owns the selection context menu and hands a clicked
// selection to the side panel. Chrome may stop and restart it at any time, so
// every listener is registered at the top level and state is rebuilt on demand.

import {
  SETTINGS_KEY,
  effectiveProvider,
  menuTitle,
  normalizeSettings,
} from "./lib/storage.js";
import { MENU_STATE_KEY, createMenuState } from "./lib/session.js";
import { decideSelectionState } from "./lib/menu.js";
import { MENU_ID } from "./lib/menu-ids.js";
import { runMenuClick } from "./lib/menu-click.js";

// API keys live in `chrome.storage.local`, which content scripts can read by default.
// They run on every http(s) page, so the area is restricted to the extension's own contexts.
chrome.storage.local
  .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  .catch((error) => console.warn("Search: could not restrict storage access.", error));

/** Last selection reported by each frame, so a settings change can re-evaluate it. */
const lastSelections = new Map();

/** Loaded once at module evaluation; the click handler must not wait for storage. */
let cachedSettings = null;

async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    cachedSettings = normalizeSettings(stored?.[SETTINGS_KEY]);
  } catch (error) {
    console.warn("Search: could not load settings.", error);
    cachedSettings = normalizeSettings(undefined);
  }
  return cachedSettings;
}

const settingsReady = loadSettings();

function settingsNow() {
  return cachedSettings ?? normalizeSettings(undefined);
}

/**
 * Chrome returns promises from contextMenus only since 123, while this extension
 * supports 116, so calls use the callback form and report failures through
 * `chrome.runtime.lastError`.
 */
function menuCall(method, ...args) {
  return new Promise((resolve, reject) => {
    try {
      chrome.contextMenus[method](...args, () => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

function createMenuItem(properties) {
  return menuCall("create", properties);
}

function updateMenuItem(properties) {
  return menuCall("update", MENU_ID, properties);
}

function removeMenuItems() {
  return menuCall("removeAll");
}

/**
 * Removes first so repeated startup never hits a duplicate id. Calls are
 * serialized because install, startup and a message retry can overlap.
 */
let menuSetup = Promise.resolve();

function ensureMenu() {
  menuSetup = menuSetup.catch(() => {}).then(createMenu);
  return menuSetup;
}

async function createMenu() {
  const settings = await settingsReady;
  await removeMenuItems();
  await createMenuItem({
    id: MENU_ID,
    title: menuTitle(effectiveProvider(settings)),
    contexts: ["selection"],
    visible: false,
  });
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (error) {
    // Never let optional panel wiring break menu creation.
    console.warn("Search: the toolbar action could not open the side panel.", error);
  }
}

/** Updates the menu, recreating it once when a wake-up found it missing. */
async function updateMenu(properties) {
  try {
    await updateMenuItem(properties);
  } catch {
    await ensureMenu();
    await updateMenuItem(properties);
  }
}

/** Shows or hides the menu and records what it was told in session storage. */
async function showMenu(state) {
  await updateMenu({ visible: state.visible, title: state.title });
  await chrome.storage.session.set({
    [MENU_STATE_KEY]: createMenuState(
      state.visible,
      state.title,
      state.selectionLength,
      state.minimum,
      state.provider,
    ),
  });
}

async function applySelection(tabId, text, context) {
  // Waits for the first load only; `settingsNow` carries every later change.
  await settingsReady;
  const selection = { text, context };
  lastSelections.set(tabId, { ...selection, at: Date.now() });
  await showMenu(decideSelectionState(selection, settingsNow()));
}

function newestSelection() {
  let newest = null;
  for (const selection of lastSelections.values()) {
    if (!newest || selection.at > newest.at) newest = selection;
  }
  return newest;
}

/** Re-evaluates the newest known selection after a settings change. */
async function refreshMenu() {
  await settingsReady;
  const settings = settingsNow();
  const newest = newestSelection();
  await showMenu(decideSelectionState(newest ?? { text: "", context: "document" }, settings));
}

/** Drops a tab's selection; the menu is re-evaluated when that was the newest one. */
function forgetTab(tabId) {
  const forgotten = lastSelections.get(tabId);
  if (!forgotten) return;
  lastSelections.delete(tabId);
  const newest = newestSelection();
  if (!newest || newest.at <= forgotten.at) {
    refreshMenu().catch((error) => {
      console.warn("Search: could not update the selection menu.", error);
    });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureMenu().catch((error) => {
    console.warn("Search: could not create the selection menu.", error);
  });
});

chrome.runtime.onStartup.addListener(() => {
  ensureMenu().catch((error) => {
    console.warn("Search: could not create the selection menu.", error);
  });
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "selection" || typeof message.text !== "string") return;
  if (sender.tab?.id === undefined) return;
  // A background tab or a third-party frame must not fight the tab the user is looking at
  // for the one global menu state.
  if (sender.tab.active !== true) return;
  applySelection(selectionKey(sender), message.text, message.context).catch((error) => {
    console.warn("Search: could not update the selection menu.", error);
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[SETTINGS_KEY]) return;
  cachedSettings = normalizeSettings(changes[SETTINGS_KEY].newValue);
  refreshMenu().catch((error) => {
    console.warn("Search: could not update the menu for the new settings.", error);
  });
});

/** One entry per frame of a tab, so frames cannot overwrite each other's selection. */
function selectionKey(sender) {
  return `${sender.tab.id}:${sender.frameId ?? 0}`;
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") return;
  for (const key of [...lastSelections.keys()]) {
    if (key === `${tabId}` || key.startsWith(`${tabId}:`)) forgetTab(key);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  for (const key of [...lastSelections.keys()]) {
    if (key === `${tabId}` || key.startsWith(`${tabId}:`)) forgetTab(key);
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  // Cached settings, not a storage read: the click's user gesture must still be
  // live when the side panel is opened.
  runMenuClick(info, tab, { settings: settingsNow(), chrome, log: console.warn });
});
