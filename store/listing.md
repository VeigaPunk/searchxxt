# Store submission kit — Search

Version 0.1.1 · Last updated 2026-12-12 · Generated from `store/listing.json`.

Edit `store/listing.json` and run `npm run listing` to regenerate this file. `npm run release` fails if the two drift apart.

This file holds the listing copy and review answers for the Chrome Web Store, Microsoft Edge Add-ons, Firefox AMO and the Apple App Store (Safari on macOS and iOS).

Per-store ready-to-paste bundles are written by `npm run release` to `dist/submission/{chrome,edge,firefox,safari}/`: the package zip, a `listing.json` with every form field, the images that store takes, and a `CHECKLIST.md`. The current requirements and their sources are in [`store/REQUIREMENTS.md`](REQUIREMENTS.md).

## Listing name

`Search — cited answers` — 22 characters (limit 45 on Edge, 75 in the Chromium manifest, 50 on AMO, 30 on the App Store). Same name for every store.

## Summary / short description

Chrome and Edge read the short description from the package manifest `description` field; the Firefox build uses the same text for the browser UI. Firefox AMO has its own 250-character summary below.

> Ask a question or highlight text to get a streamed answer with numbered citations from Exa, Parallel or Brave, using your own key.

130 characters. Chrome and Edge limit: 132.

## Full description (Chrome Web Store)

Plain text, no HTML. Paste as-is. 2687 characters.

```text
Search is a browser extension for asking a question and reading a cited answer without leaving the page you are on.

Ask in the side panel, or highlight text on any page and choose the Search entry from the right-click menu. The answer streams in as it is written, with numbered citations, and a source list with favicons, titles and domains underneath.

HOW IT WORKS

1. Add your own API key for Exa, Parallel or Brave Search in Options, then press Check. A key is saved only after the provider accepts it.
2. Pick the provider you want to use. This is the only provider your questions are sent to.
3. Ask a question from the side panel, or highlight text and use the context menu. Read the answer, follow the numbered citations, or press Stop.

FEATURES

- Streamed answers with numbered citations and a source list.
- One question per answer, with no chat history to manage.
- Context-menu search for plain page text; the entry appears only when the selection is at least as long as your minimum (9 characters by default).
- Per-provider key check, masked key display, and a Remove button.
- A Stop button for an answer that is still streaming.
- Light and dark themes that follow your system setting.
- No account, no sign-in, no history, and no project server.

BRING YOUR OWN API KEY

Search does not include API keys, and it does not proxy requests through a project server. You need an account with at least one provider, and the provider bills you directly under its own terms and pricing. Create a key here:

- Exa: https://dashboard.exa.ai/api-keys
- Parallel: https://platform.parallel.ai
- Brave Search: https://api-dashboard.search.brave.com/app/keys

PRIVACY

Your keys and settings stay in your browser's local extension storage on this computer. A question is sent over HTTPS only to the provider you chose, together with that provider's key. The extension has no analytics, no telemetry, no crash reporting, no browsing or search history, and no advertising identifiers. It does not sell or share data. Answers are displayed and not stored. Read the full policy: https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md

REQUIREMENTS

Google Chrome 116 or later, the minimum version declared in the manifest. Microsoft Edge gets its own build from the same source and uses its side panel. The Firefox build declares sidebar_action instead of sidePanel and opens the answer in the sidebar.

SUPPORT

Questions and bug reports: https://github.com/VeigaPunk/searchxxt/issues

Search is an independent project. It is not affiliated with, endorsed by or sponsored by Exa, Parallel or Brave. Provider names are used only to say which services the extension can connect to.
```

## Full description (Microsoft Edge Add-ons)

Partner Center's description field requires 250–10,000 characters and rejects bare URLs and domains. This version is 2663 characters and contains no URL or domain.

