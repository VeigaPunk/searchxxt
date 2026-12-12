# Store submission kit — Search

Version 0.1.0 · Last updated 2026-12-12

This file holds the listing copy and review answers for the Chrome Web Store, Microsoft Edge Add-ons and Firefox AMO. Everything here describes the same release of the extension. Replace the GitHub placeholders with the public repository addresses before submitting.

## Listing name

`Search — cited answers`

22 characters (limit: 45). Same name for all three stores.

## Summary / short description

Ask a question or highlight text to get a streamed answer with numbered citations from Exa, Parallel or Brave, using your own key. (130 characters, including spaces; within the Chrome Web Store limit of 132. Microsoft Edge Add-ons accepts the same text.)

Firefox AMO uses its own summary field, listed under "Firefox AMO extra fields" below.

## Full description

Plain text, no HTML. Paste as-is.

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

## Category

| Store | Category |
| --- | --- |
| Chrome Web Store | Search Tools |
| Microsoft Edge Add-ons | Productivity |
| Firefox AMO | Search Tools |

## Languages

English.

## Single purpose statement

Search lets you ask a question, or search text you have highlighted, and shows a streamed answer with numbered citations from the one provider you configure.

## Permission justifications

| Permission | Type | Justification |
| --- | --- | --- |
| `storage` | API permission | Stores one settings record in `chrome.storage.local`: the API keys you paste, your default provider and your minimum selection length. The same permission allows memory-only `chrome.storage.session` state for the context-menu decision and the handoff to the side panel. Storage access is restricted to the extension's trusted contexts, so content scripts on web pages cannot read the keys; it is used only to configure and run your searches. |
| `contextMenus` | API permission | Adds one context-menu entry for highlighted text. The entry appears only for plain page text at least the configured minimum length; clicking it opens the side panel with that text as the question, or opens Options when no provider key is saved. No other menu items are created. |
| `sidePanel` | API permission | Hosts the ask bar, the streamed answer and the source list in Chrome's side panel. The panel opens from the toolbar button, or from a context-menu click when a provider is configured. Chrome and Edge builds use this permission; the Firefox build does not contain it. |
| `https://api.exa.ai/*` | Host permission | Lets the extension send your question and Exa API key to Exa, and run the key check. It is the only Exa host the extension contacts, and only when you search with Exa or check an Exa key. |
| `https://api.parallel.ai/*` | Host permission | Lets the extension send your question and Parallel API key to Parallel, and run the key check. It is the only Parallel host the extension contacts, and only when you search with Parallel or check a Parallel key. |
| `https://api.search.brave.com/*` | Host permission | Lets the extension call Brave Search Answers, its web-search digest fallback, and the key check. It is the only Brave host the extension contacts, and only when Brave Search is your provider or you check a Brave key. |
| `sidebar_action` | Firefox manifest key, not a permission | The Firefox build declares `sidebar_action` to load the answer document in Firefox's sidebar, the equivalent of Chrome's side panel. It grants no additional data access. The Firefox build has no `sidePanel` permission and no `sidePanel` manifest key. |

Notes for reviewers:

- The content script matches `http://*/*` and `https://*/*` because it must be able to read the current selection on any page where you might highlight text. This match pattern lives in `content_scripts`; it is not an additional permission.
- The extension declares no `tabs` permission. It uses tab identifiers supplied by extension events only to track which tab a selection came from.
- No permission is used for advertising, analytics or any purpose other than the ones listed above.

## Remote code

No remote code is used. All HTML, CSS and JavaScript ships inside the package. The extension has no `eval`, no `new Function`, no remote script tags, no remotely hosted modules and no WebAssembly, and it never downloads code at runtime. Provider responses are parsed as data (text and URLs), never executed.

## Data usage disclosures

Use these answers for the Chrome Web Store privacy practices form and the Microsoft Edge Add-ons data disclosures.

| Data category | Collected or transmitted? | Details |
| --- | --- | --- |
| Authentication information | Yes, stored locally and sent to the chosen provider | API keys for Exa, Parallel or Brave Search are stored in `chrome.storage.local` and sent over HTTPS only to the provider they belong to, to authenticate your request. The developer never receives them. |
| Website content | Yes, sent to the chosen provider at your request | The question you type, or the text you highlight and choose to search, is sent to the one provider you selected so it can answer. The developer never receives it. |
| Personally identifiable information | No | No account, name, email address or other identifier is collected. |
| Health information | No | Not collected. |
| Financial and payment information | No | Not collected. Provider billing is handled by the provider, not the extension. |
| Location | No | Not collected. |
| Web history | No | Not collected or stored. |
| User activity | No | No analytics, telemetry or interaction tracking. |
| Website content other than the question or selection | No | Page content is not read or collected. |
| Advertising identifiers | No | Not collected and not used. |

Statements for the forms:

- No data is sold.
- No analytics or telemetry.
- No advertising, profiling or data brokerage.
- Data is not used or transferred for purposes unrelated to the extension's single purpose.
- Data is not used to determine creditworthiness or for lending purposes.
- No human review of user data by the developer, because the developer receives none.

## Privacy policy URL

| Store | URL |
| --- | --- |
| Chrome Web Store | `https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md` |
| Microsoft Edge Add-ons | `https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md` |
| Firefox AMO | `https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md` |

Placeholder: this URL must be public and reachable before any submission. The repository has to be public, or the policy has to be hosted at another public address, for the stores to accept it.

## Screenshots and icon

