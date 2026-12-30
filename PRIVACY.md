# Privacy Policy — Search

**Effective date:** 2026-12-12

**Last updated:** 2026-12-13

Search is a browser extension that lets you ask a question, or search text you have highlighted on a page, and read a streamed answer with numbered citations and a source list in the side panel (the sidebar in Firefox). This policy explains, in plain English, what the extension keeps, what it sends, and what it never does.

## The short version

- Your API keys and settings are stored only on your computer.
- A question goes only to the provider you chose, directly from your browser.
- The extension has no account, no project server, no analytics, no telemetry and no history.
- Answers are shown to you and are not stored by the extension.

## What the extension stores on your device

Search stores one settings record in `chrome.storage.local`, a storage area that belongs to the extension in your browser profile:

- **API keys.** One key for each provider you configure: Exa, Parallel or Brave Search. A key is saved only after you press **Check and save** and the provider accepts it.
- **Default provider.** The one provider your questions are sent to.
- **Minimum selection length.** The shortest highlighted text that offers the context-menu entry. The default is 9 characters.

Separately, Search remembers one display preference:

- **Appearance.** Whether the extension's pages follow your system's light or dark setting, or always use Light or Dark. It is kept in the extension pages' own storage (`localStorage` for the extension's origin) on this device, it holds nothing but that choice, and it is never sent anywhere.

This information is not synced to an account or to any cloud service, and the extension has no account system. The extension restricts storage access to its own trusted contexts (`TRUSTED_CONTEXTS`), so the content script that runs on web pages cannot read your keys or settings.

The extension does not persistently store your questions, answers, citations, browsing history or search history.

## What leaves your device

When you ask for an answer, the extension sends:

- the question you typed, or the text you chose to search, and
- the API key for the one provider you selected,

over HTTPS, directly to that provider:

- **Exa:** `https://api.exa.ai`
- **Parallel:** `https://api.parallel.ai`
- **Brave Search:** `https://api.search.brave.com`

### Key checks

When you press **Check and save** in Options, the extension sends the key being checked to that same provider, using the provider's cheapest authenticated endpoint, to confirm that the key works. No question or page data is included. A key is stored only if that check succeeds.

There is no intermediary, no proxy and no server run by this project. The request goes from your browser to the provider. As with any web request, the provider can see your IP address and the request headers needed to serve the request. The provider's own privacy policy governs what it does with the request, including any server logs it keeps.

The extension refuses to follow HTTP redirects for these requests, so a provider cannot redirect a request — and your API key — to a different host.

If you click a link in the source list, your browser opens that third-party website, and that site's privacy policy applies from then on.

### Favicons

The answer's source list may display a favicon supplied by the provider. If that favicon URL is an HTTPS address, the side panel loads the image directly from the third-party host named in the URL. That request is an ordinary image request: it reveals your IP address and user agent to that host, as any web request does. The extension sends no referrer with it. The extension does not fetch favicons for any other purpose.

## What the extension reads on web pages

A small content script runs on `http://` and `https://` pages. It does not read the page's content in general. It listens for two things:

- a change to the current text selection, and
- opening the right-click menu.

When either happens, it reads the current selection text (at most the first 1,000 characters) and whether the click was on a link, an image or the page. It sends that to the extension's own service worker so the extension can decide whether to show the context-menu entry for the selected text. The entry is shown only for plain page text that is at least the minimum selection length you configured; it is hidden for selections on links or images.

The selection text is not written to disk. The service worker holds the latest selection in memory for as long as the page is open. The menu state in the browser's memory-only session storage (`chrome.storage.session`) holds the entry's title, the selection's length, the visibility decision and the provider id; it holds no selection text. If you click the entry, the selected text is passed to the side panel through that same session storage, then removed once the panel picks it up. Session storage is in memory, is never written to disk, and is cleared when the browser closes.

No other page data is read or collected. The extension does not read form fields, passwords, cookies or page source, and it does not inject remote code into pages. It declares this content script for all `http://` and `https://` pages so the context-menu entry can work wherever you highlight text; the script does not run on browser-internal pages.

## What the extension does not collect

The extension does not collect, transmit to the developer, or sell:

- analytics, telemetry or crash reports;
- browsing history or search history;
- accounts, names, email addresses or other identifiers;
- advertising identifiers;
- location, health, financial or biometric data.

No data is sold. Apart from the request to the provider you selected and the favicon image requests described above, no data is shared with third parties, advertisers or data brokers. There is no advertising, profiling or data brokerage. Answers are streamed from the provider, displayed in the side panel, and not stored by the extension. Only the answer currently shown is kept in the panel's memory for the life of that view; starting another search replaces it, and closing the browser clears it.

## No remote code

All HTML, CSS, fonts and JavaScript are shipped inside the extension package. The extension does not use `eval`, `new Function`, remote script tags, remotely hosted modules or WebAssembly, and it does not download code at runtime. Provider responses are treated as data (text and URLs), never as executable code.

## Third-party providers

Search is a client for services run by other companies. When you use the extension, you are asking that provider to answer your question under your own account and API key. The provider's privacy policy and terms govern its handling of the request, its retention practices and its billing:

- Exa: https://exa.ai/privacy-policy
- Parallel: https://parallel.ai/privacy-policy
- Brave Search: https://brave.com/privacy/

Search is an independent project. It is not affiliated with, endorsed by or sponsored by Exa, Parallel or Brave. Provider names are used only to say which services the extension can connect to.

## Your choices

- **Remove a key.** In the extension's Options page, press **Remove** next to a provider. The key is deleted from local storage immediately. If it was your default provider, the default moves to another provider that still has a key, or is cleared when none does.
- **Clear extension data.** You can clear the extension's stored data from your browser's extension settings. This removes the keys and preferences.
- **Uninstall.** Removing the extension deletes its local storage, including any keys you saved.
- **Stop a request.** The side panel's **Stop** button aborts the request that is streaming.
- **Do not send anything.** If you do not submit a question or use the context-menu entry, no question is sent. You can browse without using the extension at all.

## Children

Search is not directed at children under 13. The extension has no accounts and does not collect personal information for the developer. If you believe a child has sent information to a provider through the extension, contact that provider and the project's issue tracker.

## Changes to this policy

This policy may change when the extension changes. The effective date at the top will be updated, and the current version is kept in the project repository. If a change is significant, it will be described in the release notes for the version that introduces it.

## Contact

Project issue tracker: https://github.com/VeigaPunk/searchxxt/issues

The repository is public: https://github.com/VeigaPunk/searchxxt

## Scope

This policy applies only to the Search browser extension. It does not apply to any other app, website or service, including the providers' own sites and the browser you use to install the extension.
