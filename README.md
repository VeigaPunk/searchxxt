# Search

A minimal Chrome extension port of the Search Android app: ask a question and get a streamed answer with numbered `[n]` citations and a source list, from Exa, Parallel or Brave Search.

## Load it

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick the repository root, the folder that holds `manifest.json`.

Then open the extension's **Options** page (or the **Details** page's **Extension options**) and paste an API key.

## Settings

- **API keys**: one per provider. **Check** validates a key with the provider's cheapest authenticated call; a key is stored only after it is accepted.
- **Default provider**: the only provider choice the user makes, and the only one searched with.
- **Minimum selection length**: the shortest highlighted text that offers the context-menu entry; default 9 characters.

## Ask

- Use the toolbar button, or type into the ask bar in the side panel.
- Or highlight text on any page and use the context menu entry `Search “<text>” with <Provider>`. It only appears when the highlighted text is at least the minimum length.

## Privacy

- API keys live only in `chrome.storage.local` on this computer.
- A question is sent only to the provider you chose, straight from the extension to that provider. There is no server of this project.
- The extension stores no history.

## Providers

| Provider | Answer request | Auth header | Answer stream |
| --- | --- | --- | --- |
| Exa | `POST https://api.exa.ai/answer` | `x-api-key` | SSE with `citations` |
| Parallel | `POST https://api.parallel.ai/v1/responses` | `x-api-key` | Responses-style SSE; `url_citation` annotations become `[n]` |
| Brave Search | `POST https://api.search.brave.com/res/v1/chat/completions` | `X-Subscription-Token` | `<citation>` tags in the stream; a key whose plan lacks Answers falls back to a digest of `GET /res/v1/web/search` |

A key check never follows redirects and uses `GET /websets/v0/teams/me` (Exa), `GET /v1/monitors/stats` (Parallel), `GET /res/v1/web/search?q=brave&count=1` (Brave).

## Not ported

- OAuth sign-in.
- Discover.
- Library and history.
- Export.
- On-device language detection.
- The Fast/Search/Pro/Research modes and source focus; each provider uses one fixed default mode.
- Follow-up turns and related questions: one question per answer.

## Tests

```sh
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH" && npm test
```

Runs the Node unit tests (`node:test`, no dependencies). There is no build step.

`tools/e2e/verify.mjs` is a development-only browser check: it loads this folder unpacked
into a Playwright Chromium, stands up a local HTTPS stand-in for the three provider APIs
(so nothing leaves the machine), and drives the options page, the context menu's visibility,
the menu click path and the side panel. It needs Playwright (`npm i -g playwright`) and an
`openssl` on the PATH, and runs under a virtual display:

```sh
xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/verify.mjs
```

Screenshots and `verify-results.json` are written to `/fast/scratch/searchxxt-ext/evidence`
by default (override with `EVIDENCE=…`).

## Disclaimer

This is an independent project. It is not affiliated with, endorsed by or sponsored by Exa, Parallel, Brave or Perplexity; their names are used only to say which services the app can connect to. Use of each service is subject to that provider's own terms and pricing.
