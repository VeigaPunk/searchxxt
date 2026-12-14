// Real native context-menu verification.
//
//   export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
//   xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/native-menu.mjs
//
// verify.mjs checks the context-menu *state* and then calls the click handler itself,
// because Playwright cannot click a Chromium menu. This harness goes one step further:
// it opens the browser's real native context menu with a real right-click, reads the
// menu off the X11 screen with tesseract, clicks the extension's item with xdotool, and
// then verifies that the real side panel opened and rendered the answer.
//
// A 9-character selection must produce a menu line containing both "Search" and "Exa";
// an 8-character selection must not. Both menu popups are recorded, and the required
// screenshots land in EVIDENCE. Nothing is mocked except the provider API, and no page
// script is allowed to stand in for the native menu.

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { manifestFor } from "../browser-targets.mjs";
import { launchFirefox, startGeckodriver } from "./webdriver.mjs";
import {
  createCertificates,
  createMockState,
  fixtureBodies,
  startConnectProxyMock,
  startDirectMock,
  startPageServer,
} from "./mock-provider.mjs";

const TARGET = "chromium";
const REPO = path.resolve(import.meta.dirname, "../..");
const SCRATCH = process.env.SCRATCH ?? "/fast/scratch/searchxxt-store/verify/native-menu";
const EVIDENCE = process.env.EVIDENCE ?? "/fast/scratch/searchxxt-store/verify/evidence/native-menu";
const PROFILE = path.join(SCRATCH, "profile");
const TMP = path.join(SCRATCH, "tmp");
const DEBUG_PORT = Number(process.env.CDP_PORT ?? 9420);

if (!process.env.DISPLAY) {
  console.error('No DISPLAY. Run under xvfb-run: xvfb-run -a -s "-screen 0 1600x1000x24" node tools/e2e/native-menu.mjs');
  process.exit(2);
}
// Keep Chromium on the X11 display Xvfb provides instead of any Wayland session
// inherited from the host.
delete process.env.WAYLAND_DISPLAY;
delete process.env.WAYLAND_SOCKET;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
function check(name, condition, detail = "", options = {}) {
  results.push({ name, ok: Boolean(condition), detail, ...(options.optional ? { optional: true } : {}) });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

/** Runs a helper, returning stdout; a failure carries the command and its stderr. */
function tool(command, args, options = {}) {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
  } catch (error) {
    const stderr = error.stderr ? String(error.stderr).trim() : "";
    throw new Error(`${command} ${args.join(" ")} failed (status ${error.status ?? "?"}): ${stderr || error.message}`);
  }
}

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const candidates = [
      process.env.NODE_PATH,
      path.join(process.env.HOME ?? "", ".local/share/fnm/aliases/default/lib/node_modules"),
      (() => {
        try {
          return tool("npm", ["root", "-g"]).trim();
        } catch {
          return "";
        }
      })(),
    ].filter(Boolean);
    for (const root of candidates) {
      try {
        return await import(pathToFileURL(path.join(root, "playwright", "index.mjs")).href);
      } catch {
        // Try the next installation root.
      }
    }
    throw new Error("Playwright is not installed (looked in NODE_PATH, fnm's global root and `npm root -g`).");
  }
}

for (const command of ["import", "magick", "tesseract", "xdotool", "xwininfo"]) {
  try {
    tool("which", [command]);
  } catch {
    check(`the ${command} helper is available`, false, "needed for the native-menu capture/click path");
  }
}

/** The page selection normalized the way the product counts it. */
const normalize = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/** Selects a paragraph with a real mouse drag, like verify.mjs does. */
async function dragSelect(page, selector, { overshoot = 4 } = {}) {
  const box = await page.locator(selector).boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 2, y);
  await page.mouse.down();
  // Ending a few pixels past the text (still in its line box) puts the focus
  // after the last character, so short single-word fixtures select completely.
  await page.mouse.move(box.x + box.width + overshoot, y, { steps: 16 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  return normalize(await page.evaluate(() => String(window.getSelection())));
}

/** Copies the X11 root window, native menus included, to a PNG. */
function captureRoot(file) {
  tool("import", ["-window", "root", file]);
}

/** Root-level windows and their screen rectangles, from xwininfo. */
function rootWindows() {
  const text = tool("xwininfo", ["-root", "-tree"]);
  const windows = new Map();
  for (const line of text.split("\n").slice(1)) {
    const match = line.match(
      /^\s+(0x[0-9a-f]+)\b.*?(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s+\+?(-?\d+)\+(-?\d+)\s*$/,
    );
    if (!match) continue;
    windows.set(match[1], {
      id: match[1],
      width: Number(match[2]),
      height: Number(match[3]),
      x: Number(match[4]),
      y: Number(match[5]),
    });
  }
  return windows;
}

/** Waits for the popup window a right-click creates. */
async function waitForPopup(knownIds, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const fresh = [...rootWindows().values()].filter(
      (window) => !knownIds.has(window.id) && window.width > 80 && window.height > 40,
    );
    if (fresh.length) return fresh.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    await sleep(100);
  }
  return null;
}

async function waitForWindowGone(id, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!rootWindows().has(id)) return true;
    await sleep(100);
  }
  return !rootWindows().has(id);
}

