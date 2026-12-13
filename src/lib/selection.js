// When the context-menu entry may show. Chrome cannot filter a context menu by
// selection length, so the page reports the selection and the background decides.

import { DEFAULT_MIN_SELECTION, MIN_SELECTION_CEILING, MIN_SELECTION_FLOOR } from "./storage.js";

/**
 * Soft hyphen, zero-width and bidi format characters. A page can hide text
 * inside a selection with them, and copied answer text should not carry them.
 */
const INVISIBLE_CHARACTERS =
  /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const WHITESPACE = /\s+/g;

/** The selection a page reports: its text, and whether the right-click landed on it. */
export const SELECTION_CONTEXT = Object.freeze({
  DOCUMENT: "document",
  LINK: "link",
  IMAGE: "image",
});

/**
 * Removes invisible format characters and collapses whitespace, which is what
 * the threshold counts. The page's content script applies the same cleaning
 * before it reports a selection, so a captured selection and the raw
 * `info.selectionText` agree.
 */
export function cleanSelectionText(text) {
  return String(text ?? "")
    .replace(INVISIBLE_CHARACTERS, "")
    .replace(WHITESPACE, " ")
    .trim();
}

/** Backwards-compatible name for [cleanSelectionText]. */
export function normalizeSelection(text) {
  return cleanSelectionText(text);
}

/**
 * The threshold a setting asks for: an integer within [MIN_SELECTION_FLOOR,
 * MIN_SELECTION_CEILING], or the default when the value is not a number.
 */
export function resolveMinimum(value) {
  const minimum = Number(value);
  if (!Number.isFinite(minimum)) return DEFAULT_MIN_SELECTION;
  return Math.min(MIN_SELECTION_CEILING, Math.max(MIN_SELECTION_FLOOR, Math.trunc(minimum)));
}

/**
 * Whether the context-menu entry shows for [selection] at [minimum] characters.
 * Only plain page text counts: a right-click on a link or an image opens a menu
 * whose selection is not what the user highlighted to search.
 */
export function shouldShowMenu(selection, minimum) {
  if (!selection || typeof selection !== "object") return false;
  if (selection.context && selection.context !== SELECTION_CONTEXT.DOCUMENT) return false;
  return normalizeSelection(selection.text).length >= resolveMinimum(minimum);
}

/** Shortens a selection for the menu title, on a code-point boundary. */
export function truncateSelection(text, limit) {
  const normalized = normalizeSelection(text);
  const points = Array.from(normalized);
  return points.length <= limit ? normalized : `${points.slice(0, limit).join("")}…`;
}
