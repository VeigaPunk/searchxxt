import {
  EVENT,
  NO_PROVIDER_MESSAGE,
  SearchError,
  isAbort,
} from "./lib/contract.js";
import {
  SETTINGS_KEY,
  createSettingsStore,
  effectiveProvider,
  normalizeSettings,
} from "./lib/storage.js";
import { TAB_HASH, api } from "./lib/browser-api.js";
import { PENDING_QUERY_KEY } from "./lib/session.js";
import { providerLabel, providerModule } from "./providers/index.js";
import { renderAnswer } from "./lib/render.js";
import { sanitizeDetail } from "./lib/errors.js";
import { presentSource } from "./lib/sources.js";

/** Local placeholder shown when a provider's favicon cannot be loaded. */
const FAVICON_PLACEHOLDER = "src/assets/favicon-placeholder.svg";

const store = createSettingsStore(api.storage.local);

/**
 * Safari shows this page as the toolbar popup: a popover on macOS and iPadOS,
 * a sheet on iPhone. The same page opened in a tab (a context-menu click where
 * the popup cannot be opened) carries TAB_HASH and lays out as a page.
 */
const inPopup = api.hasPopup && location.hash !== TAB_HASH;
if (inPopup) document.documentElement.dataset.surface = "popup";

const elements = {
  form: document.getElementById("ask-form"),
  query: document.getElementById("query"),
  ask: document.getElementById("ask"),
  stop: document.getElementById("stop"),
  status: document.getElementById("status"),
  provider: document.getElementById("provider"),
  question: document.getElementById("question"),
  answer: document.getElementById("answer"),
  sourcesSection: document.getElementById("sources-section"),
  sources: document.getElementById("sources"),
  notice: document.getElementById("error"),
  noticeMessage: document.getElementById("error-message"),
  noticeSettings: document.getElementById("error-settings"),
  // Present once the release slice's markup lands; null-safe until then.
  noticeRetry: document.getElementById("error-retry"),
  empty: document.getElementById("empty-state"),
  emptyHow: document.getElementById("empty-how"),
};

// Without a context menu (Safari on iOS and iPadOS) the selection reaches the
// question through the toolbar button instead.
if (!api.hasMenus && inPopup && elements.emptyHow) {
  elements.emptyHow.textContent =
    "Type a question above, or highlight text on the page first, then open Search from the toolbar: the selection is filled in for you.";
}

let settings = { keys: {}, defaultProvider: null };
let markdown = "";
let sources = [];
let activeRun = null;
let noticeKind = null;
let lastQuery = "";

const handledPending = new Set();

function resolveRunner(preferredId) {
  if (preferredId && settings.keys[preferredId]) {
    const module = providerModule(preferredId);
    if (module) return { id: preferredId, module, apiKey: settings.keys[preferredId] };
  }
  const fallback = effectiveProvider(settings);
  const module = providerModule(fallback);
  return module ? { id: fallback, module, apiKey: settings.keys[fallback] } : null;
}

function updateProviderLabel() {
  elements.provider.textContent = providerLabel(effectiveProvider(settings));
}

function syncControls() {
  const running = Boolean(activeRun);
  const usable = Boolean(effectiveProvider(settings));
  elements.stop.hidden = !running;
  elements.query.disabled = running || !usable;
  elements.ask.disabled = running || !usable;
}

function showNotice(message, options = {}) {
  noticeKind = options.kind ?? "error";
  elements.noticeMessage.textContent = String(message);
  elements.noticeSettings.hidden = !options.settings;
  if (elements.noticeRetry) elements.noticeRetry.hidden = !options.retry;
  elements.notice.hidden = false;
}

function hideNotice() {
  noticeKind = null;
  elements.notice.hidden = true;
  elements.noticeMessage.textContent = "";
  elements.noticeSettings.hidden = true;
  if (elements.noticeRetry) elements.noticeRetry.hidden = true;
}

function showConfigNotice() {
  showNotice(NO_PROVIDER_MESSAGE, { settings: true, kind: "config" });
}

function syncAvailability() {
  if (!effectiveProvider(settings)) {
    if (!activeRun) showConfigNotice();
    return;
  }
  if (noticeKind === "config") hideNotice();
}

