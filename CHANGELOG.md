# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1] - 2026-12-30

### Changed

- The minimum selection length is clamped to 1..1000; the default is 9.

## [0.2.0] - 2026-12-13

### Added

- Appearance setting in Settings: System, Light or Dark. System follows your computer; a choice applies at once to every open Search page and is kept on this device only.
- Copy answer: copies the answer text with its sources.
- Retry on an answer that was stopped or failed.
- Enter while an answer is still arriving stops it and asks the new question.
- Citation pills jump to their source in the list and highlight it.
- A placeholder while the answer is on its way, and a letter in place of a source's icon until the icon loads or when it has none.
- Answers in right-to-left languages are laid out right to left.

### Changed

- A new look, shared with the Search app for Android: its colours, its lock-up and icon, and its typeface, JetBrains Mono NL Nerd Font Mono, which is bundled with the extension under the SIL Open Font License 1.1 and never loaded from the network.
- The side panel reads as a thread: your question is the title, the answer and its sources follow, and the question box is docked at the bottom. Enter sends, Shift+Enter starts a new line, and Stop takes the place of Send while an answer arrives.
- Settings is rebuilt. Providers are one list; a saved key is shown masked with Replace and Remove, and Remove asks for confirmation. A key is still saved only after the provider accepts it. The default provider is chosen from tiles, the minimum selection length has − and + buttons, and changes made in another tab appear at once.
- Accessibility: everything is reachable by keyboard and focus is never lost, status changes are announced, touch targets are at least 44 px, text and controls meet contrast requirements (field edges included), and Windows high-contrast (forced colours) is supported.
- Version 0.2.0.

### Fixed

- Links and text in an answer can be clicked and selected while the answer is still arriving.
- Bracketed numbers that are not citations, such as years (`[2024]`) or `arr[3]`, no longer disappear from answers.
- Searching highlighted text from the context menu no longer replaces a question you were typing in the panel.
- The saved API key is no longer written back into its field in Settings.

## [0.1.1] - 2026-12-12

### Added

- Per-store submission bundles: `npm run release` now writes `dist/submission/{chrome,edge,firefox}/` with the exact package zip, a `listing.json` holding every form field, the images that store accepts, and a `CHECKLIST.md`.
- `tools/store-listing.mjs` and `store/listing.json` as the single source of listing copy. `store/listing.md` is generated from it; release fails when the two drift apart.
- `tools/validate-packages.mjs`: checks every zip for `manifest.json` at the root, version agreement with `package.json` and the listing, manifest-referenced files, declared icon pixel sizes read from PNG headers, forbidden development files, per-store package and text limits, Chrome/Edge vs Firefox manifest keys, the gecko id and data-collection declaration; runs `web-ext lint` on the Firefox build when available; checks every bundle image.
- `tools/publish.mjs`: dependency-free upload/publish for Chrome Web Store API v2, Microsoft Edge Add-ons API v1.1 and AMO (`web-ext sign --channel=listed`). Dry run is the default and prints every request with credentials redacted; live mode requires environment secrets.
- `.github/workflows/publish.yml` for a manual, per-store release from GitHub Actions, gated on the validator.
- Store imagery: 440×280 small promo tile, 1400×560 marquee, 300×300 Edge logo, and 32/96 px manifest icons, all produced by `npm run screenshots` from the real UI and checked to their exact pixel size.
- `dist/submission/firefox/amo-metadata.json` with the summary, category and MIT license that `web-ext sign` needs for the first listed version.
- `store/REQUIREMENTS.md`: the current official image, text, package and API requirements for all three stores, with source URLs and the 2026-12-12 check date.
- Package validation in the release workflow, and the submission bundles are uploaded as CI artifacts.

### Changed

- Version 0.1.1. The Edge 0.1.0 package is already in review, so no store can receive this build under an older number.
- The extension name is now `Search — cited answers`, matching the store listing; the manifest description is the 130-character store short description.
- The Chrome/Edge manifest declares 32 and 96 px icons; the 128 px icon (the Chrome store image) has 96 px of artwork with 16 px of transparent padding, per Chrome's guidance.
- The Edge listing description is URL-free by design, because Partner Center rejected the 0.1.0 description for containing URLs; its content is otherwise the same.
- README documents the submission bundles, the validator, the publish secrets and the still-pending store links; the Edge product listing URL is recorded as pending review, not live.

### Security

