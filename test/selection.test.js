import test from "node:test";
import assert from "node:assert/strict";

import {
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
