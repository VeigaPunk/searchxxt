// Real-browser verification of the unpacked extension.
//
//   export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
//   xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/verify.mjs
//
// It loads this repository as an unpacked extension into a Playwright Chromium with a
// throwaway profile, then drives the product: the options page, the context menu's
// visibility state, the menu click path, the side panel's provider requests (answered by
// a route mock) and the rendered answer. Screenshots land in EVIDENCE.
//
// Playwright is a development-only dependency; the extension itself has none.

import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { EXPECTED_ANSWER_REQUEST, EXPECTED_RENDER, STREAM_WRITERS } from "./fixtures.mjs";

const REPO = path.resolve(import.meta.dirname, "../..");
const EVIDENCE = process.env.EVIDENCE ?? "/fast/scratch/searchxxt-ext/evidence";
const PROFILE = process.env.PROFILE ?? "/fast/scratch/searchxxt-ext/e2e-profile";
const TMP = process.env.TMPDIR ?? "/fast/scratch/searchxxt-ext/tmp";
const DEBUG_PORT = Number(process.env.CDP_PORT ?? 9333);

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    return await import(pathToFileURL(path.join(globalRoot, "playwright", "index.mjs")).href);
  }
}

/** Runs a fixture writer into a buffer, so a route can answer with the whole stream. */
async function fixtureBody(provider) {
  const chunks = [];
  await STREAM_WRITERS[provider]({ enqueue: (chunk) => chunks.push(Buffer.from(chunk)), close: () => {} });
  return Buffer.concat(chunks);
}

function startPageServer() {
  const server = createHttpServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><meta charset="utf-8"><title>fixture</title>
      <style>body{font:16px/1.6 system-ui;margin:24px}p{margin:14px 0}</style>
      <p id="long">The quick brown fox jumps over the lazy dog and keeps running far away.</p>
      <p id="nine"><span id="nine-text">abcdefghi</span></p>
      <p id="eight"><span id="eight-text">abcdefgh</span></p>
      <p id="spaces"><span id="spaces-text">   a b   </span></p>`);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

/** A throwaway self-signed certificate for the local provider stand-in. */
function selfSignedCertificate() {
  const key = path.join(TMP, "mock-key.pem");
  const certificate = path.join(TMP, "mock-cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", key, "-out", certificate, "-days", "1",
    "-subj", "/CN=provider-mock",
    "-addext", "subjectAltName=DNS:api.exa.ai,DNS:api.parallel.ai,DNS:api.search.brave.com",
  ], { stdio: "ignore" });
  return { key: readFileSync(key), cert: readFileSync(certificate) };
}

/**
 * A local HTTPS stand-in for the three provider APIs. Chromium resolves every provider
 * host here, so even the side panel (a target Playwright cannot route) talks to this
 * server and nothing leaves the machine.
 */
function startProviderMock(requests, bodies, mockState) {
  const server = createHttpsServer(selfSignedCertificate(), (request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const url = `https://${request.headers.host}${request.url}`;
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      const provider = request.headers.host.startsWith("api.exa.ai")
        ? "exa"
        : request.headers.host.startsWith("api.parallel.ai")
          ? "parallel"
          : "brave";
      requests.push({
        provider,
        url,
        method: request.method,
        headers: Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value])),
        body,
      });

      const isKeyCheck =
        url.endsWith("/websets/v0/teams/me") ||
        url.endsWith("/v1/monitors/stats") ||
        url.includes("/res/v1/web/search");
      if (isKeyCheck) {
        if (provider === "parallel" && mockState.refuseParallelKey) {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: "invalid" } }));
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, web: { results: [] } }));
        return;
      }
      if (mockState.answerMode === "unauthorized") {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "INVALID_API_KEY" }));
        return;
      }
      if (mockState.answerMode === "never") {
        // Leaves the request pending, which is what the Stop button is for.
        return;
      }
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(bodies[provider]);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

/** Selects an element's text with the Selection API: a real browser selection. */
async function selectElementText(page, selector) {
  await page.evaluate((target) => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(target));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, selector);
  await page.waitForTimeout(350);
}

