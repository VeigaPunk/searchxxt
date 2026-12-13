// Classic content script: it runs in every frame, so it must not use import/export.
// It reports the page's selection; the background owns the context-menu decision.
//
// Only text the reader can actually see becomes part of the question. A page can
// put hidden text inside a selected range (`display:none`, `visibility:hidden`,
// `opacity:0`, `aria-hidden`, an `sr-only` clip, zero font size, a
// `content-visibility` skip), and that text must not travel to a provider. The
// walk is bounded: the report is capped at MAX_LENGTH characters and stops there.

(() => {
  const MAX_LENGTH = 1000;
  // Nodes one report may visit. A normal selection needs dozens; the cap keeps
  // a page with overwhelmingly hidden text from stalling the tab.
  const MAX_NODES = 8000;
  const DEBOUNCE_MS = 30;
  const TEXT_NODE = 3;
  const ELEMENT_NODE = 1;
  const DOCUMENT_NODE = 9;
  const FRAGMENT_NODE = 11;
  // Soft hyphen, zero-width and bidi format characters: invisible, but copied
  // into the question and into whatever the panel echoes.
  const INVISIBLE_CHARACTERS =
    /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
  const WHITESPACE = /\s+/g;
  // Firefox exposes the promise-based `browser` namespace, Chromium `chrome`.
  const runtime = (globalThis.browser ?? globalThis.chrome).runtime;
  let timer = 0;

  function contextFor(target) {
    if (!(target instanceof Element)) return "document";
    if (target.closest("a")) return "link";
    if (target.closest("img")) return "image";
    return "document";
  }

  function clean(value) {
    return String(value ?? "")
      .replace(INVISIBLE_CHARACTERS, "")
      .replace(WHITESPACE, " ")
      .trim();
  }

  /**
   * The parent box, crossing a shadow root to its host. A selection can be
   * anchored inside a shadow tree, and a hidden host hides that text too.
   */
  function parentOf(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode?.();
    const host = root?.host;
    return host instanceof Element ? host : null;
  }

  function styleOf(element, state) {
    if (!element) return null;
    if (state.styles.has(element)) return state.styles.get(element);
    let style = null;
    try {
      const view = element.ownerDocument?.defaultView;
      if (view?.getComputedStyle) style = view.getComputedStyle(element);
    } catch {
      style = null;
    }
    state.styles.set(element, style);
    return style;
  }

  /** The engine's own visibility answer when the element exposes it. */
  function engineSaysVisible(element) {
    if (typeof element.checkVisibility !== "function") return null;
    try {
      return element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
        // Chromium before the CSSOM rename spells the same options this way.
        checkOpacity: true,
        checkVisibilityCSS: true,
      });
    } catch {
      return null;
    }
  }

  /**
   * A clip that leaves no painted area at all: `clip: rect(0,0,0,0)`, or
   * `clip-path: inset(50%)` (50% off every edge leaves nothing). These hide the
   * text regardless of the box's size or position.
   */
  function isFullyClipped(style) {
    if (!style) return false;
    const clip = typeof style.clip === "string" ? style.clip.trim() : "";
    if (/^rect\(\s*0(?:px)?[,\s]+0(?:px)?[,\s]+0(?:px)?[,\s]+0(?:px)?\s*\)$/.test(clip)) return true;
    const clipPath = typeof style.clipPath === "string" ? style.clipPath.replace(/\s+/g, "") : "";
    return clipPath === "inset(50%)";
  }

  /** `sr-only` / `visually-hidden`: a clipped or off-canvas box whose text is never painted. */
  function isClipped(style) {
    if (!style) return false;
    if (isFullyClipped(style)) return true;
    const position = style.position;
    if (position !== "absolute" && position !== "fixed") return false;
    // The classic off-screen technique: a normal-sized box parked far outside
    // the viewport. Values this extreme are not normal layout.
    const left = Number.parseFloat(style.left);
    const top = Number.parseFloat(style.top);
    if (left <= -1000 || top <= -1000) return true;
    const width = Number.parseFloat(style.width);
    const height = Number.parseFloat(style.height);
    if (!(width <= 1) || !(height <= 1)) return false;
    const clip = style.clip;
    if (typeof clip === "string" && clip !== "" && clip !== "auto") return true;
    const clipPath = style.clipPath;
    return typeof clipPath === "string" && clipPath !== "none" && clipPath !== "";
  }

  /**
   * The element whose box decides whether [element]'s text is painted.
   * `display: contents` has no box of its own, and Chromium answers
   * `checkVisibility()` for it with false even though its text is visible, so
   * climb to the nearest ancestor that does have a box.
   */
  function layoutElement(element, state) {
    let node = element;
    for (let depth = 0; node && depth < 64; depth += 1) {
      if (styleOf(node, state)?.display !== "contents") return node;
      node = parentOf(node);
    }
    return element;
  }

  function hiddenElement(element, state) {
    const parentStyle = styleOf(element, state);
    // A zero font size on the text's own box hides it even if a descendant
    // overrides the inherited value.
    if (parentStyle && Number.parseFloat(parentStyle.fontSize) === 0) return true;
    // `text-indent: -9999px` inside an overflow-hidden box pushes the text out
    // of the paint area; the indent is only checked on the text's own box
    // because a descendant may reset it.
    if (
      parentStyle &&
      parentStyle.overflow === "hidden" &&
      Number.parseFloat(parentStyle.textIndent) <= -1000
    ) {
      return true;
    }

    for (let node = element; node; node = parentOf(node)) {
      const style = node === element ? parentStyle : styleOf(node, state);
      if (style) {
        if (style.display === "none") return true;
        // An ancestor's opacity and clip cannot be overridden by a descendant.
        // Neither applies to a `display: contents` element, which has no box.
        const boxed = isBox(style);
        if (boxed && Number.parseFloat(style.opacity) === 0) return true;
        if (boxed && isClipped(style)) return true;
        if (boxed && style.contentVisibility === "hidden") return true;
        // A zero-height/zero-width box with overflow clipped paints nothing.
        if (
          boxed &&
          style.overflow === "hidden" &&
          (Number.parseFloat(style.height) === 0 || Number.parseFloat(style.width) === 0)
        ) {
          return true;
        }
      }
      if (node.getAttribute?.("aria-hidden") === "true") return true;
      if (node.hasAttribute?.("inert") || node.inert === true) return true;
    }

    const engine = engineSaysVisible(layoutElement(element, state));
    if (engine !== null) return !engine;
    // Older engines (Firefox before 125) have no checkVisibility: walk the
    // ancestors for the inheritable properties instead.
    for (let node = element; node; node = parentOf(node)) {
      const style = node === element ? parentStyle : styleOf(node, state);
      if (!style || !isBox(style)) continue;
      if (style.display === "none") return true;
      if (style.visibility === "hidden" || style.visibility === "collapse") return true;
      if (style.contentVisibility === "hidden") return true;
    }
    return false;
  }

  function isBox(style) {
    return style.display !== "contents";
  }

  /**
   * Whether the text node's content is rendered. Cached per parent: a paragraph
   * with many inline spans asks about the same ancestors once.
   */
  function isHidden(textNode, state) {
    const parent = textNode.parentElement;
    if (!parent) return false;
    if (state.hidden.has(parent)) return state.hidden.get(parent);
    const hidden = hiddenElement(parent, state);
    state.hidden.set(parent, hidden);
    return hidden;
  }

  /** The nearest block container, so text in two paragraphs does not fuse. */
  function blockOf(element, state) {
    if (!element) return null;
    for (let node = element; node; node = parentOf(node)) {
      const display = styleOf(node, state)?.display ?? "";
      if (!display.startsWith("inline") && display !== "contents") return node;
    }
    return element;
  }

  /** True when a `<br>` sits immediately before [node] in document order. */
  function hasLineBreakBefore(node) {
    for (let current = node; current; current = current.parentNode) {
      const previous = current.previousSibling;
      if (previous) return previous.nodeType === ELEMENT_NODE && previous.nodeName.toUpperCase() === "BR";
    }
    return false;
  }

  function appendSegment(state, raw, node) {
    if (!raw) return;
    const remaining = MAX_LENGTH - state.total;
    if (remaining <= 0) return;
    // Slice before copying: a selected 1 MB text node must not be copied whole
    // just because the report keeps its first 1000 characters.
    const piece = raw.length > remaining ? raw.slice(0, remaining) : raw;
    const block = blockOf(node.parentElement, state);
    if (state.parts.length > 0 && (block !== state.lastBlock || hasLineBreakBefore(node))) {
      state.parts.push("\n");
    }
    state.lastBlock = block;
    state.parts.push(piece);
    state.total += piece.length;
  }

  /** Returns true once enough text has been collected to stop the walk. */
  function walk(node, range, state) {
    if (!node || state.total >= MAX_LENGTH || state.budget <= 0) return true;
    // Hidden text never adds to the length total, so an adversarial page could
    // otherwise make one selectionchange walk an arbitrarily large DOM.
    state.budget -= 1;
    if (node.nodeType === TEXT_NODE) {
      if (!range.intersectsNode(node)) return false;
      const value = node.nodeValue ?? "";
      let start = 0;
      let end = value.length;
      if (node === range.startContainer) start = Math.max(start, range.startOffset);
      if (node === range.endContainer) end = Math.min(end, range.endOffset);
      if (end <= start) return false;
      if (!isHidden(node, state)) appendSegment(state, value.slice(start, end), node);
      return state.total >= MAX_LENGTH;
    }
    if (node.nodeType !== ELEMENT_NODE && node.nodeType !== DOCUMENT_NODE && node.nodeType !== FRAGMENT_NODE) {
      return false;
    }
    if (node.nodeType === ELEMENT_NODE && !range.intersectsNode(node)) return false;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (walk(child, range, state)) return true;
    }
    return false;
  }

  function collect(selection) {
    const state = {
      parts: [],
      total: 0,
      budget: MAX_NODES,
      lastBlock: null,
      styles: new Map(),
      hidden: new Map(),
    };
    for (let index = 0; index < selection.rangeCount; index += 1) {
      const range = selection.getRangeAt(index);
      if (!range || range.collapsed) continue;
      walk(range.commonAncestorContainer, range, state);
      if (state.total >= MAX_LENGTH) break;
    }
    return clean(state.parts.join("")).slice(0, MAX_LENGTH);
  }

  function selectedText() {
    const selection = window.getSelection?.();
    if (!selection || selection.rangeCount === 0) return "";
    try {
      return collect(selection);
    } catch {
      // If the walk fails there is no way to prove which characters are
      // visible, so report nothing rather than the unfiltered raw text: an
      // empty report only hides the menu, while a raw one could send hidden
      // page text to a provider.
      return "";
    }
  }

  function report(context) {
    const text = selectedText().slice(0, MAX_LENGTH);
    try {
      Promise.resolve(runtime.sendMessage({ type: "selection", text, context })).catch(() => {});
    } catch {
      // The extension was reloaded, so this page's script has no runtime anymore.
    }
  }

  // The Safari toolbar popup asks the active tab's top frame for its selection
  // (iOS has no context menu); the type matches SELECTION_REQUEST in
  // src/lib/browser-api.js. The reply is the same cleaned, visible-only text.
  runtime.onMessage?.addListener((message, sender, sendResponse) => {
    if (message?.type !== "selection-request" || window !== window.top) return;
    sendResponse({ text: selectedText().slice(0, MAX_LENGTH) });
  });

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
