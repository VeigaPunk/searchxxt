// Verifies the Safari build's pages in a real WebKit engine (Playwright's WebKit
// build) and, with --store, renders the App Store screenshots from it.
//
//   export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
//   node tools/build.mjs --target safari
//   node tools/e2e/safari-webkit.mjs [--out DIR]     # verification evidence
//   node tools/e2e/safari-webkit.mjs --store         # + store/screenshots/safari/
//
// What this proves: the unmodified dist/safari pages (popup and options) lay out,
// take touch input, stream an answer from a provider and render citations in
// WebKit, the engine Safari uses. What it cannot prove: anything about Safari's
// extension host. There is no `browser.*` here: a small in-page stand-in provides
// storage, runtime, tabs and action, so manifest handling, permission prompts,
// the popover/sheet chrome, background service-worker lifetime and the content
// script inside real Safari remain unverified until a TestFlight build runs.
//
// Network: WebKit is pointed at a local proxy. Plain HTTP requests are served
// from dist/safari; HTTPS CONNECTs for the provider hosts are terminated by a
// local TLS server with a throwaway certificate that streams the recorded Exa
// fixture chunk by chunk, so nothing leaves the machine and the stream is real.

import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { STREAM_WRITERS } from "./fixtures.mjs";
import { encodePng, flattenPng, pngHasAlpha, pngSize, readPng } from "../png.mjs";

const REPO = path.resolve(import.meta.dirname, "../..");
const DIST = path.join(REPO, "dist", "safari");
const argv = process.argv.slice(2);
const STORE_MODE = argv.includes("--store");
const outIndex = argv.indexOf("--out");
const OUT = path.resolve(outIndex >= 0 ? argv[outIndex + 1] : process.env.OUT ?? "/fast/scratch/searchxxt-stores/safari/webkit");
const SCRATCH = path.join(OUT, "tmp");
const STORE_DIR = path.join(REPO, "store", "screenshots", "safari");
const CHUNK_DELAY_MS = Number(process.env.CHUNK_DELAY_MS ?? 350);