```text
Search is a browser extension for asking a question and reading a cited answer without leaving the page you are on.

Ask in the side panel, or highlight text on any page and choose the Search entry from the right-click menu. The answer streams in as it is written, with numbered citations, and a source list with favicons, titles and domains underneath.

HOW IT WORKS

1. Add your own API key for Exa, Parallel or Brave Search in Options, then press Check. A key is saved only after the provider accepts it.
2. Pick the provider you want to use. This is the only provider your questions are sent to.
3. Ask a question from the side panel, or highlight text and use the context menu. Read the answer, follow the numbered citations, or press Stop.

FEATURES

- Streamed answers with numbered citations and a source list.
- One question per answer, with no chat history to manage.
- Context-menu search for plain page text; the entry appears only when the selection is at least as long as your minimum (9 characters by default).
- Per-provider key check, masked key display, and a Remove button.
- A Stop button for an answer that is still streaming.
- Light and dark themes that follow your system setting.
- No account, no sign-in, no history, and no project server.

BRING YOUR OWN API KEY

Search does not include API keys, and it does not proxy requests through a project server. You need an account with at least one provider, and the provider bills you directly under its own terms and pricing. Create a key in the provider's own developer dashboard: Exa's API keys page, Parallel's platform, or Brave Search's API dashboard.

PRIVACY

Your keys and settings stay in your browser's local extension storage on this computer. A question is sent over HTTPS only to the provider you chose, together with that provider's key. The extension has no analytics, no telemetry, no crash reporting, no browsing or search history, and no advertising identifiers. It does not sell or share data. Answers are displayed and not stored. The full policy, PRIVACY.md, is in the project's public repository and is linked from the extension's store listing.

REQUIREMENTS

Microsoft Edge with the side panel, from the same source tree as the Chrome build. The Firefox build declares sidebar_action instead of sidePanel and opens the answer in the sidebar.

SUPPORT

Questions and bug reports are welcome on the project's public issue tracker, linked from the extension's store listing.

Search is an independent project. It is not affiliated with, endorsed by or sponsored by Exa, Parallel or Brave. Provider names are used only to say which services the extension can connect to.
```

## Category

| Store | Category |
| --- | --- |
| Chrome Web Store | Workflow & Planning |
| Microsoft Edge Add-ons | Productivity |
| Firefox AMO | Search Tools |

## Languages

English.

## Single purpose statement

Search lets you ask a question, or search text you have highlighted, and shows a streamed answer with numbered citations from the one provider you configure.

## Permission justifications

| Permission | Type | Stores | Justification |
| --- | --- | --- | --- |
| `storage` | API permission | chrome, edge, firefox, safari | Stores one settings record in chrome.storage.local: the API keys you paste, your default provider and your minimum selection length. The same permission allows memory-only chrome.storage.session state for the context-menu decision and the handoff to the side panel. Storage access is restricted to the extension's trusted contexts, so content scripts on web pages cannot read the keys; it is used only to configure and run your searches. |
| `contextMenus` | API permission | chrome, edge, firefox, safari | Adds one context-menu entry for highlighted text. The entry appears only for plain page text at least the configured minimum length; clicking it opens the side panel with that text as the question, or opens Options when no provider key is saved. No other menu items are created. |
| `sidePanel` | API permission | chrome, edge | Hosts the ask bar, the streamed answer and the source list in the browser's side panel. The panel opens from the toolbar button, or from a context-menu click when a provider is configured. The Firefox build does not contain this permission. |
| `https://api.exa.ai/*` | Host permission | chrome, edge, firefox, safari | Lets the extension send your question and Exa API key to Exa, and run the key check. It is the only Exa host the extension contacts, and only when you search with Exa or check an Exa key. |
| `https://api.parallel.ai/*` | Host permission | chrome, edge, firefox, safari | Lets the extension send your question and Parallel API key to Parallel, and run the key check. It is the only Parallel host the extension contacts, and only when you search with Parallel or check a Parallel key. |
| `https://api.search.brave.com/*` | Host permission | chrome, edge, firefox, safari | Lets the extension call Brave Search Answers, its web-search digest fallback, and the key check. It is the only Brave host the extension contacts, and only when Brave Search is your provider or you check a Brave key. |

- The content script matches http://*/* and https://*/* because it must be able to read the current selection on any page where you might highlight text. This match pattern lives in content_scripts; it is not an additional permission.
- The extension declares no tabs permission. It uses tab identifiers supplied by extension events only to track which tab a selection came from.
- No permission is used for advertising, analytics or any purpose other than the ones listed above.

Firefox note: the Firefox build declares `sidebar_action` instead of Chrome's `sidePanel` permission. `sidebar_action` is a manifest key, not a permission; it grants no additional data access.

## Remote code

No remote code is used. All HTML, CSS and JavaScript ships inside the package. The extension has no eval, no new Function, no remote script tags, no remotely hosted modules and no WebAssembly, and it never downloads code at runtime. Provider responses are parsed as data (text and URLs), never executed.

## Data usage disclosures

Use these answers for the Chrome Web Store privacy practices form, the Microsoft Edge Add-ons data disclosures, and the AMO data-collection declaration.

