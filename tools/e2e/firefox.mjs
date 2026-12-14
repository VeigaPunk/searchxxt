// Real-Firefox verification of the extension, driven over WebDriver/Marionette.
//
//   export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
//   xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/firefox.mjs
//
// Playwright's Firefox cannot load extensions, so this harness uses geckodriver:
// it builds the Firefox target (event page + sidebar_action) into a scratch
// directory, packs an XPI, installs it temporarily into a real Firefox with a
// throwaway profile, then drives the options page, the selection -> menu state
// path, the context-menu click that opens the real sidebar, and the panel page's
// streamed answer / 401 / Stop behaviour.
//
// Provider traffic is answered by a local CONNECT MITM proxy (mock-provider.mjs)
// whose CA is imported into the profile, so nothing leaves this machine. The
// sidebar is captured with a full-screen X11 screenshot (`import -window root`),
// because WebDriver only captures the content viewport, not browser chrome.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync, cpSync, existsSync } from "node:fs";
import path from "node:path";
import { manifestFor } from "../browser-targets.mjs";
import { startGeckodriver, launchFirefox } from "./webdriver.mjs";
import {
  createCertificates,
  createMockState,
  fixtureBodies,
  startConnectProxyMock,
  startPageServer,
} from "./mock-provider.mjs";

const REPO = path.resolve(import.meta.dirname, "../..");
const SCRATCH = process.env.SCRATCH ?? "/fast/scratch/searchxxt-release/browsers";
const EVIDENCE = process.env.EVIDENCE ?? path.join(SCRATCH, "evidence", "firefox");
const DIST = path.join(SCRATCH, "dist-firefox");
const PROFILE = path.join(SCRATCH, "firefox-profile");
const TMP = process.env.TMPDIR ?? path.join(SCRATCH, "tmp", "firefox");
const FIREFOX = process.env.FIREFOX_BIN ?? `${process.env.HOME}/.local/bin/firefox`;
const DISPLAY = process.env.DISPLAY ?? "";

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, { timeout = 15000, interval = 300, label = "condition" } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
      last = value;
    } catch (error) {
      last = error.message;
    }
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
}

// ---------------------------------------------------------------- build the target
mkdirSync(EVIDENCE, { recursive: true });
mkdirSync(TMP, { recursive: true });
rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
cpSync(path.join(REPO, "src"), path.join(DIST, "src"), { recursive: true });
cpSync(path.join(REPO, "icons"), path.join(DIST, "icons"), { recursive: true });
writeFileSync(path.join(DIST, "manifest.json"), `${JSON.stringify(manifestFor("firefox"), null, 2)}\n`);
const manifest = JSON.parse(readFileSync(path.join(DIST, "manifest.json"), "utf8"));
check("the Firefox target uses an event page, not a service worker", Boolean(manifest.background.scripts));
check("the Firefox target declares a sidebar, not a side panel", Boolean(manifest.sidebar_action) && !manifest.side_panel);
check("the Firefox target has the gecko id and data-collection consent", manifest.browser_specific_settings.gecko.id === "search@searchxxt" && Array.isArray(manifest.browser_specific_settings.gecko.data_collection_permissions.required));

const XPI = path.join(SCRATCH, "search-firefox.xpi");
rmSync(XPI, { force: true });
execFileSync("zip", ["-qr", XPI, ".", "-x", ".*"], { cwd: DIST });

// ---------------------------------------------------------------- provider mock + fixture page
const requests = [];
const bodies = await fixtureBodies();
const state = createMockState();
const certificate = await createCertificates(TMP);
const proxy = await startConnectProxyMock({ requests, bodies, state, certificate });
const { port: pagePort } = await startPageServer();
const pageUrl = `http://127.0.0.1:${pagePort}/`;

