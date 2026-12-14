import assert from "node:assert/strict";
import test from "node:test";

import { minLengthOutcome, stepperEdges, withoutKey } from "../src/options.js";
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

const ALL = { exa: "exa-key-1234", parallel: "parallel-key-5678", brave: "brave-key-9012" };

test("removing the default's key hands the default to the next provider with a key", () => {
  const next = withoutKey({ keys: ALL, defaultProvider: "exa", minSelectionLength: 12 }, "exa");
  assert.deepEqual(next, {
    keys: { parallel: ALL.parallel, brave: ALL.brave },
    defaultProvider: "parallel",
    minSelectionLength: 12,
  });
  assert.deepEqual(normalizeSettings(next), next);
});

test("removing the last key leaves no default", () => {
  const next = withoutKey({ keys: { brave: ALL.brave }, defaultProvider: "brave", minSelectionLength: 9 }, "brave");
  assert.deepEqual(next, { keys: {}, defaultProvider: null, minSelectionLength: 9 });
});

test("removing a key that is not the default keeps the default", () => {
  const before = { keys: ALL, defaultProvider: "brave", minSelectionLength: 9 };
  const next = withoutKey(before, "parallel");
  assert.deepEqual(next, { keys: { exa: ALL.exa, brave: ALL.brave }, defaultProvider: "brave", minSelectionLength: 9 });
  assert.deepEqual(before.keys, ALL, "the input is not mutated");
});

test("the stepper disables only the direction that would leave the range", () => {
  assert.deepEqual(stepperEdges(""), { down: false, up: false });
  assert.deepEqual(stepperEdges("abc"), { down: false, up: false });
  assert.deepEqual(stepperEdges("1"), { down: true, up: false });
  assert.deepEqual(stepperEdges("0"), { down: true, up: false });
  assert.deepEqual(stepperEdges("9"), { down: false, up: false });
  assert.deepEqual(stepperEdges("5000"), { down: false, up: true });
  assert.deepEqual(stepperEdges("9000"), { down: false, up: true });
});
