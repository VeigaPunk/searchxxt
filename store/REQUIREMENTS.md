# Store requirements — Search

Checked against the official documentation on **2026-12-12**. Every number below is enforced by `tools/validate-packages.mjs` (`STORE_LIMITS` in `tools/store-listing.mjs`) or checked by `tools/capture-store.mjs`; the source column says where it comes from.

Some limits are visible only in the developer dashboard's character counter or image picker, not in the documentation prose. Those are marked **UI** and were read from the embedded dashboard screenshots on the official page; they are recorded separately so a future change is easy to spot.

## Chrome Web Store

| Item | Requirement | Source |
| --- | --- | --- |
| Package | ZIP only, `manifest.json` at the archive root, ≤ 2 GB, `manifest_version: 3` | <https://developer.chrome.com/docs/webstore/prepare>, <https://developer.chrome.com/docs/webstore/using-api> |
| Manifest version field | 1–4 dot-separated parts, each 0–65535, no leading zero except a single `0`, each upload must be higher | <https://developer.chrome.com/docs/extensions/reference/manifest/version> |
| Item name | 1–75 characters, from the manifest `name`; read-only in the dashboard | <https://developer.chrome.com/docs/extensions/reference/manifest/name> |
| Short description | Manifest `description`, ≤ 132 characters, plain text | <https://developer.chrome.com/docs/extensions/reference/manifest/description> |
| Detailed description | ≤ 16,000 characters (dashboard counter) | <https://developer.chrome.com/docs/webstore/cws-dashboard-listing> |
| Store icon | 128×128 PNG, 96×96 artwork + 16 px transparent padding per side; required in the ZIP | <https://developer.chrome.com/docs/webstore/images> |
| Screenshots | 1280×800 or 640×400, at least 1, at most 5, square corners, no padding; PNG/JPEG | <https://developer.chrome.com/docs/webstore/images> |
| Small promo tile | 440×280 PNG/JPEG, optional but affects placement | <https://developer.chrome.com/docs/webstore/images> |
| Marquee promo tile | 1400×560 PNG/JPEG, optional; required for marquee featuring | <https://developer.chrome.com/docs/webstore/images> |
| Category | One of the 18 dashboard categories; Workflow & Planning for this item. `Productivity` and `Search Tools` no longer exist in Chrome Web Store | <https://developer.chrome.com/docs/webstore/cws-dashboard-listing> |
| Language | One locale per listing; English | <https://developer.chrome.com/docs/webstore/cws-dashboard-listing> |
| Single purpose | Required, ≤ 1,000 characters (dashboard counter) | <https://developer.chrome.com/docs/webstore/cws-dashboard-privacy> |
| Permission justification | Required for each API and host permission, ≤ 1,000 characters each (dashboard counter) | <https://developer.chrome.com/docs/webstore/cws-dashboard-privacy> |
| Remote code | Must answer No for MV3; justification ≤ 1,000 characters if Yes | <https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements> |
| Data disclosures | One checkbox per data category; three Limited Use certifications; privacy policy URL ≤ 2,048 characters | <https://developer.chrome.com/docs/webstore/cws-dashboard-privacy>, <https://developer.chrome.com/docs/webstore/program-policies/limited-use> |
| Test instructions | Username ≤ 100, password ≤ 100, additional instructions ≤ 500 characters (dashboard counter) | <https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions> |
| Privacy policy | Required when the item handles user data; public URL | <https://developer.chrome.com/docs/webstore/program-policies/privacy> |
| Review notes | No separate free-text field; use the test-instructions field | <https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions> |

Chrome's screenshot guidance says all uploads are downscaled to 640×400, and that 1280×800 is preferable.

## Microsoft Edge Add-ons

