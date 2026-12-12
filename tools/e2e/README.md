# Browser end-to-end verification

Three engine families are covered, each with a real, driven browser — no mocked
DOM, no faked results.

| Target | Driver | Command |
| --- | --- | --- |
| Chromium (Playwright bundled) | Playwright persistent context + raw CDP for the side panel | `BROWSER=chromium xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/verify.mjs` |
| Microsoft Edge (installed) | same, Playwright channel `msedge` | `BROWSER=msedge xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/verify.mjs` |
| Google Chrome (branded) | same, but loaded over CDP `Extensions.loadUnpacked` | `BROWSER=chrome EXECUTABLE_PATH=<chrome> LOAD_EXTENSION_VIA=cdp xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/verify.mjs` |
| Firefox desktop | geckodriver + Marionette (`tools/e2e/firefox.mjs`) | `xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/firefox.mjs` |

Setup: Node from fnm (`export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"`),
`NODE_PATH=$(npm root -g)` so the harness can import the global Playwright.
Evidence (screenshots + a results JSON per engine) lands in
`/fast/scratch/searchxxt-release/browsers/evidence/<target>/`.

## Why three Chromium-family commands

`verify.mjs` parameterises the browser, nothing else. All three run the identical
70-check suite (options page, selection → context-menu state, the menu click that
opens the side panel, streamed answers with citation pills and sources for Exa /
Parallel / Brave, the 401 notice, and Stop).

Branded **Google Chrome 137+ ignores `--load-extension`**, so it cannot be loaded
with the flag Chromium and Edge still accept. For Chrome the harness instead opens
a DevTools connection and calls `Extensions.loadUnpacked`, which is the supported
automated route on branded Chrome. `LOAD_EXTENSION_VIA=cdp` forces that path;
`EXECUTABLE_PATH` points at a specific binary. On this host `/opt/google/chrome/chrome`
is a symlink to Chromium (an omarchy shim), so the genuine Google Chrome package is
extracted to scratch and driven by its real binary.

## Why Firefox has its own harness

Playwright's Firefox **cannot load extensions**. Firefox is therefore driven with
geckodriver/Marionette (`tools/e2e/webdriver.mjs`), which can:

- install the extension as a temporary add-on from an XPI built from the Firefox
  target (`manifestFor("firefox")` → event page + `sidebar_action`);
- run script in the privileged chrome context (`executeChrome`) to read the
  extension's `moz-extension://` UUID and its background state;
- read and write the real `browser.storage` from the options page.

Provider traffic is intercepted by a local **CONNECT MITM proxy**
(`startConnectProxyMock` in `mock-provider.mjs`) whose CA is imported into the
throwaway Firefox profile with `certutil`. Nothing leaves the machine. The real
sidebar is captured with a full-screen X11 screenshot (`import -window root`),
because WebDriver only captures the content viewport, not browser chrome.

One subtlety the harness documents in-line: `sidebarAction.open()` is rejected
unless it runs inside a user-input handler, and `await import(...)` inside the
click handler would leave that handler. The click therefore preloads the modules
and settings first and calls the product's `runMenuClick` synchronously — exactly
how the real `contextMenus.onClicked` listener calls it.

## AMO validation

```
web-ext lint --source-dir <dist-firefox>
```

Clean for the Firefox target: 0 errors, 0 warnings, 0 notices.

## Firefox for Android — status: environment-blocked, partially verified

What was actually done (emulator `sdk_gphone64_x86_64`, Android 16):

- Downloaded the official Mozilla `fenix-162.0.multi.android-x86_64.apk` from
  ftp.mozilla.org and installed it on emulator-5596 (`versionName=162.0`).
- Built the Android target (`manifestFor("firefox-android")`): no `sidebar_action`,
  `background.scripts` event page, `gecko_android.strict_min_version=142.0`.
- `web-ext run -t firefox-android --adb-device emulator-5596 --firefox-apk org.mozilla.firefox`
  recognised the device, stopped and relaunched Firefox, and built the extension —
  the web-ext Android toolchain itself works.

What blocked the full smoke pass:

- The run then waits for Firefox's **Remote Debugging Server**, which requires
  enabling *Settings → Developer Tools → Remote debugging via USB* in the app UI.
  While tapping through the first-run onboarding, emulator-5596 crashed and
  disappeared from `adb devices`.
- The only remaining emulator (5590) refused the APK with
  `INSTALL_FAILED_INSUFFICIENT_STORAGE`, and its data could not be cleared because
  it hosts another task's clone setup.

So **no Android pass/fail is claimed**. The desktop code paths Android relies on
are in place and unit-tested: `browser-api.js` detects the missing sidebar/side
panel and falls back to opening `src/sidepanel.html` in a normal tab
(`openPanel` → `tabs.create`), the background skips context-menu wiring when
`contextMenus` is absent (Android has none), and the toolbar action opens that tab.

### Manual Android checklist (when a stable emulator/device is available)

1. Install Firefox for Android, finish onboarding, enable
   *Settings → Developer Tools → Remote debugging via USB*.
2. `web-ext run -t firefox-android --adb-device <serial> --firefox-apk org.mozilla.firefox --source-dir <dist-firefox-android>`.
3. Tap the Search toolbar action → the panel UI opens **in a full tab** (no sidebar
   exists on Android).
4. Open Settings (three-dot → Settings → Add-ons → Search) → paste a key, Check.
5. Type a question in the ask bar → streamed answer with citation pills.
6. Confirm there is no selection context-menu entry (Android has no `contextMenus`);
   the toolbar action is the only entry point.

## Manual checklist — branded Google Chrome

`--load-extension` is ignored, so load by hand:

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select the repository root (or `dist/chrome`).
3. Pin the toolbar action; clicking it opens the side panel.
4. Options, selection context menu, streamed answer, 401 and Stop behave as in the
   automated Chromium run.