function renderAnswerNow() {
  renderAnswer(elements.answer, markdown, sources);
}

function faviconPlaceholderUrl() {
  try {
    return api.runtime.getURL(FAVICON_PLACEHOLDER);
  } catch {
    return FAVICON_PLACEHOLDER;
  }
}

function renderSources() {
  const fragment = document.createDocumentFragment();
  const placeholder = faviconPlaceholderUrl();
  sources.forEach((source, index) => {
    const shown = presentSource(source);
    const item = document.createElement("li");
    item.id = `source-${index + 1}`;

    const number = document.createElement("span");
    number.className = "source-number";
    number.textContent = String(index + 1);
    item.append(number);

    if (shown.favicon) {
      const favicon = document.createElement("img");
      favicon.className = "source-favicon";
      favicon.src = shown.favicon;
      favicon.alt = "";
      favicon.referrerPolicy = "no-referrer";
      favicon.loading = "lazy";
      favicon.decoding = "async";
      // A broken or blocked favicon becomes the extension's own placeholder,
      // never a second fetch of the provider's URL.
      favicon.addEventListener(
        "error",
        () => {
          if (favicon.src !== placeholder) favicon.src = placeholder;
        },
        { once: true },
      );
      item.append(favicon);
    }

    const text = document.createElement("div");
    text.className = "source-text";

    const title = document.createElement(shown.url ? "a" : "span");
    title.className = "source-title";
    title.textContent = shown.title;
    if (shown.url) {
      title.href = shown.url;
      title.target = "_blank";
      title.rel = "noopener noreferrer";
      title.referrerPolicy = "no-referrer";
    }

    const domain = document.createElement("span");
    domain.className = "source-domain";
    domain.textContent = shown.host;

    text.append(title, domain);
    item.append(text);
    fragment.append(item);
  });
  elements.sources.replaceChildren(fragment);
  elements.sourcesSection.hidden = sources.length === 0;
}

/** An answer larger than this is refused rather than re-parsed on every delta. */
const MAX_ANSWER_CHARS = 400_000;

let renderQueued = false;

/** One re-parse per frame: a stream can deliver hundreds of deltas a second. */
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderAnswerNow();
  });
}

/** Renders now, for when the run ends and a queued frame may never arrive. */
function flushRender() {
  renderQueued = false;
  renderAnswerNow();
}

function handleEvent(event) {
  if (!event || typeof event.type !== "string") return;
  if (event.type === EVENT.STATUS) {
    // A provider chooses this line (it may quote the search query); keep it plain text.
    elements.status.textContent = sanitizeDetail(event.message, { max: 200 });
    return;
  }
  if (event.type === EVENT.TEXT) {
    markdown += String(event.text ?? "");
    if (markdown.length > MAX_ANSWER_CHARS) {
      stopActiveRun();
      showNotice("That answer is too long to show here.");
      return;
    }
    scheduleRender();
    return;
  }
  if (event.type === EVENT.SOURCES) {
    sources = Array.isArray(event.sources) ? event.sources : [];
    renderSources();
    scheduleRender();
  }
}

function setBusy(busy) {
  elements.answer.setAttribute("aria-busy", busy ? "true" : "false");
}

function stopActiveRun() {
  const controller = activeRun;
  if (!controller) return;
  activeRun = null;
  controller.abort();
  elements.status.textContent = "Stopped.";
  setBusy(false);
  syncControls();
}