| Item | Requirement | Source |
| --- | --- | --- |
| Package | ZIP only, `manifest.json` at the root, MV3; no documented byte limit | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Extension name | Used for the Edge listing; read-only in Partner Center. Edge's listing limit is 45 characters (the Chromium manifest allows 75) | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>, <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/name> |
| Short description | From the manifest `description`; read-only in Partner Center; ≤ 132 characters (Chromium manifest rule) | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>, <https://developer.chrome.com/docs/extensions/reference/manifest/description> |
| Description | 250–10,000 characters, required for every listed language | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Description URL rule | Partner Center validates URLs in the description for reachability ("The entered URL(s) seem broken or invalid", "Unreachable URLs detected in the description"), and redirecting or non-HTTPS URLs fail. The 0.1.0 description was rejected this way, so the 0.1.1 Edge description keeps the meaning without any URL or bare domain; the exact detector is not public | <https://github.com/microsoft/MicrosoftEdge-Extensions/issues/524>, <https://github.com/microsoft/MicrosoftEdge-Extensions/issues/340>, observed on the 0.1.0 submission |
| Extension logo | 1:1, 300×300 recommended, ≥ 128×128, required per language | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Screenshots | 640×480 or 1280×800, at most 6, optional but recommended | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Small promotional tile | 440×280, optional | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Large promotional tile | 1400×560 PNG, optional | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Search terms | At most 7 terms, each ≤ 30 characters, at most 21 words total | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Category | Required; one of 12 (Accessibility, Blogging, Communication, Developer Tools, Entertainment, News and Weather, Photos, Productivity, Search Tools, Shopping, Social, Sports). Productivity for this item | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Website / support / privacy policy | Separate URL fields; website must be your own page, not the store listing | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Privacy page | Single purpose, per-permission justification, remote code answer, data-usage certifications, privacy policy URL | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Notes for certification | Free-text field in the submission flow; the UI has been observed to require it, and the accepted length is under 2,000 characters | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>, <https://github.com/microsoft/MicrosoftEdge-Extensions/issues/740> |
| Package size | No documented limit. Partner Center's browser uploader has failed on ~35–76 MB files while the REST API accepted ~160 MB; the validator warns above 100 MB instead of failing | <https://mhrsntrk.com/blog/uploading-a-large-extension-to-edge-add-ons>, <https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api> |

The Edge description is generated separately from the Chrome/AMO copy: it says "Create a key in the provider's own developer dashboard" and points to the privacy policy through the listing field instead of a URL. `tools/store-listing.mjs` rejects any `http(s)://`, `www.`, or bare `.com/.ai/.dev/...` token in it.

## Firefox AMO

| Item | Requirement | Source |
| --- | --- | --- |
| Package | ZIP/XPI at ≤ 200 MB, `manifest.json` at the root, `manifest_version: 3` | <https://extensionworkshop.com/documentation/publish/submitting-an-add-on/> |
| Add-on name | ≤ 50 characters | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Slug | ≤ 30 characters, unique | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Summary | ≤ 250 characters; URLs are not allowed | <https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/> |
| Description | ≤ 15,000 characters, Markdown subset rendered as sanitized HTML | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Categories | 1–3 category slugs, `other` cannot be mixed with another; `search-tools` for this item | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| License | Version-level; built-in MIT slug | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Icon | Listing icon uploaded separately, square PNG/JPEG, 128×128 recommended, ≤ 4 MB; AMO renders 32/64/128 | <https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/> |
| Manifest icons | 32×32 is Firefox's preferred default; larger and 2× sizes are used when the UI needs them; SVG needs `viewBox` | <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/icons> |
| Screenshots | 1280×800 is the maximum display size; 1.6:1 recommended; PNG; ≤ 4 MB each; no practical count limit | <https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/> |
| Reviewer notes | ≤ 3,000 characters | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Release notes | ≤ 3,000 characters (not used for the first listed version) | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Homepage / support | ≤ 255 characters each | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Privacy policy | Required when data is transmitted; ≤ 150,000 characters | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Gecko id | MV3 signing requires `browser_specific_settings.gecko.id`, email-shaped, ≤ 80 characters: `search@searchxxt` | <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings> |
| Data collection | New extensions since 2025-11-03 must declare `browser_specific_settings.gecko.data_collection_permissions`; `required` is `none` or one or more of the 11 categories; `technicalAndInteraction` is optional-only; Firefox 140+ (142+ on Android) | <https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/>, <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings> |
| AMO form | There is no separate data-collection form field; the declaration comes from the manifest and is shown on the listing and in Firefox's permissions UI | <https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/> |
| Source code | Required only when a minifier, bundler, template engine, transpiler or other generator produces the shipped files. This package is readable unbundled ES modules, so no source upload is required | <https://extensionworkshop.com/documentation/publish/source-code-submission/> |
| Signing | Upload the ZIP; AMO signs it. `web-ext sign --channel=listed` does upload + version creation. Releases require the signed XPI | <https://extensionworkshop.com/documentation/publish/submitting-an-add-on/>, <https://extensionworkshop.com/documentation/develop/web-ext-command-reference/> |