/** The pixel bounding box of what changed between two full-screen captures. */
function diffBounds(before, after, stem) {
  const diff = path.join(TMP, `${stem}-diff.png`);
  tool("magick", [before, after, "-compose", "difference", "-composite", diff]);
  const [width, height, x, y] = tool("magick", [
    diff,
    "-threshold",
    "2%",
    "-trim",
    "-format",
    "%w %h %X %Y",
    "info:",
  ])
    .trim()
    .split(/\s+/)
    .map(Number);
  return { x, y, width, height, file: diff };
}

/** OCRs one screen region and returns text lines with screen-space boxes. */
function ocrRegion(png, region, stem) {
  const crop = path.join(TMP, `${stem}-menu.png`);
  tool("magick", [png, "-crop", `${region.width}x${region.height}+${region.x}+${region.y}`, "+repage", crop]);
  const tsv = tool("tesseract", [crop, "stdout", "tsv"]);
  writeFileSync(path.join(EVIDENCE, `${stem}-menu.tsv`), tsv);
  const lines = new Map();
  for (const row of tsv.split("\n").slice(1)) {
    const columns = row.split("\t");
    if (columns.length < 12 || columns[0] !== "5" || !columns[11]) continue;
    const [, page, block, paragraph, line, , left, top, width, height, , text] = columns;
    const key = `${page}:${block}:${paragraph}:${line}`;
    const entry = lines.get(key) ?? {
      words: [],
      left: Infinity,
      top: Infinity,
      right: -Infinity,
      bottom: -Infinity,
    };
    entry.words.push(text);
    entry.left = Math.min(entry.left, Number(left));
    entry.top = Math.min(entry.top, Number(top));
    entry.right = Math.max(entry.right, Number(left) + Number(width));
    entry.bottom = Math.max(entry.bottom, Number(top) + Number(height));
    lines.set(key, entry);
  }
  return [...lines.values()].map((line) => ({
    ...line,
    text: line.words.join(" "),
    left: line.left + region.x,
    top: line.top + region.y,
    right: line.right + region.x,
    bottom: line.bottom + region.y,
  }));
}

const wordIs = (line, wanted) => line.words.some((word) => word.replace(/[^A-Za-z]/g, "") === wanted);

/** The extension item: "Search “…” with Exa". OCR may mangle the curly quotes. */
const searchWithExa = (lines) => lines.find((line) => wordIs(line, "Search") && wordIs(line, "Exa"));
/** Chrome's built-in item for the same selection, used to exclude it on long text. */
const isBuiltinSearch = (line) => wordIs(line, "Google");

/** Clicks a screen position with a real X11 pointer. */
function clickScreen(x, y) {
  tool("xdotool", ["mousemove", "--sync", String(Math.round(x)), String(Math.round(y))]);
  tool("xdotool", ["click", "1"]);
}

