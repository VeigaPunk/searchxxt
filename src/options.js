// The options page is the only configuration surface. Provider cards are built
// from the shared contract, and every change is saved through the settings store
// so its normalization keeps storage canonical.

import { PROVIDERS, PROVIDER_IDS, SearchError, keyPreview } from "./lib/contract.js";
import { configuredProviders, createSettingsStore } from "./lib/storage.js";
import { providerModule } from "./providers/index.js";

const store = createSettingsStore(chrome.storage.local);

/** Canonical stored settings; null until the first load finishes. */
let settings = null;

const elements = {
  rows: null,
  defaultProvider: null,
  minLength: null,
  minLengthStatus: null,
  saveStatus: null,
};

/** Provider id -> the card's elements and transient check state. */
const rows = new Map();

/** Serializes writes so a slow check cannot overwrite a newer change. */
let writeQueue = Promise.resolve();

document.addEventListener("DOMContentLoaded", () => {
  elements.rows = document.getElementById("provider-rows");
  elements.defaultProvider = document.getElementById("default-provider");
  elements.minLength = document.getElementById("min-selection-length");
  elements.minLengthStatus = document.getElementById("min-selection-status");
  elements.saveStatus = document.getElementById("save-status");

  for (const id of PROVIDER_IDS) rows.set(id, createProviderRow(id));

  elements.defaultProvider.addEventListener("change", handleDefaultChange);
  elements.minLength.addEventListener("change", handleMinLengthChange);

  void loadSettings();
});

async function loadSettings() {
  try {
    settings = await store.load();
  } catch {
    setStatus(elements.saveStatus, "Settings could not be loaded. Reload the page.", "error");
    return;
  }
  for (const id of PROVIDER_IDS) paintRow(id);
  paintDefaultProvider();
  paintMinLength();
}

function createProviderRow(id) {
  const provider = PROVIDERS[id];

  const card = document.createElement("article");
  card.className = "provider-card";
  card.dataset.providerId = id;

  const head = document.createElement("div");
  head.className = "provider-head";

  const heading = document.createElement("h3");
  heading.textContent = provider.label;

  const keyLink = document.createElement("a");
  keyLink.href = provider.apiKeysUrl;
  keyLink.target = "_blank";
  keyLink.rel = "noopener noreferrer";
  keyLink.textContent = "Get a key";

  head.append(heading, keyLink);

  const label = document.createElement("label");
  label.className = "field-label";
  label.htmlFor = `provider-${id}-key`;
  label.textContent = `${provider.label} API key`;

  const input = document.createElement("input");
  input.id = `provider-${id}-key`;
  input.type = "password";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = "Paste API key";

  const field = document.createElement("div");
  field.className = "field";
  field.append(label, input);

  const preview = document.createElement("p");
  preview.className = "key-preview";
  preview.hidden = true;

  const actions = document.createElement("div");
  actions.className = "provider-actions";

  const check = document.createElement("button");
  check.type = "button";
  check.className = "primary";
  check.textContent = "Check";
  check.disabled = true;

  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove";
  remove.disabled = true;

  actions.append(check, remove);

  const status = document.createElement("p");
  status.className = "status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  card.append(head, field, preview, actions, status);
  elements.rows.append(card);

  const row = { id, card, input, preview, check, remove, status, busy: false };

  check.addEventListener("click", () => void handleCheck(row));
  remove.addEventListener("click", () => void handleRemove(row));
  input.addEventListener("input", () => {
    if (!settings || row.busy) return;
    check.disabled = input.value.trim() === "";
  });

  return row;
}

function paintRow(id) {
  const row = rows.get(id);
  const storedKey = settings.keys[id];
  row.input.value = storedKey ?? "";
  row.preview.textContent = storedKey ? `Stored key ${keyPreview(storedKey)}` : "";
  row.preview.hidden = !storedKey;
  row.busy = false;
  row.card.removeAttribute("aria-busy");
  row.check.disabled = row.input.value.trim() === "";
  row.remove.disabled = !storedKey;
}

function paintDefaultProvider() {
  const select = elements.defaultProvider;
  const configured = configuredProviders(settings);
  select.replaceChildren();

  if (configured.length === 0) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Add a key first";
    placeholder.disabled = true;
    select.append(placeholder);
    select.value = "";
    select.disabled = true;
    return;
  }

  for (const id of configured) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = PROVIDERS[id].label;
    select.append(option);
  }

  select.disabled = false;
  select.value = settings.defaultProvider ?? "";
}

function paintMinLength() {
  elements.minLength.value = String(settings.minSelectionLength);
}

function setBusy(row, busy) {
  row.busy = busy;
  row.check.disabled = busy || row.input.value.trim() === "";
  row.remove.disabled = busy || !settings.keys[row.id];
  if (busy) row.card.setAttribute("aria-busy", "true");
  else row.card.removeAttribute("aria-busy");
}

function setStatus(node, message, tone) {
  node.textContent = message;
  node.classList.toggle("is-success", tone === "success");
  node.classList.toggle("is-error", tone === "error");
}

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
  if (!apiKey) {
    setStatus(row.status, "Paste an API key first.", "error");
    return;
  }

  setBusy(row, true);
  setStatus(row.status, "Checking…", "");

  try {
    await providerModule(row.id).checkKey({ apiKey });
  } catch (error) {
    setBusy(row, false);
    setStatus(
      row.status,
      error instanceof SearchError ? error.message : "The check failed. Check your connection and try again.",
      "error",
    );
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
    setStatus(row.status, "The key works, but it could not be saved. Try again.", "error");
    return;
  }

  paintRow(row.id);
  paintDefaultProvider();
  setStatus(row.status, `${PROVIDERS[row.id].label} key works. Saved.`, "success");
}

async function handleRemove(row) {
  if (!settings || row.busy || !settings.keys[row.id]) return;

  setBusy(row, true);
  setStatus(row.status, "", "");

  try {
    await updateSettings((current) => {
      const keys = { ...current.keys };
      delete keys[row.id];
      return {
        keys,
        defaultProvider: current.defaultProvider,
        minSelectionLength: current.minSelectionLength,
      };
    });
  } catch {
    setBusy(row, false);
    setStatus(row.status, "The key could not be removed. Try again.", "error");
    return;
  }

  paintRow(row.id);
  paintDefaultProvider();
  setStatus(row.status, "", "");
  setStatus(elements.saveStatus, `${PROVIDERS[row.id].label} key removed.`, "success");
}

async function handleDefaultChange() {
  if (!settings) return;

  const select = elements.defaultProvider;
  const chosen = select.value || null;
  select.disabled = true;

  try {
    await updateSettings((current) => ({
      keys: current.keys,
      defaultProvider: chosen,
      minSelectionLength: current.minSelectionLength,
    }));
    setStatus(elements.saveStatus, "Default provider saved.", "success");
  } catch {
    setStatus(elements.saveStatus, "The default provider could not be saved. Try again.", "error");
  }

  paintDefaultProvider();
}

async function handleMinLengthChange() {
  if (!settings) return;

  const requested = elements.minLength.valueAsNumber;

  try {
    await updateSettings((current) => ({
      keys: current.keys,
      defaultProvider: current.defaultProvider,
      minSelectionLength: requested,
    }));
    elements.minLength.value = String(settings.minSelectionLength);
    setStatus(elements.minLengthStatus, "Saved.", "success");
  } catch {
    setStatus(elements.minLengthStatus, "The selection length could not be saved. Try again.", "error");
  }
}