const SETTINGS = {
  keys: { exa: "exa-webkit-demo-key-1234", parallel: "parallel-webkit-demo-key-5678" },
  defaultProvider: "exa",
  minSelectionLength: 9,
};
const SELECTION = "Why are grid-scale batteries replacing gas peaker plants?";

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    return await import(pathToFileURL(path.join(globalRoot, "playwright", "index.mjs")).href);
  }
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function certificate() {
  mkdirSync(SCRATCH, { recursive: true });
  const key = path.join(SCRATCH, "provider-key.pem");
  const cert = path.join(SCRATCH, "provider-cert.pem");
  execFileSync(
    "openssl",
    [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1",
      "-subj", "/CN=provider-mock",
      "-addext", "subjectAltName=DNS:api.exa.ai,DNS:api.parallel.ai,DNS:api.search.brave.com,DNS:www.eia.gov,DNS:www.reuters.com",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

/** The provider stand-in: CORS like the real APIs, the Exa answer as a timed SSE stream. */
function providerServer(log) {
  return createHttpsServer(certificate(), (request, response) => {
    const url = `https://${request.headers.host}${request.url}`;
    const cors = {
      "access-control-allow-origin": request.headers.origin ?? "*",
      "access-control-allow-headers": request.headers["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    };
    request.resume();
    if (request.method === "OPTIONS") {
      response.writeHead(204, cors);
      response.end();
      return;
    }
    if (request.method === "POST" && url === "https://api.exa.ai/answer") {
      log.push({ at: Date.now(), event: "answer-request", key: request.headers["x-api-key"] === SETTINGS.keys.exa });
      response.writeHead(200, { ...cors, "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
      let queue = Promise.resolve();
      let chunks = 0;
      STREAM_WRITERS.exa({
        enqueue(chunk) {
          queue = queue.then(async () => {
            response.write(Buffer.from(chunk));
            chunks += 1;
            log.push({ at: Date.now(), event: "chunk", index: chunks });
            await new Promise((resolve) => setTimeout(resolve, CHUNK_DELAY_MS));
          });
        },
        close() {
          queue = queue.then(() => {
            log.push({ at: Date.now(), event: "end", chunks });
            response.end();
          });
        },
      });
      return;
    }
    response.writeHead(404, { ...cors, "content-type": "text/plain" });
    response.end("not found");
  });
}

/** HTTP proxy: serves dist/safari for plain requests, tunnels CONNECT into the provider mock. */
function proxyServer(provider) {
  const server = createHttpServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://local").pathname);
    const file = path.join(DIST, pathname === "/" ? "src/sidepanel.html" : pathname);
    if (!file.startsWith(DIST) || !existsSync(file)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  server.on("connect", (request, socket) => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    provider.emit("connection", socket);
  });
  return server;
}

/**
 * The stand-in for Safari's `browser` namespace. iOS has no menus API, so the
 * `ios` flavour leaves `contextMenus` out; `mac` has it. Storage is in memory
 * per page, seeded with provider keys, and fires onChanged like the real API.
 */
function browserStub({ manifest, settings, selection, flavour }) {
  const events = () => {
    const set = new Set();
    return {
      addListener: (fn) => set.add(fn),
      removeListener: (fn) => set.delete(fn),
      hasListener: (fn) => set.has(fn),
      fire: (...args) => set.forEach((fn) => fn(...args)),
    };
  };
  const onChanged = events();
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const area = (name, data) => ({
    async get(keys) {
      const list = keys == null ? Object.keys(data) : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const out = {};
      for (const key of list) if (key in data) out[key] = clone(data[key]);
      return out;
    },
    async set(items) {
      const changes = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: clone(data[key]), newValue: clone(value) };
        data[key] = clone(value);
      }
      onChanged.fire(changes, name);
    },
    async remove(keys) {
      const changes = {};
      for (const key of [].concat(keys)) {
        if (!(key in data)) continue;
        changes[key] = { oldValue: clone(data[key]) };
        delete data[key];
      }
      onChanged.fire(changes, name);
    },
    async clear() {
      await this.remove(Object.keys(data));
    },
    onChanged: events(),
  });
  const calls = [];
  window.__stubCalls = calls;
  const ns = {
    runtime: {
      id: "webkit-stub",
      getManifest: () => manifest,
      getURL: (file) => new URL(`/${String(file).replace(/^\//, "")}`, location.origin).href,
      async openOptionsPage() {
        calls.push(["openOptionsPage"]);
      },
      async sendMessage(message) {
        calls.push(["sendMessage", message?.type]);
      },
      async getPlatformInfo() {
        return { os: flavour === "ios" ? "ios" : "mac" };
      },
      onMessage: events(),
      onInstalled: events(),
      onStartup: events(),
    },
    storage: {
      local: area("local", settings ? { "search.settings": settings } : {}),
      session: area("session", {}),
      onChanged,
    },
    tabs: {
      async query() {
        return [{ id: 7, active: true }];
      },
      async sendMessage(tabId, message, options) {
        calls.push(["tabs.sendMessage", tabId, message?.type, options?.frameId]);
        return { text: selection };
      },
      async create(properties) {
        calls.push(["tabs.create", properties]);
      },
      onUpdated: events(),
      onRemoved: events(),
    },
    action: { onClicked: events(), async openPopup() {} },
  };
  if (flavour === "mac") {
    ns.contextMenus = { create() {}, update() {}, remove() {}, removeAll() {}, onClicked: events() };
  }
  // Safari exposes the same object under both names.
  window.browser = ns;
  window.chrome = ns;
}

/**
 * A plain canvas with the copy and an empty, shadowed slot where the real
 * popover capture is pasted pixel for pixel afterwards (pasteInto), so the
 * product image is never resampled or re-rendered.
 */
function canvasHtml({ width, height, layout }) {
  const portrait = layout === "portrait";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  html, body { width: ${width}px; height: ${height}px; margin: 0; overflow: hidden; }
  body {
    display: flex; flex-direction: ${portrait ? "column" : "row"}; align-items: center; justify-content: center;
    gap: ${portrait ? 56 : 96}px; padding: ${portrait ? "88px 72px" : "64px 96px"};
    background: linear-gradient(162deg, #f8fafd 0%, #e9eef6 100%);
    color: #17181c; font-family: -apple-system, system-ui, "Helvetica Neue", Arial, sans-serif;
  }
  .copy { max-width: ${portrait ? 820 : 560}px; ${portrait ? "text-align: center;" : ""} }
  h1 { margin: 0; font-size: ${portrait ? 52 : 46}px; line-height: 1.12; font-weight: 700; letter-spacing: -0.015em; }
  p { margin: 20px 0 0; font-size: ${portrait ? 24 : 20}px; line-height: 1.5; color: #474d59; }
  .slot { display: block; width: 420px; height: 700px; background: #ffffff; box-shadow: 0 24px 60px rgba(24, 32, 48, 0.2); flex: none; }
</style></head><body>
  <section class="copy">
    <h1>Ask about what you&rsquo;re reading.</h1>
    <p>Open Search from the Safari toolbar. The answer streams in with numbered citations and its sources, from Exa, Parallel or Brave Search with your own key.</p>
  </section>
  <div class="slot"></div>
</body></html>`;
}

/** Copies [source] PNG pixels into [target] PNG at (x, y); both RGBA-decodable. */
function pasteInto(target, source, x, y) {
  const canvas = readPng(target);
  const panel = readPng(source);
  if (x + panel.width > canvas.width || y + panel.height > canvas.height) throw new Error("the panel does not fit the canvas");
  for (let row = 0; row < panel.height; row += 1) {
    panel.rgba.copy(canvas.rgba, ((y + row) * canvas.width + x) * 4, row * panel.width * 4, (row + 1) * panel.width * 4);
  }
  return encodePng(canvas);
}

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function check(results, name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

/** Layout facts the checks read from a page. */
function layoutProbe() {
  const doc = document.documentElement;
  const targets = [...document.querySelectorAll("button:not([hidden]), input:not([type=hidden]), select, a.source-title")]
    .filter((element) => element.offsetParent !== null)
    .map((element) => {
      const box = element.getBoundingClientRect();
      return { id: element.id || element.className || element.tagName, width: Math.round(box.width), height: Math.round(box.height) };
    });
  return {
    viewport: window.innerWidth,
    scrollWidth: doc.scrollWidth,
    overflow: doc.scrollWidth > window.innerWidth,
    bodyWidth: Math.round(document.body.getBoundingClientRect().width),
    surface: doc.dataset.surface ?? null,
    coarse: matchMedia("(pointer: coarse)").matches,
    fine: matchMedia("(pointer: fine)").matches,
    targets,
  };
}

const { webkit } = await loadPlaywright();
if (!existsSync(path.join(DIST, "manifest.json"))) {
  throw new Error("dist/safari is missing; run `node tools/build.mjs --target safari` first");
}
const manifest = JSON.parse(readFileSync(path.join(DIST, "manifest.json"), "utf8"));
mkdirSync(OUT, { recursive: true });

const log = [];
const provider = providerServer(log);
const proxy = proxyServer(provider);
await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
const port = proxy.address().port;
const origin = `http://searchxxt.safari.test`;
const results = [];
const shots = [];

const browser = await webkit.launch({ proxy: { server: `http://127.0.0.1:${port}` } });
console.log(`WebKit ${browser.version()}`);

async function openPage({ viewport, scale = 1, touch = false, flavour, file, hash = "", settings = SETTINGS, colorScheme = "light" }) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: scale,
    hasTouch: touch,
    isMobile: touch,
    ignoreHTTPSErrors: true,
    colorScheme,
  });
  await context.addInitScript(browserStub, { manifest, settings, selection: SELECTION, flavour });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // The fixture's favicon host answers 404 on purpose (an offline favicon);
    // the panel then shows its own placeholder.
    if (message.type() === "error" && !message.location().url.startsWith("https://www.eia.gov/")) {
      errors.push(`${message.text()} (${message.location().url})`);
    }
  });
  await page.goto(`${origin}/${file}${hash}`);
  return { context, page, errors };
}

async function shoot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await settle(page);
  await page.screenshot({ path: file, scale: "device" });
  shots.push(file);
  return file;
}

/** Asks the prefilled question by touch or click and waits for the cited answer. */
async function askAndStream(page, { touch, name }) {
  const started = Date.now();
  if (touch) await page.tap("#ask");
  else await page.click("#ask");
  await page.waitForFunction(() => document.querySelector("#answer")?.textContent.includes("Grid-scale batteries"), null, { timeout: 15000 });
  const mid = await page.evaluate(() => ({
    busy: document.querySelector("#answer").getAttribute("aria-busy"),
    stopVisible: !document.querySelector("#stop").hidden,
    chars: document.querySelector("#answer").textContent.length,
  }));
  const midShot = name ? await shoot(page, `${name}-streaming`) : null;
  await page.waitForFunction(() => document.querySelectorAll("#sources li").length === 2, null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector("#answer").getAttribute("aria-busy") === "false", null, { timeout: 15000 });
  const done = await page.evaluate(() => ({
    chars: document.querySelector("#answer").textContent.length,
    citations: [...document.querySelectorAll("#answer .citation")].map((element) => element.textContent),
    citationLinks: [...document.querySelectorAll("#answer a.citation")].map((element) => element.getAttribute("href")),
    sources: [...document.querySelectorAll("#sources li .source-title")].map((element) => element.textContent),
    question: document.querySelector("#question").textContent,
    error: document.querySelector("#error").hidden ? null : document.querySelector("#error-message").textContent,
  }));
  return { mid, midShot, done, ms: Date.now() - started };
}

try {
  // ---------------------------------------------------------------- iPhone sheet, 375 px, touch
  {
    const { context, page, errors } = await openPage({
      viewport: { width: 375, height: 667 },
      scale: 2,
      touch: true,
      flavour: "ios",
      file: "src/sidepanel.html",
    });
    await page.waitForFunction(() => document.querySelector("#query")?.disabled === false);
    await page.waitForFunction((text) => document.querySelector("#query").value === text, SELECTION, { timeout: 5000 }).catch(() => {});
    const before = await page.evaluate(layoutProbe);
    const prefill = await page.evaluate(() => ({
      value: document.querySelector("#query").value,
      how: document.querySelector("#empty-how").textContent,
      calls: window.__stubCalls,
    }));
    check(results, "375px: page is the popup surface", before.surface === "popup", before.surface);
    check(results, "375px: touch device matches (pointer: coarse)", before.coarse, { coarse: before.coarse, fine: before.fine });
    check(results, "375px: no horizontal overflow before asking", !before.overflow, { viewport: before.viewport, scrollWidth: before.scrollWidth });
    check(results, "375px: selection from the active tab's top frame is prefilled", prefill.value === SELECTION, prefill.calls);
    check(results, "375px: empty state explains the toolbar flow (no context menu)", /open Search from the toolbar/.test(prefill.how), prefill.how);
    const small = before.targets.filter((target) => target.height < 44);
    check(results, "375px: every visible control is at least 44 px tall", small.length === 0, small);
    const fontSize = await page.$eval("#query", (element) => getComputedStyle(element).fontSize);
    check(results, "375px: ask bar font is 16 px (no iOS focus zoom)", fontSize === "16px", fontSize);
    await shoot(page, "iphone-375-prefilled");
    const run = await askAndStream(page, { touch: true, name: "iphone-375" });
    check(results, "375px: answer was visible while the stream was still open", run.mid.busy === "true" && run.mid.stopVisible, run.mid);
    check(results, "375px: completed answer grew after the first paint", run.done.chars > run.mid.chars, { mid: run.mid.chars, done: run.done.chars });
    check(results, "375px: numbered citations rendered", run.done.citations.length >= 2, run.done.citations);
    check(results, "375px: sources listed", run.done.sources.length === 2, run.done.sources);
    check(results, "375px: no error notice", run.done.error === null, run.done.error);
    const after = await page.evaluate(layoutProbe);
    check(results, "375px: no horizontal overflow with the answer", !after.overflow, { viewport: after.viewport, scrollWidth: after.scrollWidth });
    await shoot(page, "iphone-375-answer");
    if (run.done.citationLinks.length > 0) {
      await page.tap("#answer a.citation");
      const hash = await page.evaluate(() => location.hash);
      check(results, "375px: tapping a citation jumps to its source", /^#source-\d+$/.test(hash), hash);
    }
    check(results, "375px: no page errors", errors.length === 0, errors);
    await context.close();
  }

  // ---------------------------------------------------------------- options page, 375 px, touch
  {
    const { context, page, errors } = await openPage({
      viewport: { width: 375, height: 667 },
      scale: 2,
      touch: true,
      flavour: "ios",
      file: "src/options.html",
    });
    await page.waitForFunction(() => document.querySelectorAll(".provider-card").length === 3);
    const probe = await page.evaluate(layoutProbe);
    check(results, "options 375px: no horizontal overflow", !probe.overflow, { viewport: probe.viewport, scrollWidth: probe.scrollWidth });
    const small = probe.targets.filter((target) => target.height < 44);
    check(results, "options 375px: fields and buttons are at least 44 px tall", small.length === 0, small);
    await shoot(page, "options-375");
    check(results, "options 375px: no page errors", errors.length === 0, errors);
    await context.close();
  }

  // ---------------------------------------------------------------- macOS popover (pointer: fine)
  {
    const { context, page, errors } = await openPage({
      viewport: { width: 420, height: 640 },
      scale: 2,
      flavour: "mac",
      file: "src/sidepanel.html",
    });
    await page.waitForFunction(() => document.querySelector("#query")?.disabled === false);
    const probe = await page.evaluate(layoutProbe);
    check(results, "popover: fixed 420 px body under (pointer: fine)", probe.fine && probe.bodyWidth === 420, probe);
    const how = await page.$eval("#empty-how", (element) => element.textContent);
    check(results, "popover (mac, menus present): context-menu copy kept", /context menu/.test(how), how);
    await page.fill("#query", "");
    await page.fill("#query", SELECTION);
    const run = await askAndStream(page, { touch: false, name: null });
    check(results, "popover: cited answer streamed", run.done.citations.length >= 2 && run.done.sources.length === 2, run.done);
    await shoot(page, "mac-popover-420");
    check(results, "popover: no page errors", errors.length === 0, errors);
    await context.close();
  }

  // ---------------------------------------------------------------- 1280 px: panel in a tab, options
  {
    const { context, page, errors } = await openPage({
      viewport: { width: 1280, height: 800 },
      flavour: "mac",
      file: "src/sidepanel.html",
      hash: "#tab",
    });
    await page.waitForFunction(() => document.querySelector("#query")?.disabled === false);
    const probe = await page.evaluate(layoutProbe);
    check(results, "1280px tab: not laid out as the popup", probe.surface === null && !probe.overflow, probe);
    await page.fill("#query", SELECTION);
    const run = await askAndStream(page, { touch: false, name: null });
    check(results, "1280px tab: cited answer streamed", run.done.citations.length >= 2 && run.done.sources.length === 2, run.done.citations);
    await shoot(page, "tab-1280");
    check(results, "1280px tab: no page errors", errors.length === 0, errors);
    await context.close();

    const options = await openPage({ viewport: { width: 1280, height: 800 }, flavour: "mac", file: "src/options.html" });
    await options.page.waitForFunction(() => document.querySelectorAll(".provider-card").length === 3);
    const optionsProbe = await options.page.evaluate(layoutProbe);
    check(results, "options 1280px: no horizontal overflow", !optionsProbe.overflow, optionsProbe.scrollWidth);
    await shoot(options.page, "options-1280");
    check(results, "options 1280px: no page errors", options.errors.length === 0, options.errors);
    await options.context.close();
  }

  // ---------------------------------------------------------------- App Store screenshots
  if (STORE_MODE) {
    mkdirSync(STORE_DIR, { recursive: true });
    const storeShot = async (page, name, width, height) => {
      const raw = path.join(SCRATCH, `${name}-raw.png`);
      // No text caret in a store image.
      await page.evaluate(() => document.activeElement?.blur());
      await settle(page);
      await page.screenshot({ path: raw, scale: "device" });
      const file = path.join(STORE_DIR, `${name}.png`);
      writeFileSync(file, flattenPng(readFileSync(raw)));
      const size = pngSize(readFileSync(file));
      if (size.width !== width || size.height !== height || pngHasAlpha(readFileSync(file))) {
        throw new Error(`${file} is ${size.width}x${size.height}${pngHasAlpha(readFileSync(file)) ? " with alpha" : ""}, expected opaque ${width}x${height}`);
      }
      console.log(`store: ${path.relative(REPO, file)} ${width}x${height}`);
    };

    // iPhone 6.3-inch: 402 x 874 points at 3x = 1206 x 2622. The popup as the sheet shows it.
    for (const scheme of ["light", "dark"]) {
      const { context, page } = await openPage({
        viewport: { width: 402, height: 874 },
        scale: 3,
        touch: true,
        flavour: "ios",
        file: "src/sidepanel.html",
        colorScheme: scheme,
      });
      await page.waitForFunction((text) => document.querySelector("#query")?.value === text, SELECTION);
      await askAndStream(page, { touch: true, name: null });
      await page.evaluate(() => window.scrollTo(0, 0));
      await storeShot(page, `iphone-answer-${scheme}-1206x2622`, 1206, 2622);
      await context.close();
    }
    {
      const { context, page } = await openPage({
        viewport: { width: 402, height: 874 },
        scale: 3,
        touch: true,
        flavour: "ios",
        file: "src/options.html",
      });
      await page.waitForFunction(() => document.querySelectorAll(".provider-card").length === 3);
      await storeShot(page, "iphone-options-1206x2622", 1206, 2622);
      await context.close();
    }

    // The popover as iPadOS and macOS show it (420 px wide, pointer: fine),
    // captured at 2x and placed unmodified on a plain canvas with the copy.
    const popover = path.join(SCRATCH, "popover-420x700@2x.png");
    {
      const { context, page } = await openPage({ viewport: { width: 420, height: 700 }, scale: 2, flavour: "mac", file: "src/sidepanel.html" });
      await page.waitForFunction(() => document.querySelector("#query")?.disabled === false);
      await page.fill("#query", SELECTION);
      await askAndStream(page, { touch: false, name: null });
      await page.evaluate(() => document.activeElement?.blur());
      await settle(page);
      await page.screenshot({ path: popover, scale: "device" });
      await context.close();
    }
    const canvasShot = async ({ name, width, height, layout }) => {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light" });
      const page = await context.newPage();
      await page.setContent(canvasHtml({ width, height, layout }));
      await settle(page);
      const slot = await page.$eval(".slot", (element) => {
        const box = element.getBoundingClientRect();
        return { x: Math.round(box.x), y: Math.round(box.y) };
      });
      const raw = path.join(SCRATCH, `${name}-canvas.png`);
      await page.screenshot({ path: raw, scale: "device" });
      await context.close();
      const file = path.join(STORE_DIR, `${name}.png`);
      writeFileSync(file, flattenPng(pasteInto(readFileSync(raw), readFileSync(popover), slot.x * 2, slot.y * 2)));
      const size = pngSize(readFileSync(file));
      if (size.width !== width * 2 || size.height !== height * 2 || pngHasAlpha(readFileSync(file))) {
        throw new Error(`${file} is not an opaque ${width * 2}x${height * 2} PNG`);
      }
      console.log(`store: ${path.relative(REPO, file)} ${size.width}x${size.height}`);
    };

    // iPad 13-inch: 1032 x 1376 points at 2x = 2064 x 2752.
    await canvasShot({ name: "ipad-answer-2064x2752", width: 1032, height: 1376, layout: "portrait" });
    {
      const { context, page } = await openPage({
        viewport: { width: 1032, height: 1376 },
        scale: 2,
        touch: true,
        flavour: "ios",
        file: "src/options.html",
      });
      await page.waitForFunction(() => document.querySelectorAll(".provider-card").length === 3);
      await storeShot(page, "ipad-options-2064x2752", 2064, 2752);
      await context.close();
    }

    // Mac: 1440 x 900 points at 2x = 2880 x 1800: the popover on a canvas, and
    // the options page as Safari's tab shows it.
    await canvasShot({ name: "mac-answer-2880x1800", width: 1440, height: 900, layout: "landscape" });
    {
      const { context, page } = await openPage({ viewport: { width: 1440, height: 900 }, scale: 2, flavour: "mac", file: "src/options.html" });
      await page.waitForFunction(() => document.querySelectorAll(".provider-card").length === 3);
      await storeShot(page, "mac-options-2880x1800", 2880, 1800);
      await context.close();
    }
  }
} finally {
  await browser.close();
  proxy.close();
}

const report = {
  engine: `WebKit ${browser.version()} (Playwright)`,
  dist: path.relative(REPO, DIST),
  manifestVersion: manifest.version,
  chunkDelayMs: CHUNK_DELAY_MS,
  results,
  providerLog: log,
  screenshots: shots,
};
writeFileSync(path.join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} checks passed; report ${path.join(OUT, "report.json")}`);
if (failed.length > 0) process.exitCode = 1;