- Highlighted text now contains only visible page text: text inside hidden elements (`display`, `visibility`, `opacity`, `content-visibility`, `aria-hidden`, `inert`, clipped or off-canvas boxes, zero font size) and zero-width or bidi format characters are dropped before a question is sent. The menu passes the panel the same cleaned text the reader saw, and the ask bar is capped at 4,000 characters so the panel shows exactly what is sent.
- Provider failures no longer reach the panel word for word. Each status maps to fixed wording, an optional detail is stripped of control and bidi characters and capped at 200 characters, and the API key is redacted even when a provider echoes it.
- Source and citation links must be plain `https` URLs without credentials; the domain is shown in punycode form so a lookalike script cannot pass for another site. Links open with no referrer, and a favicon that cannot be loaded is replaced by a bundled placeholder.
- The extension pages now declare a content security policy that allows scripts and styles only from the package, images only from the package and `https`, and connections only to the three provider APIs.
- Brave Search uses the web-search fallback only when the key's plan lacks Answers; an invalid key or a key with no subscription now has its own message instead of silently degrading.

### Verified

- Chromium 70/70, real Microsoft Edge 70/70 and real Firefox desktop 30/30 end-to-end checks pass on the 0.1.1 tree, each against a local HTTPS provider stand-in.
- The native right-click → menu-item click is automated: a real X11 right-click on selected text, OCR of the native menu, a real mouse click on `Search “…” with <Provider>`, and an assertion that the side panel or sidebar opens with that question and renders the streamed answer — Chromium 30/30, Firefox 8/8. An 8-character selection opens the menu without the entry.
- Firefox for Android is verified on a real Mozilla Fenix 162 build (Android 16, x86_64): the options page renders, a key is checked and stored, the toolbar action opens the panel in a tab, a question streams an answer with a source and a citation, Stop works, and the absent menus/sidebar/side-panel APIs raise no errors — 23/23.
- Every provider endpoint the extension calls was probed with a deliberately invalid key: Exa `POST /answer` and `GET /websets/v0/teams/me` answer 401; Parallel `POST /v1/responses` and `GET /v1/monitors/stats` answer 401; Brave Answers, its web-search fallback and the key check answer 422. The adapters map those real bodies to their own wording, and a unit test pins each recorded body.
- A successful provider response with a real key is still unobserved: no credentials exist in this environment, so the streamed-answer path is exercised only against the stand-ins.

## [0.1.0] - 2026-12-12

### Added

- Side panel with an ask bar and streamed Markdown answers, opened from the toolbar button.
- Numbered `[n]` citations in the answer and a source list with favicon, title and domain.
- Answer providers: Exa, Parallel and Brave Search. Brave Search falls back to a digest of `GET /res/v1/web/search` when the key's plan does not include the Answers endpoint.
- Context-menu entry `Search “<text>” with <Provider>` for highlighted text; the selection becomes the question and the side panel opens.
- Options page with one masked key field per provider, a **Check** action that validates a key with the provider's cheapest authenticated call and stores it only when accepted, and a way to remove a stored key.
- Default provider selection, limited to providers that have a stored key.
- Minimum selection length setting; the context-menu entry stays hidden below it.
- **Stop** button that aborts the running request.
- Light and dark themes from `prefers-color-scheme`.
- Build targets for Chrome, Edge and Firefox, plus reproducible ZIP packaging and `dist/release.json` with the size and SHA-256 hash of every archive.
- Privacy policy and store listing copy. Store listings are pending approval; no store release has been made.
- Node unit tests and a Playwright end-to-end check against a local HTTPS provider stand-in.

### Changed

- The minimum selection length is clamped to 1..5000; the default is 9.
- A default provider can only be one with a stored key; removing the key makes the selection unusable and the extension asks for settings.
- Firefox builds are unsigned ZIPs intended as AMO submission input; AMO signs the XPI for permanent installation.

### Fixed

- A provider `401` shows an inline notice with an **Open settings** action instead of leaving the panel without guidance.
- The context-menu title stays generic (`Search “%s”`) when no provider is configured, rather than naming a provider that has no key.
- Selections below the configured threshold no longer produce a context-menu entry.

### Security

- API keys and settings live only in `chrome.storage.local`; storage access is set to `TRUSTED_CONTEXTS`, so content scripts cannot read them.
- Key checks never follow redirects.
- A question, including highlighted text used as one, is sent only to the selected provider, directly from the extension. There is no project server, no analytics and no history.
- Highlighted text is passed to the service worker and kept in memory; only the selection length and page title are written to `chrome.storage.session`, which is cleared when the browser closes.