/** Selects a paragraph with a real mouse drag. */
async function dragSelect(page, selector) {
  const box = await page.locator(selector).boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, y, { steps: 14 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}

const menuState = (sw) =>
  sw.evaluate(async () => (await chrome.storage.session.get("search.menuState"))["search.menuState"]);
const settingsOf = (sw) =>
  sw.evaluate(async () => (await chrome.storage.local.get("search.settings"))["search.settings"]);
const pendingOf = (sw) =>
  sw.evaluate(async () => (await chrome.storage.session.get("search.pendingQuery"))["search.pendingQuery"]);

async function setDefaultProvider(sw, provider) {
  await sw.evaluate(async (id) => {
    const stored = await chrome.storage.local.get("search.settings");
    await chrome.storage.local.set({ "search.settings": { ...stored["search.settings"], defaultProvider: id } });
  }, provider);
}

async function setMinimum(sw, minimum) {
  await sw.evaluate(async (value) => {
    const stored = await chrome.storage.local.get("search.settings");
    await chrome.storage.local.set({ "search.settings": { ...stored["search.settings"], minSelectionLength: value } });
  }, minimum);
}

const { chromium } = await loadPlaywright();
mkdirSync(EVIDENCE, { recursive: true });
mkdirSync(TMP, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(PROFILE, { recursive: true });
const { server, port } = await startPageServer();

// ---------------------------------------------------------------- provider mocks
const requests = [];
const bodies = {
  exa: await fixtureBody("exa"),
  parallel: await fixtureBody("parallel"),
  brave: await fixtureBody("brave"),
};
const mockState = { answerMode: "stream", refuseParallelKey: true };
const mock = await startProviderMock(requests, bodies, mockState);
const resolverRules = [
  `MAP api.exa.ai 127.0.0.1:${mock.port}`,
  `MAP api.parallel.ai 127.0.0.1:${mock.port}`,
  `MAP api.search.brave.com 127.0.0.1:${mock.port}`,
].join(", ");

const context = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  args: [
    `--disable-extensions-except=${REPO}`,
    `--load-extension=${REPO}`,
    "--no-first-run",
    "--no-default-browser-check",
    // Playwright cannot attach to a side panel target, so the panel is driven and
    // screenshotted over a raw DevTools connection on this port.
    `--remote-debugging-port=${DEBUG_PORT}`,
    // Every provider host resolves to the local stand-in: nothing leaves this machine.
    `--host-resolver-rules=${resolverRules}`,
    "--ignore-certificate-errors",
  ],
  ignoreDefaultArgs: ["--disable-extensions"],
  viewport: { width: 1200, height: 900 },
});

/** A DevTools client over the browser's HTTP endpoint, for targets Playwright does not own. */
async function devtools() {
  const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
  const { webSocketDebuggerUrl } = await response.json();
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const pending = new Map();
  const listeners = new Map();
  let nextId = 1;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id === undefined) {
      const handler = listeners.get(message.method);
      if (handler) handler(message.params, message.sessionId);
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  return {
    send(method, params = {}, sessionId) {
      const id = nextId++;
      const message = { id, method, params };
      if (sessionId) message.sessionId = sessionId;
      socket.send(JSON.stringify(message));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    on(method, handler) {
      listeners.set(method, handler);
    },
    close: () => socket.close(),
  };
}

let sw = context.serviceWorkers()[0];
if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 20000 });
const extensionId = new URL(sw.url()).host;
console.log(`extension id: ${extensionId}`);
check("the service worker registered", sw.url().endsWith("/src/background.js"), sw.url());

// ---------------------------------------------------------------- options page
console.log("\n== Phase 1: options page ==");
const options = await context.newPage();
options.on("pageerror", (error) => console.log("options pageerror:", error.message));
await options.goto(`chrome-extension://${extensionId}/src/options.html`);
await options.waitForSelector(".provider-card");
const keyInputs = options.locator(".provider-card input[type=password]");
const cards = options.locator(".provider-card");
const checkButtons = options.locator(".provider-card button", { hasText: "Check" });
const select = options.locator("#default-provider");
const numberInput = options.locator("#min-selection-length");
const rowStatus = async (index) => ((await cards.nth(index).locator(".status").textContent()) ?? "").replace(/\s+/g, " ");

check("the options page has one masked key field per provider", (await keyInputs.count()) === 3, `count=${await keyInputs.count()}`);
check("the key fields are password inputs", (await keyInputs.first().getAttribute("type")) === "password");

