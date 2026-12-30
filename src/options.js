// The options page is the only configuration surface. Provider rows and the default
// provider tiles are built from the shared contract, and every change is saved through
// the settings store so its normalization keeps storage canonical.

import { PROVIDERS, PROVIDER_IDS, SearchError, keyPreview } from "./lib/contract.js";
import {
  MIN_SELECTION_CEILING,
  MIN_SELECTION_FLOOR,
  SETTINGS_KEY,
  configuredProviders,
  createSettingsStore,
  normalizeSettings,
} from "./lib/storage.js";
import { api } from "./lib/browser-api.js";
import { providerModule } from "./providers/index.js";
import { sanitizeDetail } from "./lib/errors.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** How long a success message stays before it fades; errors stay until the next action. */
const SUCCESS_FADE_MS = 4000;

/** Asks password managers to leave the API key fields alone. */
const PASSWORD_MANAGER_OPT_OUT = {
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
};

/**
 * What the minimum selection length field should do with [raw]: the value to save (null
 * when nothing can be saved) and the message that says what happened, including any
 * correction. Mirrors the clamping in storage.normalizeSettings.
 */
export function minLengthOutcome(raw) {
  const text = String(raw ?? "").trim();
  const number = text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(number)) {
    return {
      value: null,
      tone: "error",
      message: `Enter a whole number from ${MIN_SELECTION_FLOOR} to ${MIN_SELECTION_CEILING}.`,
    };
  }
  const whole = Math.trunc(number);
  if (whole < MIN_SELECTION_FLOOR) {
    return {
      value: MIN_SELECTION_FLOOR,
      tone: "success",
      message: `${MIN_SELECTION_FLOOR} is the smallest length. Saved as ${MIN_SELECTION_FLOOR}.`,
    };
  }
  if (whole > MIN_SELECTION_CEILING) {
    return {
      value: MIN_SELECTION_CEILING,
      tone: "success",
      message: `${MIN_SELECTION_CEILING} is the largest length. Saved as ${MIN_SELECTION_CEILING}.`,
    };
  }
  if (whole !== number) {
    return { value: whole, tone: "success", message: `Lengths are whole numbers. Saved as ${whole}.` };
  }
  return { value: whole, tone: "success", message: "Saved." };
}

/**
 * Which stepper buttons are at an edge for the field text [raw]. Text that is not a
 * number disables neither: a step then starts from the saved value.
 */
export function stepperEdges(raw) {
  const text = String(raw ?? "").trim();
  const value = text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(value)) return { down: false, up: false };
  return { down: value <= MIN_SELECTION_FLOOR, up: value >= MIN_SELECTION_CEILING };
}

/**
 * [settings] without the key for provider [id]. Removing the default's key hands the
 * default to the next provider that still has a key, so searches keep working; removing
 * the last key leaves no default.
 */
export function withoutKey(settings, id) {
  const keys = { ...settings.keys };
  delete keys[id];
  const defaultProvider =
    settings.defaultProvider === id
      ? (configuredProviders({ keys })[0] ?? null)
      : settings.defaultProvider;
  return { keys, defaultProvider, minSelectionLength: settings.minSelectionLength };
}

/** The confirmation shown before removing [id]'s saved key. */
export function removeConfirmText(settings, id) {
  const provider = PROVIDERS[id];
  const base = `Remove the saved ${provider.label} API key? Searches with ${provider.label} stop until you add one again.`;
  if (settings.defaultProvider !== id) return base;
  const next = withoutKey(settings, id).defaultProvider;
  return next
    ? `${base} ${PROVIDERS[next].label} will become the default provider.`
    : `${base} No other provider has a saved key, so no default will remain.`;
}

let store = null;

/** Canonical stored settings; null until the first load finishes. */
let settings = null;

const elements = {
  rows: null,
  defaultProvider: null,
  minLength: null,
  minLengthStatus: null,
  steppers: [],
  saveStatus: null,
  loadError: null,
  setupGuide: null,
  setupLinks: null,
  setupAsk: null,
  themeInputs: [],
  appearanceHelp: null,
  version: null,
};

/** Provider id -> the row's elements and transient state. */
const rows = new Map();

/** Provider id -> the default-provider tile's elements. */
const tiles = new Map();