Our Firefox declaration is `required: ["authenticationInfo", "searchTerms", "websiteContent"]`: the provider API key, the typed question, and the highlighted page text are transmitted to the provider the user selected. `none` would be false.

## Apple App Store (Safari web extension, macOS and iOS)

Checked 2026-12-13 against Apple's own documentation and MDN's browser-compat-data (`main`).

| Item | Requirement | Source |
| --- | --- | --- |
| Packaging without a Mac | App Store Connect's Safari Web Extension Packager: create the app record, then Users and Access → Xcode Cloud → Safari Web Extension Packager → Upload the full extension contents (manifest at the root). It assembles the app; builds go to TestFlight and App Review. Compute comes out of the membership's 25 Xcode Cloud hours a month | <https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect> |
| Account | Apple Developer Program membership required; the app record is created by the Account Holder, an Admin or an App Manager | same page; <https://developer.apple.com/programs/enroll/> |
| Platforms | macOS, iOS, or both; the iOS app also runs on iPadOS and visionOS | same page |
| New app record | Platforms, name, primary language, bundle ID (reverse-DNS, unique, fixed after the first build), SKU (letters, digits, `-` `.` `_`, fixed), user access | <https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app>, <https://developer.apple.com/help/app-store-connect/reference/app-information/app-information> |
| Name / subtitle | Name 2–30 characters; subtitle ≤ 30 | <https://developer.apple.com/help/app-store-connect/reference/app-information/app-information> |
| Version page | Promotional text ≤ 170, description ≤ 4,000 plain text, keywords ≤ 100 bytes (each > 2 characters, no other apps' or companies' names), support URL, optional marketing URL, copyright "year owner", review notes ≤ 4,000 bytes | <https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information> |
| Screenshots | 1–10 per device size, PNG/JPEG, no alpha. Required: iPhone with Dynamic Island, medium display (1206×2622 or 1179×2556 portrait); iPad 13-inch if the app runs on iPad (2064×2752 or 2048×2732); Mac 16:10 (1280×800, 1440×900, 2560×1600 or 2880×1800) | <https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications> |
| App privacy | Privacy policy URL required; data-collection answers at the app level. "Collect" means transmitting data off the device so the developer or its third-party partners (code added to the app) can access it longer than needed to service the request | <https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy>, <https://developer.apple.com/app-store/app-privacy-details/> |
| Age rating | Questionnaire required; an unrated app cannot be published on the App Store | <https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating> |
| Export compliance | Answered per build when the app uses encryption; standard OS-provided HTTPS qualifies for the exemption | <https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance> |