async function startAsk(query, runner) {
  if (!runner) {
    showConfigNotice();
    return;
  }
  if (activeRun) stopActiveRun();

  lastQuery = query;
  markdown = "";
  sources = [];
  elements.answer.replaceChildren();
  renderSources();
  if (elements.empty) elements.empty.hidden = true;
  elements.question.textContent = query;
  elements.question.hidden = false;
  elements.status.textContent = "";
  elements.query.value = "";
  hideNotice();

  const controller = new AbortController();
  activeRun = controller;
  setBusy(true);
  syncControls();

  try {
    await runner.module.streamAsk({
      query,
      apiKey: runner.apiKey,
      signal: controller.signal,
      onEvent: (event) => {
        if (activeRun !== controller) return;
        handleEvent(event);
      },
    });
    flushRender();
    if (activeRun === controller) elements.status.textContent = "";
  } catch (error) {
    if (activeRun !== controller) return;
    if (isAbort(error) || controller.signal.aborted) {
      elements.status.textContent = "Stopped.";
      return;
    }
    elements.status.textContent = "";
    const failure =
      error instanceof SearchError
        ? error
        : new SearchError("unknown", error?.message || "Something went wrong. Try again.");
    const needsSettings = failure.kind === "unauthorized" || failure.kind === "out_of_credits";
    // Auth and credit failures need a settings change, not a retry; the rest
    // (network, server, rate limit, unknown) are worth retrying in place.
    // A provider's SearchError is already sanitized; an exception the provider
    // did not shape is not, so only that path needs the key redacted.
    const message =
      error instanceof SearchError
        ? sanitizeDetail(failure.message, { max: 400 })
        : sanitizeDetail(failure.message, { max: 400, secrets: [runner.apiKey] });
    showNotice(message || "Something went wrong. Try again.", {
      settings: needsSettings,
      retry: !needsSettings,
    });
  } finally {
    if (activeRun === controller) {
      activeRun = null;
      setBusy(false);
      syncControls();
      syncAvailability();
    }
  }
}

async function submitQuestion(raw) {
  const query = String(raw ?? "").trim();
  if (!query) return;
  const runner = resolveRunner(effectiveProvider(settings));
  if (!runner) {
    showConfigNotice();
    return;
  }
  await startAsk(query, runner);
}

function applySettings(value) {
  settings = normalizeSettings(value);
  updateProviderLabel();
  syncControls();
  syncAvailability();
}

async function clearPending() {
  await api.storage.session.remove(PENDING_QUERY_KEY);
}

async function acceptPending(pending) {
  if (!pending || typeof pending !== "object") return;
  const id = pending.id;
  if (typeof id !== "string" || !id || handledPending.has(id)) return;
  handledPending.add(id);

  try {
    await ready;
  } catch {
    // Settings failed to load; the default empty settings report the missing key below.
  }

  const query = String(pending.query ?? "").trim();
  await clearPending();
  if (!query) return;

  const runner = resolveRunner(pending.provider);
  if (!runner) {
    elements.query.value = query;
    showConfigNotice();
    syncControls();
    return;
  }
  await startAsk(query, runner);
}

elements.form.addEventListener("submit", (event) => {
  event.preventDefault();
  void submitQuestion(elements.query.value);
});

elements.stop.addEventListener("click", stopActiveRun);

elements.noticeRetry?.addEventListener("click", () => {
  if (!activeRun && lastQuery) void submitQuestion(lastQuery);
});

// Escape cancels an in-flight stream, matching the Stop button.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && activeRun) {
    event.preventDefault();
    stopActiveRun();
  }
});

elements.noticeSettings.addEventListener("click", () => {
  void api.runtime.openOptionsPage().finally(() => {
    // The options page opens in a tab; a popup left on top of it would hide it.
    if (inPopup) window.close();
  });
});

/** Puts the page's current selection in the ask bar, for the user to send. */
async function prefillFromSelection() {
  if (!inPopup || activeRun || elements.query.value) return;
  const text = (await api.activeSelection()).trim();
  if (!text || activeRun || elements.query.value) return;
  elements.query.value = text;
  if (!elements.query.disabled) elements.query.focus();
}

api.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && Object.hasOwn(changes, SETTINGS_KEY)) {
    applySettings(changes[SETTINGS_KEY].newValue);
  }
  if (areaName === "session" && Object.hasOwn(changes, PENDING_QUERY_KEY)) {
    void acceptPending(changes[PENDING_QUERY_KEY].newValue);
  }
});

const ready = (async () => {
  applySettings(await store.load());
})();

void ready
  .then(async () => {
    const stored = await api.storage.session.get(PENDING_QUERY_KEY);
    await acceptPending(stored?.[PENDING_QUERY_KEY]);
    await prefillFromSelection();
  })
  .catch((error) => {
    showNotice(error?.message || "Something went wrong. Try again.");
  });
