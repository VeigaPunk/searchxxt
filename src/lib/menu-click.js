// What a click on the context-menu entry does, against the `chrome` namespace it
// is handed. The service worker passes the real one; a test can pass a fake.

import { decideClick } from "./menu.js";
import { MENU_ID } from "./menu-ids.js";
import { PENDING_QUERY_KEY, createPendingQuery } from "./session.js";

/**
 * @param {{ menuItemId?: string, selectionText?: string }} info
 * @param {{ windowId?: number }} tab
 * @param {{ settings: object, chrome: typeof chrome, selection?: string, log?: (message: string, error?: unknown) => void }} deps
 *   `selection` is the cleaned selection the page reported for this frame. It
 *   replaces `info.selectionText` (which the browser copies verbatim, hidden
 *   text included) when the page's report is available.
 * @returns {"ignored" | "options" | "search"}
 */
export function runMenuClick(info, tab, deps) {
  const { settings, chrome: api } = deps;
  const log = deps.log ?? (() => {});
  // null means "the page never reported"; an empty string is a real report of
  // no visible text, which must win over the browser's raw selection.
  const reported = typeof deps.selection === "string" ? deps.selection : null;
  const clickInfo = reported === null ? info : { ...info, selectionText: reported };

  if (info?.menuItemId !== MENU_ID) return "ignored";
  const decision = decideClick(clickInfo, settings);
  if (decision.action === "ignore") {
    // The selection shrank between the menu being built and the click.
    update(api, { visible: false }, log);
    return "ignored";
  }
  if (decision.action === "options") {
    try {
      Promise.resolve(api.runtime.openOptionsPage()).catch((error) => {
        log("Search: could not open the settings page.", error);
      });
    } catch (error) {
      log("Search: could not open the settings page.", error);
    }
    return "options";
  }

  // The side panel may only be opened inside the click's user gesture, so this call
  // has to come before the storage write that queues the question.
  try {
    Promise.resolve(api.sidePanel.open({ windowId: tab?.windowId })).catch((error) => {
      log("Search: could not open the side panel.", error);
    });
  } catch (error) {
    log("Search: could not open the side panel.", error);
  }
  try {
    Promise.resolve(
      api.storage.session.set({
        [PENDING_QUERY_KEY]: createPendingQuery(decision.query, decision.provider, tab?.windowId),
      }),
    ).catch((error) => {
      log("Search: could not hand the question to the side panel.", error);
    });
  } catch (error) {
    log("Search: could not hand the question to the side panel.", error);
  }
  return "search";
}

function update(api, properties, log) {
  try {
    const result = api.contextMenus.update(MENU_ID, properties, () => {
      const error = api.runtime.lastError;
      if (error) log("Search: could not hide the selection menu.", new Error(error.message));
    });
    if (result && typeof result.catch === "function") {
      result.catch((error) => log("Search: could not hide the selection menu.", error));
    }
  } catch (error) {
    log("Search: could not hide the selection menu.", error);
  }
}
