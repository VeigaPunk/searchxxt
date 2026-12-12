// The provider registry. Each module owns one provider's request shapes; this file
// is the only place that maps an id to a module.

import * as exa from "./exa.js";
import * as parallel from "./parallel.js";
import * as brave from "./brave.js";
import { PROVIDER_IDS, PROVIDERS } from "../lib/contract.js";

/** Modules in display order. */
export const PROVIDER_MODULES = Object.freeze({ exa, parallel, brave });

/**
 * The module for [id], or null when the id names no provider.
 * @param {string|null} id
 */
export function providerModule(id) {
  return Object.hasOwn(PROVIDER_MODULES, id ?? "") ? PROVIDER_MODULES[id] : null;
}

/** Label for [id], or "Search" when none is chosen. */
export function providerLabel(id) {
  return PROVIDERS[id]?.label ?? "Search";
}

export { PROVIDER_IDS };