| Data category | Collected or transmitted? | Purpose | Details |
| --- | --- | --- | --- |
| Authentication information | Yes | App functionality | API keys for Exa, Parallel or Brave Search are stored in chrome.storage.local and sent over HTTPS only to the provider they belong to, to authenticate your request. The developer never receives them. |
| Website content | Yes | App functionality | The question you type, or the text you highlight and choose to search, is sent to the one provider you selected so it can answer. The developer never receives it. |
| Personally identifiable information | No | — | No account, name, email address or other identifier is collected. |
| Health information | No | — | Not collected. |
| Financial and payment information | No | — | Not collected. Provider billing is handled by the provider, not the extension. |
| Personal communications | No | — | The extension does not read, store or transmit email, chat or other messages. |
| Location | No | — | Not collected. |
| Web history | No | — | Not collected or stored. |
| User activity | No | — | No analytics, telemetry or interaction tracking. |
| Website content other than the question or selection | No | — | Page content is not read or collected. |
| Advertising identifiers | No | — | Not collected and not used. |

Statements for the forms:

- No data is sold.
- No analytics or telemetry.
- No advertising, profiling or data brokerage.
- Data is not used or transferred for purposes unrelated to the extension's single purpose.
- Data is not used to determine creditworthiness or for lending purposes.
- No human review of user data by the developer, because the developer receives none.

## Privacy policy URL

`https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md`

Public and reachable. Also used as the support and homepage values below.

## Support and homepage

| Field | Value |
| --- | --- |
| Homepage | `https://github.com/VeigaPunk/searchxxt` |
| Support / issues | `https://github.com/VeigaPunk/searchxxt/issues` |
| Privacy policy | `https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md` |
| License | `https://github.com/VeigaPunk/searchxxt/blob/main/LICENSE` |

## Images

Produced deterministically by `npm run screenshots` (`node tools/capture-store.mjs`), which drives the real extension in Chromium and writes `store/screenshots/` and `store/promo/`. Every file is checked against its exact pixel size by the capture script and again by the package validator.

| Role | Path | Pixels | Store | Caption / use |
| --- | --- | --- | --- | --- |
| Screenshot | `store/screenshots/options-light-1280x800.png` | 1280 × 800 | Chrome, Edge, AMO | Add your own API key for Exa, Parallel or Brave Search |
| Screenshot | `store/screenshots/sidepanel-1280x800.png` | 1280 × 800 | Chrome, Edge, AMO | Streamed answers with numbered citations and sources |
| Screenshot | `store/screenshots/options-dark-1280x800.png` | 1280 × 800 | Chrome, Edge, AMO | Light and dark themes follow your system setting |
| Small promo tile | `store/promo/small-tile-440x280.png` | 440 × 280 | Chrome, Edge | Promo tile |
| Marquee / large tile | `store/promo/marquee-1400x560.png` | 1400 × 560 | Chrome, Edge | Marquee |
| Edge logo | `store/promo/edge-logo-300x300.png` | 300 × 300 | Edge | Extension logo |
| Chrome store icon | `icons/icon128.png` | 128 × 128 | Chrome | 96 px artwork inside 16 px transparent padding, per Chrome guidance |
| Edge / AMO icon | `store/icon-master-128.png` | 128 × 128 | Edge, AMO | Full-bleed 128 px application icon |
| Manifest icon | `icons/icon16.png` | 16 × 16 | Package | `icons` entry 16 |
| Manifest icon | `icons/icon32.png` | 32 × 32 | Package | `icons` entry 32 |
| Manifest icon | `icons/icon48.png` | 48 × 48 | Package | `icons` entry 48 |
| Manifest icon | `icons/icon96.png` | 96 × 96 | Package | `icons` entry 96 |
| Manifest icon | `icons/icon128.png` | 128 × 128 | Package | `icons` entry 128 |

Chrome's icon guidance: the 128 px store image should contain 96 px of artwork and 16 px of transparent padding per side. `icons/icon128.png` follows that and is the manifest's 128 px icon; `store/icon-master-128.png` is the full-bleed master used for the Edge and AMO icon upload and for deriving the smaller sizes.

## Firefox AMO extra fields

### Summary (limit 250 characters)

Ask a question or highlight text and get a streamed answer with numbered citations from Exa, Parallel or Brave Search. Bring your own API key. No account, no project server, no history.

185 characters.

### Description

Plain text, no HTML. 2691 characters (addons-server limit 15,000).

