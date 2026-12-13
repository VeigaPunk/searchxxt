// Thin promise-based facade over the WebExtension namespace, so the rest of the
// extension never touches `chrome.*` or `browser.*` directly.
//
// Engines are detected by the APIs they expose, never by user agent:
//   - Chrome / Edge: `chrome`, `sidePanel`, an MV3 service worker.
//   - Firefox desktop: `browser`, `sidebarAction`, an MV3 event page.
//   - Firefox for Android: `browser`, but no side panel, no sidebar and no
//     context menus; the panel page opens in a normal tab instead.
//   - Safari (macOS, iOS, iPadOS): `browser`, no side panel and no sidebar, so
//     the Safari build declares the panel page as the toolbar popup
//     (`action.default_popup`). iOS also has no context menus.
//
// Everything is built synchronously, so the background can register its listeners
// at module evaluation time, which both MV3 service workers and Firefox event
// pages require.

/**
 * The namespace to use: Firefox's promise-based `browser` when it exists, else
 * Chrome's `chrome`. Firefox also exposes a `chrome` alias, but its promise
 * behaviour differs per API, so `browser` always wins there.
 * @param {object} [scope]
 */
export function resolveNamespace(scope = globalThis) {
  return scope.browser ?? scope.chrome ?? null;
}

/** Where the panel page lives, shared by every way of opening it. */
export const PANEL_PAGE = "src/sidepanel.html";

/**
 * Fragment marking the panel page as opened in a normal tab, as opposed to the
 * toolbar popup that shows the same page on engines that declare one.
 */
export const TAB_HASH = "#tab";

/**
 * @param {object} ns a WebExtension namespace (`browser` or `chrome`)
 * @returns the facade used by the background, the panel and the click handler
 */
