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
// captured. The side panel is photographed at a narrow width and placed, unmodified
// except for placement, on a 1280x800 canvas; every final PNG is checked to be exactly
// 1280x800 by reading its IHDR bytes. `OUT` overrides the store directory.

import { createServer as createHttpsServer } from "node:https";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { STREAM_WRITERS } from "./e2e/fixtures.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const STORE = process.env.OUT ? path.resolve(process.env.OUT) : path.join(REPO, "store");
const SCREENSHOTS = path.join(STORE, "screenshots");
const SCRATCH = "/fast/scratch/searchxxt-release/capture";
const PROFILE = path.join(SCRATCH, "profile");
const TMP = process.env.TMPDIR ?? path.join(SCRATCH, "tmp");
const WIDTH = 1280;
const HEIGHT = 800;
// 400 is the store capture; PANEL_WIDTH=320 OUT=… is a narrow-layout check.
const PANEL_WIDTH = Number(process.env.PANEL_WIDTH ?? 400);
const PANEL_HEIGHT = 800;
const RAW_PANEL = path.join(SCRATCH, `sidepanel-raw-${PANEL_WIDTH}x${PANEL_HEIGHT}.png`);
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

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    return await import(pathToFileURL(path.join(globalRoot, "playwright", "index.mjs")).href);
  }
}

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