// ---------------------------------------------------------------- profile with the mock CA trusted
rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(PROFILE, { recursive: true });
writeFileSync(path.join(PROFILE, "ca.pem"), certificate.caCert);
execFileSync("certutil", ["-N", "--empty-password", "-d", `sql:${PROFILE}`], { stdio: "ignore" });
execFileSync("certutil", ["-A", "-n", "searchxxt-e2e-ca", "-t", "C,,", "-i", path.join(PROFILE, "ca.pem"), "-d", `sql:${PROFILE}`]);
writeFileSync(
  path.join(PROFILE, "user.js"),
  [
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.aboutwelcome.enabled", false);',
    'user_pref("trailhead.firstrun.didSeeAboutWelcome", true);',
    'user_pref("browser.sessionstore.resume_from_crash", false);',
    'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
    'user_pref("toolkit.telemetry.enabled", false);',
    'user_pref("app.update.auto", false);',
    'user_pref("browser.newtabpage.enabled", false);',
    'user_pref("browser.startup.homepage", "about:blank");',
    'user_pref("signon.rememberSignons", false);',
  ].join("\n") + "\n",
);
// geckodriver takes the profile as a base64 zip and copies it to a temp dir.
const profileZip = path.join(SCRATCH, "firefox-profile.zip");
rmSync(profileZip, { force: true });
execFileSync("zip", ["-qr", profileZip, "."], { cwd: PROFILE });
const profileBase64 = readFileSync(profileZip).toString("base64");

// ---------------------------------------------------------------- launch real Firefox
const gecko = await startGeckodriver({ logPath: path.join(EVIDENCE, "geckodriver.log") });
const driver = await launchFirefox({
  port: gecko.port,
  binary: FIREFOX,
  profileBase64,
  proxy: { host: "127.0.0.1", port: proxy.port },
  headless: false,
  logPath: path.join(EVIDENCE, "firefox-session.log"),
});

