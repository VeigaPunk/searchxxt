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
import { api } from "./lib/browser-api.js";
import { PENDING_QUERY_KEY } from "./lib/session.js";
import { providerLabel, providerModule } from "./providers/index.js";
import { answerPlainText, renderAnswer } from "./lib/render.js";
import { sanitizeDetail } from "./lib/errors.js";
import { presentSource } from "./lib/sources.js";

/** Local placeholder shown when a source has no favicon or it cannot be loaded. */
const FAVICON_PLACEHOLDER = "src/assets/favicon-placeholder.svg";

/** How long a targeted source row and the copy confirmation stay highlighted. */
const FLASH_MS = 1600;

const store = createSettingsStore(api.storage.local);

const elements = {
  topbar: document.getElementById("topbar"),
  form: document.getElementById("ask-form"),
  query: document.getElementById("query"),
  ask: document.getElementById("ask"),
  stop: document.getElementById("stop"),
  status: document.getElementById("status"),
  provider: document.getElementById("provider"),
  providerMark: document.getElementById("provider-mark"),
  openSettings: document.getElementById("open-settings"),
  turn: document.getElementById("turn"),
  question: document.getElementById("question"),
  skeleton: document.getElementById("answer-skeleton"),
  answer: document.getElementById("answer"),
  stoppedNote: document.getElementById("stopped-note"),
  stoppedRetry: document.getElementById("stopped-retry"),
  meta: document.getElementById("answer-meta"),
  credit: document.getElementById("answer-credit"),
  copy: document.getElementById("copy-answer"),
  sourcesSection: document.getElementById("sources-section"),
  sourcesCount: document.getElementById("sources-count"),
  sources: document.getElementById("sources"),
  notice: document.getElementById("error"),
  noticeMessage: document.getElementById("error-message"),
  noticeSettings: document.getElementById("error-settings"),
  noticeRetry: document.getElementById("error-retry"),
  empty: document.getElementById("empty-state"),
};

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

let settings = { keys: {}, defaultProvider: null };
let markdown = "";
let sources = [];
let activeRun = null;
/** The most recent run, kept after it ends so a superseded run never touches the UI. */
let latestRun = null;
let runProvider = null;
let noticeKind = null;
let lastQuery = "";
let statusTimer = 0;
let copyTimer = 0;
let targetTimer = 0;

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
  const id = effectiveProvider(settings);
  const label = providerLabel(id);
  elements.provider.textContent = id ? label : "No provider";
  elements.providerMark.textContent = id ? label.charAt(0) : "";
  elements.providerMark.hidden = !id;
}

/**
 * The status line above the composer. `busy` adds the activity dot; `quiet` keeps the
 * text for assistive technology when the thread already shows the state.
 */
function setStatus(text, { busy = false, quiet = false } = {}) {
  clearTimeout(statusTimer);
  elements.status.textContent = text;
  elements.status.classList.toggle("is-busy", busy && Boolean(text));
  elements.status.classList.toggle("is-quiet", quiet);
}

function syncControls() {
  const running = Boolean(activeRun);
  const usable = Boolean(effectiveProvider(settings));
  const askHadFocus = document.activeElement === elements.ask;
  const stopHadFocus = document.activeElement === elements.stop;
  elements.stop.hidden = !running;
  elements.ask.hidden = running;
  elements.ask.disabled = running || !usable;
  elements.query.disabled = !usable;
  elements.query.placeholder = usable ? "Ask anything" : "Add a key in settings";
  document.body.classList.toggle("is-unconfigured", !usable && elements.turn.hidden);
  // Send and Stop share one slot; keep keyboard focus in it as it swaps.
  if (running && askHadFocus) elements.stop.focus();
  if (!running && stopHadFocus) (usable ? elements.ask : elements.query).focus();
}

function showNotice(message, options = {}) {
  noticeKind = options.kind ?? "error";
  elements.notice.classList.toggle("is-info", noticeKind === "config");
  elements.noticeMessage.textContent = String(message);
  elements.noticeSettings.hidden = !options.settings;
  elements.noticeRetry.hidden = !options.retry;
  elements.notice.hidden = false;
}

