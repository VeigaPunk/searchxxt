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
import { PENDING_QUERY_KEY, pendingMatchesWindow } from "./lib/session.js";
import { providerLabel, providerModule } from "./providers/index.js";
import { answerPlainText, renderAnswer } from "./lib/render.js";
import { sanitizeDetail } from "./lib/errors.js";
import { presentSource } from "./lib/sources.js";

/** How long a targeted source row and the copy confirmation stay highlighted. */
const FLASH_MS = 1600;
/** How long a quiet announcement (copied, answer ready) stays in the status region. */
const ANNOUNCE_MS = 3000;
/** The composer's limit; the field's maxlength says the same. */
const MAX_QUERY_CHARS = 4000;
const QUERY_LIMIT_MESSAGE = "Questions are limited to 4,000 characters.";
/** An answer larger than this is cut there rather than re-parsed on every delta. */
const MAX_ANSWER_CHARS = 400_000;
const TOO_LONG_MESSAGE = "That answer is too long to show here, so it ends early.";

const store = createSettingsStore(api.storage.local);

const elements = {
  topbar: document.getElementById("topbar"),
  dock: document.getElementById("dock"),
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
const finePointer = window.matchMedia("(pointer: fine)");

let settings = { keys: {}, defaultProvider: null };
let markdown = "";
let sources = [];
let activeRun = null;
/** The most recent run, kept after it ends so a superseded run never touches the UI. */
let latestRun = null;
/** The provider of the latest run: the header names it while it answers, Retry reuses it. */
let runProvider = null;
let noticeKind = null;
/** The failure behind a failure notice, so a key change can clear it once settings update. */
let noticeFailure = null;
let lastQuery = "";
/** True once the current run has delivered answer text. */
let writing = false;
let statusTimer = 0;
let copyTimer = 0;
let targetTimer = 0;
let pointerInAnswer = false;
let renderQueued = false;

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
  // While a run answers, the header names the provider answering, not a new default.
  const id = activeRun ? runProvider : effectiveProvider(settings);
  const label = providerLabel(id);
  elements.provider.textContent = id ? label : "No provider";
  elements.providerMark.textContent = id ? label.charAt(0) : "";
  elements.providerMark.hidden = !id;
}

/**
 * The status line above the composer. `busy` adds the activity dot. `quiet` text is spoken
 * but not drawn, for a state the thread already shows. `fade` clears it after a while.
 */
function setStatus(text, { busy = false, quiet = false, fade = false } = {}) {
  clearTimeout(statusTimer);
  const value = String(text ?? "");
  if (!value) {
    elements.status.replaceChildren();
  } else if (quiet) {
    const spoken = document.createElement("span");
    spoken.className = "visually-hidden";
    spoken.textContent = value;
    elements.status.replaceChildren(spoken);
  } else {
    elements.status.textContent = value;
  }
  elements.status.classList.toggle("is-busy", busy && Boolean(value) && !quiet);
  elements.status.classList.toggle("has-text", Boolean(value) && !quiet);
  if (fade && value) statusTimer = setTimeout(() => setStatus(""), ANNOUNCE_MS);
}

/** True when the element cannot hold focus any more: disabled, hidden or gone. */
function lostFocus(element) {
  return (
    !element ||
    element === document.body ||
    !element.isConnected ||
    element.disabled ||
    element.closest("[hidden]") !== null
  );
}

/**
 * Moves focus to [target] when the reader had focus somewhere before a change ([previous])
 * and the element holding it now can no longer keep it, so focus never falls to <body>.
 */
function settleFocus(previous, target) {
  if (!previous || previous === document.body) return;
  if (!lostFocus(document.activeElement)) return;
  if (target && !lostFocus(target)) target.focus();
}

/** The control that matters once the page changes under the reader's focus. */
function focusFallback() {
  if (!elements.notice.hidden && !elements.noticeSettings.hidden) return elements.noticeSettings;
  if (activeRun) return elements.stop;
  if (!elements.query.disabled) return elements.query;
  return elements.openSettings;
}

/** Where focus goes when Stop leaves its slot: a failure's action, else Send. */
function stopSlotSuccessor(usable) {
  if (!elements.notice.hidden) {
    if (!elements.noticeRetry.hidden) return elements.noticeRetry;
    if (!elements.noticeSettings.hidden) return elements.noticeSettings;
  }
  return usable ? elements.ask : focusFallback();
}

