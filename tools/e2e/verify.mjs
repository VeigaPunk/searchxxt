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

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { EXPECTED_ANSWER_REQUEST, EXPECTED_RENDER, exaCitations, exaDelta } from "./fixtures.mjs";
import {
  createCertificates,
  createMockState,
  fixtureBodies,
  startDirectMock,
  startPageServer,
} from "./mock-provider.mjs";

// Which Chromium-family browser to drive. "chromium" uses Playwright's bundled
// build; "chrome" and "msedge" use the installed Google Chrome / Microsoft Edge
// via their Playwright channel. Firefox is driven by tools/e2e/firefox.mjs,
// because Playwright's Firefox cannot load extensions.
const TARGET = process.env.BROWSER ?? "chromium";
const CHANNELS = { chromium: undefined, chrome: "chrome", msedge: "msedge" };
if (!(TARGET in CHANNELS)) {
  console.error(`Unknown BROWSER=${TARGET}. Use chromium, chrome or msedge.`);
  process.exit(2);
}
const CHANNEL = CHANNELS[TARGET];

const REPO = path.resolve(import.meta.dirname, "../..");
const SCRATCH = process.env.SCRATCH ?? "/fast/scratch/searchxxt-release/browsers";
const EVIDENCE = process.env.EVIDENCE ?? path.join(SCRATCH, "evidence", TARGET);
const PROFILE = process.env.PROFILE ?? path.join(SCRATCH, "profiles", TARGET);
const TMP = process.env.TMPDIR ?? path.join(SCRATCH, "tmp", TARGET);
// A per-target DevTools port so two engines can be driven in parallel.
const DEBUG_PORT = Number(process.env.CDP_PORT ?? { chromium: 9333, chrome: 9334, msedge: 9335 }[TARGET]);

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
const { port } = await startPageServer();

// ---------------------------------------------------------------- provider mocks
const requests = [];
const bodies = await fixtureBodies();
const mockState = createMockState();
const certificate = await createCertificates(TMP);
const mock = await startDirectMock({ requests, bodies, state: mockState, certificate });
const resolverRules = [
  `MAP api.exa.ai 127.0.0.1:${mock.port}`,
  `MAP api.parallel.ai 127.0.0.1:${mock.port}`,
  `MAP api.search.brave.com 127.0.0.1:${mock.port}`,
].join(", ");

// EXECUTABLE_PATH overrides the channel with a specific binary. On this host
// /opt/google/chrome/chrome is a symlink to Chromium (an omarchy compatibility
// shim), so the genuine Google Chrome is extracted to scratch and pointed at
// directly instead of relying on the "chrome" channel.
const EXECUTABLE_PATH = process.env.EXECUTABLE_PATH || undefined;
console.log(
  `browser target: ${TARGET}${CHANNEL ? ` (channel ${CHANNEL})` : ""}${EXECUTABLE_PATH ? ` (binary ${EXECUTABLE_PATH})` : ""}`,
);
// How the unpacked extension gets into the browser. Branded Google Chrome 137+
// ignores --load-extension, so for it we load over the DevTools protocol's
// Extensions.loadUnpacked instead. Chromium, Chrome for Testing and Edge still
// honor the flag. LOAD_EXTENSION_VIA=cdp forces the DevTools path on any engine.
const LOAD_VIA_CDP = (process.env.LOAD_EXTENSION_VIA ?? "flag") === "cdp";
const loadFlags = LOAD_VIA_CDP
  ? []
  : [`--disable-extensions-except=${REPO}`, `--load-extension=${REPO}`];