let failures = 0;
try {
  const version = await driver.execute("return navigator.userAgent");
  console.log(`firefox: ${version}`);
  check("a real Firefox is being driven", /Firefox\/\d+/.test(version), version);

  // ---------------------------------------------------------------- install + identity
  const addonId = await driver.installAddon(XPI);
  check("the extension installs as a temporary add-on", addonId === "search@searchxxt", String(addonId));

  // WebExtensionPolicy is a global in the chrome context of this Firefox build;
  // resource://gre/modules/WebExtensionPolicy.sys.mjs no longer exists.
  const uuid = await until(
    () =>
      driver.executeChrome(`
        const policy = WebExtensionPolicy.getByID("search@searchxxt");
        return policy ? policy.mozExtensionHostname : null;
      `),
    { label: "the extension's moz-extension UUID" },
  );
  const extBase = `moz-extension://${uuid}`;
  console.log(`moz-extension origin: ${extBase}`);
  check("the extension got a moz-extension origin", Boolean(uuid), String(uuid));

  const sidebarInfo = await driver.executeChrome(`
    const policy = WebExtensionPolicy.getByID("search@searchxxt");
    return { active: policy?.active ?? false, sidebar: Boolean(policy?.extension?.manifest?.sidebar_action) };
  `);
  check("the background event page is active", sidebarInfo.active === true, JSON.stringify(sidebarInfo));

  // Does Firefox's chrome.* alias return promises the way options.js assumes?
  // This decides whether options.js needs the facade too.
  const optionsUrl = `${extBase}/src/options.html`;
  await driver.get(optionsUrl);
  await until(() => driver.execute("return document.querySelectorAll('.provider-card').length > 0"), { label: "options cards" });
  const chromePromise = await driver.execute(`
    try {
      const result = chrome.storage.local.get("search.settings");
      return { isPromise: typeof result?.then === "function" };
    } catch (error) { return { error: String(error) }; }
  `);
  console.log(`chrome.storage.local.get returns a promise in Firefox: ${JSON.stringify(chromePromise)}`);
  check("options.js can await chrome.storage.local in Firefox", chromePromise.isPromise === true, JSON.stringify(chromePromise));

  // ---------------------------------------------------------------- options page
  console.log("\n== options page ==");
  const cards = ".provider-card";
  check("three provider key fields render", (await driver.execute(`return document.querySelectorAll('${cards} input[type=password]').length`)) === 3);

  // Each card has a Check and a Remove button; Check is the card's first button.
  const fillKey = (index, value) =>
    driver.execute(`
      const input = document.querySelectorAll('${cards} input[type=password]')[${index}];
      input.value = ${JSON.stringify(value)};
      // Setting .value does not fire "input", and the Check button only enables
      // on that event, so dispatch it like a real keystroke would.
      input.dispatchEvent(new Event("input", { bubbles: true }));
    `);
  const clickCheck = (index) =>
    driver.execute(`document.querySelectorAll('${cards}')[${index}].querySelectorAll("button")[0].click();`);
  const cardStatus = (index) =>
    driver.execute(`return document.querySelectorAll('${cards} .status')[${index}].textContent`);

  // Exa key accepted by the mock; Parallel refused first.
  await fillKey(0, "exa-live-key-1234");
  await clickCheck(0);
  await sleep(1200);
  const exaStatus = await cardStatus(0);
  check("an accepted Exa key says it works", /works/i.test(exaStatus), exaStatus.trim().slice(0, 80));

  const storedKeys = await driver.execute(`return browser.storage.local.get("search.settings").then((r) => r["search.settings"])`);
  check("the accepted key is stored and becomes the default", storedKeys?.keys?.exa === "exa-live-key-1234" && storedKeys?.defaultProvider === "exa", JSON.stringify(storedKeys));

  await fillKey(1, "bad-parallel-key");
  await clickCheck(1);
  await sleep(1200);
  const parallelStatus = await cardStatus(1);
  check("a refused Parallel key shows the rejection", /accept|reject|invalid/i.test(parallelStatus), parallelStatus.trim().slice(0, 80));
  const afterBad = await driver.execute(`return browser.storage.local.get("search.settings").then((r) => r["search.settings"]?.keys ?? {})`);
  check("a refused key is not stored", !afterBad.parallel, JSON.stringify(afterBad));

  // Configure all three providers for the panel phase.
  state.refuseParallelKey = false;
  await fillKey(1, "parallel-live-key-5678");
  await clickCheck(1);
  await sleep(1000);
  await fillKey(2, "brave-live-key-9012");
  await clickCheck(2);
  await sleep(1200);
  const allKeys = await driver.execute(`return browser.storage.local.get("search.settings").then((r) => r["search.settings"]?.keys ?? {})`);
  check("all three provider keys are stored", Boolean(allKeys.exa && allKeys.parallel && allKeys.brave), JSON.stringify(allKeys));

  // The default provider is a radio group of tiles; a user clicks the tile.
  await driver.execute(`document.querySelector('#default-provider input[type=radio][value="parallel"]').closest("label").click();`);
  await sleep(400);
  const tileChoice = await driver.execute(`return browser.storage.local.get("search.settings").then((r) => r["search.settings"]?.defaultProvider)`);
  check("clicking a default provider tile saves it", tileChoice === "parallel", String(tileChoice));
  await driver.execute(`document.querySelector('#default-provider input[type=radio][value="exa"]').closest("label").click();`);
  await sleep(400);
  const checkedTile = await driver.execute(`return document.querySelector("#default-provider input:checked")?.value ?? null`);
  check("the Exa tile is the checked default again", checkedTile === "exa", String(checkedTile));

  // Appearance: Dark applies to this page at once.
  await driver.execute(`document.querySelector('#theme-choice input[name=theme][value="dark"]').click();`);
  await sleep(300);
  const optionsTheme = await driver.execute(`return document.documentElement.dataset.theme ?? "system"`);
  check("choosing Dark applies to the options page", optionsTheme === "dark", optionsTheme);
  await driver.execute(`document.querySelector("#min-selection-length").value = "9"; document.querySelector("#min-selection-length").dispatchEvent(new Event("change", { bubbles: true }));`);
  await sleep(300);
  writeFileSync(path.join(EVIDENCE, "01-options.png"), await driver.screenshot());
  console.log("    screenshot: 01-options.png");

  // ---------------------------------------------------------------- selection -> menu state
  console.log("\n== selection -> context menu state ==");
  const optionsHandle = await driver.currentWindowHandle();
  await driver.newTab(pageUrl);
  const pageHandle = await driver.currentWindowHandle();
  await driver.switchToWindow(pageHandle);
  await until(() => driver.execute("return document.querySelector('#long') !== null"), { label: "fixture page" });

  async function select(selector) {
    await driver.execute(`
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(${JSON.stringify(selector)}));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    `);
    await sleep(500);
  }
  const menuState = () =>
    driver.execute(`return browser.storage.session.get("search.menuState").then((r) => r["search.menuState"] ?? null)`).catch(() => null);

  // Read menu state from the options page's extension origin (session storage is
  // shared per extension, not per tab), after switching back would blur the page.
  // Instead read it right here: the fixture page is a normal web page, so use the
  // options tab in the background without focusing it.
  async function readMenuState() {
    const current = await driver.currentWindowHandle();
    await driver.switchToWindow(optionsHandle);
    const value = await menuState();
    await driver.switchToWindow(current);
    return value;
  }

  await select("#long");
  let menu = await readMenuState();
  check("a selection over the minimum shows the menu", menu?.visible === true, JSON.stringify(menu));
  check("the menu title names the default provider", /Exa/.test(menu?.title ?? ""), String(menu?.title));

  await select("#eight-text");
  menu = await readMenuState();
  check("an 8-character selection hides the menu", menu?.visible === false && menu?.selectionLength === 8, JSON.stringify(menu));

  await select("#nine-text");
  menu = await readMenuState();
  check("a 9-character selection shows the menu", menu?.visible === true && menu?.selectionLength === 9, JSON.stringify(menu));

  // ---------------------------------------------------------------- menu click -> real sidebar
  console.log("\n== context-menu click -> sidebar ==");
  await driver.switchToWindow(optionsHandle);
  // The native context menu cannot be opened by automation, so the product's own
  // click handler runs here against the real browser APIs, exactly as the
  // Chromium harness does. The injected button supplies the user gesture that
  // sidebarAction.open() requires; the decision, the queued question and the
  // sidebar are the product's own.
  // Modules and settings are loaded up front: awaiting a dynamic import inside
  // the click would leave the user-input handler, and sidebarAction.open() would
  // then be rejected with "may only be called from a user input handler". The
  // real background calls runMenuClick synchronously from contextMenus.onClicked,
  // so the click here does the same.
  await driver.execute(`
    return (async () => {
      window.__e2eApi = (await import("./lib/browser-api.js")).api;
      window.__e2eRunMenuClick = (await import("./lib/menu-click.js")).runMenuClick;
      window.__e2eSettings = (await browser.storage.local.get("search.settings"))["search.settings"];
    })();
  `);
  await driver.execute(`
    const button = document.createElement("button");
    button.id = "e2e-menu-click";
    button.type = "button";
    button.textContent = "e2e: run the menu click";
    button.style.cssText = "position:fixed;top:8px;right:8px;z-index:10";
    button.addEventListener("click", () => {
      window.__e2eAction = window.__e2eRunMenuClick(
        { menuItemId: "search-selection", selectionText: "The quick brown fox jumps over the lazy dog" },
        {},
        { settings: window.__e2eSettings, chrome: window.__e2eApi, log: (m) => { window.__e2eLog = m; } },
      );
    });
    document.body.append(button);
  `);
  await driver.click("#e2e-menu-click");
  await until(() => driver.execute("return window.__e2eAction !== undefined"), { label: "the click handler result" });
  const action = await driver.execute("return window.__e2eAction");
  check("the click handler decides to search", action === "search", String(action));

  const sidebarOpen = await until(
    () => driver.execute("return browser.sidebarAction.isOpen({})"),
    { label: "the sidebar to open" },
  ).catch(() => false);
  check("the click opens the real Firefox sidebar", sidebarOpen === true, `isOpen=${sidebarOpen}`);

  const pending = await driver.execute(`return browser.storage.session.get("search.pendingQuery").then((r) => r["search.pendingQuery"] ?? null)`);
  console.log(`    pending query after click: ${JSON.stringify(pending)}`);

  // The sidebar reads the queued question and streams from the mock provider.
  await until(() => requests.some((entry) => entry.url === "https://api.exa.ai/answer"), { label: "the panel's provider request" });
  check("the sidebar asked the Exa endpoint itself", requests.some((entry) => entry.url === "https://api.exa.ai/answer"));
  const cleared = await until(
    async () => (await driver.execute(`return browser.storage.session.get("search.pendingQuery").then((r) => r["search.pendingQuery"] ?? null)`)) === null,
    { label: "the sidebar to consume the queued question" },
  ).catch(() => false);
  check("the sidebar consumed the queued question", cleared === true);

  await sleep(1200);
  // Full-screen capture: WebDriver only sees the content viewport, so the real
  // sidebar (browser chrome) is captured from the X server instead.
  if (DISPLAY) {
    try {
      execFileSync("import", ["-window", "root", path.join(EVIDENCE, "02-sidebar.png")]);
      console.log("    screenshot: 02-sidebar.png (full screen, real sidebar)");
    } catch (error) {
      console.log(`    full-screen capture failed: ${error.message}`);
    }
  }

  // ---------------------------------------------------------------- panel in a tab: ask / 401 / Stop
  console.log("\n== panel page: streamed answer, 401, Stop ==");
  await driver.newTab(`${extBase}/src/sidepanel.html`);
  await until(() => driver.execute("return document.querySelector('#ask-form') !== null"), { label: "the panel page" });
  await sleep(600);
  const panelTheme = await driver.execute(`return document.documentElement.dataset.theme ?? "system"`);
  check("the panel opens in the appearance chosen in Options", panelTheme === "dark", panelTheme);
  writeFileSync(path.join(EVIDENCE, "02-panel-dark.png"), await driver.screenshot());
  await driver.execute(`globalThis.searchTheme.set("system");`);

  state.answerMode = "stream";
  // Enter in the question box sends it.
  await driver.execute(`
    const query = document.querySelector("#query");
    query.value = "why are grid batteries the default peaker";
    query.dispatchEvent(new Event("input", { bubbles: true }));
    query.focus();
    query.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  `);
  await until(() => driver.execute("return (document.querySelector('#answer')?.textContent ?? '').length > 0"), { label: "the streamed answer" });
  await sleep(800);
  const panel = await driver.execute(`
    const text = (s) => document.querySelector(s)?.textContent ?? "";
    return {
      answer: text("#answer").replace(/\\s+/g, " "),
      sources: document.querySelectorAll("#sources li").length,
      pills: document.querySelectorAll("#answer .citation").length,
      provider: text("#provider").trim(),
    };
  `);
  check("the answer streams into the panel", panel.answer.length > 0, panel.answer.slice(0, 80));
  check("citation pills render", panel.pills > 0, `pills=${panel.pills}`);
  check("sources are listed", panel.sources > 0, `sources=${panel.sources}`);
  check("the panel names the provider", /Exa/.test(panel.provider), panel.provider);
  writeFileSync(path.join(EVIDENCE, "03-panel-answer.png"), await driver.screenshot());
  console.log("    screenshot: 03-panel-answer.png");

  state.answerMode = "unauthorized";
  await driver.execute(`document.querySelector("#query").value = "why is the sky blue";`);
  await driver.click("#ask");
  await sleep(1200);
  const errorText = await driver.execute(`return (document.querySelector("#error-message")?.textContent ?? "").replace(/\\s+/g, " ")`);
  check("a 401 says the provider did not accept the key and points to Settings", /didn.t accept your API key/.test(errorText) && /Settings/.test(errorText), errorText.slice(0, 120));
  const settingsVisible = await driver.execute(`return !document.querySelector("#error-settings").hidden`);
  check("the rejection notice offers the settings page", settingsVisible === true);
  writeFileSync(path.join(EVIDENCE, "04-panel-401.png"), await driver.screenshot());

  state.answerMode = "never";
  await driver.execute(`document.querySelector("#query").value = "stream slowly please";`);
  await driver.click("#ask");
  await sleep(900);
  const stopVisible = await driver.execute(`return !document.querySelector("#stop").hidden`);
  check("the Stop button appears while streaming", stopVisible === true);
  check("Stop takes the Send button's place", (await driver.execute(`return document.querySelector("#ask").hidden`)) === true);
  if (stopVisible) {
    await driver.click("#stop");
    await sleep(500);
    const status = await driver.execute(`return document.querySelector("#status").textContent`);
    check("Stop ends the run and says so", /stop/i.test(status), status);
  }
  writeFileSync(path.join(EVIDENCE, "05-panel-stop.png"), await driver.screenshot());
} catch (error) {
  failures += 1;
  console.error(`\nHARNESS ERROR: ${error.stack ?? error.message}`);
  try {
    writeFileSync(path.join(EVIDENCE, "error-state.png"), await driver.screenshot());
  } catch {}
} finally {
  const failed = results.filter((result) => !result.ok);
  console.log("\n== Summary ==");
  console.log(`${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) console.log(`failed: ${failed.map((result) => result.name).join(" | ")}`);
  writeFileSync(
    path.join(EVIDENCE, "firefox-results.json"),
    JSON.stringify({ browser: "firefox", version: "162.0", results, requests: requests.map((entry) => ({ provider: entry.provider, url: entry.url, method: entry.method })) }, null, 2),
  );
  console.log(`screenshots and firefox-results.json in ${EVIDENCE}`);
  await driver.close().catch(() => {});
  await proxy.close();
  process.exit(failed.length || failures ? 1 : 0);
}
