// The context menu's decisions, kept free of `chrome.*` so they can be tested
// under plain Node. The service worker only applies the returned values.

import { menuTitle, effectiveProvider } from "./storage.js";
import { normalizeSelection, shouldShowMenu, resolveMinimum } from "./selection.js";

/**
 * How long a reported selection may stand in for a click. The content script
 * re-reports on `contextmenu`, just before the menu opens, so a click that
 * follows it reads the fresh, cleaned text; anything older is another selection.
 */
export const SELECTION_MAX_AGE_MS = 30_000;

/**
 * What the background should tell the context menu about a page's selection.
 * @param {{ text?: string, context?: string } | null | undefined} selection
 * @param {{ keys: object, defaultProvider: string|null, minSelectionLength: number }} settings
 */
export function decideSelectionState(selection, settings) {
  const provider = effectiveProvider(settings);
  return {
    visible: shouldShowMenu(selection, settings.minSelectionLength),
    title: menuTitle(provider),
    selectionLength: normalizeSelection(selection?.text).length,
    minimum: resolveMinimum(settings.minSelectionLength),
    provider,
  };
}

/**
 * What a click on the menu item should do. The minimum is checked again here:
 * Chrome builds the menu from state that a fast selection may have outrun.
 * @param {{ selectionText?: string }} info
 * @param {{ keys: object, defaultProvider: string|null, minSelectionLength: number }} settings
 */
export function decideClick(info, settings) {
  const query = normalizeSelection(info?.selectionText);
  if (query.length < resolveMinimum(settings.minSelectionLength)) {
    return { action: "ignore" };
  }
  const provider = effectiveProvider(settings);
  if (!provider) return { action: "options" };
  return { action: "search", query, provider };
}

/**
 * The cleaned selection the page reported for a click, read from the
 * background's per-frame map. Null when nothing was reported or the report is
 * too old, so the caller falls back to the browser's raw `info.selectionText`.
 * An empty string is a real report of no visible text and wins over that raw
 * text: a selection made only of hidden elements must not be searched.
 *
 * When the browser names the frame, only that frame's report is trustworthy: a
 * different frame's text is a different selection. Only a click that names no
 * frame falls back to the tab's newest report.
 *
 * @param {Map<string, { text: string, at: number }>} reported keyed `tabId:frameId`
 * @param {number|undefined} tabId
 * @param {number|undefined} frameId
 * @param {{ now?: number, maxAge?: number }} [options]
 * @returns {string|null}
 */
export function reportedSelectionFor(reported, tabId, frameId, options = {}) {
  if (tabId === undefined || !(reported instanceof Map)) return null;
  const now = options.now ?? Date.now();
  const maxAge = options.maxAge ?? SELECTION_MAX_AGE_MS;
  if (Number.isInteger(frameId)) {
    const exact = reported.get(`${tabId}:${frameId}`);
    return exact && now - exact.at <= maxAge ? exact.text : null;
  }
  let newest = null;
  for (const [key, selection] of reported) {
    if (!key.startsWith(`${tabId}:`)) continue;
    if (now - selection.at > maxAge) continue;
    if (!newest || selection.at > newest.at) newest = selection;
  }
  return newest?.text ?? null;
}