/** Opens the native menu on a selection, captures it, and OCRs the popup. */
async function openNativeMenu(page, selector, stem, menuState) {
  const selection = await dragSelect(page, selector);
  const state = await menuState();
  const known = new Set(rootWindows().keys());
  const before = path.join(EVIDENCE, `${stem}-before.png`);
  captureRoot(before);
  screenshots.add(path.basename(before));
  const box = await page.locator(selector).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  const popup = await waitForPopup(known);
  await sleep(300);
  const after = path.join(EVIDENCE, `${stem}.png`);
  captureRoot(after);
  const diff = diffBounds(before, after, stem);
  // The popup rectangle is the ground truth for the menu; the diff box also catches
  // the popup's shadow and gives the OCR a little padding around the menu.
  const ocrBox = popup
    ? {
        x: Math.max(0, Math.min(diff.x, popup.x) - 8),
        y: Math.max(0, Math.min(diff.y, popup.y) - 8),
        width: 0,
        height: 0,
      }
    : diff;
  if (popup) {
    ocrBox.width = Math.min(1600 - ocrBox.x, Math.max(diff.x + diff.width, popup.x + popup.width) + 8 - ocrBox.x);
    ocrBox.height = Math.min(1000 - ocrBox.y, Math.max(diff.y + diff.height, popup.y + popup.height) + 8 - ocrBox.y);
  }
  const lines = ocrRegion(after, ocrBox, stem);
  return { selection, state, box, popup, diff, ocrBox, lines, before, after };
}

/** A DevTools client over the browser's HTTP endpoint, for the side-panel target. */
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

