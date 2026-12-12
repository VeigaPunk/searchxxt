// Short-lived state shared between the service worker and the side panel through
// `chrome.storage.session` (gone when the browser closes, never written to disk).

/** Key of the question the context-menu click handed to the side panel. */
export const PENDING_QUERY_KEY = "search.pendingQuery";

/** Key of the context-menu state the background keeps, so tests and the panel can read it. */
export const MENU_STATE_KEY = "search.menuState";

/**
 * A question waiting for the side panel to pick up.
 * @param {string} query the highlighted text, already trimmed
 * @param {string|null} provider provider id chosen at click time
 */
export function createPendingQuery(query, provider) {
  return { id: crypto.randomUUID(), query, provider: provider ?? null, at: Date.now() };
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
