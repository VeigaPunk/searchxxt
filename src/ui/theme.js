// Appearance: "system" (default), "light" or "dark".
//
// Loaded as a classic, blocking <script src="ui/theme.js"></script> in the <head> of every
// extension page, before the stylesheets paint, so a stored choice never flashes the other
// theme. The choice lives in this origin's localStorage: reading it is synchronous, and the
// `storage` event carries a change to every other open extension page (the side panel follows
// the options page live). It is a display preference only; nothing here leaves the browser.
(() => {
  const KEY = "search.theme";
  const MODES = ["system", "light", "dark"];
  const root = document.documentElement;
  const listeners = new Set();

  function read() {
    try {
      const stored = localStorage.getItem(KEY);
      return MODES.includes(stored) ? stored : "system";
    } catch {
      return "system";
    }
  }

  function apply(mode) {
    if (mode === "system") delete root.dataset.theme;
    else root.dataset.theme = mode;
  }

  /** Stores and applies a mode; returns the mode now in effect. */
  function set(mode) {
    const next = MODES.includes(mode) ? mode : "system";
    try {
      if (next === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // Storage can be unavailable (private windows on some browsers); the choice still
      // applies to this page.
    }
    apply(next);
    for (const listener of listeners) listener(next);
    return next;
  }

  /** Calls `listener(mode)` when the choice changes here or in another page. */
  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  addEventListener("storage", (event) => {
    if (event.key !== KEY && event.key !== null) return;
    const mode = read();
    apply(mode);
    for (const listener of listeners) listener(mode);
  });

  apply(read());
  globalThis.searchTheme = Object.freeze({ MODES, get: read, set, subscribe });
})();
