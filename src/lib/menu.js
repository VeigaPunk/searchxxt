// The context menu's decisions, kept free of `chrome.*` so they can be tested
// under plain Node. The service worker only applies the returned values.

import { menuTitle, effectiveProvider } from "./storage.js";
import { normalizeSelection, shouldShowMenu, resolveMinimum } from "./selection.js";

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