/** Serializes writes so a slow check cannot overwrite a newer change. */
let writeQueue = Promise.resolve();

globalThis.document?.addEventListener("DOMContentLoaded", () => {
  store = createSettingsStore(api.storage.local);

  elements.rows = document.getElementById("provider-rows");
  elements.defaultProvider = document.getElementById("default-provider");
  elements.minLength = document.getElementById("min-selection-length");
  elements.minLengthStatus = document.getElementById("min-selection-status");
  elements.steppers = [...document.querySelectorAll(".stepper-button")];
  elements.saveStatus = document.getElementById("save-status");
  elements.loadError = document.getElementById("load-error");
  elements.setupGuide = document.getElementById("setup-guide");
  elements.setupLinks = document.getElementById("setup-provider-links");
  elements.setupAsk = document.getElementById("setup-step-ask");
  elements.themeInputs = [...document.querySelectorAll('input[name="theme"]')];
  elements.appearanceHelp = document.getElementById("appearance-help");
  elements.version = document.getElementById("version");

  paintSetupLinks();
  paintSurfaceWording();
  paintVersion();
  for (const id of PROVIDER_IDS) {
    rows.set(id, createProviderRow(id));
    tiles.set(id, createDefaultTile(id));
  }

  elements.minLength.addEventListener("change", () => void handleMinLengthChange());
  elements.minLength.addEventListener("input", () => {
    elements.minLength.removeAttribute("aria-invalid");
    setStatus(elements.minLengthStatus, "", "");
    paintSteppers();
  });
  for (const button of elements.steppers) {
    button.addEventListener("click", () => handleStep(Number(button.dataset.step)));
  }

  wireTheme();
  // Another options tab (or any other extension page) may change settings; follow it.
  api.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName === "local" && Object.hasOwn(changes, SETTINGS_KEY) && settings) {
      applyExternalSettings(changes[SETTINGS_KEY].newValue);
    }
  });
  void loadSettings();
});

/**
 * Repaints from settings written elsewhere. Typed keys, focus and a minimum length the
 * user is still editing are left alone; this page's own writes arrive here too and
 * repaint to the same state.
 */
function applyExternalSettings(value) {
  settings = normalizeSettings(value);
  paintAll();
  const editing = document.activeElement === elements.minLength;
  if (!editing && elements.minLength.value !== String(settings.minSelectionLength)) {
    paintMinLength();
    setStatus(elements.minLengthStatus, "", "");
  }
}

async function loadSettings() {
  try {
    settings = await store.load();
  } catch {
    elements.loadError.hidden = false;
    return;
  }
  paintAll();
  paintMinLength();
}

function paintAll() {
  for (const id of PROVIDER_IDS) paintRow(id);
  paintDefaultProvider();
  paintSetupGuide();
}

// ------------------------------------------------------------------ small builders

function svgIcon(className, paths) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);
  for (const spec of paths) {
    const [tag, attributes] = typeof spec === "string" ? ["path", { d: spec }] : spec;
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    svg.append(node);
  }
  return svg;
}

const ICONS = {
  check: ["M3.4 8.4l3 3 6.2-6.8"],
  alert: [["circle", { cx: "8", cy: "8", r: "6.2" }], "M8 4.9v3.5", "M8 11.1v.01"],
  external: ["M9.5 2.8h3.7v3.7", "M13.2 2.8L7.6 8.4", "M11.6 9.6v2.6a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1h2.6"],
  eye: [
    "M1.8 8s2.3-4.4 6.2-4.4S14.2 8 14.2 8s-2.3 4.4-6.2 4.4S1.8 8 1.8 8z",
    ["circle", { cx: "8", cy: "8", r: "1.9" }],
  ],
  eyeOff: [
    "M6.3 3.8A6.4 6.4 0 0 1 8 3.6c3.9 0 6.2 4.4 6.2 4.4a11 11 0 0 1-1.7 2.2",
    "M4.1 5A10.6 10.6 0 0 0 1.8 8s2.3 4.4 6.2 4.4a6 6 0 0 0 3-.8",
    "M6.7 6.7a1.9 1.9 0 0 0 2.6 2.6",
    "M2.4 2.4l11.2 11.2",
  ],
  spinner: [["circle", { class: "spinner-track", cx: "8", cy: "8", r: "5.6" }], "M8 2.4a5.6 5.6 0 0 1 5.6 5.6"],
};