function hideNotice() {
  noticeKind = null;
  elements.notice.hidden = true;
  elements.notice.classList.remove("is-info");
  elements.noticeMessage.textContent = "";
  elements.noticeSettings.hidden = true;
  elements.noticeRetry.hidden = true;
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

function scrollBehavior() {
  return reducedMotion.matches ? "auto" : "smooth";
}

/** True when the reader is at (or within a line of) the end of the thread. */
function atBottom() {
  const page = document.scrollingElement;
  return page.scrollHeight - page.scrollTop - page.clientHeight < 32;
}

function syncScrolled() {
  elements.topbar.classList.toggle("is-scrolled", window.scrollY > 0);
}

/** A citation pill moves to its source row and flashes it. */
function revealSource(number) {
  const row = document.getElementById(`source-${number}`);
  if (!row) return;
  clearTimeout(targetTimer);
  for (const other of elements.sources.querySelectorAll(".is-targeted")) other.classList.remove("is-targeted");
  row.classList.add("is-targeted");
  // Centred, so neither the header nor the docked composer can cover it.
  row.scrollIntoView({ block: "center", behavior: scrollBehavior() });
  row.querySelector("a")?.focus({ preventScroll: true });
  targetTimer = setTimeout(() => row.classList.remove("is-targeted"), FLASH_MS);
}

function renderAnswerNow() {
  const pinned = Boolean(activeRun) && atBottom();
  renderAnswer(elements.answer, markdown, sources, {
    onCitation: revealSource,
    hideMissingCitations: !activeRun,
  });
  elements.skeleton.hidden = !activeRun || markdown.length > 0;
  // Follow the stream only for a reader already at the end; never pull someone back down.
  if (pinned) window.scrollTo({ top: document.scrollingElement.scrollHeight });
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
    item.className = "source";
    item.id = `source-${index + 1}`;

    const number = document.createElement("span");
    number.className = "source-number";
    number.textContent = String(index + 1);

    const body = document.createElement("div");
    body.className = "source-body";

    if (shown.host) {
      const site = document.createElement("span");
      site.className = "source-site";
      const favicon = document.createElement("img");
      favicon.className = "source-favicon";
      favicon.alt = "";
      favicon.width = 16;
      favicon.height = 16;
      favicon.referrerPolicy = "no-referrer";
      favicon.loading = "lazy";
      favicon.decoding = "async";
      favicon.src = shown.favicon ?? placeholder;
      // A broken or blocked favicon becomes the extension's own placeholder,
      // never a second fetch of the provider's URL.
      favicon.addEventListener(
        "error",
        () => {
          if (favicon.src !== placeholder) favicon.src = placeholder;
        },
        { once: true },
      );
      const domain = document.createElement("span");
      domain.className = "source-domain";
      domain.textContent = shown.host;
      site.append(favicon, domain);
      body.append(site);
    }

    const title = document.createElement(shown.url ? "a" : "span");
    title.className = "source-title";
    title.textContent = shown.title;
    if (shown.url) {
      title.href = shown.url;
      title.target = "_blank";
      title.rel = "noopener noreferrer";
      title.referrerPolicy = "no-referrer";
    }
    body.append(title);

    item.append(number, body);
    fragment.append(item);
  });
  elements.sources.replaceChildren(fragment);
  elements.sourcesCount.textContent = String(sources.length);
  elements.sourcesSection.hidden = sources.length === 0;
}

/** Provider and source count under a finished answer, beside Copy. */
function showAnswerMeta() {
  const label = providerLabel(runProvider);
  const count = sources.length;
  const parts = runProvider ? [label] : [];
  if (count > 0) parts.push(`${count} ${count === 1 ? "source" : "sources"}`);
  elements.credit.textContent = parts.join(" · ");
  elements.meta.hidden = markdown.trim().length === 0;
}

