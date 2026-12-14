import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../src/ui/theme.js", import.meta.url), "utf8");

/** Runs ui/theme.js against a stub page: localStorage, <html>'s dataset and window events. */
function loadTheme(stored) {
  const store = new Map(stored === undefined ? [] : [["search.theme", stored]]);
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const dataset = {};
  const handlers = [];
  const context = {
    localStorage,
    document: { documentElement: { dataset } },
    addEventListener: (type, handler) => {
      if (type === "storage") handlers.push(handler);
    },
  };
  context.globalThis = context;
  vm.runInNewContext(SOURCE, context);
  const fire = (key, value) => {
    if (value === undefined) store.delete(key);
    else store.set(key, value);
    for (const handler of handlers) handler({ key });
  };
  return { theme: context.searchTheme, store, dataset, fire };
}

test("a stored choice applies before first paint", () => {
  const { theme, dataset } = loadTheme("dark");
  assert.equal(theme.get(), "dark");
  assert.equal(dataset.theme, "dark");
});

test("an invalid stored value reads as system and sets no theme", () => {
  const { theme, dataset } = loadTheme("purple");
  assert.equal(theme.get(), "system");
  assert.equal(dataset.theme, undefined);
});

test("set stores light and dark, and system removes the key", () => {
  const { theme, store, dataset } = loadTheme();
  assert.equal(theme.set("light"), "light");
  assert.equal(store.get("search.theme"), "light");
  assert.equal(dataset.theme, "light");
  assert.equal(theme.set("system"), "system");
  assert.equal(store.has("search.theme"), false);
  assert.equal(dataset.theme, undefined);
  assert.equal(theme.set("bogus"), "system");
});

test("a change from another page applies and reaches subscribers", () => {
  const { theme, dataset, fire } = loadTheme();
  const seen = [];
  theme.subscribe((mode) => seen.push(mode));
  fire("search.theme", "dark");
  assert.equal(dataset.theme, "dark");
  assert.deepEqual(seen, ["dark"]);
});

test("a storage event for another key is ignored", () => {
  const { theme, dataset, fire } = loadTheme("light");
  const seen = [];
  theme.subscribe((mode) => seen.push(mode));
  fire("search.other", "dark");
  assert.equal(dataset.theme, "light");
  assert.deepEqual(seen, []);
});