export function createBrowserApi(ns) {
  if (!ns) throw new TypeError("createBrowserApi needs a WebExtension namespace");
  const menus = ns.contextMenus ?? ns.menus ?? null;
  const sidebar = ns.sidebarAction ?? null;
  const sidePanel = ns.sidePanel ?? null;
  const storage = ns.storage ?? {};
  const action = ns.action ?? null;
  // `getBrowserInfo` is Firefox-only and exists on Android too, where the
  // sidebar API is absent.
  const isFirefox = typeof ns.runtime?.getBrowserInfo === "function" || Boolean(sidebar);
  const hasMenus = Boolean(menus);
  const hasSidebar = Boolean(sidebar);
  const hasSidePanel = Boolean(sidePanel);
  // Only a manifest that declares the panel as the toolbar popup (the Safari
  // build) has one; then the toolbar button opens it and onClicked never fires.
  const manifest = typeof ns.runtime?.getManifest === "function" ? ns.runtime.getManifest() : null;
  const hasPopup = !hasSidePanel && !hasSidebar && typeof manifest?.action?.default_popup === "string";

  const runtime = {
    // Set only around a contextMenus callback, mirroring Chrome's convention so
    // the click handler can keep reading it.
    lastError: undefined,
    onInstalled: ns.runtime?.onInstalled ?? null,
    onStartup: ns.runtime?.onStartup ?? null,
    onMessage: ns.runtime?.onMessage ?? null,
    getURL: (path) => ns.runtime.getURL(path),
    openOptionsPage: () => Promise.resolve(ns.runtime.openOptionsPage()),
    sendMessage: (message) => Promise.resolve(ns.runtime.sendMessage(message)),
    getPlatformInfo: ns.runtime?.getPlatformInfo
      ? () => Promise.resolve(ns.runtime.getPlatformInfo())
      : null,
  };

  /**
   * Firefox returns promises from every API. Chrome's storage, runtime and
   * sidePanel APIs return promises in MV3, but contextMenus only does so from
   * 123 while this extension supports 116, so menu calls use the callback form
   * there and surface failures through `runtime.lastError`.
   */
  function menuCall(method, ...args) {
    if (!menus) return Promise.reject(new Error("This browser has no context-menu API."));
    if (isFirefox) {
      try {
        return Promise.resolve(menus[method](...args));
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return new Promise((resolve, reject) => {
      try {
        menus[method](...args, () => {
          const error = ns.runtime.lastError;
          if (error) reject(new Error(error.message));
          else resolve();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function storageArea(name) {
    const area = storage[name];
    if (!area) return null;
    return {
      get: (keys) => Promise.resolve(area.get(keys)),
      set: (items) => Promise.resolve(area.set(items)),
      remove: (keys) => Promise.resolve(area.remove(keys)),
      clear: () => Promise.resolve(area.clear()),
      onChanged: area.onChanged ?? null,
      // Chrome-only: Firefox has no setAccessLevel, so callers must guard.
      setAccessLevel:
        typeof area.setAccessLevel === "function"
          ? (level) => Promise.resolve(area.setAccessLevel(level))
          : null,
    };
  }

  /**
   * Opens the panel UI, whichever surface the browser has. On Chrome/Edge the
   * caller must still be inside a user gesture; on Firefox desktop
   * `sidebarAction.open()` has the same rule; on Android a new tab needs none.
   */
  function openPanel(options = {}) {
    if (hasSidePanel) return Promise.resolve(sidePanel.open({ windowId: options.windowId }));
    if (hasSidebar) return Promise.resolve(sidebar.open());
    if (hasPopup) return openPopupOrTab();
    return Promise.resolve(ns.tabs.create({ url: ns.runtime.getURL(PANEL_PAGE) }));
  }

  /**
   * Safari: show the toolbar popup where `action.openPopup` exists and is
   * allowed, else the same page in a tab, marked so it lays out as a page.
   */
  function openPopupOrTab() {
    const openTab = () => Promise.resolve(ns.tabs.create({ url: ns.runtime.getURL(`${PANEL_PAGE}${TAB_HASH}`) }));
    if (typeof action?.openPopup !== "function") return openTab();
    try {
      return Promise.resolve(action.openPopup()).catch(openTab);
    } catch {
      return openTab();
    }
  }

  return {
    isFirefox,
    hasMenus,
    hasSidebar,
    hasSidePanel,
    hasPopup,
    runtime,
    storage: {
      local: storageArea("local"),
      session: storageArea("session"),
      onChanged: storage.onChanged ?? null,
    },
    contextMenus: {
      create: (properties) => menuCall("create", properties),
      remove: (id) => menuCall("remove", id),
      removeAll: () => menuCall("removeAll"),
      onClicked: menus?.onClicked ?? null,
      /**
       * Accepts Chrome's optional trailing callback, because the click handler
       * predates the promise form and reports failures via `runtime.lastError`.
       */
      update(id, properties, callback) {
        const promise = menuCall("update", id, properties);
        if (typeof callback !== "function") return promise;
        return promise.then(
          () => {
            runtime.lastError = undefined;
            callback();
          },
          (error) => {
            runtime.lastError = { message: error.message };
            try {
              callback();
            } finally {
              runtime.lastError = undefined;
            }
          },
        );
      },
    },
    // The click handler calls api.sidePanel.open({windowId}) on every engine, so
    // this shim is always present and routes to the right surface: the native
    // side panel on Chrome/Edge, the sidebar on Firefox desktop, a tab on
    // Android. setPanelBehavior is meaningful only on the native side panel.
    sidePanel: {
      open: (options = {}) => openPanel(options),
      setPanelBehavior: (behavior) =>
        hasSidePanel ? Promise.resolve(sidePanel.setPanelBehavior(behavior)) : Promise.resolve(),
    },
    // Firefox desktop's sidebar; null on Chromium and on Android.
    sidebarAction: hasSidebar
      ? {
          open: () => Promise.resolve(sidebar.open()),
          close: () => Promise.resolve(sidebar.close()),
          toggle: () => Promise.resolve(sidebar.toggle()),
          isOpen: (options = {}) => Promise.resolve(sidebar.isOpen(options)),
        }
      : null,
    action: { onClicked: action?.onClicked ?? null },
    tabs: {
      onUpdated: ns.tabs?.onUpdated ?? null,
      onRemoved: ns.tabs?.onRemoved ?? null,
      create: (properties) => Promise.resolve(ns.tabs.create(properties)),
    },
    /**
     * The visible text the user has selected in the active tab's top frame, as
     * cleaned by the content script, or "" when there is none or the page does
     * not run the script. Needs no `tabs` permission: only the tab id is read.
     */
    async activeSelection() {
      if (typeof ns.tabs?.query !== "function" || typeof ns.tabs?.sendMessage !== "function") return "";
      try {
        const [tab] = await Promise.resolve(ns.tabs.query({ active: true, currentWindow: true }));
        if (tab?.id === undefined) return "";
        const reply = await Promise.resolve(ns.tabs.sendMessage(tab.id, { type: SELECTION_REQUEST }, { frameId: 0 }));
        return typeof reply?.text === "string" ? reply.text : "";
      } catch {
        // No content script in that tab (a browser page, or no site access).
        return "";
      }
    },
    /** Cross-engine open used by the click handler and the toolbar action. */
    openPanel,
    /** Restricts settings storage to extension contexts where the API exists. */
    async restrictStorage() {
      const setAccessLevel = storageArea("local")?.setAccessLevel;
      if (!setAccessLevel) return false;
      await setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      return true;
    },
    /** Chrome/Edge only: make the toolbar button open the side panel. */
    async openPanelOnActionClick() {
      if (!hasSidePanel) return false;
      await sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
      return true;
    },
  };
}

/** Message the panel sends to a tab's content script to read its selection. */
export const SELECTION_REQUEST = "selection-request";

/** The facade for the real browser this module is loaded in; null under Node. */
export const api = resolveNamespace() ? createBrowserApi(resolveNamespace()) : null;