```text
Search is a Firefox extension for asking a question and reading a cited answer in the sidebar without leaving the page you are on.

Ask in the sidebar, or highlight text on any page and choose the Search entry from the right-click menu. The answer streams in as it is written, with numbered citations, and a source list with favicons, titles and domains underneath.

HOW IT WORKS

1. Add your own API key for Exa, Parallel or Brave Search in Options, then press Check. A key is saved only after the provider accepts it.
2. Pick the provider you want to use. This is the only provider your questions are sent to.
3. Ask a question in the sidebar, or highlight text and use the context menu. Read the answer, follow the numbered citations, or press Stop.

FEATURES

- Streamed answers with numbered citations and a source list.
- One question per answer, with no chat history to manage.
- Context-menu search for plain page text; the entry appears only when the selection is at least as long as your minimum (9 characters by default).
- Per-provider key check, masked key display, and a Remove button.
- A Stop button for an answer that is still streaming.
- Light and dark themes that follow your system setting.
- No account, no sign-in, no history, and no project server.

BRING YOUR OWN API KEY

Search does not include API keys, and it does not proxy requests through a project server. You need an account with at least one provider, and the provider bills you directly under its own terms and pricing. Create a key here:

- Exa: https://dashboard.exa.ai/api-keys
- Parallel: https://platform.parallel.ai
- Brave Search: https://api-dashboard.search.brave.com/app/keys

PRIVACY

Your keys and settings stay in Firefox's local extension storage on this computer. A question is sent over HTTPS only to the provider you chose, together with that provider's key. The extension has no analytics, no telemetry, no crash reporting, no browsing or search history, and no advertising identifiers. It does not sell or share data. Answers are displayed and not stored. Read the full policy: https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md

REQUIREMENTS

Firefox desktop with support for Manifest V3 extensions and the sidebar; the build declares sidebar_action and has no sidePanel permission. Firefox for Android 142 or newer also works: Fenix has no sidebar, so the toolbar button opens the answer in a tab.

SUPPORT

Questions and bug reports: https://github.com/VeigaPunk/searchxxt/issues

Search is an independent project. It is not affiliated with, endorsed by or sponsored by Exa, Parallel or Brave. Provider names are used only to say which services the extension can connect to.
```

### Category

Search Tools (`search-tools`).

### License

MIT, copyright (c) 2026 VeigaPunk.

### Reviewer notes

- Search needs an API key to produce an answer, and no credentials are bundled. Create a key with Exa, Parallel or Brave Search using the links in the description, paste it into the extension's Options page, press Check, and wait for the key to be accepted and saved.
- To exercise the extension: open the toolbar button to show the sidebar, type a question and submit it, then watch the answer stream. Highlight at least 9 characters of plain text (not a link or image) on a normal http:// or https:// page, open the context menu, and choose the Search entry.
- Without a key, the panel shows "Add an API key in Settings to start searching." and the context-menu entry reads "Search …" without a provider name; clicking it opens the Options page.
- All API requests go only to https://api.exa.ai, https://api.parallel.ai and https://api.search.brave.com. Redirects are refused so an API key cannot be forwarded to another host. The only other network requests are provider-supplied favicon images over HTTPS, loaded when a source list renders, and pages you open by clicking a source link.
- No remote code. The package contains all application code as readable, unbundled JavaScript; there is no eval, no dynamically loaded code and no remotely hosted script.
- The Firefox build declares sidebar_action and does not include the sidePanel permission or the side_panel manifest key.

### Data collection declaration

For `browser_specific_settings.gecko.data_collection_permissions.required`:

- `authenticationInfo`
- `searchTerms`
- `websiteContent`

- Authentication information: the API key for the chosen provider is transmitted to that provider to authenticate the request. It is stored locally and never sent to the developer.
- Search terms: the question the user types or submits is transmitted to the provider the user selected.
- Website content: the text the user highlights on a page and chooses to search is transmitted to the provider the user selected.
- Do not declare none: the extension transmits these values to the selected provider at the user's request.
- Do not declare analytics, telemetry, advertising or developer collection. The developer receives no data.

### Source code submission

Not required. The package contains readable, unbundled ES modules; no minifier, bundler or template engine produces the shipped files, so AMO does not need a source archive. If that ever changes, attach the source archive to the version.

### Signing and installation

