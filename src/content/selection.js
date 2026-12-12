// Classic content script: it runs in every frame, so it must not use import/export.
// It reports the page's selection; the background owns the context-menu decision.
(() => {
  const MAX_LENGTH = 1000;
  const DEBOUNCE_MS = 30;
  // Firefox exposes the promise-based `browser` namespace, Chromium `chrome`.
  const runtime = (globalThis.browser ?? globalThis.chrome).runtime;
  let timer = 0;

  function contextFor(target) {
    if (!(target instanceof Element)) return "document";
    if (target.closest("a")) return "link";
    if (target.closest("img")) return "image";
    return "document";
  }

  function report(context) {
    const text = (window.getSelection()?.toString() ?? "").slice(0, MAX_LENGTH);
    try {
      Promise.resolve(runtime.sendMessage({ type: "selection", text, context })).catch(() => {});
    } catch {
      // The extension was reloaded, so this page's script has no runtime anymore.
    }
  }

  document.addEventListener("selectionchange", () => {
    clearTimeout(timer);
    timer = setTimeout(() => report("document"), DEBOUNCE_MS);
  }, true);

  // Sent before the menu is built: this is the pre-warm for a right-click that
  // follows a selection quickly, and it also reports the target's context kind.
  document.addEventListener("contextmenu", (event) => {
    clearTimeout(timer);
    report(contextFor(event.target));
  }, true);
})();