function hiddenWords(text) {
  const span = document.createElement("span");
  span.className = "visually-hidden";
  span.textContent = text;
  return span;
}

/** A link that opens in a new tab; its accessible name starts with the visible words. */
function externalLink(href, text, { className, hiddenSuffix = "" } = {}) {
  const link = document.createElement("a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (className) link.className = className;
  link.append(document.createTextNode(text), hiddenWords(`${hiddenSuffix} (opens in a new tab)`));
  return link;
}

function button(className, text) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = text;
  return node;
}

/** Static key page links, built from the contract so the URLs never drift. */
function paintSetupLinks() {
  const fragment = document.createDocumentFragment();
  PROVIDER_IDS.forEach((id, index) => {
    if (index > 0) {
      const separator = index === PROVIDER_IDS.length - 1 ? " or " : ", ";
      fragment.append(document.createTextNode(separator));
    }
    fragment.append(externalLink(PROVIDERS[id].apiKeysUrl, PROVIDERS[id].label));
  });
  elements.setupLinks.replaceChildren(fragment);
}

/**
 * Names the place answers appear the way this browser does: the side panel (Chrome,
 * Edge), the sidebar (Firefox desktop) or neither (Firefox for Android opens a tab).
 */
function paintSurfaceWording() {
  const surface = api?.hasSidePanel ? "side panel" : api?.hasSidebar ? "sidebar" : null;
  const menu = api?.hasMenus ? "highlight text on a page and choose Search from the context menu" : null;
  elements.appearanceHelp.textContent = surface
    ? `Applies to the ${surface} and this page.`
    : "Applies to every Search page.";
  const open = surface ? `Open the ${surface}` : "Open Search from the browser's extensions menu";
  elements.setupAsk.textContent = menu ? `${open}, or ${menu}.` : `${open}.`;
}

function paintVersion() {
  const version = globalThis.chrome?.runtime?.getManifest?.()?.version;
  elements.version.textContent = version ? `Version ${version}` : "";
}

/** The first-run guide is only useful while nothing is configured. */
function paintSetupGuide() {
  elements.setupGuide.hidden = configuredProviders(settings).length > 0;
}

// ------------------------------------------------------------------ provider rows
//
// A row is in one of three states:
//   empty      no key saved: the field is open, "Get a key" trails the name.
//   saved      the key is saved: only "API key ••••1234", with Replace and Remove.
//   replacing  a saved key is being replaced: the field is open, with Cancel.
// Trailing actions are attached only while their state shows them, so the first button
// in an empty row is always "Check and save".