const context = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  channel: EXECUTABLE_PATH ? undefined : CHANNEL,
  executablePath: EXECUTABLE_PATH,
  args: [
    ...loadFlags,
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

// Branded Chrome path: load the unpacked extension over DevTools, which is the
// only automated route now that --load-extension is ignored there.
if (LOAD_VIA_CDP) {
  const loader = await devtools();
  const loaded = await loader.send("Extensions.loadUnpacked", { path: REPO });
  console.log(`Extensions.loadUnpacked -> ${loaded.id ?? JSON.stringify(loaded)}`);
  loader.close();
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
// The default provider is a radio group of tiles: one radio per provider, disabled without a key.
const defaultGroup = options.locator("#default-provider");
const defaultRadio = (id) => defaultGroup.locator(`input[type=radio][value="${id}"]`);
const chosenDefault = () => defaultGroup.locator("input:checked").evaluateAll((inputs) => inputs.map((input) => input.value));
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
const enabledTiles = await defaultGroup
  .locator("input[type=radio]:not(:disabled)")
  .evaluateAll((inputs) => inputs.map((input) => input.closest("label")?.querySelector(".tile-name")?.textContent.trim() ?? ""));
check(
  "every provider with a key can be chosen as the default",
  enabledTiles.join("|") === "Exa|Parallel|Brave Search",
  enabledTiles.join("|"),
);
check("exactly one default provider is chosen", (await chosenDefault()).join() === "exa", (await chosenDefault()).join());

await defaultRadio("brave").check();
await options.waitForTimeout(400);
check("choosing a default provider tile saves it", (await settingsOf(sw))?.defaultProvider === "brave", String((await settingsOf(sw))?.defaultProvider));
// Arrow keys move the choice inside the radio group, like any radio group.
await defaultRadio("brave").focus();
await options.keyboard.press("ArrowLeft");
await options.waitForTimeout(400);
check(
  "the arrow keys move the default provider choice",
  (await settingsOf(sw))?.defaultProvider === "parallel" && (await chosenDefault()).join() === "parallel",
  String((await settingsOf(sw))?.defaultProvider),
);
await defaultRadio("exa").check();
await options.waitForTimeout(400);
check("changing it back saves again", (await settingsOf(sw))?.defaultProvider === "exa");

// Removing a key asks first; Cancel keeps it, confirming removes it and hands the default on.
const braveCard = cards.nth(2);
await braveCard.locator(".key-remove").click();
check("Remove asks for confirmation first", await braveCard.getByRole("button", { name: "Remove key" }).isVisible());
await braveCard.getByRole("button", { name: "Cancel" }).click();
await options.waitForTimeout(300);
check("cancelling keeps the key", Boolean((await settingsOf(sw))?.keys?.brave));
await defaultRadio("brave").check();
await options.waitForTimeout(400);
await braveCard.locator(".key-remove").click();
await braveCard.getByRole("button", { name: "Remove key" }).click();
await options.waitForTimeout(600);
const afterRemove = await settingsOf(sw);
check("confirming removes the key", !afterRemove?.keys?.brave, JSON.stringify(Object.keys(afterRemove?.keys ?? {})));
check(
  "removing the default's key hands the default to a provider that still has one",
  afterRemove?.defaultProvider && afterRemove.defaultProvider !== "brave" && Boolean(afterRemove.keys?.[afterRemove.defaultProvider]),
  String(afterRemove?.defaultProvider),
);
check("a provider without a key cannot be chosen", await defaultRadio("brave").isDisabled());
await keyInputs.nth(2).fill("brave-live-key-9012");
await checkButtons.nth(2).click();
await options.waitForTimeout(900);
await defaultRadio("exa").check();
await options.waitForTimeout(400);
check("the Brave key is stored again and Exa is the default", Boolean((await settingsOf(sw))?.keys?.brave) && (await settingsOf(sw))?.defaultProvider === "exa");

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

// The accent is for a key that is ready to check: with nothing typed, no accent button shows.
await options.reload();
await options.waitForFunction(() => document.querySelectorAll('.provider-card[data-state="saved"]').length === 3);
check(
  "no accent button is visible when nothing is typed",
  (await options.locator(".btn-accent:visible").count()) === 0,
  `visible accent buttons: ${await options.locator(".btn-accent:visible").count()}`,
);
// A saved key is collapsed behind Replace; Escape puts the row back and focus on Replace.
const exaCard = options.locator('.provider-card[data-provider-id="exa"]');
await exaCard.locator(".key-replace").click();
const replacing = await exaCard.evaluate((card) => ({
  state: card.dataset.state,
  fieldVisible: Boolean(card.querySelector(".key-input")?.checkVisibility()),
  focused: document.activeElement === card.querySelector(".key-input"),
}));
check("Replace opens the key field and focuses it", replacing.state === "replacing" && replacing.fieldVisible && replacing.focused, JSON.stringify(replacing));
await options.keyboard.type("half-typed");
await options.keyboard.press("Escape");
const restored = await exaCard.evaluate((card) => ({
  state: card.dataset.state,
  fieldVisible: Boolean(card.querySelector(".key-input")?.checkVisibility()),
  focusOnReplace: document.activeElement === card.querySelector(".key-replace"),
}));
check("Escape restores the saved row and returns focus to Replace", restored.state === "saved" && !restored.fieldVisible && restored.focusOnReplace, JSON.stringify(restored));
check("cancelling a replacement keeps the saved key", (await settingsOf(sw))?.keys?.exa === "exa-live-key-1234");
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
check(
  "a 401 says the provider did not accept the key and points to Settings",
  /didn.t accept your API key/.test(errorText) && errorText.includes("Settings"),
  errorText.slice(0, 160),
);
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

// ---------------------------------------------------------------- composer, Copy, Appearance
console.log("\n== Phase 6: composer keys, Stop in the send slot, Copy, Appearance ==");
mockState.answerMode = "stream";
const query = panel.locator("#query");
const askedQuestion = () => panel.evaluate(() => document.querySelector("#question")?.textContent ?? "");

await query.fill("first line");
await query.press("Shift+Enter");
await query.pressSequentially("second line");
await panel.waitForTimeout(600);
check(
  "Shift+Enter starts a new line and does not send",
  (await query.inputValue()) === "first line\nsecond line" && (await askedQuestion()) !== "first line",
  JSON.stringify(await query.inputValue()),
);
await query.fill("why are grid batteries the default peaker");
await query.press("Enter");
await panel.waitForFunction(() => document.querySelector("#question")?.textContent === "why are grid batteries the default peaker", null, { timeout: 5000 }).catch(() => {});
check("Enter sends the question", (await askedQuestion()) === "why are grid batteries the default peaker", await askedQuestion());
await panel.waitForFunction(() => (document.querySelector("#answer")?.textContent ?? "").includes("Grid-scale batteries"), null, { timeout: 15000 }).catch(() => {});

// Stop and Send share one slot: exactly one of them is visible at a time, at the same place.
mockState.answerMode = "never";
const sendBox = await panel.locator("#ask").boundingBox();
await query.fill("stream slowly please");
await query.press("Enter");
await panel.waitForTimeout(700);
const stopBox = await panel.locator("#stop").boundingBox();
check(
  "while an answer streams, Stop replaces Send in its slot",
  (await panel.locator("#stop").isVisible()) &&
    !(await panel.locator("#ask").isVisible()) &&
    sendBox !== null &&
    stopBox !== null &&
    Math.abs(sendBox.x - stopBox.x) < 2 &&
    Math.abs(sendBox.y - stopBox.y) < 2,
  `send=${JSON.stringify(sendBox)} stop=${JSON.stringify(stopBox)}`,
);
await panel.keyboard.press("Escape");
await panel.waitForTimeout(500);
check(
  "Escape stops the answer and Send comes back",
  !(await panel.locator("#stop").isVisible()) && (await panel.locator("#ask").isVisible()),
  (await panel.locator("#status").textContent()) ?? "",
);

// Copy answer puts the answer text, with its sources, on the clipboard.
mockState.answerMode = "stream";
// Extension origins cannot be granted clipboard-read, so the write is observed instead.
await panel.evaluate(() => {
  const write = navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText = (text) => {
    window.__e2eCopied = text;
    return write(text).catch(() => {});
  };
});
await query.fill("why are grid batteries the default peaker");
await query.press("Enter");
await panel.waitForFunction(() => (document.querySelector("#answer")?.textContent ?? "").includes("Grid-scale batteries"), null, { timeout: 15000 }).catch(() => {});
await panel.waitForFunction(() => document.querySelector("#stop")?.hidden === true, null, { timeout: 15000 }).catch(() => {});
await panel.locator("#copy-answer").click();
await panel.waitForTimeout(300);
const copied = String(await panel.evaluate(() => window.__e2eCopied ?? ""));
check("Copy answer confirms the copy", ((await panel.locator("#status").textContent()) ?? "").includes("copied"));
check("Copy answer copies the answer text", copied.includes("Grid-scale batteries"), copied.slice(0, 120));
check("Copy answer includes the sources", /https:\/\//.test(copied), copied.slice(-160));

// Appearance: the choice in Options applies at once and reaches the open panel.
const themeOf = (target) => target.evaluate(() => ({
  attribute: document.documentElement.dataset.theme ?? "system",
  background: getComputedStyle(document.body).backgroundColor,
}));
const systemPanel = await themeOf(panel);
await options.bringToFront();
await options.locator('#theme-choice input[name=theme][value="dark"]').check();
await options.waitForTimeout(400);
const darkOptions = await themeOf(options);
const darkPanel = await themeOf(panel);
check("choosing Dark applies to the options page", darkOptions.attribute === "dark", JSON.stringify(darkOptions));
check(
  "choosing Dark reaches the open side panel",
  darkPanel.attribute === "dark" && darkPanel.background !== systemPanel.background,
  `${JSON.stringify(systemPanel)} -> ${JSON.stringify(darkPanel)}`,
);
await panel.screenshot({ path: path.join(EVIDENCE, "05-panel-dark.png"), fullPage: true });
const reopened = await context.newPage();
await reopened.goto(`chrome-extension://${extensionId}/src/sidepanel.html`);
check("a newly opened panel starts in the chosen appearance", (await themeOf(reopened)).attribute === "dark");
await reopened.close();
await options.locator('#theme-choice input[name=theme][value="system"]').check();
await options.waitForTimeout(400);
check("choosing System returns the panel to the system setting", (await themeOf(panel)).attribute === "system");

// ---------------------------------------------------------------- behaviour the review fixed
console.log("\n== Phase 7: streaming usability, markers, Enter during a run, hand-off draft ==");
await panel.bringToFront();
const SOURCES = [
  { url: "https://www.eia.gov/todayinenergy/detail.php?id=1", title: "EIA: battery storage buildout", author: "EIA" },
  { url: "https://www.reuters.com/business/energy/storage-2026/", title: "Storage becomes the default peaker", author: "Reuters" },
];

// While an answer streams, its links take clicks and its text can be selected, and both
// survive the next piece of the stream.
mockState.answerMode = "script";
mockState.script = {
  hold: true,
  chunks: [exaDelta("Read [the EIA report](https://www.eia.gov/report) before anything else. Storage additions doubled this year and kept climbing.\n\n")],
};
await query.fill("stream and hold");
await query.press("Enter");
await panel.waitForFunction(() => document.querySelector('#answer a[href="https://www.eia.gov/report"]'), null, { timeout: 10000 }).catch(() => {});
const streamLink = panel.locator('#answer a[href="https://www.eia.gov/report"]');
const linkClickable = await streamLink.click({ trial: true, timeout: 3000 }).then(() => true, (error) => error.message.split("\n")[0]);
check("while streaming, a link in the answer takes clicks", linkClickable === true, String(linkClickable));
// A triple click selects the paragraph, the way a reader grabs a whole passage.
await panel.waitForFunction(() => (document.querySelector("#answer")?.textContent ?? "").includes("kept climbing"), null, { timeout: 5000 }).catch(() => {});
const paragraph = panel.locator("#answer p", { hasText: "Storage additions" }).first();
await paragraph.scrollIntoViewIfNeeded();
await paragraph.click({ clickCount: 3, position: { x: 4, y: 4 } });
const selectedEarly = await panel.evaluate(() => window.getSelection()?.toString() ?? "");
mockState.held?.write(exaDelta("More text arrives while the reader holds a selection."));
await panel.waitForFunction(() => (document.querySelector("#answer")?.textContent ?? "").includes("More text arrives"), null, { timeout: 5000 }).catch(() => {});
const selectedLater = await panel.evaluate(() => window.getSelection()?.toString() ?? "");
check("while streaming, answer text can be selected", selectedEarly.includes("Storage additions"), JSON.stringify(selectedEarly.slice(0, 80)));
// A triple-click selection ends at the start of the next block, so its trailing whitespace
// may change when a block arrives; the selected passage itself must stay selected.
check(
  "a selection survives the next piece of the stream",
  selectedLater.includes("Storage additions") && selectedLater.trim().startsWith(selectedEarly.trim()),
  `${JSON.stringify(selectedEarly.slice(-30))} -> ${JSON.stringify(selectedLater.slice(-30))}`,
);
check("the link is still clickable after more text arrives", await streamLink.click({ trial: true, timeout: 3000 }).then(() => true, () => false));
const streamingStill = await panel.locator("#stop").isVisible();
check("those checks ran while the answer was still streaming", streamingStill);

// Enter during a run asks the new question.
await query.fill("the second question");
await query.press("Enter");
await panel.waitForFunction(() => document.querySelector("#question")?.textContent === "the second question", null, { timeout: 5000 }).catch(() => {});
check("Enter during a run asks the new question", (await askedQuestion()) === "the second question", await askedQuestion());
check(
  "the new question went to the provider",
  requests.some((entry) => JSON.stringify(entry.body ?? {}).includes("the second question")),
);
mockState.held?.end();
await panel.waitForFunction(() => document.querySelector("#stop")?.hidden === true, null, { timeout: 10000 }).catch(() => {});

// Bracketed numbers: a cited number is a pill (spaced or glued), a year or an index with no
// source stays as written, and a marker for a source that does not exist disappears.
mockState.script = {
  hold: false,
  chunks: [
    exaDelta("In [2024] storage doubled [1]. Batteries got cheaper[2]. The array index arr[3] is unchanged. Unknown marker [9] goes."),
    exaCitations(SOURCES),
  ],
};
await query.fill("bracketed numbers");
await query.press("Enter");
await panel.waitForFunction(() => document.querySelector("#stop")?.hidden === true && (document.querySelector("#answer")?.textContent ?? "").includes("Unknown marker"), null, { timeout: 10000 }).catch(() => {});
const markers = await panel.evaluate(() => {
  const answer = document.querySelector("#answer");
  const visible = answer?.innerText ?? "";
  return {
    visible,
    pills: [...(answer?.querySelectorAll(".citation") ?? [])].map((pill) => pill.textContent.replace(/\D/g, "")),
  };
});
check("a year in brackets survives a finished answer", markers.visible.includes("[2024]"), markers.visible.slice(0, 160));
check("an index like arr[3] with no source survives", markers.visible.includes("arr[3]"), markers.visible.slice(0, 160));
check("a marker for a source that does not exist disappears", !markers.visible.includes("[9]") && markers.visible.includes("Unknown marker goes"), markers.visible.slice(-80));
check("cited numbers become pills, spaced or glued to a word", markers.pills.join(",") === "1,2", `pills=${markers.pills.join(",")}`);
await panel.screenshot({ path: path.join(EVIDENCE, "06-panel-markers.png"), fullPage: true });

// A context-menu hand-off asks its question but leaves a draft the reader was typing.
mockState.answerMode = "stream";
await query.fill("my unsent draft");
await options.evaluate(async () => {
  const module = await import("./lib/menu-click.js");
  const stored = await chrome.storage.local.get("search.settings");
  const api = {
    runtime: { lastError: undefined, openOptionsPage: () => chrome.runtime.openOptionsPage() },
    contextMenus: { update: (id, properties, callback) => chrome.contextMenus.update(id, properties, callback) },
    sidePanel: { open: () => Promise.resolve() },
    storage: { session: { set: (items) => chrome.storage.session.set(items) } },
  };
  return module.runMenuClick(
    { menuItemId: "search-selection", selectionText: "highlighted on the page" },
    { windowId: 1 },
    { settings: stored["search.settings"], chrome: api, log: () => {} },
  );
});
await panel.waitForFunction(() => document.querySelector("#question")?.textContent === "highlighted on the page", null, { timeout: 8000 }).catch(() => {});
check("a context-menu hand-off asks the highlighted text", (await askedQuestion()) === "highlighted on the page", await askedQuestion());
check("a typed draft survives the hand-off", (await query.inputValue()) === "my unsent draft", JSON.stringify(await query.inputValue()));
console.log("    screenshot: 05-panel-dark.png");

// ---------------------------------------------------------------- summary
console.log("\n== Summary ==");
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) console.log(`failed: ${failed.map((result) => result.name).join(" | ")}`);
writeFileSync(
  path.join(EVIDENCE, "verify-results.json"),
  JSON.stringify({ target: TARGET, extensionId, results, requests: requests.length }, null, 2),
);
console.log(`screenshots and verify-results.json in ${EVIDENCE}`);

await context.close();
await mock.close();
process.exit(failed.length ? 1 : 0);
