// The background script: it owns the selection context menu and hands a clicked
// selection to the panel. Chrome/Edge run it as an MV3 service worker, Firefox as
// an MV3 event page; both may stop and restart it at any time, so every listener
// is registered synchronously at the top level and state is rebuilt on demand.

import { api } from "./lib/browser-api.js";
import {
  SETTINGS_KEY,
  effectiveProvider,
  menuTitle,
  normalizeSettings,
} from "./lib/storage.js";
import { MENU_STATE_KEY, createMenuState } from "./lib/session.js";
import { decideSelectionState, reportedSelectionFor } from "./lib/menu.js";
import { MENU_ID } from "./lib/menu-ids.js";
import { runMenuClick } from "./lib/menu-click.js";

// API keys live in storage.local, which content scripts can read by default in
// Chrome. They run on every http(s) page, so the area is restricted to the
// extension's own contexts. Firefox has no setAccessLevel; restrictStorage is a
// no-op there.
api.restrictStorage().catch((error) => console.warn("Search: could not restrict storage access.", error));

/** Last selection reported by each frame, so a settings change can re-evaluate it. */
const lastSelections = new Map();

/** Loaded once at module evaluation; the click handler must not wait for storage. */
let cachedSettings = null;

async function loadSettings() {
  try {
    const stored = await api.storage.local.get(SETTINGS_KEY);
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
  // Firefox for Android has no context menus; the toolbar action is the only
  // entry point there, and it opens the panel page in a tab instead.
  if (api.hasMenus) {
    await api.contextMenus.removeAll();
    await api.contextMenus.create({
      id: MENU_ID,
      title: menuTitle(effectiveProvider(settings)),
      contexts: ["selection"],
      visible: false,
    });
  }
  try {
    await api.openPanelOnActionClick();
  } catch (error) {
    // Never let optional panel wiring break menu creation.
    console.warn("Search: the toolbar action could not open the side panel.", error);
  }
}

/** Updates the menu, recreating it once when a wake-up found it missing. */
async function updateMenu(properties) {
  try {
    await api.contextMenus.update(MENU_ID, properties);
  } catch {
    await ensureMenu();
    await api.contextMenus.update(MENU_ID, properties);
  }
}

/** Shows or hides the menu and records what it was told in session storage. */
async function showMenu(state) {
  await updateMenu({ visible: state.visible, title: state.title });
  await api.storage.session.set({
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
  if (!api.hasMenus) return;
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
  if (!api.hasMenus) return;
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

api.runtime.onInstalled.addListener(() => {
  ensureMenu().catch((error) => {
    console.warn("Search: could not create the selection menu.", error);
  });
});

api.runtime.onStartup.addListener(() => {
  ensureMenu().catch((error) => {
    console.warn("Search: could not create the selection menu.", error);
  });
});

api.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "selection" || typeof message.text !== "string") return;
  if (sender.tab?.id === undefined) return;
  // A background tab or a third-party frame must not fight the tab the user is looking at
  // for the one global menu state.
  if (sender.tab.active !== true) return;
  applySelection(selectionKey(sender), message.text, message.context).catch((error) => {
    console.warn("Search: could not update the selection menu.", error);
  });
});

api.storage.onChanged.addListener((changes, areaName) => {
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

api.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") return;
  for (const key of [...lastSelections.keys()]) {
    if (key === `${tabId}` || key.startsWith(`${tabId}:`)) forgetTab(key);
  }
});

api.tabs.onRemoved.addListener((tabId) => {
  for (const key of [...lastSelections.keys()]) {
    if (key === `${tabId}` || key.startsWith(`${tabId}:`)) forgetTab(key);
  }
});

api.contextMenus.onClicked?.addListener((info, tab) => {
  // Cached settings, not a storage read: the click's user gesture must still be
  // live when the panel is opened.
  runMenuClick(info, tab, {
    settings: settingsNow(),
    chrome: api,
    // The browser's `info.selectionText` includes hidden text; the page's
    // cleaned report is the question that must be sent and shown. No report
    // means no proven-visible text, so the click is ignored rather than sent
    // unfiltered.
    selection: reportedSelectionFor(lastSelections, tab?.id, info?.frameId) ?? "",
    log: console.warn,
  });
});

// Chrome/Edge open their side panel through setPanelBehavior (see createMenu).
// Firefox desktop toggles its sidebar from the toolbar button, and Firefox for
// Android, which has neither panel nor sidebar, opens the panel page in a tab.
// Both count as the user gesture the panel API needs.
if (!api.hasSidePanel) {
  api.action.onClicked?.addListener(() => {
    const opening = api.hasSidebar ? api.sidebarAction.toggle() : api.openPanel();
    opening.catch((error) => {
      console.warn("Search: could not open the panel from the toolbar action.", error);
    });
  });
}