function createProviderRow(id) {
  const provider = PROVIDERS[id];

  const card = document.createElement("article");
  card.className = "provider-card";
  card.dataset.providerId = id;
  card.setAttribute("aria-labelledby", `provider-${id}-name`);

  const head = document.createElement("div");
  head.className = "provider-head";

  const mark = document.createElement("span");
  mark.className = "provider-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = provider.label.charAt(0);

  const identity = document.createElement("div");
  identity.className = "provider-identity";

  const name = document.createElement("h3");
  name.className = "provider-name";
  name.id = `provider-${id}-name`;
  const nameText = document.createElement("span");
  nameText.textContent = provider.label;
  const defaultBadge = document.createElement("span");
  defaultBadge.className = "default-badge";
  defaultBadge.hidden = true;
  defaultBadge.append(svgIcon("default-check", ICONS.check), hiddenWords(", default provider"));
  name.append(nameText, defaultBadge);

  const state = document.createElement("p");
  state.className = "provider-state";
  state.id = `provider-${id}-state`;
  const preview = document.createElement("span");
  preview.className = "key-preview";
  preview.hidden = true;
  const empty = document.createElement("span");
  empty.className = "provider-empty";
  empty.textContent = "No API key yet";
  state.append(preview, empty);

  identity.append(name, state);

  const actions = document.createElement("div");
  actions.className = "provider-actions";

  const keyLink = externalLink(provider.apiKeysUrl, "Get a key", {
    className: "btn btn-text btn-sm provider-link",
    hiddenSuffix: ` for ${provider.label}`,
  });
  keyLink.append(svgIcon("", ICONS.external));
  const replace = button("btn btn-text btn-sm key-replace", "Replace");
  replace.setAttribute("aria-describedby", name.id);
  const remove = button("btn btn-text btn-sm is-danger key-remove", "Remove");
  remove.setAttribute("aria-describedby", name.id);
  const cancel = button("btn btn-text btn-sm key-cancel", "Cancel");
  cancel.setAttribute("aria-describedby", name.id);

  head.append(mark, identity, actions);

  // Body: the key field and its one action.
  const body = document.createElement("div");
  body.className = "provider-body";

  const label = document.createElement("label");
  label.className = "field-label";
  label.htmlFor = `provider-${id}-key`;
  const labelWords = document.createElement("span");
  labelWords.textContent = "API key";
  label.append(labelWords, hiddenWords(` for ${provider.label}`));

  const entry = document.createElement("div");
  entry.className = "key-entry";

  const field = document.createElement("div");
  field.className = "key-field";

  const input = document.createElement("input");
  input.id = `provider-${id}-key`;
  input.className = "input key-input";
  input.type = "password";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.autocapitalize = "off";
  input.setAttribute("autocorrect", "off");
  for (const [attribute, value] of Object.entries(PASSWORD_MANAGER_OPT_OUT)) {
    input.setAttribute(attribute, value);
  }
  input.setAttribute("aria-describedby", `provider-${id}-state provider-${id}-status`);

  const reveal = document.createElement("label");
  reveal.className = "key-reveal focus-inset";
  reveal.title = "Show API key";
  const revealToggle = document.createElement("input");
  revealToggle.type = "checkbox";
  revealToggle.className = "key-reveal-toggle";
  revealToggle.setAttribute("aria-controls", input.id);
  reveal.append(
    revealToggle,
    svgIcon("icon-eye", ICONS.eye),
    svgIcon("icon-eye-off", ICONS.eyeOff),
    hiddenWords(`Show ${provider.label} API key`),
  );

  field.append(input, reveal);

  const check = document.createElement("button");
  check.type = "button";
  check.className = "btn btn-outline key-check";
  const checkSpinner = svgIcon("spinner", ICONS.spinner);
  checkSpinner.setAttribute("hidden", "");
  const checkWords = document.createElement("span");
  checkWords.textContent = "Check and save";
  check.append(checkSpinner, checkWords);

  entry.append(field, check);
  body.append(label, entry);

  // Inline confirmation before a saved key is deleted.
  const confirm = document.createElement("div");
  confirm.className = "remove-confirm";
  confirm.setAttribute("role", "group");
  confirm.setAttribute("aria-labelledby", `provider-${id}-confirm`);
  confirm.hidden = true;
  const confirmText = document.createElement("p");
  confirmText.className = "remove-confirm-text";
  confirmText.id = `provider-${id}-confirm`;
  confirmText.textContent = `Remove the saved ${provider.label} API key? Searches with ${provider.label} stop until you add one again.`;
  const confirmActions = document.createElement("div");
  confirmActions.className = "remove-confirm-actions";
  const confirmCancel = button("btn btn-text btn-sm", "Cancel");
  const confirmRemove = button("btn btn-text btn-sm is-danger", "Remove key");
  confirmActions.append(confirmCancel, confirmRemove);
  confirm.append(confirmText, confirmActions);

  const status = document.createElement("p");
  status.className = "status";
  status.id = `provider-${id}-status`;
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  card.append(head, body, confirm, status);
  elements.rows.append(card);

  const row = {
    id,
    card,
    mark,
    defaultBadge,
    preview,
    empty,
    actions,
    keyLink,
    replace,
    remove,
    cancel,
    body,
    labelWords,
    input,
    reveal,
    revealToggle,
    check,
    checkSpinner,
    confirm,
    confirmText,
    confirmCancel,
    status,
    state: null,
    replacing: false,
    busy: false,
  };

  check.addEventListener("click", () => void handleCheck(row));
  replace.addEventListener("click", () => openReplace(row));
  cancel.addEventListener("click", () => closeReplace(row));
  remove.addEventListener("click", () => openRemoveConfirm(row));
  confirmCancel.addEventListener("click", () => closeRemoveConfirm(row, true));
  confirmRemove.addEventListener("click", () => void handleRemove(row));
  confirm.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeRemoveConfirm(row, true);
  });
  revealToggle.addEventListener("change", () => setRevealed(row, revealToggle.checked));
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    if (row.status.classList.contains("is-error")) setStatus(row.status, "", "");
    paintCheck(row);
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void handleCheck(row);
    } else if (event.key === "Escape" && row.replacing && !row.busy) {
      event.preventDefault();
      closeReplace(row);
    }
  });

  return row;
}