function hasDraft() {
  return elements.query.value.trim().length > 0;
}

function syncControls() {
  const previous = document.activeElement;
  const running = Boolean(activeRun);
  const usable = Boolean(effectiveProvider(settings));
  elements.stop.hidden = !running;
  // While an answer streams, Send comes back beside Stop as soon as there is a new question.
  // With no API key there is nothing to send, and the field needs the room to explain why.
  elements.ask.hidden = !usable || (running && !hasDraft());
  elements.ask.disabled = !usable;
  elements.query.disabled = !usable;
  elements.query.placeholder = usable ? "Ask anything" : "Add an API key in Settings";
  syncHome();
  // Send and Stop share one slot; keep keyboard focus in it as it swaps.
  if (previous === elements.ask && running && elements.ask.hidden) elements.stop.focus();
  else if (previous === elements.stop && !running) stopSlotSuccessor(usable).focus();
  else settleFocus(previous, focusFallback());
}

/** The first screen (no question yet) shows one lock-up, the hero; the header drops its own. */
function syncHome() {
  const home = elements.turn.hidden;
  document.body.classList.toggle("is-home", home);
  document.body.classList.toggle("is-unconfigured", home && !effectiveProvider(settings));
}

function showNotice(message, options = {}) {
  const previous = document.activeElement;
  noticeKind = options.kind ?? "error";
  noticeFailure = options.failure ?? null;
  const guidance = noticeKind === "config";
  elements.notice.classList.toggle("is-info", guidance);
  // Guidance is a status; a failure is an alert. Only the message is live, not the actions.
  elements.noticeMessage.setAttribute("role", guidance ? "status" : "alert");
  elements.noticeSettings.hidden = !options.settings;
  elements.noticeRetry.hidden = !options.retry;
  elements.notice.hidden = false;
  elements.noticeMessage.textContent = String(message);
  // One end state at a time: the setup notice replaces a stopped note.
  if (guidance) elements.stoppedNote.hidden = true;
  settleFocus(previous, focusFallback());
}

