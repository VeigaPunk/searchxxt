# Search

**Latest release:** [github.com/VeigaPunk/searchxxt/releases/latest](https://github.com/VeigaPunk/searchxxt/releases/latest) — chrome.zip · edge.zip · firefox.zip

Search is a Manifest V3 browser extension that answers a question with a streamed Markdown answer in the side panel, with numbered `[n]` citations and a source list. Ask in the panel, or highlight text on a page and use the context menu; the question is sent to the one provider you configured — Exa, Parallel or Brave Search — and the answer renders as it arrives.

![Search side panel](store/screenshots/sidepanel-1280x800.png)

## Features

- Question box docked at the bottom of the side panel: Enter sends, Shift+Enter starts a new line, and Enter while an answer is arriving asks the new question; the toolbar button opens the panel.
- Answers stream into the panel as Markdown.
- Numbered citation pills in the answer; each jumps to its source and highlights it.
- Source list with favicon (a letter when there is none), title and domain.
- **Copy answer**, and **Retry** for an answer that was stopped or failed.
- Context-menu entry `Search “<text>” with <Provider>` for highlighted text.
- One API key per provider, validated with the provider's cheapest authenticated call before it is stored (**Check and save**); a saved key is shown masked, with **Replace** and **Remove** (Remove asks first).
- A single default provider; it is the only provider searched with.
- Minimum selection length (default 9) below which the context-menu entry stays hidden.
- **Stop**, in the send button's place, ends the running request (Escape does too).
- Appearance: System (follows `prefers-color-scheme`), Light or Dark, chosen in Settings; a change reaches every open extension page at once.
- The same look as the Search Android app: its colours, its mark, and its typeface, JetBrains Mono NL Nerd Font Mono, bundled with the extension (see [Fonts](#fonts)).
- Chrome, Edge, Firefox and Firefox for Android builds from one source tree, with per-store submission bundles, a package validator and a dry-run-first publish tool.

## Install

Store listings are not live yet. Each link below will be added when the listing is approved.

### Chrome Web Store

_Pending review, not live._ Version 0.2.0 was submitted on 2026-12-13 and replaced the 0.1.1 submission under review (item `mhddiememndedkgjfafpiiodfhidcomc`); the listing URL will be <https://chromewebstore.google.com/detail/mhddiememndedkgjfafpiiodfhidcomc>.

### Microsoft Edge Add-ons

_In review, not live._ Version 0.2.0 was submitted on 2026-12-13, replacing the 0.1.1 submission under review, and submitted again on 2026-12-14, which restarted its review. The listing URL will be <https://microsoftedge.microsoft.com/addons/detail/ecnoepcojiaihpanbmmhldiheondkbgk>, and it only works once Microsoft publishes it.

### Firefox Add-ons

_Awaiting review, not live._ Version 0.2.0 was submitted to AMO on 2026-12-13 and replaced 0.1.1, which was still awaiting review; AMO signs the package and runs review before the listing <https://addons.mozilla.org/firefox/addon/search-cited-answers/> goes live.

## Sideload

Build the unpacked trees first:

```sh
npm run build
```

The command writes `dist/chrome/`, `dist/edge/` and `dist/firefox/`.

### Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose `dist/chrome`.

Chrome 116 or newer is required.

### Edge

1. Open `edge://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose `dist/edge`.

### Firefox

1. Run `npm run build`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on** and choose `dist/firefox/manifest.json`.

The temporary add-on is removed when Firefox restarts. A permanent install needs an add-on signed by AMO, because Firefox requires signed MV3 extensions: submit `dist/firefox.zip` to AMO and install the signed XPI. The unsigned ZIP in `dist/` is submission input, not a permanent install.

### Firefox for Android

Firefox for Android 142 or newer is supported. The same AMO-signed add-on installs there; Fenix has no sidebar and no context-menu API, so the toolbar button opens the answer in a normal tab and no menu entry is added. This target is exercised end to end on a real Fenix build by `node tools/e2e/android.mjs` (emulator, screenshots and assertions under `tools/e2e/README.md`).

## Use

1. Open the extension's options page (Chrome: `chrome://extensions` → **Details** → **Extension options**).
2. Paste a key for at least one provider and press **Check and save**. The key is stored only after the provider accepts it.
3. Choose the default provider. Only providers with a stored key can be chosen.
4. Type a question in the box at the bottom of the side panel and press Enter, or highlight text on a page and choose `Search “<text>” with <Provider>` from the context menu. The selection becomes the question.
5. Press **Stop** to end an answer that is still streaming.

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| API keys | none | One per provider. A key is stored only after **Check and save** accepts it. |
| Default provider | none | Limited to providers with a stored key; it is the only provider searched with. |
| Minimum selection length | 9 | Clamped to 1..5000. Shorter selections do not get a context-menu entry. |
| Appearance | System | System, Light or Dark. A display preference kept in the extension pages' own `localStorage` on this device; it is not part of the settings record and never leaves the browser. |

## Privacy

- API keys and settings are stored only in `chrome.storage.local` on the machine, with storage access set to `TRUSTED_CONTEXTS` so content scripts cannot read them.
- The appearance choice is kept in the extension pages' `localStorage` on the device and is never sent anywhere.
- There is no project server, no analytics and no history.
- A question, including highlighted text used as one, is sent only to the provider selected as default, directly from the extension.
- Selection changes are passed by the content script to the service worker and kept in memory. When you choose the context-menu entry, the selected question is handed to the panel through `chrome.storage.session` and removed after the panel reads it; session storage is cleared when the browser closes.
- Permissions: `storage`, `contextMenus` and `sidePanel`; host permissions for the three provider APIs only.

See [PRIVACY.md](PRIVACY.md) for the full policy.

## Development

Node.js 20 or newer is required. On this host, use the fnm Node from `~/.local/share/fnm/aliases/default/bin`. The extension is plain ES modules with no runtime or development dependencies and no build step for development; load the repository root unpacked while iterating.

```sh
npm test
npm run check
npm run validate
```

`npm test` runs the `node:test` unit tests. `npm run check` runs `node --check` over the sources. `npm run validate` checks the zips and submission bundles in `dist/` (see [Release packaging](#release-packaging)).

```sh
npm run e2e
npm run screenshots
```

`npm run e2e` runs `xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/verify.mjs`, a Playwright Chromium check that loads the extension and drives the options page and side panel against a local HTTPS stand-in for the provider APIs, so nothing leaves the machine. It needs Playwright, `xvfb` and `openssl` on the PATH. Screenshots and `verify-results.json` go to the directory named by `EVIDENCE`, default `/fast/scratch/searchxxt-ext/evidence`.

`npm run screenshots` drives the real extension in Chromium and writes the listing artwork: the three 1280×800 screenshots (the real options page, light and with Dark chosen in its Appearance control, and the real side panel, each placed beside the listing copy), the 440×280 small promo tile and the 1400×560 marquee. The marketing parts are drawn by `tools/store-art.mjs` with the extension's own `src/ui/base.css` and bundled font, so they match the pages; `npm run store-art` redraws the small tile alone. Every file is checked against its exact pixel size, and a render fails if the bundled font did not load.

```sh
npm run icons
node tools/icons.mjs --check
```

Every icon is rendered from one vector source, `store/brand/mark.svg` (the Search app's mark: a white lens on a `#1F40ED` disc): `icons/icon{16,32,48,96,128}.png`, the full-bleed `store/icon-master-128.png` used for the Edge and AMO icon upload, and the 300×300 Edge logo. `tools/icons.mjs` computes each pixel from the geometry itself, without a browser or an image library, so the output is identical on every machine. The 128 px icon is 96 px of artwork in 16 px of transparent padding, per Chrome's guidance; at 16 px the lens is fitted to the pixel grid so it stays sharp in the toolbar. `npm test` fails when a committed icon no longer matches the source.

### Listing copy

`store/listing.json` is the only place listing text is edited. `store/listing.md` is generated from it:

```sh
npm run listing
```

`npm run release` fails when `store/listing.md` is stale. Per-store ready-to-paste bundles land in `dist/submission/<store>/`, each with a `listing.json` containing every form field, the images that store accepts, and a `CHECKLIST.md`. The requirements and their sources are in [`store/REQUIREMENTS.md`](store/REQUIREMENTS.md).

## Release packaging

```sh
npm run build
```

`npm run build` runs `node tools/build.mjs` and writes unpacked trees plus one ZIP per target:

```text
dist/
  chrome/
  edge/
  firefox/
  chrome.zip
  edge.zip
  firefox.zip
```

```sh
npm run release
```

`npm run release` runs `node tools/package.mjs`. The current version is 0.2.0. It builds all three targets, writes the per-store submission bundles, checks that a second build produces identical zip and bundle bytes, validates everything, and writes `dist/release.json` with the size and SHA-256 hash of every archive:

```text
dist/
  chrome/  edge/  firefox/        unpacked trees
  chrome.zip  edge.zip  firefox.zip
  submission/
    chrome/   chrome.zip  listing.json  CHECKLIST.md  images/
    edge/     edge.zip    listing.json  CHECKLIST.md  images/
    firefox/  firefox.zip listing.json  CHECKLIST.md  images/
  release.json  SHA256SUMS
```

`node tools/validate-packages.mjs` is part of `npm run release` and also runs on its own. For every zip it checks: `manifest.json` at the root, version agreement with `package.json` and `store/listing.json`, every file the manifest references, declared icon pixel sizes read from PNG headers, no dotfiles/tests/tools/store/source maps, the per-store package limits, and the listing text limits. It also reads the packaged pages, stylesheets and modules: every `<script src>`, `<link href>`, CSS `url()`/`@import` and relative `import` must resolve to a file inside the package and none may load from the network, and fonts must ship with `OFL.txt` (the SIL Open Font License text) beside them. Chrome and Edge must have no `browser_specific_settings` or `sidebar_action`; Firefox must have the gecko id `search@searchxxt`, the data-collection declaration, no `sidePanel` permission and no `side_panel` key. When `web-ext` is on the PATH it lints the Firefox build and fails on linter errors.

ZIPs are reproducible: entries are sorted and timestamps are fixed at 1980-01-01, so rebuilding the same sources produces the same bytes. Archives contain the extension only; `test/`, `tools/` and `store/` are excluded. `dist/firefox.zip` is the input for an AMO submission and AMO signs it.

## Publishing to the stores

`tools/publish.mjs` sends an already-built package to one store, or to all three. **Dry run is the default** and prints every request with credentials redacted, so it is safe without secrets:

```sh
node tools/publish.mjs --store all
node tools/publish.mjs --store chrome --no-dry-run
node tools/publish.mjs --store edge --notes "0.2.0: new look shared with the Search app" --no-dry-run
```

| Store | Environment variables | Where to obtain them |
| --- | --- | --- |
| Chrome Web Store | `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN`, `CHROME_PUBLISHER_ID`, `CHROME_ITEM_ID` | Google Cloud Console: enable the Chrome Web Store API, create an OAuth client, exchange the code with the `chromewebstore` scope in the OAuth Playground. Publisher ID is in the Developer Dashboard under Publisher → Settings; item ID is the 32-character extension ID. |
| Microsoft Edge Add-ons | `EDGE_CLIENT_ID`, `EDGE_API_KEY`, `EDGE_PRODUCT_ID` | Partner Center → Microsoft Edge → Publish API → Enable → Create API credentials. `EDGE_PRODUCT_ID` defaults to the Search product `bb0d37df-3552-465d-853e-1730900ba5c6`. |
| Firefox AMO | `AMO_API_KEY`, `AMO_API_SECRET` | AMO Developer Hub → API Credentials. Passed to `web-ext` as `WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET`. |

The Chrome path uses [Chrome Web Store API v2](https://developer.chrome.com/docs/webstore/using-api), because v1 stopped being supported on 2026-10-15. It uploads to `.../upload/v2/publishers/{publisher}/items/{item}:upload`, polls `:fetchStatus`, then calls `:publish`. The Edge path uses [Add-ons API v1.1](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api) with `Authorization: ApiKey` and `X-ClientID`, uploads the draft package, polls the operation, then creates the submission. The Firefox path runs `web-ext sign --channel=listed`; AMO signs the package and review starts.

Uploads never publish by themselves: Chrome needs `:publish`, Edge needs the submission call, and AMO's listed version goes through review. A live run refuses to start when a required value is missing, and the tool never prints a secret.

`.github/workflows/publish.yml` runs the validator first, then the same tool for the store chosen with **Run workflow**. Add the values above as repository secrets (IDs may be repository variables instead). The workflow never runs on a push.

## Project layout

```text
src/     service worker, side panel, options page, content script, provider adapters, shared libraries, design system (ui/) and bundled fonts
tools/   build, release packaging, validation, store listing, publishing, store screenshots, e2e harness
store/   listing.json source, generated listing.md, requirements, the brand mark source, screenshots and promo art
test/    node:test unit tests
```

## Not ported

- OAuth sign-in.
- Discover.
- Library and history.
- Export.
- On-device language detection.
- The Fast/Search/Pro/Research modes and source focus; each provider uses one fixed default mode.
- Follow-up turns and related questions: one question per answer.

## Disclaimer

This is an independent project. It is not affiliated with, endorsed by or sponsored by Exa, Parallel, Brave or Perplexity; their names are used only to say which services the extension can connect to. Use of each service is subject to that provider's own terms and pricing.

## Fonts

The extension's only typeface is JetBrains Mono NL Nerd Font Mono (regular, italic, medium, semibold and bold, as WOFF2 in `src/fonts/`). It is © 2020 The JetBrains Mono Project Authors, with Nerd Fonts patches, and is licensed under the [SIL Open Font License 1.1](src/fonts/OFL.txt); the licence text ships in every package next to the fonts. The fonts are loaded from the package only, never from the network.

## License

[MIT](LICENSE) © 2026 VeigaPunk. The bundled fonts are under the SIL Open Font License 1.1 (see [Fonts](#fonts)).
