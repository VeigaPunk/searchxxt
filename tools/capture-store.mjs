// Captures the store screenshots from the real extension in real Chromium.
//
//   export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
//   TMPDIR=/fast/scratch/searchxxt-release/capture/tmp \
//     xvfb-run -a -s "-screen 0 1600x1000x24" node tools/capture-store.mjs
//
// The worktree is loaded unpacked into a throwaway profile. Three provider hosts are
// mapped to a local HTTPS stand-in, so the side panel's answer comes from the recorded
// Exa stream and nothing leaves the machine. Settings are written through the real
// service worker, then the real options page and the real side panel document are
// captured. The pages are photographed at the width they are shown at and placed,
// unmodified except for placement, on 1280x800 canvases drawn by tools/store-art.mjs, which also
// draws the promo tiles with the extension's own stylesheet and font; every final PNG is
// checked against its exact size by reading its IHDR bytes. `OUT` overrides the store
// directory. Icons and the Edge logo are not captured here: `npm run icons` renders them
// from store/brand/mark.svg.
//
// The waits below read the pages through the stable hooks only (ids and classes listed
// in the design contract).

import { createServer as createHttpsServer } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { STREAM_WRITERS } from "./e2e/fixtures.mjs";
import { OPTIONS_FRAME, loadPlaywright, renderStoreArt } from "./store-art.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const STORE = process.env.OUT ? path.resolve(process.env.OUT) : path.join(REPO, "store");
const SCREENSHOTS = path.join(STORE, "screenshots");
const PROMO = path.join(STORE, "promo");
const SCRATCH = process.env.CAPTURE_SCRATCH ? path.resolve(process.env.CAPTURE_SCRATCH) : "/fast/scratch/searchxxt-release/capture";
const PROFILE = path.join(SCRATCH, "profile");
const TMP = process.env.TMPDIR ?? path.join(SCRATCH, "tmp");
const WIDTH = 1280;
const HEIGHT = 800;
// 400 is the store capture; PANEL_WIDTH=320 OUT=… is a narrow-layout check.
const PANEL_WIDTH = Number(process.env.PANEL_WIDTH ?? 400);
const PANEL_HEIGHT = 800;
const RAW_PANEL = path.join(SCRATCH, `sidepanel-raw-${PANEL_WIDTH}x${PANEL_HEIGHT}.png`);
const RAW_OPTIONS_LIGHT = path.join(SCRATCH, "options-raw-light.png");
const RAW_OPTIONS_DARK = path.join(SCRATCH, "options-raw-dark.png");
if (!Number.isInteger(PANEL_WIDTH) || PANEL_WIDTH < 320 || PANEL_WIDTH > 800) {
  throw new Error("PANEL_WIDTH must be an integer between 320 and 800");
}

const SETTINGS = {
  keys: {
    exa: "exa-store-demo-key-1234",
    parallel: "parallel-store-demo-key-5678",
    brave: "brave-store-demo-key-9012",
  },
  defaultProvider: "exa",
  minSelectionLength: 9,
};

const QUESTION = "Why are grid-scale batteries replacing gas peaker plants?";

const OUTPUTS = [
  path.join(SCREENSHOTS, "options-light-1280x800.png"),
  path.join(SCREENSHOTS, "options-dark-1280x800.png"),
  path.join(SCREENSHOTS, "sidepanel-1280x800.png"),
];

/** Promo tiles drawn by tools/store-art.mjs. */
const PROMO_OUTPUTS = [
  { file: path.join(PROMO, "small-tile-440x280.png"), width: 440, height: 280 },
  { file: path.join(PROMO, "marquee-1400x560.png"), width: 1400, height: 560 },
];

/** Runs a fixture writer into a buffer, so the mock can answer with the whole stream. */
async function fixtureBody(provider) {
  const chunks = [];
  await STREAM_WRITERS[provider]({ enqueue: (chunk) => chunks.push(Buffer.from(chunk)), close: () => {} });
  return Buffer.concat(chunks);
}