function paintRow(id) {
  const row = rows.get(id);
  const storedKey = settings.keys[id];
  if (!storedKey) row.replacing = false;
  const state = !storedKey ? "empty" : row.replacing ? "replacing" : "saved";
  const isDefault = settings.defaultProvider === id;

  row.card.dataset.configured = storedKey ? "true" : "false";
  row.card.dataset.state = state;
  row.mark.classList.toggle("is-active", isDefault);
  row.defaultBadge.hidden = !isDefault;
  row.preview.textContent = storedKey ? `API key ${keyPreview(storedKey)}` : "";
  row.preview.hidden = !storedKey;
  row.empty.hidden = Boolean(storedKey);
  row.body.hidden = state === "saved";
  row.labelWords.textContent = state === "replacing" ? "New API key" : "API key";
  row.input.placeholder = "Paste API key";
  if (state !== "saved") row.confirm.hidden = true;

  // Re-attach the trailing actions only when the state changes, so a focused action
  // survives a repaint.
  if (row.state !== state) {
    const focused = row.actions.contains(document.activeElement);
    const next = {
      empty: [row.keyLink],
      saved: [row.replace, row.remove],
      replacing: [row.keyLink, row.cancel],
    }[state];
    row.actions.replaceChildren(...next);
    row.state = state;
    if (focused) (state === "saved" ? row.replace : row.input).focus();
  }

  setBusy(row, row.busy);
}

/** Outline while the field is empty; the accent action only once there is a key to check. */
function paintCheck(row) {
  const ready = row.busy || row.input.value.trim() !== "";
  row.check.classList.toggle("btn-accent", ready);
  row.check.classList.toggle("btn-outline", !ready);
}

function setRevealed(row, revealed) {
  row.revealToggle.checked = revealed;
  row.input.type = revealed ? "text" : "password";
  row.reveal.title = revealed ? "Hide API key" : "Show API key";
}

function setBusy(row, busy) {
  row.busy = busy;
  // aria-disabled, not disabled: a disabled button would drop keyboard focus mid-check.
  const stored = Boolean(settings?.keys[row.id]);
  row.check.setAttribute("aria-disabled", String(busy));
  row.remove.setAttribute("aria-disabled", String(busy || !stored));
  row.cancel.setAttribute("aria-disabled", String(busy));
  row.input.readOnly = busy;
  row.checkSpinner.toggleAttribute("hidden", !busy);
  if (busy) row.card.setAttribute("aria-busy", "true");
  else row.card.removeAttribute("aria-busy");
  paintCheck(row);
}

function clearEntry(row) {
  row.input.value = "";
  row.input.removeAttribute("aria-invalid");
  setRevealed(row, false);
}

function openReplace(row) {
  if (!settings || row.busy || !settings.keys[row.id]) return;
  row.confirm.hidden = true;
  row.replacing = true;
  setStatus(row.status, "", "");
  paintRow(row.id);
  row.input.focus();
}

function closeReplace(row) {
  if (row.busy) return;
  row.replacing = false;
  clearEntry(row);
  setStatus(row.status, "", "");
  paintRow(row.id);
  row.replace.focus();
}

function openRemoveConfirm(row) {
  if (!settings || row.busy || !settings.keys[row.id]) return;
  row.confirmText.textContent = removeConfirmText(settings, row.id);
  row.confirm.hidden = false;
  row.confirmCancel.focus();
}

function closeRemoveConfirm(row, restoreFocus) {
  row.confirm.hidden = true;
  if (restoreFocus && row.remove.isConnected) row.remove.focus();
}

// ------------------------------------------------------------------ default provider