function hideNotice() {
  noticeKind = null;
  noticeFailure = null;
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

/**
 * Keeps a focused element clear of the sticky header and the docked composer: the scroll
 * padding follows their real heights (the composer grows with its text).
 */
function syncChromeInsets() {
  const root = document.documentElement.style;
  const header = getComputedStyle(elements.topbar).position === "sticky" ? elements.topbar.offsetHeight : 0;
  root.setProperty("--chrome-top", `${header}px`);
  root.setProperty("--chrome-bottom", `${elements.dock.offsetHeight}px`);
}

/**
 * Scroll padding keeps most focus moves clear of the bars, but Chromium leaves an element
 * that is already partly visible where it is, under the dock or header with its ring. This
 * nudges it out from under them.
 */
function revealFocused(event) {
  const target = event.target;
  if (!(target instanceof Element) || !target.closest("#thread")) return;
  const rect = target.getBoundingClientRect();
  const margin = 8;
  const top = getComputedStyle(elements.topbar).position === "sticky" ? elements.topbar.getBoundingClientRect().bottom : 0;
  const bottom = elements.dock.getBoundingClientRect().top;
  if (rect.bottom + margin > bottom && rect.height + 2 * margin < bottom - top) {
    window.scrollBy({ top: rect.bottom + margin - bottom });
  } else if (rect.top - margin < top) {
    window.scrollBy({ top: rect.top - margin - top });
  }
}

/** A citation pill moves to its source row and flashes it. */
function revealSource(number) {
  const row = document.getElementById(`source-${number}`);
  if (!row) return;
  clearTimeout(targetTimer);
  for (const other of elements.sources.querySelectorAll(".is-targeted")) other.classList.remove("is-targeted");
  row.classList.add("is-targeted");
  row.querySelector("a")?.focus({ preventScroll: true });
  // Centred, so neither the header nor the docked composer can cover it.
  row.scrollIntoView({ block: "center", behavior: scrollBehavior() });
  targetTimer = setTimeout(() => row.classList.remove("is-targeted"), FLASH_MS);
}

/** The child-index path from #answer to [node], or null when it is outside the answer. */
function pathInAnswer(node) {
  const path = [];
  for (let current = node; current && current !== elements.answer; current = current.parentNode) {
    if (!current.parentNode) return null;
    path.unshift(Array.prototype.indexOf.call(current.parentNode.children, current));
  }
  return node && elements.answer.contains(node) ? path : null;
}

function renderAnswerNow() {
  const pinned = Boolean(activeRun) && atBottom();
  // A rebuilt block (a pending pill becoming a link) puts focus back where it was.
  const focusPath = pathInAnswer(document.activeElement);
  renderAnswer(elements.answer, markdown, sources, {
    onCitation: revealSource,
    // While streaming, a marker whose source is still on its way keeps its place as a
    // pending pill; once the run ends it becomes a link or goes.
    citations: activeRun ? "pending" : "drop",
  });
  if (focusPath && !elements.answer.contains(document.activeElement)) {
    let target = elements.answer;
    for (const index of focusPath) target = target?.children[index];
    if (target && target.tabIndex >= 0) target.focus({ preventScroll: true });
  }
  elements.skeleton.hidden = !activeRun || markdown.length > 0;
  // Follow the stream only for a reader already at the end; never pull someone back down.
  if (pinned) window.scrollTo({ top: document.scrollingElement.scrollHeight });
}

/** Monogram shown under a favicon and in its place when it is missing or fails, as in the app. */
function faviconMonogram(host) {
  const letter = [...host].find((char) => /[\p{L}\p{N}]/u.test(char));
  return letter ? letter.toUpperCase() : "•";
}

function renderSources() {
  const fragment = document.createDocumentFragment();
  sources.forEach((source, index) => {
    const shown = presentSource(source);
    const item = document.createElement("li");
    item.className = "source focus-inset";
    item.id = `source-${index + 1}`;

    const number = document.createElement("span");
    number.className = "source-number";
    number.textContent = String(index + 1);

    const body = document.createElement("div");
    body.className = "source-body";

    if (shown.host) {
      const site = document.createElement("span");
      site.className = "source-site";
      const favicon = document.createElement("span");
      favicon.className = "provider-mark source-favicon";
      favicon.setAttribute("aria-hidden", "true");
      favicon.textContent = faviconMonogram(shown.host);
      if (shown.favicon) {
        const image = document.createElement("img");
        image.alt = "";
        image.width = 16;
        image.height = 16;
        image.referrerPolicy = "no-referrer";
        image.loading = "lazy";
        image.decoding = "async";
        image.src = shown.favicon;
        // A broken or blocked favicon leaves the letter; it is never fetched twice.
        image.addEventListener("error", () => image.remove(), { once: true });
        // Until it has loaded (or while a slow host keeps it pending) the letter shows.
        image.addEventListener("load", () => image.classList.add("is-loaded"), { once: true });
        favicon.append(image);
      }
      const domain = document.createElement("span");
      domain.className = "source-domain";
      domain.textContent = shown.host;
      site.append(favicon, domain);
      body.append(site);
    }

    const title = document.createElement(shown.url ? "a" : "span");
    title.className = "source-title";
    title.dir = "auto";
    title.textContent = shown.title;
    // The clamp may cut a long title; the full one stays reachable.
    title.title = shown.title;
    if (shown.url) {
      title.href = shown.url;
      title.target = "_blank";
      title.rel = "noopener noreferrer";
      title.referrerPolicy = "no-referrer";
      title.setAttribute("aria-label", `${shown.title} (opens in a new tab)`);
    }
    body.append(title);

    item.append(number, body);
    fragment.append(item);
  });
  elements.sources.replaceChildren(fragment);
  elements.sourcesCount.textContent = String(sources.length);
  elements.sourcesSection.hidden = sources.length === 0;
}

function sourceCountText(count) {
  return `${count} ${count === 1 ? "source" : "sources"}`;
}

/** Provider and source count under an answer that has text, beside Copy. */
function showAnswerMeta() {
  const parts = runProvider ? [providerLabel(runProvider)] : [];
  if (sources.length > 0) parts.push(sourceCountText(sources.length));
  elements.credit.textContent = parts.join(" · ");
  elements.meta.hidden = markdown.trim().length === 0;
}

async function copyAnswer() {
  clearTimeout(copyTimer);
  try {
    await navigator.clipboard.writeText(answerPlainText(markdown, sources));
  } catch {
    setStatus("Could not copy the answer.");
    return;
  }
  elements.copy.classList.add("is-done");
  setStatus("Answer copied.", { fade: true });
  copyTimer = setTimeout(() => elements.copy.classList.remove("is-done"), FLASH_MS);
}

/** One re-parse per frame: a stream can deliver hundreds of deltas a second. */
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    // A press on the answer (a link, a pill, a selection) is never pulled out from under
    // the pointer; the frame waits for the release.
    if (pointerInAnswer) return;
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
    // Once text arrives the answer itself shows progress; a late "searching" would contradict it.
    if (writing) return;
    // A provider chooses this line (it may quote the search query); keep it plain text.
    setStatus(sanitizeDetail(event.message, { max: 200 }), { busy: true });
    return;
  }
  if (event.type === EVENT.TEXT) {
    markdown += String(event.text ?? "");
    if (!writing && markdown.length > 0) {
      writing = true;
      setStatus("Writing the answer", { busy: true });
    }
    if (markdown.length > MAX_ANSWER_CHARS) {
      endTooLong();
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

/** Ends the active run. `note` shows the stopped note with Retry. Returns false if none ran. */
function endActiveRun({ note }) {
  const controller = activeRun;
  if (!controller) return false;
  const previous = document.activeElement;
  activeRun = null;
  controller.abort();
  flushRender();
  setBusy(false);
  elements.stoppedNote.hidden = !note;
  showAnswerMeta();
  syncAvailability();
  syncControls();
  updateProviderLabel();
  settleFocus(previous, focusFallback());
  return true;
}

function stopActiveRun() {
  if (endActiveRun({ note: true })) setStatus("Stopped.", { quiet: true });
}

/** An over-long answer ends in one state: cut at the cap, the notice in view, no Retry. */
function endTooLong() {
  markdown = markdown.slice(0, MAX_ANSWER_CHARS);
  endActiveRun({ note: false });
  setStatus("");
  showNotice(TOO_LONG_MESSAGE);
  // Instant: the answer above may be hundreds of screens long.
  elements.notice.scrollIntoView({ block: "nearest" });
}

function resetTurn(query) {
  markdown = "";
  sources = [];
  writing = false;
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

/**
 * Starts a run. `fromComposer` clears the field: only a question typed there is consumed;
 * a hand-off from the context menu leaves the reader's draft alone.
 */
async function startAsk(query, runner, { fromComposer = false } = {}) {
  if (!runner) {
    showConfigNotice();
    return;
  }
  const previous = document.activeElement;
  if (activeRun) endActiveRun({ note: false });

  lastQuery = query;
  runProvider = runner.id;
  resetTurn(query);
  if (fromComposer) {
    elements.query.value = "";
    fitQuery();
  }
  hideNotice();

  const controller = new AbortController();
  activeRun = controller;
  latestRun = controller;
  setBusy(true);
  syncControls();
  updateProviderLabel();
  setStatus(`Asking ${providerLabel(runner.id)}`, { busy: true });
  // Retry and the stopped note's Retry hide themselves; focus goes to Stop, now in the slot.
  settleFocus(previous, elements.stop);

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
      showAnswerMeta();
      const answered = markdown.trim().length > 0;
      // The stream was silent; one quiet line says it is done.
      setStatus(
        answered ? `Answer ready, ${sourceCountText(sources.length)}.` : "",
        { quiet: true, fade: true },
      );
    }
  } catch (error) {
    if (activeRun !== controller) return;
    activeRun = null;
    flushRender();
    showAnswerMeta();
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
    const needsSettings =
      failure.kind === "unauthorized" ||
      failure.kind === "out_of_credits" ||
      failure.kind === "unknown";
    // Only an unauthorized key cannot be retried before a settings change; credit
    // and transient failures can also be retried in place.
    // A provider's SearchError is already sanitized; an exception the provider
    // did not shape is not, so only that path needs the key redacted.
    const message =
      error instanceof SearchError
        ? sanitizeDetail(failure.message, { max: 400 })
        : sanitizeDetail(failure.message, { max: 400, secrets: [runner.apiKey] });
    showNotice(message || "Something went wrong. Try again.", {
      settings: needsSettings,
      retry: failure.kind !== "unauthorized",
      failure: { provider: runner.id, kind: failure.kind, apiKey: runner.apiKey },
    });
  } finally {
    if (latestRun === controller) {
      if (activeRun === controller) activeRun = null;
      elements.skeleton.hidden = true;
      setBusy(false);
      syncControls();
      updateProviderLabel();
      syncAvailability();
    }
  }
}

async function submitQuestion(raw, { providerId = null, fromComposer = false } = {}) {
  const query = String(raw ?? "").trim();
  if (!query) return;
  const runner = resolveRunner(providerId ?? effectiveProvider(settings));
  if (!runner) {
    showConfigNotice();
    return;
  }
  await startAsk(query, runner, { fromComposer });
}

function applySettings(value) {
  settings = normalizeSettings(value);
  updateProviderLabel();
  // The notice first, so a field that turns unusable hands focus to its Open settings.
  syncAvailability();
  // A replaced (or removed) key for the failed provider clears the stale failure;
  // an unchanged key after a credit top-up keeps it, with Retry available.
  if (
    !activeRun &&
    noticeFailure &&
    (noticeFailure.kind === "unauthorized" || noticeFailure.kind === "out_of_credits") &&
    settings.keys[noticeFailure.provider] !== noticeFailure.apiKey &&
    effectiveProvider(settings)
  ) {
    hideNotice();
  }
  syncControls();
}

async function currentWindowId() {
  if (!api.windows?.getCurrent) return null;
  try {
    const current = await api.windows.getCurrent();
    return typeof current?.id === "number" ? current.id : null;
  } catch {
    return null;
  }
}

async function clearPending() {
  await api.storage.session.remove(PENDING_QUERY_KEY);
}

async function acceptPending(pending) {
  if (!pending || typeof pending !== "object") return;
  const id = pending.id;
  if (typeof id !== "string" || !id || handledPending.has(id)) return;
  if (typeof pending.windowId === "number") {
    const windowId = await currentWindowId();
    if (!pendingMatchesWindow(pending, windowId)) return;
  }
  if (handledPending.has(id)) return;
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
    // Keep a draft the reader already typed; otherwise hold the question for when a key exists.
    if (!hasDraft()) {
      elements.query.value = query;
      fitQuery();
    }
    showConfigNotice();
    syncControls();
    return;
  }
  await startAsk(query, runner);
}