await keyInputs.nth(1).fill("bad-parallel-key");
await checkButtons.nth(1).click();
await options.waitForTimeout(700);
const refusal = await rowStatus(1);
check("a refused key shows the provider's message", refusal.includes("didn't accept"), refusal.slice(0, 120));
check("a refused key is not stored", !(await settingsOf(sw))?.keys?.parallel, JSON.stringify((await settingsOf(sw))?.keys ?? {}));

await keyInputs.nth(0).fill("exa-live-key-1234");
await checkButtons.nth(0).click();
await options.waitForTimeout(900);
const accepted = await rowStatus(0);
check("an accepted key says so", accepted.includes("works"), accepted.slice(0, 120));
const afterExa = await settingsOf(sw);
check("an accepted key is stored", afterExa?.keys?.exa === "exa-live-key-1234", JSON.stringify(afterExa?.keys ?? {}));
check("the first usable provider becomes the default", afterExa?.defaultProvider === "exa", String(afterExa?.defaultProvider));
const preview = ((await cards.nth(0).locator(".key-preview").textContent()) ?? "").trim();
check("the stored key is shown masked", preview.includes("••••") && !preview.includes("exa-live-key"), preview);

mockState.refuseParallelKey = false;
await keyInputs.nth(1).fill("parallel-live-key-5678");
await checkButtons.nth(1).click();
await options.waitForTimeout(900);
await keyInputs.nth(2).fill("brave-live-key-9012");
await checkButtons.nth(2).click();
await options.waitForTimeout(900);
const allKeys = (await settingsOf(sw))?.keys ?? {};
check("all three keys are stored", allKeys.exa && allKeys.parallel && allKeys.brave, JSON.stringify(allKeys));
const labels = await select.locator("option").allTextContents();
check("the default provider select lists every provider with a key", labels.join("|") === "Exa|Parallel|Brave Search", labels.join("|"));

await select.selectOption("brave");
await options.waitForTimeout(400);
check("choosing a default provider in the page saves it", (await settingsOf(sw))?.defaultProvider === "brave", String((await settingsOf(sw))?.defaultProvider));
await select.selectOption("exa");
await options.waitForTimeout(400);
check("changing it back saves again", (await settingsOf(sw))?.defaultProvider === "exa");

await numberInput.fill("12");
await numberInput.dispatchEvent("change");
await options.waitForTimeout(400);
check("the minimum selection length is saved", (await settingsOf(sw))?.minSelectionLength === 12, String((await settingsOf(sw))?.minSelectionLength));
await numberInput.fill("0");
await numberInput.dispatchEvent("change");
await options.waitForTimeout(400);
check("a minimum below 1 is clamped to 1", (await settingsOf(sw))?.minSelectionLength === 1, String((await settingsOf(sw))?.minSelectionLength));
await numberInput.fill("9");
await numberInput.dispatchEvent("change");
await options.waitForTimeout(400);
check("the default minimum of 9 is restored", (await settingsOf(sw))?.minSelectionLength === 9);
await options.screenshot({ path: path.join(EVIDENCE, "01-options.png"), fullPage: true });
console.log("    screenshot: 01-options.png");

// ---------------------------------------------------------------- menu visibility
console.log("\n== Phase 2: context menu visibility ==");
const page = await context.newPage();
page.on("pageerror", (error) => console.log("fixture pageerror:", error.message));
await page.goto(`http://127.0.0.1:${port}/`);
await page.bringToFront();

await dragSelect(page, "#long");
let state = await menuState(sw);
check("a real mouse selection over the minimum shows the menu", state?.visible === true, JSON.stringify(state));
check("the menu title names the default provider", String(state?.title ?? "").includes("Exa"), String(state?.title));

await selectElementText(page, "#eight-text");
state = await menuState(sw);
check("an 8-character selection hides the menu", state?.visible === false && state?.selectionLength === 8, JSON.stringify(state));

await selectElementText(page, "#nine-text");
state = await menuState(sw);
check("a 9-character selection shows the menu", state?.visible === true && state?.selectionLength === 9, JSON.stringify(state));

await selectElementText(page, "#spaces-text");
state = await menuState(sw);
check("a whitespace-only selection hides the menu", state?.visible === false, JSON.stringify(state));

await setMinimum(sw, 12);
await page.waitForTimeout(300);
await selectElementText(page, "#nine-text");
state = await menuState(sw);
check("a custom minimum of 12 hides a 9-character selection", state?.visible === false && state?.minimum === 12, JSON.stringify(state));
await setMinimum(sw, 9);
await page.waitForTimeout(300);