| Asset | Path | Requirements |
| --- | --- | --- |
| Options, light | `store/screenshots/options-light-1280x800.png` | 1280 × 800 PNG. Required by Chrome Web Store and Microsoft Edge Add-ons; recommended for AMO. |
| Side panel answer | `store/screenshots/sidepanel-1280x800.png` | 1280 × 800 PNG. Required by Chrome Web Store and Microsoft Edge Add-ons; recommended for AMO. |
| Options, dark | `store/screenshots/options-dark-1280x800.png` | 1280 × 800 PNG. Required by Chrome Web Store and Microsoft Edge Add-ons; recommended for AMO. |

- The screenshots are produced by `npm run screenshots` (`node tools/capture-store.mjs`), which writes to `store/screenshots/`.
- Suggested captions, in order: "Add your own API key for Exa, Parallel or Brave Search"; "Streamed answers with numbered citations and sources"; "Light and dark themes follow your system setting".
- Store icon: `icons/icon128.png`, a 128 × 128 PNG. If a convenience copy exists at `store/icon-128.png`, upload that same icon file.

## Firefox AMO extra fields

### Summary (limit 250 characters)

Ask a question or highlight text and get a streamed answer with numbered citations from Exa, Parallel or Brave Search. Bring your own API key. No account, no project server, no history. (185 characters, including spaces.)

### Description

Plain text, no HTML. Paste as-is.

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

Firefox with support for Manifest V3 extensions and the sidebar. The Firefox build declares sidebar_action and has no sidePanel permission.

SUPPORT

Questions and bug reports: https://github.com/VeigaPunk/searchxxt/issues

Search is an independent project. It is not affiliated with, endorsed by or sponsored by Exa, Parallel or Brave. Provider names are used only to say which services the extension can connect to.
```

### Category

Search Tools.

### License

MIT, copyright (c) 2026 VeigaPunk.

### Reviewer notes

- Search needs an API key to produce an answer, and no credentials are bundled. Create a key with Exa, Parallel or Brave Search using the links in the description, paste it into the extension's Options page, press **Check**, and wait for the key to be accepted and saved.
- To exercise the extension: open the toolbar button to show the sidebar, type a question and submit it, then watch the answer stream. Highlight at least 9 characters of plain text (not a link or image) on a normal `http://` or `https://` page, open the context menu, and choose the Search entry.
- Without a key, the panel shows "Add an API key in Settings to start searching." and the context-menu entry reads "Search …" without a provider name; clicking it opens the Options page.
- All API requests go only to `https://api.exa.ai`, `https://api.parallel.ai` and `https://api.search.brave.com`. Redirects are refused so an API key cannot be forwarded to another host. The only other network requests are provider-supplied favicon images over HTTPS, loaded when a source list renders, and pages you open by clicking a source link.
- No remote code. The package contains all application code as readable, unbundled JavaScript; there is no `eval`, no dynamically loaded code and no remotely hosted script.
- The Firefox build declares `sidebar_action` and does not include the `sidePanel` permission or the `side_panel` manifest key.

### Data collection declaration

The extension does not collect data for the developer and has no analytics or telemetry. At the user's request it transmits data to the third-party provider the user selected.

For AMO's data collection form, declare the categories that match that transmission:

- **Authentication information:** the API key for the chosen provider.
- **Search terms:** the question the user types or submits.
- **Website content:** the text the user highlights on a page and chooses to search.

For the manifest's `browser_specific_settings.gecko.data_collection_permissions` declaration, the corresponding required categories are `authenticationInfo`, `searchTerms` and `websiteContent`. Do not use `none`: the extension transmits these values to the selected provider at the user's request.

Do not declare analytics, telemetry, advertising or developer collection. If the form offers only an all-or-nothing choice, describe the provider transmission in the reviewer notes and privacy policy rather than declaring that no data leaves the device.

### Signing and installation

1. Run `npm run build` to create `dist/firefox/` and `dist/firefox.zip`.
2. Upload `dist/firefox.zip` through the AMO developer hub and submit it for signing.
3. AMO signs the package. A permanent Firefox install requires the AMO-signed XPI; a temporary add-on loaded through `about:debugging` disappears when Firefox restarts.

## Support and homepage

| Field | Value |
| --- | --- |
| Homepage | `https://github.com/VeigaPunk/searchxxt` |
| Support / issues | `https://github.com/VeigaPunk/searchxxt/issues` |
| Privacy policy | `https://github.com/VeigaPunk/searchxxt/blob/main/PRIVACY.md` |

These are placeholders until the repository is public.

## Version

| Field | Value |
| --- | --- |
| Version | 0.1.0 |
| Last updated | 2026-12-12 |
| Manifest version | 3 |
| Minimum Chrome version | 116 |

## Submission checklist

- [ ] `PRIVACY.md` and the repository are public, and the privacy policy URL resolves.
- [ ] `npm run build` produced `dist/chrome.zip`, `dist/edge.zip` and `dist/firefox.zip` from version 0.1.0.
- [ ] Screenshots at `store/screenshots/*-1280x800.png` exist and show the current UI.
- [ ] Chrome Web Store: listing name, short description, full description, category, language, single purpose statement, permission justifications, remote code answer, data disclosures and privacy policy URL are filled in.
- [ ] Microsoft Edge Add-ons: same copy, category Productivity, same privacy and data disclosures.
- [ ] Firefox AMO: summary, description, category, MIT license, reviewer notes and data collection declaration are filled in; `dist/firefox.zip` is uploaded for signing.
