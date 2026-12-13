// Per-browser manifest data. `manifest.json` stays the canonical Chrome/Edge MV3
// manifest so the repository root can still be loaded unpacked with no build step;
// the Firefox variants are derived from it here, so keys never drift apart.
//
// The packager (tools/build.mjs, owned by the release slice) consumes this module:
//   import { manifestFor, targets } from "./browser-targets.mjs";
//   writeFileSync(path.join(distDir, "manifest.json"), JSON.stringify(manifestFor(target), null, 2));
// The e2e harness builds its Firefox directory the same way.

import { readFileSync } from "node:fs";

const base = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));

/** Add-on id used for AMO signing and for Firefox's storage/UUID identity. */
export const GECKO_ID = "search@searchxxt";

/**
 * 140 is the first Firefox that understands data_collection_permissions, which
 * AMO requires for new submissions since 2025-11-03; on Android that key needs
 * 142. Both are far above the real floor (112 for a module event page, 115 for
 * storage.session).
 */
export const FIREFOX_MIN_VERSION = "140.0";
export const FIREFOX_ANDROID_MIN_VERSION = "142.0";

/** Manifest for Firefox desktop: event page + sidebar instead of side panel. */
function firefoxManifest() {
  const manifest = {
    ...base,
    permissions: base.permissions.filter((permission) => permission !== "sidePanel"),
    browser_specific_settings: {
      gecko: {
        id: GECKO_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        // What leaves the browser, and only to the provider the user configured:
        //   authenticationInfo - the provider API key the user pasted in;
        //   searchTerms        - the question typed into the ask bar;
        //   websiteContent     - the page text the user selected to search.
        // Nothing is sent anywhere else, and the extension itself collects
        // nothing, so "none" would be a false declaration under AMO's 2025-11-03
        // data-collection rules.
        data_collection_permissions: {
          required: ["authenticationInfo", "searchTerms", "websiteContent"],
        },
      },
      // An empty object would opt into Android with no version bound.
      gecko_android: { strict_min_version: FIREFOX_ANDROID_MIN_VERSION },
    },
    background: { scripts: ["src/background.js"], type: "module" },
    action: { ...base.action, default_icon: base.icons },
    sidebar_action: {
      default_panel: "src/sidepanel.html",
      default_title: base.action?.default_title ?? base.name,
      default_icon: { "16": "icons/icon16.png", "32": "icons/icon32.png", "48": "icons/icon48.png" },
      // Opening a sidebar the user did not ask for on install is hostile.
      open_at_install: false,
    },
  };
  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;
  return manifest;
}

/**
 * Manifest for Firefox on Android: no sidebar_action (unsupported there), so the
 * toolbar action opens src/sidepanel.html in a normal tab instead.
 */
function firefoxAndroidManifest() {
  const manifest = firefoxManifest();
  delete manifest.sidebar_action;
  // Fenix does not implement the menus API, and a permission it cannot grant
  // is a manifest warning on every install. The background already skips menu
  // registration when `contextMenus` is absent, and the action opens the panel.
  manifest.permissions = manifest.permissions.filter((permission) => permission !== "contextMenus");
  return manifest;
}

/**
 * 16.4 is the first Safari with a module service worker (`background.type`) and
 * `storage.session`, both of which the background and the panel rely on.
 */
export const SAFARI_MIN_VERSION = "16.4";

/**
 * Manifest for Safari on macOS, iOS and iPadOS, the input to Apple's Safari Web
 * Extension Packager. Safari has neither the side panel nor the sidebar, so the
 * same panel page is the toolbar popup (a popover on macOS and iPadOS, a sheet
 * on iPhone). Safari ignores the `contextMenus` permission on iOS, where it has
 * no context menus; the popup reads the page's selection instead.
 */
function safariManifest() {
  const manifest = {
    ...base,
    permissions: base.permissions.filter((permission) => permission !== "sidePanel"),
    action: { ...base.action, default_popup: "src/sidepanel.html" },
    browser_specific_settings: { safari: { strict_min_version: SAFARI_MIN_VERSION } },
  };
  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;
  return manifest;
}

/**
 * @param {"chrome"|"edge"|"firefox"|"firefox-android"|"safari"} target
 * @returns {object} the manifest object to write as manifest.json for that target
 */
export function manifestFor(target) {
  switch (target) {
    case "chrome":
    case "edge":
      // Same manifest: Edge implements the Chromium sidePanel MV3 surface.
      return base;
    case "firefox":
      return firefoxManifest();
    case "firefox-android":
      return firefoxAndroidManifest();
    case "safari":
      return safariManifest();
    default:
      throw new Error(`Unknown browser target: ${target}`);
  }
}

/** Target metadata for packagers: which manifest, and what the store package is. */
export const targets = {
  chrome: { manifest: "chrome", store: "chrome-web-store" },
  edge: { manifest: "edge", store: "edge-add-ons" },
  firefox: { manifest: "firefox", store: "amo" },
  "firefox-android": { manifest: "firefox-android", store: "amo-android" },
  safari: { manifest: "safari", store: "app-store" },
};

/** Convenience for build scripts: pretty manifest JSON with a trailing newline. */
export function manifestJsonFor(target) {
  return `${JSON.stringify(manifestFor(target), null, 2)}\n`;
}
