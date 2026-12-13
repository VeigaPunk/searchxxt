import test from "node:test";
import assert from "node:assert/strict";

import {
  cleanSelectionText,
  normalizeSelection,
  resolveMinimum,
  shouldShowMenu,
  truncateSelection,
} from "../src/lib/selection.js";

test("normalizeSelection collapses whitespace, trims, and stringifies", () => {
  assert.equal(normalizeSelection("  hello \n\t world  "), "hello world");
  assert.equal(normalizeSelection("   "), "");
  assert.equal(normalizeSelection(null), "");
  assert.equal(normalizeSelection(undefined), "");
  assert.equal(normalizeSelection(42), "42");
});

test("cleanSelectionText strips zero-width, bidi and soft-hyphen characters", () => {
  assert.equal(cleanSelectionText("soft\u00ADhyphen"), "softhyphen");
  assert.equal(cleanSelectionText("a\u200Bb\u200Cc\u200Dd\u200Ee\u200Ff"), "abcdef");
  assert.equal(cleanSelectionText("x\u202Ay\u202Bz\u202Cw\u202Dv\u202Eu"), "xyzwvu");
  assert.equal(cleanSelectionText("\u2061a\u2062b\u2063c\u2064d\u2066e\u2067f\u2068g\u2069h"), "abcdefgh");
  assert.equal(cleanSelectionText("one\uFEFFtwo"), "onetwo");
});

test("the menu threshold counts the cleaned text, not the raw selection", () => {
  // Eight visible characters and four invisible ones: the raw length is twelve.
  const text = "12345678\u200B\u202E\uFEFF\u00AD";
  assert.equal(text.length, 12);
  assert.equal(normalizeSelection(text).length, 8);
  assert.equal(shouldShowMenu({ text, context: "document" }, 9), false);
  assert.equal(shouldShowMenu({ text: `${text}9`, context: "document" }, 9), true);
});

test("resolveMinimum defaults to nine for non-numbers", () => {
  assert.equal(resolveMinimum(undefined), 9);
  assert.equal(resolveMinimum(NaN), 9);
  assert.equal(resolveMinimum("not a number"), 9);
});

test("resolveMinimum clamps to the floor and ceiling", () => {
  assert.equal(resolveMinimum(0), 1);
  assert.equal(resolveMinimum(-5), 1);
  assert.equal(resolveMinimum(1), 1);
  assert.equal(resolveMinimum(5000), 5000);
  assert.equal(resolveMinimum(5001), 5000);
});

test("resolveMinimum accepts numeric strings and truncates fractions", () => {
  assert.equal(resolveMinimum("12"), 12);
  assert.equal(resolveMinimum(" 12 "), 12);
  assert.equal(resolveMinimum(12.9), 12);
});

test("shouldShowMenu uses the threshold boundary at eight and nine characters", () => {
  assert.equal(shouldShowMenu({ text: "12345678", context: "document" }, 9), false);
  assert.equal(shouldShowMenu({ text: "123456789", context: "document" }, 9), true);
});

test("shouldShowMenu respects a custom minimum", () => {
  assert.equal(shouldShowMenu({ text: "12345678901", context: "document" }, 12), false);
  assert.equal(shouldShowMenu({ text: "123456789012", context: "document" }, 12), true);
});

test("shouldShowMenu ignores non-document contexts", () => {
  const text = "a long enough selection";
  assert.equal(shouldShowMenu({ text, context: "link" }, 9), false);
  assert.equal(shouldShowMenu({ text, context: "image" }, 9), false);
  assert.equal(shouldShowMenu({ text, context: "other" }, 9), false);
});

test("shouldShowMenu rejects missing and whitespace-only selections", () => {
  assert.equal(shouldShowMenu(undefined, 9), false);
  assert.equal(shouldShowMenu(null, 9), false);
  assert.equal(shouldShowMenu("123456789", 9), false);
  assert.equal(shouldShowMenu({}, 9), false);
  assert.equal(shouldShowMenu({ text: "   \n\t " }, 9), false);
});

test("shouldShowMenu counts a padded selection without its padding", () => {
  assert.equal(shouldShowMenu({ text: "  123456789  ", context: "document" }, 9), true);
});

test("truncateSelection leaves selections at or under the limit alone", () => {
  assert.equal(truncateSelection("hello", 5), "hello");
  assert.equal(truncateSelection("  hello \n world ", 11), "hello world");
});

test("truncateSelection shortens on a code-point boundary", () => {
  assert.equal(truncateSelection("abcdefghij", 4), "abcd…");
  assert.equal(truncateSelection("😀😀😀", 2), "😀😀…");
  assert.equal(truncateSelection("😀😀😀", 3), "😀😀😀");
});