/** A throwaway self-signed certificate for the local provider stand-in. */
function selfSignedCertificate() {
  const key = path.join(TMP, "store-mock-key.pem");
  const certificate = path.join(TMP, "store-mock-cert.pem");
  execFileSync(
    "openssl",
    [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", key, "-out", certificate, "-days", "1",
      "-subj", "/CN=provider-mock",
      "-addext",
      "subjectAltName=DNS:api.exa.ai,DNS:api.parallel.ai,DNS:api.search.brave.com,DNS:www.eia.gov",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(certificate) };
}

/**
 * A local HTTPS stand-in for the provider APIs. Chromium resolves every provider host
 * here, so the panel's request never reaches the network. The fixture favicon host is
 * mapped here too and answered with 404, which removes the favicon exactly as an
 * offline load would.
 */
function startProviderMock(answerBody) {
  const server = createHttpsServer(selfSignedCertificate(), (request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const url = `https://${request.headers.host}${request.url}`;
      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
        });
        response.end();
        return;
      }
      const isKeyCheck =
        url.endsWith("/websets/v0/teams/me") ||
        url.endsWith("/v1/monitors/stats") ||
        url.includes("/res/v1/web/search");
      if (isKeyCheck) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, web: { results: [] } }));
        return;
      }
      if (request.method === "POST") {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(answerBody);
        return;
      }
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

