import test from "node:test";
import assert from "node:assert/strict";

import { createPendingQuery, pendingMatchesWindow } from "../src/lib/session.js";

test("createPendingQuery records the target window, or null when there is none", () => {
  assert.equal(createPendingQuery("question", "exa", 4).windowId, 4);
  assert.equal(createPendingQuery("question", "exa").windowId, null);
  assert.equal(createPendingQuery("question", "exa", undefined).windowId, null);
});

test("pending questions target their window and fall back when identity is missing", () => {
  const targeted = createPendingQuery("question", "exa", 4);
  assert.equal(pendingMatchesWindow(targeted, 4), true);
  assert.equal(pendingMatchesWindow(targeted, 9), false);
  assert.equal(pendingMatchesWindow(targeted, null), true, "missing current window id falls back");

  const untargeted = createPendingQuery("question", "exa");
  assert.equal(pendingMatchesWindow(untargeted, 4), true);
  assert.equal(pendingMatchesWindow({ id: "legacy", query: "old" }, 9), true);
});