function compositionHtml(panelUrl, iconUrl) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body { width: ${WIDTH}px; height: ${HEIGHT}px; margin: 0; overflow: hidden; }
  body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 480px;
    background:
      radial-gradient(900px 620px at 10% -10%, #ffffff 0%, rgba(255, 255, 255, 0) 70%),
      linear-gradient(162deg, #f8fafd 0%, #eef2f8 100%);
    color: #17181c;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .copy { position: relative; padding: 0 32px 0 80px; display: flex; flex-direction: column; justify-content: center; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand img { display: block; width: 36px; height: 36px; }
  .brand span { font-size: 19px; font-weight: 600; letter-spacing: 0.01em; }
  h1 {
    margin: 44px 0 0;
    max-width: 620px;
    font-size: 42px;
    line-height: 1.16;
    font-weight: 680;
    letter-spacing: -0.015em;
  }
  .lede {
    margin: 18px 0 0;
    max-width: 560px;
    font-size: 18px;
    line-height: 1.55;
    color: #474d59;
  }
  ul { list-style: none; margin: 34px 0 0; padding: 0; display: grid; gap: 16px; max-width: 580px; }
  li { position: relative; padding-left: 32px; font-size: 16px; line-height: 1.45; color: #2a2e37; }
  li::before {
    content: "";
    position: absolute;
    left: 0;
    top: 1px;
    width: 19px;
    height: 19px;
    border-radius: 50%;
    background: #1a5fb4;
  }
  li::after {
    content: "";
    position: absolute;
    left: 5.5px;
    top: 6px;
    width: 8px;
    height: 4px;
    border-left: 2px solid #ffffff;
    border-bottom: 2px solid #ffffff;
    transform: rotate(-45deg);
  }
  .note { position: absolute; left: 80px; bottom: 48px; margin: 0; font-size: 13px; color: #6b7280; }
  .stage {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    background: linear-gradient(180deg, #e9eef6 0%, #dfe7f2 100%);
    border-left: 1px solid #d5dde9;
  }
  .stage img {
    display: block;
    width: ${PANEL_WIDTH}px;
    height: ${PANEL_HEIGHT}px;
    box-shadow: -22px 0 48px rgba(24, 32, 48, 0.15);
  }
</style>
</head>
<body>
  <section class="copy">
    <div class="brand"><img src="${iconUrl}" alt=""><span>Search</span></div>
    <h1>Ask about what you&rsquo;re reading.</h1>
    <p class="lede">Search streams an answer with numbered citations, right beside the page you&rsquo;re on.</p>
    <ul>
      <li>Highlight text and choose Search, or ask from the side panel.</li>
      <li>Markdown answers render as they arrive, with citation pills.</li>
      <li>Bring your own Exa, Parallel or Brave Search key.</li>
    </ul>
    <p class="note">API keys stay on your device; questions go straight to your provider.</p>
  </section>
  <section class="stage"><img src="${panelUrl}" alt="Search side panel showing an answer with citations and sources"></section>
</body>
</html>`;
}

const { chromium } = await loadPlaywright();
mkdirSync(SCREENSHOTS, { recursive: true });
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
  await options.setViewportSize({ width: WIDTH, height: HEIGHT });
  await options.emulateMedia({ colorScheme: "light" });
  await options.goto(`chrome-extension://${extensionId}/src/options.html`);
  await options.waitForSelector(".provider-card");
  await options.waitForFunction(() => document.querySelectorAll(".provider-card").length === 3);
  await options.waitForFunction(() =>
    [...document.querySelectorAll(".provider-card .key-preview")].filter(
      (preview) => !preview.hidden && preview.textContent.includes("\u2022\u2022\u2022\u2022"),
    ).length === 3,
  );
  await options.waitForFunction(() =>
    document.querySelectorAll(".provider-card .key-preview").length === 3 &&
    document.querySelector("#default-provider")?.value === "exa" &&
    document.querySelector("#min-selection-length")?.value === "9" &&
    document.querySelector("#setup-guide")?.hidden === true,
  );
  await settle(options);
  await options.bringToFront();
  const lightShot = OUTPUTS[0];
  await options.screenshot({ path: lightShot, scale: "css" });
  console.log("captured options, light");

  // ------------------------------------------------------------- options, dark
  const lightBackground = await options.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await options.emulateMedia({ colorScheme: "dark" });
  await options.waitForFunction(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  await options.waitForFunction(
    (previous) => getComputedStyle(document.body).backgroundColor !== previous,
    lightBackground,
  );
  await settle(options);
  const darkShot = OUTPUTS[1];
  await options.screenshot({ path: darkShot, scale: "css" });
  console.log("captured options, dark");
  await options.emulateMedia({ colorScheme: "light" });
  await options.waitForFunction(() => !window.matchMedia("(prefers-color-scheme: dark)").matches);
  await options.close();

  // ------------------------------------------------------------- side panel
  const panel = await context.newPage();
  await panel.setViewportSize({ width: PANEL_WIDTH, height: PANEL_HEIGHT });
  await panel.emulateMedia({ colorScheme: "light" });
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
  await panel.waitForFunction(() => document.querySelectorAll("#sources li").length === 2);
  await panel.waitForFunction(
    () => document.querySelector("#stop")?.hidden === true && document.querySelector("#ask")?.disabled === false,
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
    sources: document.querySelectorAll("#sources li").length,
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

  // ------------------------------------------------------------- composition
  const imageUrl = (file) => `data:image/png;base64,${readFileSync(file).toString("base64")}`;
  const canvas = await context.newPage();
  await canvas.setViewportSize({ width: WIDTH, height: HEIGHT });
  await canvas.emulateMedia({ colorScheme: "light" });
  await canvas.setContent(
    compositionHtml(imageUrl(RAW_PANEL), imageUrl(path.join(REPO, "icons/icon128.png"))),
    { waitUntil: "load" },
  );
  await canvas.waitForFunction((width) => {
    const image = document.querySelector(".stage img");
    return Boolean(image) && image.complete && image.naturalWidth === width && image.naturalHeight === 800;
  }, PANEL_WIDTH);
  await settle(canvas);
  await canvas.bringToFront();
  const sidepanelShot = OUTPUTS[2];
  await canvas.screenshot({ path: sidepanelShot, scale: "css" });
  await canvas.close();
  console.log("captured the composed side panel canvas");

  // ------------------------------------------------------------- verification
  const sizes = OUTPUTS.map((file) => assertPng(file, WIDTH, HEIGHT));
  for (let index = 0; index < OUTPUTS.length; index += 1) {
    if (sizes[index] <= 20_000) throw new Error(`${OUTPUTS[index]} is only ${sizes[index]} bytes`);
  }
  const icon = path.join(STORE, "icon-128.png");
  cpSync(path.join(REPO, "icons/icon128.png"), icon);
  assertPng(icon, 128, 128);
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