/** Reads width and height from a PNG's IHDR bytes. */
function pngSize(file) {
  const buffer = readFileSync(file);
  if (buffer.length < 24 || buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    throw new Error(`${file} is not a PNG`);
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Waits for two animation frames and web fonts, so a capture is not mid-paint. */
async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function assertPng(file, width, height) {
  const bytes = statSync(file).size;
  const size = pngSize(file);
  if (size.width !== width || size.height !== height) {
    throw new Error(`${file} is ${size.width}x${size.height}, expected ${width}x${height}`);
  }
  console.log(`${file}  ${bytes} bytes  ${size.width}x${size.height}`);
  return bytes;
}

const { chromium } = await loadPlaywright();
mkdirSync(SCREENSHOTS, { recursive: true });
mkdirSync(PROMO, { recursive: true });
mkdirSync(TMP, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(PROFILE, { recursive: true });
rmSync(RAW_PANEL, { force: true });

const answerBody = await fixtureBody("exa");
const mock = await startProviderMock(answerBody);
const resolverRules = [
  `MAP api.exa.ai 127.0.0.1:${mock.port}`,
  `MAP api.parallel.ai 127.0.0.1:${mock.port}`,
  `MAP api.search.brave.com 127.0.0.1:${mock.port}`,
  `MAP www.eia.gov 127.0.0.1:${mock.port}`,
].join(", ");

let context = null;
let failure = null;
try {
  context = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    args: [
      `--disable-extensions-except=${REPO}`,
      `--load-extension=${REPO}`,
      "--no-first-run",
      "--no-default-browser-check",
      // Capture-only: no scrollbar gutter in the 1280x800 page screenshots.
      "--hide-scrollbars",
      `--host-resolver-rules=${resolverRules}`,
      "--ignore-certificate-errors",
    ],
    ignoreDefaultArgs: ["--disable-extensions"],
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 1,
    colorScheme: "light",
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 20000 });
  const extensionId = new URL(sw.url()).host;
  console.log(`extension id: ${extensionId}`);

  // ------------------------------------------------------------- settings seed
  await sw.evaluate(async (value) => {
    await chrome.storage.local.set({ "search.settings": value });
  }, SETTINGS);
  const stored = await sw.evaluate(async () => (await chrome.storage.local.get("search.settings"))["search.settings"]);
  const sameSettings =
    stored?.defaultProvider === SETTINGS.defaultProvider &&
    stored?.minSelectionLength === SETTINGS.minSelectionLength &&
    Object.keys(SETTINGS.keys).every((id) => stored?.keys?.[id] === SETTINGS.keys[id]);
  if (!sameSettings) {
    throw new Error(`settings did not round-trip through chrome.storage.local: ${JSON.stringify(stored)}`);
  }
  console.log(`seeded settings for ${Object.keys(stored.keys).join(", ")}, default ${stored.defaultProvider}`);

  // ------------------------------------------------------------- options, light
  const options = await context.newPage();
  // The page at the width it is shown at in the screenshot frame.
  await options.setViewportSize({ width: OPTIONS_FRAME.width, height: OPTIONS_FRAME.height });
  await options.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await options.goto(`chrome-extension://${extensionId}/src/options.html`);
  await options.waitForSelector(".provider-card");
  await options.waitForFunction(() => document.querySelectorAll(".provider-card").length === 3);
  await options.waitForFunction(() =>
    [...document.querySelectorAll(".provider-card .key-preview")].filter(
      (preview) => !preview.hidden && preview.textContent.includes("\u2022\u2022\u2022\u2022"),
    ).length === 3,
  );
  await options.waitForFunction(() => {
    return (
      document.querySelectorAll(".provider-card .key-preview").length === 3 &&
      document.querySelector("#default-provider input:checked")?.value === "exa" &&
      document.querySelector("#min-selection-length")?.value === "9" &&
      document.querySelector("#setup-guide")?.hidden === true
    );
  });
  await settle(options);
  await options.bringToFront();
  // Light: the top of the page, providers first, as it opens; started just far enough down
  // that the default-provider tiles fit whole, never above the masthead's own margin.
  const lightTop = await options.evaluate((frameHeight) => {
    const masthead = document.querySelector(".masthead").getBoundingClientRect().top + window.scrollY;
    const tiles = document.querySelector("#default-provider").getBoundingClientRect().bottom + window.scrollY;
    return Math.max(0, Math.min(Math.floor(masthead - 24), Math.ceil(tiles + 32 - frameHeight)));
  }, OPTIONS_FRAME.height);
  await options.screenshot({
    path: RAW_OPTIONS_LIGHT,
    scale: "css",
    fullPage: true,
    clip: { x: 0, y: lightTop, width: OPTIONS_FRAME.width, height: OPTIONS_FRAME.height },
  });
  assertPng(RAW_OPTIONS_LIGHT, OPTIONS_FRAME.width, OPTIONS_FRAME.height);
  console.log("captured options, light");

  // ------------------------------------------------------------- options, dark
  // Dark is chosen the way a user does it, in the page's own Appearance control, and the
  // capture starts at the default provider so the tiles, selection and appearance show.
  await options.locator('#theme-choice input[name="theme"][value="dark"]').check();
  await options.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  // A tall window, so the page background runs on below the footer as it would on a screen.
  await options.setViewportSize({ width: OPTIONS_FRAME.width, height: OPTIONS_FRAME.height * 3 });
  await settle(options);
  const darkTop = await options.evaluate(() => {
    const section = document.querySelector("#default-provider").closest("section");
    return Math.max(0, Math.floor(section.getBoundingClientRect().top + window.scrollY) - 32);
  });
  await options.screenshot({
    path: RAW_OPTIONS_DARK,
    scale: "css",
    clip: { x: 0, y: darkTop, width: OPTIONS_FRAME.width, height: OPTIONS_FRAME.height },
  });
  assertPng(RAW_OPTIONS_DARK, OPTIONS_FRAME.width, OPTIONS_FRAME.height);
  console.log("captured options, dark");
  // Back to System, so the panel capture follows the emulated light scheme.
  await options.locator('#theme-choice input[name="theme"][value="system"]').check();
  await options.waitForFunction(() => document.documentElement.dataset.theme === undefined);
  await options.close();

  // ------------------------------------------------------------- side panel
  const panel = await context.newPage();
  await panel.setViewportSize({ width: PANEL_WIDTH, height: PANEL_HEIGHT });
  await panel.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  panel.on("pageerror", (error) => console.log("panel pageerror:", error.message));
  await panel.goto(`chrome-extension://${extensionId}/src/sidepanel.html`);
  await panel.waitForFunction(() => document.querySelector("#query")?.disabled === false);
  await panel.locator("#query").fill(QUESTION);
  await panel.locator("#ask").click();
  await panel.waitForFunction(
    () => document.querySelector("#answer")?.textContent.includes("Grid-scale batteries"),
    null,
    { timeout: 15000 },
  );
  await panel.waitForFunction(() => document.querySelectorAll("#answer .citation").length >= 2);
  // Two distinct source links, whatever element each source is drawn with.
  await panel.waitForFunction(
    () => new Set([...document.querySelectorAll('#sources a[href^="http"]')].map((link) => link.href)).size === 2,
  );
  // Finished: Stop is gone from its slot (it may share it with #ask, which may stay
  // disabled because the composer is empty after sending).
  await panel.waitForFunction(
    () => {
      const stop = document.querySelector("#stop");
      return !stop || stop.hidden || getComputedStyle(stop).display === "none";
    },
    null,
    { timeout: 15000 },
  );
  await panel.waitForFunction(() => (document.querySelector("#status")?.textContent ?? "") === "");
  await panel.waitForFunction(() => document.querySelector("#error")?.hidden === true);
  await settle(panel);
  await panel.bringToFront();

  const panelText = await panel.evaluate(() => ({
    question: document.querySelector("#question")?.textContent ?? "",
    citations: document.querySelectorAll("#answer .citation").length,
    sources: new Set([...document.querySelectorAll('#sources a[href^="http"]')].map((link) => link.href)).size,
    provider: document.querySelector("#provider")?.textContent ?? "",
    sourcesBottom: document.querySelector("#sources-section")?.getBoundingClientRect().bottom ?? null,
    emptyHidden: document.querySelector("#empty-state")?.hidden || getComputedStyle(document.querySelector("#empty-state")).display === "none",
    horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
  }));
  if (!panelText.emptyHidden) throw new Error("the first-run empty state is still visible with an answer");
  if (panelText.horizontalOverflow) throw new Error(`the ${PANEL_WIDTH}px panel has horizontal overflow`);
  console.log(
    `panel rendered: question="${panelText.question}", ${panelText.citations} citations, ${panelText.sources} sources, provider "${panelText.provider}", sources bottom ${panelText.sourcesBottom}`,
  );
  if (panelText.sourcesBottom === null || panelText.sourcesBottom > PANEL_HEIGHT) {
    throw new Error(`the panel's source list does not fit the ${PANEL_WIDTH}x${PANEL_HEIGHT} capture`);
  }
  await panel.screenshot({ path: RAW_PANEL, scale: "css" });
  assertPng(RAW_PANEL, PANEL_WIDTH, PANEL_HEIGHT);
  await panel.close();

  // ------------------------------------------------------- composition and promo
  // The side panel composition, the small tile and the marquee, in the design system.
  await renderStoreArt(context, {
    storeDir: STORE,
    panelPng: RAW_PANEL,
    panelWidth: PANEL_WIDTH,
    optionsLightPng: RAW_OPTIONS_LIGHT,
    optionsDarkPng: RAW_OPTIONS_DARK,
  });
  console.log("drew the three screenshots and the promo tiles");

  // ------------------------------------------------------------- verification
  const sizes = OUTPUTS.map((file) => assertPng(file, WIDTH, HEIGHT));
  for (let index = 0; index < OUTPUTS.length; index += 1) {
    if (sizes[index] <= 20_000) throw new Error(`${OUTPUTS[index]} is only ${sizes[index]} bytes`);
  }
  const promoMinBytes = [8_000, 20_000];
  for (let index = 0; index < PROMO_OUTPUTS.length; index += 1) {
    const { file, width, height } = PROMO_OUTPUTS[index];
    assertPng(file, width, height);
    const bytes = statSync(file).size;
    if (bytes <= promoMinBytes[index]) throw new Error(`${file} is only ${bytes} bytes`);
  }
  console.log("done");
} catch (error) {
  failure = error;
  console.error(`FAILED: ${error.stack ?? error.message}`);
  process.exitCode = 1;
} finally {
  if (context) await context.close().catch((error) => console.error(`browser close: ${error.message}`));
  await new Promise((resolve) => mock.server.close(resolve));
}

if (failure) process.exit(1);
