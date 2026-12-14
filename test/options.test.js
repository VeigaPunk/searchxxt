import assert from "node:assert/strict";
import test from "node:test";

import { minLengthOutcome } from "../src/options.js";
import { normalizeSettings } from "../src/lib/storage.js";

test("a whole number in range is saved as typed", () => {
  assert.deepEqual(minLengthOutcome("12"), { value: 12, tone: "success", message: "Saved." });
  assert.deepEqual(minLengthOutcome(" 5000 "), { value: 5000, tone: "success", message: "Saved." });
});

test("an empty or non-numeric field is refused, not silently reset", () => {
  for (const raw of ["", "   ", "abc", "Infinity", null, undefined]) {
    const outcome = minLengthOutcome(raw);
    assert.equal(outcome.value, null, String(raw));
    assert.equal(outcome.tone, "error");
    assert.equal(outcome.message, "Enter a whole number from 1 to 5000.");
  }
});

test("out-of-range and fractional values say how they were corrected", () => {
  assert.deepEqual(minLengthOutcome("0"), {
    value: 1,
    tone: "success",
    message: "1 is the smallest length. Saved as 1.",
  });
  assert.deepEqual(minLengthOutcome("-40"), {
    value: 1,
    tone: "success",
    message: "1 is the smallest length. Saved as 1.",
  });
  assert.deepEqual(minLengthOutcome("9000"), {
    value: 5000,
    tone: "success",
    message: "5000 is the largest length. Saved as 5000.",
  });
  assert.deepEqual(minLengthOutcome("2.5"), {
    value: 2,
    tone: "success",
    message: "Lengths are whole numbers. Saved as 2.",
  });
});

test("the value reported is the one storage keeps", () => {
  for (const raw of ["0", "1", "7", "2.9", "5000", "5001", "1e3", "-3"]) {
    const { value } = minLengthOutcome(raw);
    assert.equal(normalizeSettings({ minSelectionLength: value }).minSelectionLength, value, raw);
  }
});
