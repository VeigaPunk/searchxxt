# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