await setDefaultProvider(sw, "brave");
await page.waitForTimeout(300);
await selectElementText(page, "#long");
state = await menuState(sw);
check("the menu title follows a new default provider", String(state?.title ?? "").includes("Brave Search"), String(state?.title));
await setDefaultProvider(sw, "exa");
await page.waitForTimeout(300);

// ---------------------------------------------------------------- menu click path
console.log("\n== Phase 3: the menu click path ==");

// Chrome dispatches contextMenus.onClicked itself and automation cannot open the native menu,
// so the product's click handler (src/lib/menu-click.js) runs here with the real chrome APIs.
// The injected button exists only to give Chrome the user gesture `sidePanel.open` requires;
// the decision, the queued question and the panel are the product's own.
await page.bringToFront();
await selectElementText(page, "#long");
const selectionText = (await page.evaluate(() => String(window.getSelection()))).trim();

await options.bringToFront();
await options.evaluate(async (query) => {
  const module = await import("./lib/menu-click.js");
  const current = await chrome.windows.getCurrent();
  const api = {
    runtime: { lastError: undefined, openOptionsPage: () => chrome.runtime.openOptionsPage() },
    contextMenus: { update: (id, properties, callback) => chrome.contextMenus.update(id, properties, callback) },
    sidePanel: { open: (properties) => chrome.sidePanel.open(properties) },
    storage: { session: { set: (items) => chrome.storage.session.set(items) } },
  };
  const button = document.createElement("button");
  button.id = "e2e-menu-click";
  button.type = "button";
  button.textContent = "e2e: run the menu click";
  button.style.cssText = "position:fixed;top:8px;right:8px;z-index:10";
  button.addEventListener("click", async () => {
    const stored = await chrome.storage.local.get("search.settings");
    window.__e2eAction = module.runMenuClick(
      { menuItemId: "search-selection", selectionText: query },
      { windowId: current.id },
      { settings: stored["search.settings"], chrome: api, log: (message) => { window.__e2eLog = message; } },
    );
  });
  document.body.append(button);
}, selectionText);
// Playwright does not attach to a side panel target, so the panel is read and captured over a
// raw DevTools connection. Its request reaches the local provider stand-in like any other.
const devtoolsClient = await devtools();
let panelSession = null;

devtoolsClient.on("Target.attachedToTarget", async (params) => {
  const { sessionId, targetInfo } = params;
  if (targetInfo.url.endsWith("/src/sidepanel.html") && panelSession === null) panelSession = sessionId;
  await devtoolsClient.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
});

await devtoolsClient.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });

await options.locator("#e2e-menu-click").click();
await options.waitForFunction(() => window.__e2eAction !== undefined, null, { timeout: 5000 });
const clickAction = await options.evaluate(() => window.__e2eAction);
check("the click handler decides to search", clickAction === "search", String(clickAction));
const pending = await pendingOf(sw);
check("the click handler queues the highlighted text for the panel", pending?.query === selectionText, JSON.stringify(pending)?.slice(0, 140));

// A side panel target is not always auto-attached; attach to it explicitly when it is not.
for (let attempt = 0; attempt < 40 && panelSession === null; attempt += 1) {
  await options.waitForTimeout(250);
  const { targetInfos } = await devtoolsClient.send("Target.getTargets");
  const target = targetInfos.find((info) => info.url.endsWith("/src/sidepanel.html"));
  if (!target) continue;
  const attached = await devtoolsClient.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
  panelSession = attached.sessionId;
}
check("the click opens the side panel", panelSession !== null, `session=${panelSession}`);