// ---------------------------------------------------------------- Firefox desktop
// Best effort, never part of the Chromium gate. Firefox's popup is a real native
// menu, but its X11 window does not accept synthesized pointer clicks under Xvfb;
// End selects the last item (the extension entry) and Return activates it.
async function runFirefoxNativeMenu() {
  const base = path.join(SCRATCH, "firefox");
  const dist = path.join(base, "dist");
  const profile = path.join(base, "profile");
  const tmp = path.join(TMP, "firefox");
  rmSync(base, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  mkdirSync(profile, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  cpSync(path.join(REPO, "src"), path.join(dist, "src"), { recursive: true });
  cpSync(path.join(REPO, "icons"), path.join(dist, "icons"), { recursive: true });
  writeFileSync(path.join(dist, "manifest.json"), `${JSON.stringify(manifestFor("firefox"), null, 2)}\n`);
  const xpi = path.join(base, "search-firefox.xpi");
  tool("zip", ["-qr", xpi, ".", "-x", ".*"], { cwd: dist });

  const requests = [];
  const bodies = await fixtureBodies();
  const certificate = await createCertificates(tmp);
  const proxy = await startConnectProxyMock({ requests, bodies, state: createMockState(), certificate });
  const fixture = await startPageServer();
  writeFileSync(path.join(profile, "ca.pem"), certificate.caCert);
  tool("certutil", ["-N", "--empty-password", "-d", `sql:${profile}`]);
  tool("certutil", [
    "-A",
    "-n",
    "searchxxt-e2e-ca",
    "-t",
    "C,,",
    "-i",
    path.join(profile, "ca.pem"),
    "-d",
    `sql:${profile}`,
  ]);
  writeFileSync(
    path.join(profile, "user.js"),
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
  const profileZip = path.join(base, "profile.zip");
  tool("zip", ["-qr", profileZip, "."], { cwd: profile });
  const profileBase64 = readFileSync(profileZip).toString("base64");

  const gecko = await startGeckodriver({ logPath: path.join(EVIDENCE, "firefox-geckodriver.log") });
  let driver = null;
  try {
    driver = await launchFirefox({
      port: gecko.port,
      binary: `${process.env.HOME}/.local/bin/firefox`,
      profileBase64,
      proxy: { host: "127.0.0.1", port: proxy.port },
      headless: false,
      logPath: path.join(EVIDENCE, "firefox-session.log"),
    });
    const ua = await driver.execute("return navigator.userAgent");
    check("Firefox: a real Firefox is driven", /Firefox\/\d+/.test(ua), ua, { optional: true });
    const addonId = await driver.installAddon(xpi);
    check("Firefox: the extension installs as a temporary add-on", addonId === "search@searchxxt", String(addonId), { optional: true });
    let uuid = null;
    const uuidDeadline = Date.now() + 15000;
    while (Date.now() < uuidDeadline && !uuid) {
      uuid = await driver
        .executeChrome(`const policy = WebExtensionPolicy.getByID("search@searchxxt"); return policy ? policy.mozExtensionHostname : null;`)
        .catch(() => null);
      if (!uuid) await sleep(250);
    }
    if (!uuid) throw new Error("the Firefox extension got no moz-extension origin");
    const extBase = `moz-extension://${uuid}`;
    await driver.get(`${extBase}/src/options.html`);
    await sleep(800);
    await driver.execute(`
      const input = document.querySelectorAll(".provider-card input[type=password]")[0];
      input.value = "exa-live-key-1234";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelectorAll(".provider-card")[0].querySelectorAll("button")[0].click();
    `);
    await sleep(1400);
    const status = await driver.execute(`return document.querySelectorAll(".provider-card .status")[0].textContent`);
    check("Firefox: the options page accepts the Exa key", /works/i.test(status), status.trim().slice(0, 100), { optional: true });

    const optionsHandle = await driver.currentWindowHandle();
    await driver.newTab(`http://127.0.0.1:${fixture.port}/`);
    const pageHandle = await driver.currentWindowHandle();
    await driver.switchToWindow(pageHandle);
    await sleep(700);
    await driver.execute(`
      const range = document.createRange();
      range.selectNodeContents(document.querySelector("#nine-text"));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    `);
    await sleep(700);
    await driver.switchToWindow(optionsHandle);
    const menu = await driver.execute(
      `return browser.storage.session.get("search.menuState").then((r) => r["search.menuState"] ?? null)`,
    );
    await driver.switchToWindow(pageHandle);
    check(
      "Firefox: a 9-character selection shows the extension menu state",
      menu?.visible === true && menu?.selectionLength === 9,
      JSON.stringify(menu),
      { optional: true },
    );

    const geometry = await driver.execute(`
      const rect = document.querySelector("#nine-text").getBoundingClientRect();
      return {
        x: rect.x, y: rect.y, width: rect.width, height: rect.height,
        originX: window.mozInnerScreenX, originY: window.mozInnerScreenY,
      };
    `);
    const clickX = geometry.originX + geometry.x + geometry.width / 2;
    const clickY = geometry.originY + geometry.y + geometry.height / 2;
    console.log(`    Firefox right-click at ${Math.round(clickX)},${Math.round(clickY)}`);
    tool("xdotool", ["mousemove", "--sync", String(Math.round(clickX)), String(Math.round(clickY))]);
    await sleep(150);
    tool("xdotool", ["click", "3"]);
    await sleep(900);
    const menuShot = path.join(EVIDENCE, "firefox-01-menu-nine.png");
    captureRoot(menuShot);
    screenshots.add("firefox-01-menu-nine.png");
    const lines = ocrRegion(menuShot, { x: 0, y: 0, width: 1600, height: 1000 }, "firefox-01-menu-nine");
    const item = searchWithExa(lines);
    check(
      "Firefox: the native menu shows the Search/Exa item",
      Boolean(item),
      item ? JSON.stringify(item.text) : lines.map((line) => line.text).join(" | ").slice(0, 300),
      { optional: true },
    );
    if (item) {
      tool("xdotool", ["key", "--clearmodifiers", "End"]);
      await sleep(250);
      tool("xdotool", ["key", "--clearmodifiers", "Return"]);
    } else {
      tool("xdotool", ["key", "--clearmodifiers", "Escape"]);
    }
    const answerDeadline = Date.now() + 12000;
    let answerRequest = null;
    while (Date.now() < answerDeadline) {
      answerRequest = requests.find((entry) => entry.url === "https://api.exa.ai/answer");
      if (answerRequest) break;
      await sleep(250);
    }
    check(
      "Firefox: the native item opens the sidebar and it asks the provider",
      Boolean(answerRequest),
      answerRequest ? JSON.stringify(answerRequest.body ?? {}).slice(0, 160) : requests.map((entry) => entry.url).join(", "),
      { optional: true },
    );
    await sleep(1500);
    const sidebarShot = path.join(EVIDENCE, "firefox-02-sidebar.png");
    captureRoot(sidebarShot);
    screenshots.add("firefox-02-sidebar.png");
    const sidebarText = tool("tesseract", [sidebarShot, "stdout"]);
    check(
      "Firefox: the real sidebar renders the mock answer",
      // Tesseract often reads the monospace capital G as a 6; the rest of the heading is stable.
      /[G6]rid-scale\s+batteries/.test(sidebarText),
      sidebarText.replace(/\s+/g, " ").slice(0, 180),
      { optional: true },
    );
  } finally {
    if (driver) await driver.close().catch(() => {});
    else await gecko.stop().catch(() => {});
    await proxy.close().catch(() => {});
    await fixture.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- setup
mkdirSync(EVIDENCE, { recursive: true });
mkdirSync(TMP, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(PROFILE, { recursive: true });

const screenshots = new Set();
let extensionId = null;
let context = null;
let mock = null;
let pageServer = null;
let devtoolsClient = null;
const menus = {};

try {
  const { chromium } = await loadPlaywright();
  const requests = [];
  const bodies = await fixtureBodies();
  const mockState = createMockState();
  const certificate = await createCertificates(TMP);
  mock = await startDirectMock({ requests, bodies, state: mockState, certificate });
  pageServer = await startPageServer();
  const resolverRules = [
    `MAP api.exa.ai 127.0.0.1:${mock.port}`,
    `MAP api.parallel.ai 127.0.0.1:${mock.port}`,
    `MAP api.search.brave.com 127.0.0.1:${mock.port}`,
  ].join(", ");

  context = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    args: [
      `--disable-extensions-except=${REPO}`,
      `--load-extension=${REPO}`,
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--host-resolver-rules=${resolverRules}`,
      "--ignore-certificate-errors",
      // Xvfb is an X server; without this Chromium may choose the host's Wayland
      // session, leaving the X11 screen empty while the pages still work.
      "--ozone-platform=x11",
      "--window-position=0,0",
    ],
    ignoreDefaultArgs: ["--disable-extensions"],
    viewport: { width: 1200, height: 900 },
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 20000 });
  extensionId = new URL(sw.url()).host;
  console.log(`extension id: ${extensionId}`);
  check("the service worker registered", sw.url().endsWith("/src/background.js"), sw.url());

  const menuState = () =>
    sw.evaluate(async () => (await chrome.storage.session.get("search.menuState"))["search.menuState"]);
  const pendingOf = () =>
    sw.evaluate(async () => (await chrome.storage.session.get("search.pendingQuery"))["search.pendingQuery"]);
  const settingsOf = () =>
    sw.evaluate(async () => (await chrome.storage.local.get("search.settings"))["search.settings"]);

  // The side panel consumes and clears search.pendingQuery within milliseconds of the
  // click, faster than a storage poll. Wrapping the real storage area in the service
  // worker records the exact object the product writes; it passes every call through
  // untouched, so the observation changes no behaviour.
  const writeInstalled = await sw.evaluate(() => {
    globalThis.__nativeMenuWrites = [];
    const area = chrome.storage.session;
    try {
      if (!area.__nativeMenuPatched) {
        const original = area.set.bind(area);
        area.set = (items, callback) => {
          const pending = items?.["search.pendingQuery"];
          if (pending) globalThis.__nativeMenuWrites.push(pending);
          return original(items, callback);
        };
        area.__nativeMenuPatched = true;
      }
    } catch (error) {
      return String(error);
    }
    return true;
  });
  check("the service worker's pending-query write is observable", writeInstalled === true, String(writeInstalled));
  const writeLog = () => sw.evaluate(() => globalThis.__nativeMenuWrites ?? []);
  const waitForQueued = async (query, timeout = 5000) => {
    const deadline = Date.now() + timeout;
    let direct = null;
    while (Date.now() < deadline) {
      const logged = (await writeLog().catch(() => [])).findLast((entry) => entry?.query === query);
      if (logged) return logged;
      direct = await pendingOf();
      if (direct?.query === query) return direct;
      await sleep(100);
    }
    return direct;
  };

  // ---------------------------------------------------------------- options page
  console.log("\n== Options: give the extension a working Exa key ==");
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/src/options.html`);
  await options.waitForSelector(".provider-card");
  await options.locator(".provider-card input[type=password]").nth(0).fill("exa-live-key-1234");
  await options.locator(".provider-card button", { hasText: "Check" }).nth(0).click();
  await options.waitForTimeout(1000);
  const status = normalize(await options.locator(".provider-card").nth(0).locator(".status").textContent());
  check("the options page accepts the Exa key", status.includes("works"), status.slice(0, 120));
  const settings = await settingsOf();
  check("Exa is the default provider", settings?.defaultProvider === "exa", String(settings?.defaultProvider));
  check("the key is stored in local storage", settings?.keys?.exa === "exa-live-key-1234", JSON.stringify(settings?.keys ?? {}));

  // ---------------------------------------------------------------- fixture page
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("fixture pageerror:", error.message));
  await page.goto(`http://127.0.0.1:${pageServer.port}/`);
  await page.bringToFront();
  await page.waitForTimeout(400);

  // The nine-character selection: the menu must carry the extension's item.
  console.log("\n== Native menu: 9-character selection ==");
  const nine = await openNativeMenu(page, "#nine-text", "01-menu-nine", menuState);
  menus.nine = {
    selection: nine.selection,
    state: nine.state,
    popup: nine.popup,
    diff: nine.diff,
    ocrBox: nine.ocrBox,
    lines: nine.lines.map((line) => line.text),
  };
  screenshots.add("01-menu-nine.png");
  check("the 9-character drag selected 9 characters", nine.selection.length === 9, JSON.stringify(nine.selection));
  check(
    "the selection shows the menu for the 9-character highlight",
    nine.state?.visible === true && nine.state?.selectionLength === 9,
    JSON.stringify(nine.state),
  );
  check("the menu title names Exa", String(nine.state?.title ?? "").includes("Exa"), String(nine.state?.title));
  check("a real right-click opened a native menu popup", Boolean(nine.popup), JSON.stringify(nine.popup));
  check(
    "the menu is anchored at the right-click point",
    Boolean(nine.popup) && Math.abs(nine.popup.x - (nine.box.x + nine.box.width / 2)) <= 2,
    `popup=${JSON.stringify(nine.popup)} clickX=${Math.round(nine.box.x + nine.box.width / 2)}`,
  );
  const nineItem = searchWithExa(nine.lines);
  check(
    "the native menu has a line containing Search and Exa",
    Boolean(nineItem),
    nineItem ? JSON.stringify(nineItem.text) : nine.lines.map((line) => line.text).join(" | ").slice(0, 300),
  );
  console.log(`    menu popup ${nine.popup?.width}x${nine.popup?.height} at ${nine.popup?.x},${nine.popup?.y}`);

  // Read the menu state immediately before the click: the item must be visible.
  const beforeClickState = await menuState();
  check(
    "the menu state is visible right before the click",
    beforeClickState?.visible === true && String(beforeClickState?.title ?? "").includes("Exa"),
    JSON.stringify(beforeClickState),
  );

  // Watch the side panel over DevTools before the real menu click creates it.
  devtoolsClient = await devtools();
  let panelSession = null;
  devtoolsClient.on("Target.attachedToTarget", async (params) => {
    const { sessionId, targetInfo } = params;
    if (targetInfo.url.endsWith("/src/sidepanel.html") && panelSession === null) panelSession = sessionId;
    await devtoolsClient.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
  });
  await devtoolsClient.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });

  if (nineItem) {
    const x = Math.min(Math.max((nineItem.left + nineItem.right) / 2, nine.popup.x + 10), nine.popup.x + nine.popup.width - 10);
    const y = (nineItem.top + nineItem.bottom) / 2;
    console.log(`    clicking native menu line at ${Math.round(x)},${Math.round(y)}`);
    clickScreen(x, y);
  } else {
    // Still close the menu so the next phase starts from a clean state.
    tool("xdotool", ["key", "--clearmodifiers", "Escape"]);
  }

  const pending = await waitForQueued(nine.selection);
  check(
    "clicking the native item queues the 9-character selection for the panel",
    pending?.query === nine.selection,
    JSON.stringify(pending)?.slice(0, 160),
  );

  for (let attempt = 0; attempt < 40 && panelSession === null; attempt += 1) {
    await sleep(250);
    const { targetInfos } = await devtoolsClient.send("Target.getTargets");
    const target = targetInfos.find((info) => info.url.endsWith("/src/sidepanel.html"));
    if (!target) continue;
    const attached = await devtoolsClient.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    panelSession = attached.sessionId;
  }
  check("clicking the native item opens the real side panel", panelSession !== null, `session=${panelSession}`);

  const evaluateInPanel = async (expression) => {
    const result = await devtoolsClient.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      panelSession,
    );
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };

  if (panelSession) {
    const panelDeadline = Date.now() + 15000;
    while (Date.now() < panelDeadline) {
      const ready = await evaluateInPanel(
        `(document.querySelector("#answer")?.textContent ?? "").includes("Grid-scale batteries")`,
      ).catch(() => false);
      if (ready) break;
      await sleep(250);
    }
    const panelSnapshot = await evaluateInPanel(`(() => {
      const text = (selector) => document.querySelector(selector)?.textContent ?? "";
      return {
        answer: text("#answer").replace(/\\s+/g, " "),
        sources: [...document.querySelectorAll("#sources li")].length,
        question: text("#question").trim(),
        pills: document.querySelectorAll("#answer .citation").length,
        notice: text("#error-message").replace(/\\s+/g, " "),
        status: text("#status").replace(/\\s+/g, " "),
      };
    })()`);
    check(
      "the real side panel renders the mock answer",
      panelSnapshot.answer.includes("Grid-scale batteries"),
      `${panelSnapshot.answer.slice(0, 140)} | notice: ${panelSnapshot.notice} | status: ${panelSnapshot.status}`,
    );
    check("the real side panel renders citation pills", panelSnapshot.pills >= 2, `pills=${panelSnapshot.pills}`);
    check("the real side panel lists two sources", panelSnapshot.sources === 2, `sources=${panelSnapshot.sources}`);
    check(
      "the real side panel echoes the native-menu selection",
      panelSnapshot.question === nine.selection,
      `${panelSnapshot.question.slice(0, 80)} vs ${nine.selection}`,
    );
    const shot = await devtoolsClient.send("Page.captureScreenshot", { format: "png" }, panelSession);
    const bytes = Buffer.from(shot.data, "base64");
    writeFileSync(path.join(EVIDENCE, "02-panel-opened.png"), bytes);
    screenshots.add("02-panel-opened.png");
    check("the opened side panel was screenshotted", bytes.length > 10_000, `02-panel-opened.png (${bytes.length} bytes)`);
    if (requests.some((entry) => entry.url === "https://api.exa.ai/answer")) {
      check("the panel reached the provider through the resolver mock", true, "api.exa.ai/answer");
    } else {
      check(
        "the panel reached the provider through the resolver mock",
        false,
        `seen: ${requests.map((entry) => entry.url).join(", ") || "nothing"}`,
      );
    }
  }

  // ---------------------------------------------------------------- 8 characters
  console.log("\n== Native menu: 8-character selection ==");
  await page.bringToFront();
  const eight = await openNativeMenu(page, "#eight-text", "03-menu-eight", menuState);
  menus.eight = {
    selection: eight.selection,
    state: eight.state,
    popup: eight.popup,
    diff: eight.diff,
    ocrBox: eight.ocrBox,
    lines: eight.lines.map((line) => line.text),
  };
  screenshots.add("03-menu-eight.png");
  check("the 8-character drag selected 8 characters", eight.selection.length === 8, JSON.stringify(eight.selection));
  check(
    "the menu state hides the item for an 8-character highlight",
    eight.state?.visible === false && eight.state?.selectionLength === 8,
    JSON.stringify(eight.state),
  );
  check("a real right-click still opened the native menu", Boolean(eight.popup), JSON.stringify(eight.popup));
  check(
    "the 8-character native menu has no line containing Search and Exa",
    !searchWithExa(eight.lines),
    eight.lines.map((line) => line.text).join(" | ").slice(0, 300),
  );
  const heightDelta = (nine.popup?.height ?? 0) - (eight.popup?.height ?? 0);
  check(
    "the 8-character native menu is shorter than the 9-character menu",
    Boolean(nine.popup && eight.popup) && heightDelta > 0,
    `nine=${nine.popup?.height ?? "?"} eight=${eight.popup?.height ?? "?"} delta=${heightDelta}px`,
  );
  console.log(`    menu height delta: ${heightDelta}px`);
  tool("xdotool", ["key", "--clearmodifiers", "Escape"]);
  if (eight.popup) await waitForWindowGone(eight.popup.id);

  // ---------------------------------------------------------------- long selection
  console.log("\n== Native menu: long selection and the real click path ==");
  const long = await openNativeMenu(page, "#long", "04-menu-long", menuState);
  menus.long = {
    selection: long.selection,
    state: long.state,
    popup: long.popup,
    diff: long.diff,
    ocrBox: long.ocrBox,
    lines: long.lines.map((line) => line.text),
  };
  screenshots.add("04-menu-long.png");
  check("the long selection shows the menu", long.state?.visible === true, JSON.stringify(long.state));
  const longItem =
    long.lines.find((line) => wordIs(line, "Search") && !isBuiltinSearch(line)) ?? searchWithExa(long.lines);
  check(
    "the long selection's native menu offers the extension item",
    Boolean(longItem),
    longItem ? JSON.stringify(longItem.text) : long.lines.map((line) => line.text).join(" | ").slice(0, 300),
  );
  if (longItem) {
    const x = Math.min(
      Math.max((longItem.left + longItem.right) / 2, long.popup.x + 10),
      long.popup.x + long.popup.width - 10,
    );
    const y = (longItem.top + longItem.bottom) / 2;
    console.log(`    clicking native menu line at ${Math.round(x)},${Math.round(y)}`);
    clickScreen(x, y);
  } else {
    tool("xdotool", ["key", "--clearmodifiers", "Escape"]);
  }
  const longPending = await waitForQueued(long.selection);
  check(
    "a native menu click on the long selection queues that selection",
    longPending?.query === long.selection,
    JSON.stringify(longPending)?.slice(0, 160),
  );
  if (panelSession) {
    const questionDeadline = Date.now() + 8000;
    let question = "";
    while (Date.now() < questionDeadline) {
      question = await evaluateInPanel(`document.querySelector("#question")?.textContent?.trim() ?? ""`).catch(() => "");
      if (question === long.selection) break;
      await sleep(250);
    }
    check(
      "the already-open side panel accepts the long selection",
      question === long.selection,
      `${question.slice(0, 80)} vs ${long.selection.slice(0, 80)}`,
    );
    const shot = await devtoolsClient.send("Page.captureScreenshot", { format: "png" }, panelSession);
    const bytes = Buffer.from(shot.data, "base64");
    writeFileSync(path.join(EVIDENCE, "05-panel-long.png"), bytes);
    screenshots.add("05-panel-long.png");
    check("the panel's long-selection state was screenshotted", bytes.length > 5_000, `05-panel-long.png (${bytes.length} bytes)`);
  }

  // Chromium's evidence is complete; release its display and mock before the
  // best-effort Firefox pass.
  if (devtoolsClient) {
    await devtoolsClient
      .send("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })
      .catch(() => {});
    devtoolsClient.close();
    devtoolsClient = null;
  }
  if (context) {
    await context.close().catch(() => {});
    context = null;
  }
  if (mock) {
    await mock.close().catch(() => {});
    mock = null;
  }
  if (pageServer) {
    await pageServer.close().catch(() => {});
    pageServer = null;
  }

  console.log("\n== Firefox desktop: native context menu (best effort) ==");
  const firefoxStart = results.length;
  try {
    await runFirefoxNativeMenu();
    const firefoxChecks = results.slice(firefoxStart);
    const firefoxOk = firefoxChecks.length > 0 && firefoxChecks.every((result) => result.ok);
    check(
      "Firefox desktop native menu automated",
      firefoxOk,
      firefoxOk
        ? "the native menu item was OCRed and activated; the real sidebar rendered the answer"
        : `optional Firefox checks failed: ${firefoxChecks.filter((result) => !result.ok).map((result) => result.name).join(" | ")}`,
      { optional: true },
    );
  } catch (error) {
    console.error(`Firefox native-menu attempt failed: ${error.stack ?? error}`);
    check("Firefox desktop native menu automated", false, String(error.message ?? error).slice(0, 300), {
      optional: true,
    });
  }
} catch (error) {
  console.error(`\nHarness failure: ${error.stack ?? error}`);
  check("the native-menu harness ran end to end", false, String(error.message ?? error).slice(0, 300));
} finally {
  const failed = results.filter((result) => !result.ok && !result.optional);
  const optionalFailed = results.filter((result) => !result.ok && result.optional);
  const failedAll = results.filter((result) => !result.ok);
  console.log("\n== Summary ==");
  console.log(`${results.length - failedAll.length}/${results.length} checks passed`);
  if (failed.length) console.log(`failed: ${failed.map((result) => result.name).join(" | ")}`);
  if (optionalFailed.length) {
    console.log(`optional failures (do not gate Chromium): ${optionalFailed.map((result) => result.name).join(" | ")}`);
  }
  writeFileSync(
    path.join(EVIDENCE, "native-menu-results.json"),
    JSON.stringify(
      {
        target: TARGET,
        targets: [TARGET, "firefox-desktop (best effort)"],
        extensionId,
        results,
        screenshots: [...screenshots],
        menus,
        evidence: EVIDENCE,
      },
      null,
      2,
    ),
  );
  console.log(`screenshots and native-menu-results.json in ${EVIDENCE}`);
  if (devtoolsClient) {
    await devtoolsClient
      .send("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })
      .catch(() => {});
    devtoolsClient.close();
  }
  if (context) await context.close().catch(() => {});
  if (mock) await mock.close().catch(() => {});
  if (pageServer) await pageServer.close().catch(() => {});
  process.exit(failed.length ? 1 : 0);
}
