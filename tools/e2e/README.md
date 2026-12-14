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
106-check suite: the options page (key check, default-provider tiles and arrow keys,
Replace and Escape, Remove with confirmation and the default handed on, no accent
button until a key is typed), selection → context-menu state, the menu click that opens
the side panel, streamed answers with citation pills and sources for Exa / Parallel /
Brave, the 401 notice, Stop, Enter and Shift+Enter, Stop in the send slot, Escape, Copy
answer, the Appearance choice reaching the panel, links and selection while an answer
streams, Enter during a run, bracketed numbers (`[2024]`, `arr[3]`, an unknown `[9]`),
and a context-menu hand-off that keeps a typed draft. Scripted answers come from the
mock's `script` mode (`exaDelta` / `exaCitations` in `fixtures.mjs`).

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

## Native context menu — Chromium and Firefox desktop

`verify.mjs` checks the menu state and then calls the product's click handler itself,
because Playwright cannot click a browser menu. `native-menu.mjs` goes one step
further and drives the **real native menu**:

```
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
NODE_PATH=$(npm root -g) xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/native-menu.mjs
```

- Chromium: real mouse drag over the fixture paragraph, real right-click via
  Playwright on the X11 display, `import -window root` screenshot, menu region found
  by pixel diff, tesseract TSV locates the `Search “…” with Exa` row, and
  `xdotool mousemove/click` activates it. The side panel is then read over CDP:
  `search.pendingQuery`, the panel request to `api.exa.ai/answer`, the rendered
  answer, citation pills and two sources. A second phase repeats the right-click on
  the 8-character fixture: the menu opens, OCR finds **no** Search/Exa row, and the
  popup is one row shorter.
- Firefox desktop: geckodriver/Marionette loads the Firefox target, a real X11
  right-click opens the native menu, OCR finds the item, and the real sidebar
  renders the mock answer. Firefox's menu popup does not accept synthesized pointer
  clicks under Xvfb (`xdotool getmouselocation` reports `window:0`), so the item is
  activated with `End` + `Return`; the menu itself is the browser's real native menu.

Requires `xdotool`, ImageMagick, `tesseract`, `xorg-xwininfo` and `xorg-xdpyinfo`.
Evidence default: `/fast/scratch/searchxxt-store/verify/evidence/native-menu/`
(`01-menu-nine.png`, `02-panel-opened.png`, `03-menu-eight.png`, `04-menu-long.png`,
`05-panel-long.png`, the Firefox pair, OCR TSVs and `native-menu-results.json`).
Last run: **38/38 checks passed** (30 Chromium + 8 Firefox).

## Firefox for Android — verified on emulator-5592

The Android target is verified end to end on a real Fenix build. Harness:

```
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
node tools/e2e/android.mjs
```

Defaults: device `emulator-5592`, AVD `searchxxt_verify` in `$SCRATCH/avd`, evidence
`$SCRATCH/evidence/` (`SCRATCH` defaults to `/fast/scratch/searchxxt-store/verify/android`).
`emulator-5590` and `emulator-5600` belong to other tasks and are refused unless
`ALLOW_FOREIGN_DEVICE=1`. When the device is not running, the harness boots the AVD itself.

Creating the AVD (once; it lives in scratch, not in `~/.android`). The SDK needs
`emulator`, `platform-tools`, `cmdline-tools;latest` and
`system-images;android-36;google_apis;x86_64`:

```
A=/fast/scratch/searchxxt-polish/pipeline/android   # or any scratch directory
mkdir -p $A/avd $A/emuhome
export ANDROID_AVD_HOME=$A/avd ANDROID_EMULATOR_HOME=$A/emuhome ANDROID_SDK_ROOT=$HOME/Android/Sdk
echo no | $ANDROID_SDK_ROOT/cmdline-tools/latest/bin/avdmanager create avd -n searchxxt_verify \
  -k "system-images;android-36;google_apis;x86_64" -p $A/avd/searchxxt_verify.avd
sed -i -e 's/^hw.lcd.width=.*/hw.lcd.width=540/' -e 's/^hw.lcd.height=.*/hw.lcd.height=960/' \
  -e 's/^hw.lcd.density=.*/hw.lcd.density=240/' -e 's/^hw.keyboard=.*/hw.keyboard=no/' \
  $A/avd/searchxxt_verify.avd/config.ini
```

`hw.keyboard=no` keeps the on-screen keyboard, which the composer check needs; 540 px at
240 dpi is a 360 CSS px tab. Run:

```
SCRATCH=$A ANDROID_AVD_HOME=$A/avd ANDROID_EMULATOR_HOME=$A/emuhome ANDROID_SDK_ROOT=$HOME/Android/Sdk \
  FIREFOX_APK=<cached fenix-162.0 apk, optional> TMPDIR=$A/tmp node tools/e2e/android.mjs
```

Stop the emulator with `adb -s emulator-5592 emu kill`; delete the AVD with
`ANDROID_AVD_HOME=$A/avd avdmanager delete avd -n searchxxt_verify` (or remove `$A/avd`).

Environment used (2026-12-12):

