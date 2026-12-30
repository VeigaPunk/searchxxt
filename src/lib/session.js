// Short-lived state shared between the background (Chrome/Edge's service worker,
// Firefox's event page) and the panel through storage.session: gone when the
// browser closes, never written to disk. Firefox 115+ and Chrome 102+ both have it.

/** Key of the question the context-menu click handed to the side panel. */
export const PENDING_QUERY_KEY = "search.pendingQuery";

/** Key of the context-menu state the background keeps, so tests and the panel can read it. */
export const MENU_STATE_KEY = "search.menuState";

/**
 * A question waiting for the side panel to pick up.
 * @param {string} query the highlighted text, already trimmed
 * @param {string|null} provider provider id chosen at click time
 * @param {number} [windowId] browser window the panel was opened in
 */
export function createPendingQuery(query, provider, windowId) {
  return {
    id: crypto.randomUUID(),
    query,
    provider: provider ?? null,
    windowId: typeof windowId === "number" ? windowId : null,
    at: Date.now(),
  };
}

/** True when a pending question may be consumed by this window (or has no target). */
export function pendingMatchesWindow(pending, windowId) {
  if (typeof pending?.windowId !== "number" || typeof windowId !== "number") return true;
  return pending.windowId === windowId;
}

/** Shape of [MENU_STATE_KEY]: what the background last told the context menu. */
export function createMenuState(visible, title, selectionLength, minimum, provider) {
  return {
    visible: Boolean(visible),
    title,
    selectionLength: Number(selectionLength) || 0,
    minimum: Number(minimum) || 0,
    provider: provider ?? null,
    at: Date.now(),
  };
}