function createDefaultTile(id) {
  const provider = PROVIDERS[id];

  const tile = document.createElement("label");
  tile.className = "tile";

  const input = document.createElement("input");
  input.type = "radio";
  input.name = "default-provider";
  input.value = id;
  input.className = "tile-input";
  input.disabled = true;
  input.setAttribute("aria-describedby", `default-${id}-note`);

  const mark = document.createElement("span");
  mark.className = "provider-mark tile-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = provider.label.charAt(0);

  const name = document.createElement("span");
  name.className = "tile-name";
  name.textContent = provider.label;

  const note = document.createElement("span");
  note.className = "tile-note";
  note.id = `default-${id}-note`;

  tile.append(input, mark, name, note);
  elements.defaultProvider.append(tile);

  input.addEventListener("change", () => {
    if (input.checked) void handleDefaultChange(id);
  });

  return { tile, input, mark, note };
}

function paintDefaultProvider() {
  const group = elements.defaultProvider;
  const hadFocus = group.contains(document.activeElement);
  for (const id of PROVIDER_IDS) {
    const { tile, input, mark, note } = tiles.get(id);
    const configured = Boolean(settings.keys[id]);
    const chosen = settings.defaultProvider === id;
    input.disabled = !configured;
    input.checked = chosen;
    tile.classList.toggle("is-selected", chosen);
    tile.classList.toggle("is-disabled", !configured);
    mark.classList.toggle("is-active", chosen);
    note.textContent = configured ? (chosen ? "Default" : "") : "No API key yet";
  }
  // A tile that lost its key can no longer hold focus; keep focus in the group.
  // Chromium keeps a just-disabled element as activeElement until its next focus fixup.
  const active = document.activeElement;
  if (hadFocus && (!group.contains(active) || active.disabled)) {
    const enabled = [...group.querySelectorAll(".tile-input:not(:disabled)")];
    const next = enabled.find((input) => input.checked) ?? enabled[0];
    if (next) next.focus();
    else elements.rows.querySelector(".provider-body:not([hidden]) .key-input")?.focus();
  }
}

// ------------------------------------------------------------------ minimum length

function paintMinLength() {
  elements.minLength.value = String(settings.minSelectionLength);
  elements.minLength.removeAttribute("aria-invalid");
  paintSteppers();
}

function paintSteppers() {
  const edges = stepperEdges(elements.minLength.value);
  for (const stepper of elements.steppers) {
    const atEdge = Number(stepper.dataset.step) < 0 ? edges.down : edges.up;
    stepper.setAttribute("aria-disabled", String(!settings || atEdge));
  }
}

function handleStep(step) {
  if (!settings) return;
  const typed = minLengthOutcome(elements.minLength.value).value;
  const current = typed ?? settings.minSelectionLength;
  const next = Math.min(MIN_SELECTION_CEILING, Math.max(MIN_SELECTION_FLOOR, current + step));
  if (next === current && typed !== null) return;
  elements.minLength.value = String(next);
  void handleMinLengthChange();
}

async function handleMinLengthChange() {
  if (!settings) return;

  const outcome = minLengthOutcome(elements.minLength.value);
  if (outcome.value === null) {
    elements.minLength.setAttribute("aria-invalid", "true");
    setStatus(elements.minLengthStatus, outcome.message, "error");
    paintSteppers();
    return;
  }

  try {
    await updateSettings((current) => ({
      keys: current.keys,
      defaultProvider: current.defaultProvider,
      minSelectionLength: outcome.value,
    }));
  } catch {
    setStatus(elements.minLengthStatus, "The selection length could not be saved. Try again.", "error");
    return;
  }
  paintMinLength();
  setStatus(elements.minLengthStatus, outcome.message, outcome.tone);
}

// ------------------------------------------------------------------ appearance

function wireTheme() {
  const theme = globalThis.searchTheme;
  const paint = (mode) => {
    for (const input of elements.themeInputs) input.checked = input.value === mode;
  };
  paint(theme.get());
  theme.subscribe(paint);
  for (const input of elements.themeInputs) {
    input.addEventListener("change", () => {
      if (input.checked) theme.set(input.value);
    });
  }
}

// ------------------------------------------------------------------ status lines

const fadeTimers = new WeakMap();

/**
 * Writes a status line: a glyph plus words. A success fades after a while (its line stays
 * reserved); an error stays until the next action replaces it.
 */
