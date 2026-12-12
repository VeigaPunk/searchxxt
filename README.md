# Search

Search is a Manifest V3 browser extension that answers a question with a streamed Markdown answer in the side panel, with numbered `[n]` citations and a source list. Ask in the panel, or highlight text on a page and use the context menu; the question is sent to the one provider you configured — Exa, Parallel or Brave Search — and the answer renders as it arrives.

![Search side panel](store/screenshots/sidepanel-1280x800.png)

## Features

- Ask bar in the side panel; the toolbar button opens the panel.
- Answers stream into the panel as Markdown.
- Numbered `[n]` citations in the answer.
- Source list with favicon, title and domain.
- Context-menu entry `Search “<text>” with <Provider>` for highlighted text.
- One API key per provider, validated with the provider's cheapest authenticated call before it is stored (**Check**).
- A single default provider; it is the only provider searched with.
- Minimum selection length (default 9) below which the context-menu entry stays hidden.
- **Stop** button that ends the running request.
- Light and dark themes from `prefers-color-scheme`.
- Chrome, Edge and Firefox builds from one source tree.

## Install

Store listings are not live yet. Each link below will be added when the listing is approved.

### Chrome Web Store

_Coming soon_ — the link will be added when the listing is approved.

### Microsoft Edge Add-ons

_Coming soon_ — the link will be added when the listing is approved.

### Firefox Add-ons

_Coming soon_ — the link will be added when the listing is approved.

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

## Use

1. Open the extension's options page (Chrome: `chrome://extensions` → **Details** → **Extension options**).
2. Paste a key for at least one provider and press **Check**. The key is stored only after the provider accepts it.
3. Pick the default provider. The list contains only providers with a stored key.
4. Ask in the side panel's ask bar, or highlight text on a page and choose `Search “<text>” with <Provider>` from the context menu. The selection becomes the question.
5. Press **Stop** to end an answer that is still streaming.

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| API keys | none | One per provider. A key is stored only after **Check** accepts it. |
| Default provider | none | Limited to providers with a stored key; it is the only provider searched with. |
| Minimum selection length | 9 | Clamped to 1..5000. Shorter selections do not get a context-menu entry. |

## Privacy

- API keys and settings are stored only in `chrome.storage.local` on the machine, with storage access set to `TRUSTED_CONTEXTS` so content scripts cannot read them.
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
```

`npm test` runs the `node:test` unit tests. `npm run check` runs `node --check` over the sources.

```sh
npm run e2e
npm run screenshots
```

`npm run e2e` runs `xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/verify.mjs`, a Playwright Chromium check that loads the extension and drives the options page and side panel against a local HTTPS stand-in for the provider APIs, so nothing leaves the machine. It needs Playwright, `xvfb` and `openssl` on the PATH. Screenshots and `verify-results.json` go to the directory named by `EVIDENCE`, default `/fast/scratch/searchxxt-ext/evidence`. `npm run screenshots` captures `store/screenshots/*.png`.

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

`npm run release` runs `node tools/package.mjs`, builds all three targets and writes `dist/release.json` with the size and SHA-256 hash of every archive.

ZIPs are reproducible: entries are sorted and timestamps are fixed at 1980-01-01, so rebuilding the same sources produces the same bytes. Archives contain the extension only; `test/`, `tools/` and `store/` are excluded. `dist/firefox.zip` is the input for an AMO submission and AMO signs it.

## Project layout

```text
src/     service worker, side panel, options page, content script, provider adapters, shared libraries
tools/   build, release packaging, source checks, store screenshots, e2e harness
store/   store listing text and screenshots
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

## License

[MIT](LICENSE) © 2026 VeigaPunk.