1. Run `npm run release` to create `dist/firefox.zip` and `dist/submission/firefox/`.
2. Upload `dist/submission/firefox/firefox.zip` through the AMO developer hub, or run `node tools/publish.mjs --store firefox --no-dry-run`, which calls `web-ext sign --channel=listed`.
3. AMO signs the package. A permanent Firefox install requires the AMO-signed XPI; a temporary add-on loaded through `about:debugging` disappears when Firefox restarts.

## Apple App Store (Safari on macOS and iOS)

Apple's Safari Web Extension Packager in App Store Connect turns `safari.zip` into a macOS app and an iOS app (the iOS app also runs on iPadOS and visionOS). The Safari build has no side panel: the same page is the toolbar popup, and on iPhone and iPad, which have no context menu, the popup fills the ask bar with the page's current selection.

| Field | Value |
| --- | --- |
| Platforms | macOS, iOS |
| Name | Search — cited answers (22/30) |
| Subtitle | Cited answers, your own key (27/30) |
| Primary / secondary category | Productivity / Reference |
| Bundle ID | `io.github.veigapunk.searchxxt` |
| SKU | `searchxxt-safari` |
| Copyright | 2026 VeigaPunk |
| Price | Free |
| Keywords | `citations,answers,sources,research,highlight,cited,reference,questions,lookup,web,extension` (91/100 bytes) |

### Promotional text (153/170)

Ask a question or highlight text in Safari and read a streamed answer with numbered citations from Exa, Parallel or Brave Search, using your own API key.

### Description (2366/4,000)

```text
Search is a Safari extension for asking a question and reading a cited answer without leaving the page you are on.

Open Search from the Safari toolbar and type a question, or highlight text on a page first: on iPhone and iPad the selection is filled in for you, and on the Mac you can also choose the Search entry from the right-click menu. The answer streams in as it is written, with numbered citations, and a source list with titles and domains underneath.

HOW IT WORKS

1. Install the app, then turn on the Search extension in Safari's extension settings and allow it on the websites where you want to search highlighted text.
2. Open the extension's settings, add your own API key for Exa, Parallel or Brave Search and press Check. A key is saved only after the provider accepts it.
3. Pick the provider you want to use. This is the only provider your questions are sent to.
4. Ask from the toolbar popup. Read the answer, follow the numbered citations, or press Stop.

FEATURES

- Streamed answers with numbered citations and a source list.
- One question per answer, with no chat history to manage.
- Highlighted text becomes the question: filled in from the toolbar on iPhone and iPad, or sent from the right-click menu on the Mac.
- Per-provider key check, masked key display, and a Remove button.
- A Stop button for an answer that is still streaming.
- Light and dark themes that follow your system setting.
- No account, no sign-in, no history, and no project server.

BRING YOUR OWN API KEY

Search does not include API keys, and it does not proxy requests through a project server. You need an account with at least one provider, and the provider bills you directly under its own terms and pricing. Create a key in the Exa, Parallel or Brave Search developer dashboard.

PRIVACY

Your keys and settings stay in Safari's local extension storage on your device. A question is sent over HTTPS only to the provider you chose, together with that provider's key. The extension has no analytics, no telemetry, no crash reporting, no browsing or search history, and no advertising identifiers. It does not sell or share data. Answers are displayed and not stored.

Search is an independent project. It is not affiliated with, endorsed by or sponsored by Exa, Parallel or Brave. Provider names are used only to say which services the extension can connect to.
```

### App Privacy

Answer: **No, we do not collect data from this app.**

- Apple defines collect as transmitting data off the device so that the developer or its third-party partners (analytics tools, ad networks, SDKs or vendors whose code is in the app) can access it longer than needed to service the request (developer.apple.com/app-store/app-privacy-details/).
- The developer receives nothing: there is no project server, analytics, crash reporting or SDK. The question and the user's own API key go straight from Safari to the one provider the user chose (Exa, Parallel or Brave Search), under the user's own account with that provider; no provider code is integrated.
- Keys and settings stay in the extension's local storage on the device. This matches PRIVACY.md, which is the privacy policy URL.

### Age rating

- Answer None or No to every content descriptor; the app itself contains no objectionable content.
- Answer No for unrestricted web access: the app has no in-app browser; source links open in Safari, where parental controls apply.
- Answer No for user-generated content, messaging or chat, advertising, gambling, contests and parental controls. Expected global rating: 4+. Read each question on the live questionnaire before answering; App Store Connect may ask about generated answers, which come from the user's chosen web-search provider.

### Export compliance

