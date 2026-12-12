import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_MIN_SELECTION,
  SETTINGS_KEY,
  configuredProviders,
  createSettingsStore,
  defaultSettings,
  effectiveProvider,
  menuTitle,
  normalizeSettings,
} from "../src/lib/storage.js";

function createArea(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    async get(key) {
      return data.has(key) ? { [key]: structuredClone(data.get(key)) } : {};
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) data.set(key, structuredClone(value));
    },
  };
}

test("defaultSettings has the canonical shape", () => {
  assert.deepEqual(defaultSettings(), {
    keys: {},
    defaultProvider: null,
    minSelectionLength: 9,
  });
});

test("normalizeSettings fills defaults for undefined", () => {
  assert.deepEqual(normalizeSettings(undefined), defaultSettings());
});

test("normalizeSettings ignores junk instead of throwing", () => {
  assert.deepEqual(normalizeSettings({ keys: 5 }), defaultSettings());
  assert.deepEqual(normalizeSettings({ keys: null }), defaultSettings());
});

test("normalizeSettings trims keys, drops blank and non-string keys", () => {
  const settings = normalizeSettings({
    keys: { exa: "  exa-key\t", parallel: "   ", brave: 7 },
  });

  assert.deepEqual(settings.keys, { exa: "exa-key" });
});

test("normalizeSettings keeps a default provider that has a key", () => {
  const settings = normalizeSettings({
    keys: { parallel: "parallel-key" },
    defaultProvider: "parallel",
  });

  assert.equal(settings.defaultProvider, "parallel");
});

test("normalizeSettings drops a default provider without a key", () => {
  assert.equal(normalizeSettings({ keys: {}, defaultProvider: "exa" }).defaultProvider, null);
  assert.equal(
    normalizeSettings({ keys: { parallel: "parallel-key" }, defaultProvider: "exa" }).defaultProvider,
    null,
  );
  assert.equal(
    normalizeSettings({ keys: { exa: "exa-key" }, defaultProvider: "nope" }).defaultProvider,
    null,
  );
});

const MINIMUM_CASES = [
  [0, 1],
  [-4, 1],
  [1, 1],
  [9, 9],
  ["12", 12],
  [12.9, 12],
  ["abc", DEFAULT_MIN_SELECTION],
  [null, 1],
  [99999, 5000],
];

for (const [input, expected] of MINIMUM_CASES) {
  test(`normalizeSettings turns minSelectionLength ${JSON.stringify(input)} into ${expected}`, () => {
    assert.equal(normalizeSettings({ minSelectionLength: input }).minSelectionLength, expected);
  });
}

test("configuredProviders lists providers in display order", () => {
  const settings = normalizeSettings({
    keys: { brave: "brave-key", parallel: "", exa: "exa-key" },
  });

  assert.deepEqual(configuredProviders(settings), ["exa", "brave"]);
  assert.deepEqual(configuredProviders(defaultSettings()), []);
});

test("effectiveProvider is the configured default or null", () => {
  assert.equal(
    effectiveProvider(normalizeSettings({ keys: { exa: "exa-key" }, defaultProvider: "exa" })),
    "exa",
  );
  assert.equal(effectiveProvider(normalizeSettings({ keys: { exa: "exa-key" } })), null);
  assert.equal(
    effectiveProvider(
      normalizeSettings({ keys: { exa: "exa-key" }, defaultProvider: "parallel" }),
    ),
    null,
  );
});

test("menuTitle names the chosen provider", () => {
  assert.equal(menuTitle("exa"), "Search “%s” with Exa");
  assert.equal(menuTitle("parallel"), "Search “%s” with Parallel");
  assert.equal(menuTitle("brave"), "Search “%s” with Brave Search");
  assert.equal(menuTitle(null), "Search “%s”");
});

test("createSettingsStore round-trips a normalized save through load", async () => {
  const store = createSettingsStore(createArea());

  const saved = await store.save({
    keys: { exa: "  exa-key  ", parallel: "   " },
    defaultProvider: "exa",
    minSelectionLength: 12.9,
  });
  assert.deepEqual(saved, {
    keys: { exa: "exa-key" },
    defaultProvider: "exa",
    minSelectionLength: 12,
  });

  assert.deepEqual(await store.load(), saved);
});

test("createSettingsStore loads and normalizes what is already stored", async () => {
  const area = createArea({
    [SETTINGS_KEY]: {
      keys: { brave: "  brave-key ", parallel: "" },
      defaultProvider: "brave",
      minSelectionLength: 0,
    },
  });

  const loaded = await createSettingsStore(area).load();
  assert.deepEqual(loaded, {
    keys: { brave: "brave-key" },
    defaultProvider: "brave",
    minSelectionLength: 1,
  });
});

test("createSettingsStore does not bring back a saved default provider without a key", async () => {
  const store = createSettingsStore(createArea());

  const saved = await store.save({ keys: { exa: "   " }, defaultProvider: "exa" });
  assert.equal(saved.defaultProvider, null);
  assert.equal((await store.load()).defaultProvider, null);
});