/** The field grows with its text up to the CSS max-height (six lines), then scrolls. */
function fitQuery() {
  const field = elements.query;
  field.style.height = "auto";
  const limit = Number.parseFloat(getComputedStyle(field).maxHeight);
  const height = Number.isFinite(limit) ? Math.min(field.scrollHeight, limit) : field.scrollHeight;
  field.style.height = `${height}px`;
}

function onQueryInput() {
  fitQuery();
  if (elements.query.value.length >= MAX_QUERY_CHARS) setStatus(QUERY_LIMIT_MESSAGE);
  else if (elements.status.textContent === QUERY_LIMIT_MESSAGE) setStatus("");
  if (activeRun) syncControls();
}

function openSettings() {
  void api.runtime.openOptionsPage();
}

function retry() {
  if (!lastQuery) return;
  // The run being retried keeps its provider, even if the default changed since.
  void submitQuestion(lastQuery, { providerId: runProvider });
}

elements.form.addEventListener("submit", (event) => {
  event.preventDefault();
  // A new question during a run stops the current answer and asks it, as a hand-off does.
  void submitQuestion(elements.query.value, { fromComposer: true });
});

elements.query.addEventListener("input", onQueryInput);

// Enter sends and Shift+Enter starts a new line; an IME composition never sends.
elements.query.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  elements.form.requestSubmit();
});

// The whole composer surface is the field's target; the buttons keep their own clicks.
elements.form.addEventListener("click", (event) => {
  if (event.target === elements.form && !elements.query.disabled) elements.query.focus();
});

elements.answer.addEventListener("pointerdown", () => {
  pointerInAnswer = true;
});
function releasePointer() {
  if (!pointerInAnswer) return;
  pointerInAnswer = false;
  if (renderQueued) {
    renderQueued = false;
    scheduleRender();
  }
}
window.addEventListener("pointerup", releasePointer);
window.addEventListener("pointercancel", releasePointer);

elements.stop.addEventListener("click", stopActiveRun);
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
document.addEventListener("focusin", revealFocused);
window.addEventListener(
  "resize",
  () => {
    fitQuery();
    syncChromeInsets();
  },
  { passive: true },
);
new ResizeObserver(syncChromeInsets).observe(elements.dock);
syncScrolled();
syncChromeInsets();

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
    if (!activeRun && !elements.query.disabled && finePointer.matches) {
      elements.query.focus({ preventScroll: true });
    }
  })
  .catch((error) => {
    showNotice(error?.message || "Something went wrong. Try again.");
  });