- The app uses encryption only through the operating system's HTTPS (URLSession/WebKit) for requests to the provider APIs; it implements no cryptography of its own.
- In App Store Connect choose that the app uses encryption, and that it qualifies for the exemption for standard encryption provided by the operating system ("None of the algorithms mentioned above" / exempt), so no documentation upload is needed.
- The packager-built app has no Info.plist the developer edits, so this question is answered on each build in App Store Connect.

### Review notes (1134/4,000 bytes)

- Search is a Safari web extension packaged by Apple's Safari Web Extension Packager. The app's own window only explains how to turn on the extension; all functionality is in Safari.
- To test: Settings > Apps > Safari > Extensions (on the Mac: Safari > Settings > Extensions) and turn on Search, allowing it on all websites. Open Search from the Safari toolbar, tap Open settings, paste an API key for Exa, Parallel or Brave Search and press Check; once it is accepted, ask a question in the toolbar popup and watch the cited answer stream.
- Search needs an API key to produce an answer, and no credentials are bundled; any account with one of the three providers works. Without a key the popup shows "Add an API key in Settings to start searching."
- Highlighting text before opening the popup fills the question in. On the Mac, highlighting at least 9 characters of plain text and choosing Search from the right-click menu sends it directly.
- All API requests go only to api.exa.ai, api.parallel.ai and api.search.brave.com over HTTPS. The developer runs no server and receives no data. No remote code: all JavaScript ships in the package.

### Screenshots

Produced by `node tools/e2e/safari-webkit.mjs --store`, which renders the real Safari build in Playwright's WebKit at each device class's point size and scale; PNGs carry no alpha channel, as App Store Connect requires.

| Device class | Path | Pixels | Caption |
| --- | --- | --- | --- |
| iPhone 6.3-inch (Dynamic Island, medium display) | `store/screenshots/safari/iphone-answer-light-1206x2622.png` | 1206 × 2622 | A streamed answer with numbered citations and sources |
| iPhone 6.3-inch (Dynamic Island, medium display) | `store/screenshots/safari/iphone-options-1206x2622.png` | 1206 × 2622 | Add your own API key for Exa, Parallel or Brave Search |
| iPhone 6.3-inch (Dynamic Island, medium display) | `store/screenshots/safari/iphone-answer-dark-1206x2622.png` | 1206 × 2622 | Light and dark themes follow your system setting |
| iPad 13-inch | `store/screenshots/safari/ipad-answer-2064x2752.png` | 2064 × 2752 | Ask from the Safari toolbar and read a cited answer |
| iPad 13-inch | `store/screenshots/safari/ipad-options-2064x2752.png` | 2064 × 2752 | Add your own API key for Exa, Parallel or Brave Search |
| Mac (16:10) | `store/screenshots/safari/mac-answer-2880x1800.png` | 2880 × 1800 | Ask from the Safari toolbar and read a cited answer |
| Mac (16:10) | `store/screenshots/safari/mac-options-2880x1800.png` | 2880 × 1800 | Add your own API key for Exa, Parallel or Brave Search |

## Version

| Field | Value |
| --- | --- |
| Version | 0.1.1 |
| Last updated | 2026-12-12 |
| Manifest version | 3 |
| Minimum Chrome version | 116 |
| Firefox minimum | 140.0 (142.0 on Android, for data_collection_permissions) |
| Edge product ID | `bb0d37df-3552-465d-853e-1730900ba5c6` |
| Edge CRX ID | `ecnoepcojiaihpanbmmhldiheondkbgk` |

## Submission checklist

- [ ] `npm test`, `npm run check` and `npm run release` are green in the worktree.
- [ ] `node tools/validate-packages.mjs` passes, including `web-ext lint` for the Firefox package and the listing limits.
- [ ] `PRIVACY.md` and the repository are public, and the privacy policy URL resolves.
- [ ] `dist/submission/{chrome,edge,firefox}/` each contain the zip, `listing.json`, images and `CHECKLIST.md`.
- [ ] Chrome Web Store: name, short description, detailed description, category, language, icon, 3 screenshots, small tile, marquee, privacy practices, permission justifications, remote code = No, data disclosures.
- [ ] Microsoft Edge Add-ons: description with no URLs, category, logo 300×300, 3 screenshots, small and large promo tiles, search terms, privacy page, notes for certification.
- [ ] Firefox AMO: summary, description, category, MIT license, 3 screenshots, reviewer notes, data collection declaration (authentication information, search terms, website content), gecko id `search@searchxxt`.
- [ ] Version 0.1.1 is higher than every version already uploaded (Edge 0.1.0 is in review; it never shipped).