async function copyAnswer() {
  clearTimeout(copyTimer);
  try {
    await navigator.clipboard.writeText(answerPlainText(markdown, sources));
  } catch {
    setStatus("Could not copy the answer.");
    statusTimer = setTimeout(() => setStatus(""), FLASH_MS * 2);
    return;
  }
  elements.copy.classList.add("is-done");
  setStatus("Answer copied.");
  copyTimer = setTimeout(() => elements.copy.classList.remove("is-done"), FLASH_MS);
  statusTimer = setTimeout(() => setStatus(""), FLASH_MS);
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
    setStatus(sanitizeDetail(event.message, { max: 200 }), { busy: true });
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
  flushRender();
  setStatus("Stopped.", { quiet: true });
  elements.stoppedNote.hidden = false;
  setBusy(false);
  syncControls();
}

function resetTurn(query) {
  markdown = "";
  sources = [];
  clearTimeout(copyTimer);
  elements.copy.classList.remove("is-done");
  elements.answer.replaceChildren();
  renderSources();
  elements.meta.hidden = true;
  elements.stoppedNote.hidden = true;
  elements.empty.hidden = true;
  elements.turn.hidden = false;
  elements.question.textContent = query;
  elements.skeleton.hidden = false;
  window.scrollTo({ top: 0 });
}

async function startAsk(query, runner) {
  if (!runner) {
    showConfigNotice();
    return;
  }
  if (activeRun) stopActiveRun();

  lastQuery = query;
  runProvider = runner.id;
  resetTurn(query);
  elements.query.value = "";
  fitQuery();
  hideNotice();
  setStatus(`Asking ${providerLabel(runner.id)}…`, { busy: true });

  const controller = new AbortController();
  activeRun = controller;
  latestRun = controller;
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
    if (activeRun === controller) {
      activeRun = null;
      flushRender();
      setStatus("");
      showAnswerMeta();
    }
  } catch (error) {
    if (activeRun !== controller) return;
    activeRun = null;
    flushRender();
    if (isAbort(error) || controller.signal.aborted) {
      setStatus("Stopped.", { quiet: true });
      elements.stoppedNote.hidden = false;
      return;
    }
    setStatus("");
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
    if (latestRun === controller) {
      if (activeRun === controller) activeRun = null;
      elements.skeleton.hidden = true;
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
    fitQuery();
    showConfigNotice();
    syncControls();
    return;
  }
  await startAsk(query, runner);
}

/** The field grows with its text up to the CSS max-height (about six lines), then scrolls. */
function fitQuery() {
  const field = elements.query;
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight}px`;
}

function openSettings() {
  void api.runtime.openOptionsPage();
}

elements.form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (activeRun) return;
  void submitQuestion(elements.query.value);
});

elements.query.addEventListener("input", fitQuery);

// Enter sends and Shift+Enter starts a new line; an IME composition never sends.
elements.query.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!activeRun) elements.form.requestSubmit();
});

// The whole composer surface is the field's target; the buttons keep their own clicks.
elements.form.addEventListener("click", (event) => {
  if (event.target === elements.form && !elements.query.disabled) elements.query.focus();
});

elements.stop.addEventListener("click", stopActiveRun);

const retry = () => {
  if (!activeRun && lastQuery) void submitQuestion(lastQuery);
};
elements.noticeRetry.addEventListener("click", retry);
elements.stoppedRetry.addEventListener("click", retry);

elements.copy.addEventListener("click", () => void copyAnswer());

// Escape cancels an in-flight stream, matching the Stop button.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && activeRun) {
    event.preventDefault();
    stopActiveRun();
  }
});

elements.noticeSettings.addEventListener("click", openSettings);
elements.openSettings.addEventListener("click", openSettings);

window.addEventListener("scroll", syncScrolled, { passive: true });
window.addEventListener("resize", fitQuery, { passive: true });
syncScrolled();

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
    // Ready to type on open; a touch screen keeps its keyboard down until asked.
    if (!activeRun && !elements.query.disabled && window.matchMedia("(pointer: fine)").matches) {
      elements.query.focus({ preventScroll: true });
    }
  })
  .catch((error) => {
    showNotice(error?.message || "Something went wrong. Try again.");
  });