| Item | Value |
| --- | --- |
| Guest | `emulator-5592`, Android 16, `x86_64`, 540x960 @240 dpi |
| AVD | `searchxxt_verify` (google_apis image, `-no-window -gpu host -memory 2048 -cores 4 -selinux permissive -writable-system`) |
| Firefox | Mozilla Fenix **162.0**, `versionCode=2016200158`, package `org.mozilla.firefox` |
| APK | `https://ftp.mozilla.org/pub/fenix/releases/162.0/android/fenix-162.0-android-x86_64/fenix-162.0.multi.android-x86_64.apk` |
| APK SHA-256 | `7dc2611525fd36611ead5cf421b595b5b9b997d0992cb3ca4b447889751faf34` (144,478,303 bytes) |
| web-ext | 10.10.0 (fnm global) |

Procedure (all automated by `android.mjs`):

1. `adb root` (only when adbd is not root yet; it restarts adbd); confirm Android 16 /
   x86_64. Install the APK if absent; a fresh install is launched once so Fenix creates
   its profile, and Fenix's own "Remote debugging via USB" preference
   (`pref_key_remote_debugging` in `fenix_preferences.xml`) is switched on for web-ext.
2. Build the Android target from `tools/browser-targets.mjs`:
   `manifestFor("firefox-android")` (no `sidebar_action`, event page,
   `gecko_android.strict_min_version=142.0`).
3. Put the stand-in CA (`tools/e2e/android-proxy.mjs`, which reuses the
   `mock-provider.mjs` CONNECT MITM) and proxy prefs
   (`network.proxy.ssl=127.0.0.1:8080`) into the guest's Firefox profile with
   `certutil`, then `adb reverse tcp:8080 tcp:8080`. Nothing leaves the machine.
4. `web-ext run --target=firefox-android --android-device=emulator-5592
   --firefox-apk=org.mozilla.firefox --source-dir=<dist-firefox-android> --no-reload`
   installs the add-on as a temporary add-on and prints its RDP port. (This target
   does not support `--start-url`.)
5. Drive the real options page and panel tab over the RDP console
   (`tools/e2e/android-rdp.mjs`): the options page, the key check (Check and save), the default
   provider, a streamed answer, Stop, and the Android API surface. Screenshots come
   from `adb exec-out screencap`. Fenix's first-run cards (welcome, the system "default
   browser" dialog, its own default-browser card) are walked with Continue / Cancel /
   Not now, each keyed to the screen's heading.
6. On both pages: a phone-width viewport, no horizontal overflow, the bundled font
   loaded and used, and control sizes under a coarse pointer. A real tap on the question
   box must open the on-screen keyboard with the composer still inside the visible
   viewport.

Touch sizes: the emulator's virtio touchscreen also declares a stylus, so Gecko reports
`pointer: fine` (and no `any-pointer: coarse`). The pages' 44 px `(pointer: coarse)`
sizing is then not in effect, and the harness records the control sizes as a note
instead of asserting them. A phone without a stylus reports `coarse`.

Last run on the 0.2.0 tree: **40/40 checks passed** (2026-12-13, fresh AVD).

- The options page renders all three provider cards on Android.
- A key checked against the stand-in is stored: `Brave Search key works. Saved.`,
  `keys.brave` and `defaultProvider=brave` in `browser.storage.local`.
- The panel (opened from the toolbar action) renders **in a normal tab**, because
  Android has no sidebar or side panel.
- Asking a question streams the Brave mock answer
  `Paris is the capital.[1] It has 2.1 million residents.` with one source and one
  citation pill, and the stand-in records
  `https://api.search.brave.com/res/v1/chat/completions`.
- With the stand-in holding the stream open, **Stop** appears, ends the run and
  shows `Stopped.` with no error.
- `browser.contextMenus`, `browser.sidebarAction` and `browser.sidePanel` are all
  `undefined`; `tabs` and `storage` are present; the background reports `RUNNING`
  and logcat has no extension runtime errors.

Caveats and one finding:

- The temporary add-on is removed when Firefox restarts, so the harness reinstalls
  it every run. The extension UUID is read from the profile's
  `extensions.webextensions.uuids`.
- The Android manifest drops `contextMenus`, which Fenix cannot grant; the install
  warning the 0.1.0 build logged is gone, and the harness asserts the permission is
  absent. The background skips menu wiring whenever the menus API is missing.
- A fresh Fenix profile can sit on its home screen with no content tab, and RDP lists
  only real tabs. When none exists the harness dismisses the "extension was added"
  dialog and hands Fenix a package-only `VIEW` intent for `https://example.com`; an
  explicit `-n org.mozilla.firefox/.App` component only resumes the home screen.
- Fenix sometimes does not answer `listAddons` while pages are busy. That check is
  retried and, if it stays silent, recorded as a note: the options page and panel
  assertions above already prove the add-on is installed and running.
- Rejected-key UI was also exercised against the **real** Brave endpoint with a
  fake key before the stand-in existed: `Brave Search didn't accept that API key.
  Check it at api-dashboard.search.brave.com.` The automated run uses the stand-in
  so the accepted path (stored key, streamed answer, Stop) is repeatable offline.

## Manual checklist — branded Google Chrome

`--load-extension` is ignored, so load by hand:

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select the repository root (or `dist/chrome`).
3. Pin the toolbar action; clicking it opens the side panel.
4. Options, selection context menu, streamed answer, 401 and Stop behave as in the
   automated Chromium run.
