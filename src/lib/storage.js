// The only configuration surface's storage: `chrome.storage.local` behind a tiny
// promise API. Everything here is injectable so the options page and the tests can
// drive it without a browser.

import { PROVIDERS, PROVIDER_IDS, isProviderId } from "./contract.js";

/** Selection length below which the context-menu entry stays hidden. */
export const DEFAULT_MIN_SELECTION = 9;
/** A threshold outside this range is clamped; 1 is the smallest useful setting. */
export const MIN_SELECTION_FLOOR = 1;
export const MIN_SELECTION_CEILING = 5000;

/** The `chrome.storage.local` key holding every setting. */
export const SETTINGS_KEY = "search.settings";

/** Shape stored under [SETTINGS_KEY]. Keys are the provider ids; an absent key means "not set". */
export function defaultSettings() {
  return { keys: {}, defaultProvider: null, minSelectionLength: DEFAULT_MIN_SELECTION };
}

/**
 * Coerces stored or user-entered settings into the canonical shape.
 * A default provider without a key is dropped: it cannot be searched with.
 */
export function normalizeSettings(value) {
  const settings = defaultSettings();
  const keys = value && typeof value === "object" ? value.keys : null;
  if (keys && typeof keys === "object") {
    for (const id of PROVIDER_IDS) {
      const key = keys[id];
      if (typeof key === "string" && key.trim()) settings.keys[id] = key.trim();
    }
  }
  const minimum = Number(value?.minSelectionLength);
  settings.minSelectionLength = Number.isFinite(minimum)
    ? Math.min(MIN_SELECTION_CEILING, Math.max(MIN_SELECTION_FLOOR, Math.trunc(minimum)))
    : DEFAULT_MIN_SELECTION;
  const chosen = value?.defaultProvider;
  if (isProviderId(chosen) && settings.keys[chosen]) settings.defaultProvider = chosen;
  return settings;
}

/** Provider ids that have a key, in display order. */
export function configuredProviders(settings) {
  return PROVIDER_IDS.filter((id) => Boolean(settings.keys[id]));
}

/** The provider every search uses, or null when none is usable. */
export function effectiveProvider(settings) {
  return settings.defaultProvider && settings.keys[settings.defaultProvider]
    ? settings.defaultProvider
    : null;
}

/** Menu title for [provider]; generic when no provider is configured. */
export function menuTitle(provider) {
  return provider ? `Search “%s” with ${PROVIDERS[provider].label}` : "Search “%s”";
}

/**
 * Settings store over a `chrome.storage.local`-shaped [area]. Pass
 * `chrome.storage.local` in the extension and a fake in tests.
 */
export function createSettingsStore(area) {
  return {
    async load() {
      const stored = await area.get(SETTINGS_KEY);
      return normalizeSettings(stored?.[SETTINGS_KEY]);
    },
    async save(settings) {
      const next = normalizeSettings(settings);
      await area.set({ [SETTINGS_KEY]: next });
      return next;
    },
  };
}