function setStatus(node, message, tone) {
  clearTimeout(fadeTimers.get(node));
  node.classList.remove("is-faded");
  node.classList.toggle("is-success", tone === "success");
  node.classList.toggle("is-error", tone === "error");
  if (!message) {
    node.replaceChildren();
    return;
  }
  const text = document.createElement("span");
  text.className = "status-text";
  if (Array.isArray(message)) {
    // [always shown, dropped visually on narrow rows but still read out]
    const more = document.createElement("span");
    more.className = "status-more";
    more.textContent = ` ${message[1]}`;
    text.append(document.createTextNode(message[0]), more);
  } else {
    text.textContent = message;
  }
  if (tone === "success") node.replaceChildren(svgIcon("status-icon", ICONS.check), text);
  else if (tone === "error") node.replaceChildren(svgIcon("status-icon", ICONS.alert), text);
  else node.replaceChildren(text);
  if (tone === "success" && node.dataset.fade !== undefined) {
    fadeTimers.set(
      node,
      setTimeout(() => node.classList.add("is-faded"), SUCCESS_FADE_MS),
    );
  }
}

// ------------------------------------------------------------------ writes

function updateSettings(update) {
  const task = writeQueue.then(async () => {
    settings = await store.save(update(settings));
    return settings;
  });
  writeQueue = task.catch(() => {});
  return task;
}

async function handleCheck(row) {
  if (!settings || row.busy) return;

  const apiKey = row.input.value.trim();
  const label = PROVIDERS[row.id].label;
  if (!apiKey) {
    row.input.setAttribute("aria-invalid", "true");
    setStatus(row.status, "Paste an API key first.", "error");
    row.input.focus();
    return;
  }

  setBusy(row, true);
  setStatus(row.status, `Checking the API key with ${label}…`, "");

  try {
    await providerModule(row.id).checkKey({ apiKey });
  } catch (error) {
    setBusy(row, false);
    row.input.setAttribute("aria-invalid", "true");
    let first;
    if (error instanceof SearchError && error.kind === "unauthorized") {
      first = `${label} didn't accept your API key.`;
    } else {
      // A provider's SearchError is already sanitized and key-free; an unexpected
      // exception is not, so only that path needs the key redacted.
      first =
        (error instanceof SearchError
          ? sanitizeDetail(error.message, { max: 400 })
          : sanitizeDetail(error?.message, { max: 400, secrets: [apiKey] })) ||
        "The check failed. Check your connection and try again.";
    }
    setStatus(row.status, [first, "Nothing was saved."], "error");
    return;
  }

  try {
    await updateSettings((current) => ({
      keys: { ...current.keys, [row.id]: apiKey },
      defaultProvider: current.defaultProvider ?? row.id,
      minSelectionLength: current.minSelectionLength,
    }));
  } catch {
    setBusy(row, false);
    setStatus(row.status, "The API key works, but it could not be saved. Try again.", "error");
    return;
  }

  const hadFocus = row.card.contains(document.activeElement);
  row.busy = false;
  row.replacing = false;
  clearEntry(row);
  paintAll();
  if (hadFocus) row.replace.focus();
  setStatus(row.status, `${label} API key works. Saved.`, "success");
}

async function handleRemove(row) {
  if (!settings || row.busy || !settings.keys[row.id]) return;

  const previousDefault = settings.defaultProvider;
  setBusy(row, true);
  setStatus(row.status, "", "");

  try {
    await updateSettings((current) => withoutKey(current, row.id));
  } catch {
    setBusy(row, false);
    setStatus(row.status, "The API key could not be removed. Try again.", "error");
    return;
  }

  row.busy = false;
  row.confirm.hidden = true;
  paintAll();
  // Remove is gone now; the open field is the natural next stop.
  row.input.focus();
  const label = PROVIDERS[row.id].label;
  const handedTo = previousDefault === row.id ? settings.defaultProvider : null;
  setStatus(
    row.status,
    handedTo
      ? `${label} API key removed. ${PROVIDERS[handedTo].label} is now the default.`
      : `${label} API key removed.`,
    "success",
  );
}

async function handleDefaultChange(id) {
  if (!settings) return;

  try {
    await updateSettings((current) => ({
      keys: current.keys,
      defaultProvider: id,
      minSelectionLength: current.minSelectionLength,
    }));
    setStatus(elements.saveStatus, `Default provider saved: ${PROVIDERS[id].label}.`, "success");
  } catch {
    setStatus(elements.saveStatus, "The default provider could not be saved. Try again.", "error");
  }

  paintAll();
}