Safari support for what this extension uses (MDN browser-compat-data; Apple's compatibility notes at <https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility>):

| Key or API | macOS Safari | iOS Safari | What the Safari build does |
| --- | --- | --- | --- |
| `side_panel` / `sidePanel` | No (webkit.org/b/276833) | No | Not shipped; the panel page is `action.default_popup` |
| `sidebar_action` | No | No | Not shipped |
| `contextMenus` / `menus` | 14 | No | Kept; iOS ignores it, and the popup reads the page selection instead |
| `storage.local`, `storage.onChanged` | 14 | 15 | Used |
| `storage.session` | 16.4 | 16.4 | Used; sets the 16.4 minimum |
| `storage.local.setAccessLevel` | 27.2 (session only from 17.1) | 27.2 | Used when present |
| `options_ui` | 14, always in a tab | 15, always in a tab | Used |
| `background.service_worker` / `type: module` | 15.4 / 16.4 | 15.4 / 16.4 | Used; `browser_specific_settings.safari.strict_min_version` is 16.4 |
| `host_permissions` | 15.4 | 15.4 | Used; the user grants site access in Safari settings |
| `action.default_popup`, `action.openPopup` | 15.4, 16 | 15.4, 16 | The popup is the panel; a context-menu click opens it, or the page in a tab |
| Streaming `fetch` | WebKit streams response bodies; this extension fetches from the panel page, not the service worker | same | Verified in WebKit by `tools/e2e/safari-webkit.mjs` |

## Publishing APIs

| Store | Current API | Authentication | Source |
| --- | --- | --- | --- |
| Chrome Web Store | v2: `POST https://chromewebstore.googleapis.com/upload/v2/publishers/{publisherId}/items/{itemId}:upload`, then `...:publish`, poll `...:fetchStatus`. v1 was supported only until 2026-10-15 | OAuth 2.0 refresh token → access token (`https://oauth2.googleapis.com/token`), scope `https://www.googleapis.com/auth/chromewebstore` | <https://developer.chrome.com/docs/webstore/using-api>, <https://developer.chrome.com/docs/webstore/api/v1> |
| Microsoft Edge Add-ons | v1.1: `POST https://api.addons.microsoftedge.microsoft.com/v1/products/{productID}/submissions/draft/package`, poll the operation, `POST .../submissions`, poll | Headers `Authorization: ApiKey <key>` and `X-ClientID: <client id>`; credentials from Partner Center → Publish API | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api> |
| Firefox AMO | `web-ext sign --channel=listed` (upload → poll → version create internally), or the API v5 three-step flow | JWT HS256, `iss` = AMO API key, signed with the API secret, `Authorization: JWT <token>`, lifetime ≤ 5 minutes | <https://extensionworkshop.com/documentation/develop/web-ext-command-reference/>, <https://mozilla.github.io/addons-server/topics/api/auth.html> |

Uploads never publish by themselves: Chrome needs `:publish`, Edge needs `POST .../submissions`, and AMO's listed version goes through review. `tools/publish.mjs` implements exactly these flows, prints a redacted plan in dry-run mode, and reads credentials from environment variables documented in `README.md`.

## What this repository generates

| Output | Generator | Validated by |
| --- | --- | --- |
| `store/screenshots/*.png` (3 × 1280×800) | `npm run screenshots` | exact pixel size in `capture-store.mjs`, again in `validate-packages.mjs` |
| `store/promo/small-tile-440x280.png` | `npm run screenshots` | exact pixel size |
| `store/promo/marquee-1400x560.png` | `npm run screenshots` | exact pixel size |
| `store/promo/edge-logo-300x300.png` | `npm run screenshots` | exact pixel size |
| `icons/icon128.png` (96 px artwork in 128 px) | `npm run screenshots` | exact pixel size |
| `icons/icon{16,32,48,96}.png` (full-bleed) | `npm run screenshots` (32/96 derived from the full-bleed master) | declared sizes in the package validator |
| `store/icon-master-128.png` (full-bleed master) | `npm run screenshots` copies it forward; used for the Edge/AMO icon upload | exact pixel size |
| `store/screenshots/safari/*.png` (iPhone 1206×2622, iPad 2064×2752, Mac 2880×1800; opaque) | `node tools/e2e/safari-webkit.mjs --store` (Playwright WebKit, after `node tools/build.mjs --target safari`) | exact pixel size and no alpha in the script, again in `validate-packages.mjs` |
| `store/listing.md` | `npm run listing` from `store/listing.json` | `npm run release` fails on drift |
| `dist/submission/<store>/` | `npm run release` | `tools/validate-packages.mjs` |

Manifest icons at 32 and 96 exist because Firefox uses the size that fits its UI and benefits from a 2× asset; Chrome ignores the extra entries, and every declared size is checked against the PNG header.