const evaluateInPanel = async (expression) => {
  const result = await devtoolsClient.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    panelSession,
  );
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
};
// The panel opens, reads the queued question and streams; give the stream time to land.
for (let attempt = 0; attempt < 40; attempt += 1) {
  const ready = await evaluateInPanel(`(document.querySelector("#answer")?.textContent?.length ?? 0) > 0`).catch(() => false);
  if (ready) break;
  await options.waitForTimeout(250);
}
const panelSnapshot = await evaluateInPanel(`(() => {
  const text = (selector) => document.querySelector(selector)?.textContent ?? "";
  return {
    answer: text("#answer").replace(/\\s+/g, " "),
    sources: [...document.querySelectorAll("#sources li")].map((item) => item.textContent.replace(/\\s+/g, " ").trim()),
    question: text("#question").trim(),
    provider: text("#provider").trim(),
    pills: document.querySelectorAll("#answer .citation").length,
    notice: text("#error-message").replace(/\\s+/g, " "),
    status: text("#status").replace(/\\s+/g, " "),
  };
})()`);
const panelRequest = requests.find((entry) => entry.url === "https://api.exa.ai/answer");
check("the side panel asked the provider endpoint itself", Boolean(panelRequest), `seen: ${requests.map((entry) => entry.url).join(", ") || "nothing"}`);
if (panelRequest) {
  check("the side panel's request carries the stored key", panelRequest.headers["x-api-key"] === "exa-live-key-1234", `x-api-key=${String(panelRequest.headers["x-api-key"]).slice(0, 12)}…`);
  check("the side panel's request carries the highlighted text", String(panelRequest.body?.query ?? "").includes("quick brown fox"), String(panelRequest.body?.query ?? "").slice(0, 60));
}
check("the side panel answers the highlighted text", panelSnapshot.answer.includes("Grid-scale batteries"), `${panelSnapshot.answer.slice(0, 120)} | notice: ${panelSnapshot.notice} | status: ${panelSnapshot.status}`);
check("the side panel echoes the highlighted question", panelSnapshot.question === selectionText, panelSnapshot.question.slice(0, 80));
check("the side panel lists that answer's sources", panelSnapshot.sources.length === 2, JSON.stringify(panelSnapshot.sources).slice(0, 160));
check("the side panel renders citation pills", panelSnapshot.pills >= 2, `pills=${panelSnapshot.pills}`);

const shot = await devtoolsClient.send("Page.captureScreenshot", { format: "png" }, panelSession);
const panelShot = path.join(EVIDENCE, "02-sidepanel-from-menu-click.png");
const shotBytes = Buffer.from(shot.data, "base64");
writeFileSync(panelShot, shotBytes);
check("the real side panel was screenshotted", shotBytes.length > 10_000, `${path.basename(panelShot)} (${shotBytes.length} bytes)`);
console.log(`    screenshot: ${path.basename(panelShot)} (the real side panel document)`);
await devtoolsClient.send("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
devtoolsClient.close();

const ignored = await options.evaluate(async () => {
  const module = await import("./lib/menu-click.js");
  const stored = await chrome.storage.local.get("search.settings");
  const api = {
    runtime: { lastError: undefined, openOptionsPage: () => chrome.runtime.openOptionsPage() },
    contextMenus: { update: (id, properties, callback) => chrome.contextMenus.update(id, properties, callback) },
    sidePanel: { open: () => Promise.resolve() },
    storage: { session: { set: () => Promise.resolve() } },
  };
  return module.runMenuClick(
    { menuItemId: "search-selection", selectionText: "short" },
    { windowId: 1 },
    { settings: stored["search.settings"], chrome: api, log: () => {} },
  );
});
check("a click with a too-short selection is ignored (the race backstop)", ignored === "ignored", String(ignored));

// ---------------------------------------------------------------- provider requests
console.log("\n== Phase 4: each provider's request and rendering ==");
const panel = await context.newPage();
panel.on("pageerror", (error) => console.log("panel pageerror:", error.message));
await panel.goto(`chrome-extension://${extensionId}/src/sidepanel.html`);
await panel.waitForTimeout(500);

const QUESTIONS = {
  exa: "why are grid batteries the default peaker",
  parallel: "what is grid storage",
  brave: "what is the capital of France",
};

for (const provider of ["exa", "parallel", "brave"]) {
  await setDefaultProvider(sw, provider);
  await panel.bringToFront();
  await panel.waitForTimeout(250);
  requests.length = 0;
  await panel.locator("#query").fill(QUESTIONS[provider]);
  await panel.locator("#ask").click();
  await panel.waitForFunction(
    (expected) => document.querySelector("#answer")?.textContent?.includes(expected),
    EXPECTED_RENDER[provider].contains[0],
    { timeout: 15000 },
  ).catch(() => {});
  await panel.waitForTimeout(700);

  const expected = EXPECTED_ANSWER_REQUEST[provider];
  const request = requests.find((entry) => entry.url === expected.url);
  check(`${provider}: the request goes to ${expected.url}`, Boolean(request), request ? "" : `seen: ${requests.map((entry) => entry.url).join(", ") || "nothing"}`);
  if (request) {
    const stored = await settingsOf(sw);
    const headerValue = request.headers[expected.header];
    check(`${provider}: the ${expected.header} header carries the stored key`, headerValue === stored.keys[provider], `${expected.header}=${String(headerValue).slice(0, 12)}…`);
    const bodyText = JSON.stringify(request.body ?? {});
    check(`${provider}: the request body has the required fields`, expected.bodyKeys.every((key) => bodyText.includes(`"${key}"`)), bodyText.slice(0, 180));
    check(`${provider}: the request carries the question`, bodyText.includes(QUESTIONS[provider]), bodyText.slice(0, 180));
  }

  const answerText = ((await panel.locator("#answer").textContent()) ?? "").replace(/\s+/g, " ");
  const render = EXPECTED_RENDER[provider];
  check(`${provider}: the answer text is rendered`, render.contains.every((text) => answerText.includes(text)), answerText.slice(0, 140));
  check(`${provider}: the citation markers are rendered`, render.markers.every((marker) => answerText.includes(marker)), answerText.slice(0, 140));
  const pillCount = await panel.locator("#answer .citation").count();
  check(`${provider}: the citation markers are clickable pills`, pillCount >= render.markers.length, `pills=${pillCount}`);
  const sourcesText = ((await panel.locator("#sources").textContent()) ?? "").replace(/\s+/g, " ");
  check(`${provider}: the source list names the sources`, render.sources.every((domain) => sourcesText.includes(domain)), sourcesText.slice(0, 160));
  check(`${provider}: ${render.count} sources are listed`, (await panel.locator("#sources li").count()) === render.count, `count=${await panel.locator("#sources li").count()}`);
  check(`${provider}: the panel names the provider`, ((await panel.locator("#provider").textContent()) ?? "").length > 0, (await panel.locator("#provider").textContent()) ?? "");

  await panel.screenshot({ path: path.join(EVIDENCE, `02-panel-${provider}.png`), fullPage: true });
  console.log(`    screenshot: 02-panel-${provider}.png`);
}

// ---------------------------------------------------------------- errors and Stop
console.log("\n== Phase 5: errors and Stop ==");
await setDefaultProvider(sw, "exa");
await panel.bringToFront();
mockState.answerMode = "unauthorized";
await panel.locator("#query").fill("why is the sky blue");
await panel.locator("#ask").click();
await panel.waitForTimeout(1200);
const errorText = ((await panel.locator("#error-message").textContent()) ?? "").replace(/\s+/g, " ");
check("a 401 shows the provider's rejection notice", errorText.includes("rejected"), errorText.slice(0, 160));
check("the rejection notice offers the settings page", await panel.locator("#error-settings").isVisible());
await panel.screenshot({ path: path.join(EVIDENCE, "03-panel-error-401.png"), fullPage: true });
console.log("    screenshot: 03-panel-error-401.png");

mockState.answerMode = "never";
await panel.locator("#query").fill("stream slowly please");
await panel.locator("#ask").click();
await panel.waitForTimeout(900);
const stopVisible = await panel.locator("#stop").isVisible();
check("the Stop button appears while a request is in flight", stopVisible);
if (stopVisible) {
  await panel.locator("#stop").click();
  await panel.waitForTimeout(500);
  const status = ((await panel.locator("#status").textContent()) ?? "").replace(/\s+/g, " ");
  check("Stop ends the run and says so", status.toLowerCase().includes("stop"), status.slice(0, 120));
  check("the Stop button is hidden again", !(await panel.locator("#stop").isVisible()));
}
await panel.screenshot({ path: path.join(EVIDENCE, "04-panel-stopped.png"), fullPage: true });
console.log("    screenshot: 04-panel-stopped.png");

// ---------------------------------------------------------------- summary
console.log("\n== Summary ==");
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) console.log(`failed: ${failed.map((result) => result.name).join(" | ")}`);
writeFileSync(
  path.join(EVIDENCE, "verify-results.json"),
  JSON.stringify({ extensionId, results, requests: requests.length }, null, 2),
);
console.log(`screenshots and verify-results.json in ${EVIDENCE}`);

await context.close();
server.close();
process.exit(failed.length ? 1 : 0);
