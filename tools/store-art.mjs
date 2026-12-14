// Store marketing imagery, drawn with the extension's own design system.
//
//   export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
//   TMPDIR=/fast/scratch/<lane>/tmp node tools/store-art.mjs [--panel raw-panel.png] [--out store]
//
// Renders the 440x280 small tile always, and the 1400x560 marquee and the 1280x800 side panel
// composition when a raw side panel capture is given. tools/capture-store.mjs captures the real
// panel and options page and calls renderStoreArt itself, which also composes the two 1280x800
// options screenshots (light, and dark chosen in the page). The 300x300 Edge logo is not drawn here; it is
// rendered from store/brand/mark.svg by tools/icons.mjs like every other icon.
//
// Every template links the real src/ui/base.css and the bundled JetBrains Mono NL Nerd Font
// Mono, served from the worktree on a private origin that Playwright answers itself, so the
// imagery uses the same tokens, type scale, mark and lock-up as the pages. A render fails when
// a font face it uses did not load, when an image did not decode, or when the output PNG is not
// exactly the size a store asks for.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pngSize } from "./png.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const SRC = path.join(REPO, "src");
const ORIGIN = "https://store-art.search.invalid";

/** Every image this module can draw: file name under the store directory and exact size. */
export const ART = {
  smallTile: { file: "promo/small-tile-440x280.png", width: 440, height: 280 },
  marquee: { file: "promo/marquee-1400x560.png", width: 1400, height: 560 },
  sidepanel: { file: "screenshots/sidepanel-1280x800.png", width: 1280, height: 800 },
  optionsLight: { file: "screenshots/options-light-1280x800.png", width: 1280, height: 800 },
  optionsDark: { file: "screenshots/options-dark-1280x800.png", width: 1280, height: 800 },
};

/** Width of the options page capture placed in the options screenshots, and its visible height. */
export const OPTIONS_FRAME = { width: 640, height: 752 };

/** The lock-up from src/ui/base.css: the mark and the lowercase name. */
const WORDMARK = `<span class="wordmark"><svg class="mark" viewBox="0 0 64 64" aria-hidden="true">
<circle class="mark-disc" cx="32" cy="32" r="32"/><circle class="mark-glyph" cx="29.6" cy="29.6" r="11"/>
<path class="mark-glyph" d="M37.4 37.4l8 8"/></svg><span class="wordmark-text">search</span></span>`;

const PROVIDERS = ["Exa", "Parallel", "Brave Search"];

/**
 * Shared marketing layer on top of base.css. Tokens and scale steps only, like the pages:
 * flat surfaces, hairlines, one accent, ink for emphasis, nothing decorative.
 */
const ART_CSS = `
  html, body { margin: 0; overflow: hidden; }
  body { width: var(--w); height: var(--h); }
  .muted { color: var(--text-muted); }
  .subtle { color: var(--text-subtle); }
  .points { display: grid; gap: var(--s-4); margin: 0; padding: 0; list-style: none; }
  .points li { display: grid; grid-template-columns: auto 1fr; gap: var(--s-3); align-items: baseline; }
  .points .citation { margin: 0; }
  .providers { display: flex; flex-wrap: wrap; gap: var(--s-2); margin: 0; padding: 0; list-style: none; }
  .providers li {
    display: inline-flex; align-items: center; gap: var(--s-2);
    padding: var(--s-1) var(--s-3) var(--s-1) var(--s-1);
    border: 1px solid var(--border); border-radius: var(--r-pill); background: var(--surface-raised);
    color: var(--text); font-size: var(--fs-small); line-height: var(--lh-small);
  }
  .providers .provider-mark { --size: 22px; }
`;

function page({ width, height, css, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/ui/base.css">
<style>
:root { --w: ${width}px; --h: ${height}px; }
${ART_CSS}
${css}
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function providerList() {
  return `<ul class="providers" aria-label="Providers">${PROVIDERS.map(
    (name) => `<li><span class="provider-mark" aria-hidden="true">${name[0]}</span>${name}</li>`,
  ).join("")}</ul>`;
}

/** 440x280 small promotional tile (Chrome and Edge). */
export function smallTileHtml() {
  const { width, height } = ART.smallTile;
  return page({
    width,
    height,
    css: `
      body {
        display: grid; align-content: center; justify-items: center; gap: var(--s-4);
        padding: var(--s-6); text-align: center;
      }
      .wordmark { font-size: 56px; }
      .tagline { max-width: 340px; font-size: var(--fs-body-lg); line-height: var(--lh-body-lg); }
      .providers { justify-content: center; margin-top: var(--s-2); }
    `,
    body: `
      ${WORDMARK}
      <p class="tagline muted">Cited answers from the live web, beside the page you&rsquo;re reading.</p>
      ${providerList()}
    `,
  });
}

/** 1400x560 marquee (Chrome) and large promotional tile (Edge). */
export function marqueeHtml() {
  const { width, height } = ART.marquee;
  return page({
    width,
    height,
    css: `
      body { display: grid; grid-template-columns: minmax(0, 1fr) 520px; }
      .copy { display: flex; flex-direction: column; justify-content: center; gap: var(--s-6); padding: 0 var(--s-12) 0 96px; }
      .wordmark { font-size: 64px; }
      h1 { max-width: 640px; font-size: var(--fs-display); line-height: var(--lh-display); font-weight: 500; }
      .points { font-size: var(--fs-title); line-height: var(--lh-title); }
      .stage {
        position: relative; overflow: hidden;
        border-left: 1px solid var(--border); background: var(--surface-sunken);
      }
      .panel {
        position: absolute; top: var(--s-12); left: 60px; width: 400px;
        border: 1px solid var(--border); border-radius: var(--r-md); overflow: hidden;
        background: var(--bg);
      }
      .panel img { display: block; width: 400px; height: auto; }
    `,
    body: `
      <section class="copy">
        ${WORDMARK}
        <h1>Ask about what you&rsquo;re reading. Get an answer with its sources.</h1>
        <ol class="points">
          <li><span class="citation">1</span><span>Ask in the side panel, or highlight text and right-click.</span></li>
          <li><span class="citation">2</span><span>The answer streams in with numbered citations.</span></li>
          <li><span class="citation">3</span><span>Your own Exa, Parallel or Brave Search key, kept on your device.</span></li>
        </ol>
      </section>
      <section class="stage"><div class="panel"><img src="/panel.png" alt=""></div></section>
    `,
  });
}

/** 1280x800 store screenshot: marketing copy beside the real side panel, docked at the right. */
export function sidepanelCompositionHtml(panelWidth) {
  const { width, height } = ART.sidepanel;
  return page({
    width,
    height,
    css: `
      body { display: grid; grid-template-columns: minmax(0, 1fr) ${panelWidth}px; }
      .copy {
        display: flex; flex-direction: column; justify-content: center; gap: var(--s-8);
        padding: 0 var(--s-12) 0 88px;
      }
      .wordmark { font-size: 44px; }
      h1 { max-width: 600px; font-size: var(--fs-display); line-height: var(--lh-display); font-weight: 500; }
      .lede { max-width: 600px; margin-top: var(--s-3); font-size: var(--fs-title); line-height: var(--lh-title); }
      .points { max-width: 600px; font-size: var(--fs-title); line-height: var(--lh-title); }
      .note { font-size: var(--fs-body); line-height: var(--lh-body); }
      .stage { border-left: 1px solid var(--border); }
      .stage img { display: block; width: ${panelWidth}px; height: ${height}px; }
    `,
    body: `
      <section class="copy">
        ${WORDMARK}
        <div>
          <h1>Ask about what you&rsquo;re reading.</h1>
          <p class="lede muted">Search streams an answer with numbered citations into the side panel, beside the page you&rsquo;re on.</p>
        </div>
        <ol class="points">
          <li><span class="citation">1</span><span>Ask in the panel, or highlight text and choose Search from the menu.</span></li>
          <li><span class="citation">2</span><span>Follow a citation to its source; every source is listed below the answer.</span></li>
          <li><span class="citation">3</span><span>Bring your own Exa, Parallel or Brave Search key.</span></li>
        </ol>
        <p class="note subtle">Keys stay on your device. Questions go straight to the provider you choose.</p>
      </section>
      <section class="stage"><img src="/panel.png" alt="Search side panel showing an answer with citations and sources"></section>
    `,
  });
}

const OPTIONS_COPY = {
  light: {
    heading: "Your key, your provider.",
    lede: "Add a key for Exa, Parallel or Brave Search. Search checks it with the provider, then keeps it in this browser.",
    points: [
      "A key is saved only after the provider accepts it.",
      "Keys are sent only to the provider they belong to.",
      "Choose the default provider for new searches and the menu.",
    ],
  },
  dark: {
    heading: "Light, dark, or your system\u2019s setting.",
    lede: "Choose the appearance in Settings. The side panel follows at once.",
    points: [
      "System, Light or Dark, kept on this device.",
      "Set how much text a highlight needs before Search is offered.",
      "The same type and colours as the Search app.",
    ],
  },
};

/**
 * 1280x800 store screenshot: listing copy beside the real options page. The page capture sits
 * in a hairline frame on a sunken stage and runs off the bottom edge, like a window.
 */
export function optionsCompositionHtml(theme) {
  const { width, height } = ART.optionsLight;
  const copy = OPTIONS_COPY[theme];
  return page({
    width,
    height,
    css: `
      body { display: grid; grid-template-columns: minmax(0, 1fr) ${OPTIONS_FRAME.width + 96}px; }
      .copy {
        display: flex; flex-direction: column; justify-content: center; gap: var(--s-8);
        padding: 0 var(--s-10) 0 72px;
      }
      .wordmark { font-size: 40px; }
      h1 { font-size: var(--fs-display); line-height: var(--lh-display); font-weight: 500; }
      .lede { margin-top: var(--s-3); font-size: var(--fs-title); line-height: var(--lh-title); }
      .points { font-size: var(--fs-body-lg); line-height: var(--lh-body-lg); }
      .stage { position: relative; overflow: hidden; border-left: 1px solid var(--border); background: var(--surface-sunken); }
      .frame {
        position: absolute; top: var(--s-12); left: var(--s-12); width: ${OPTIONS_FRAME.width + 2}px;
        border: 1px solid var(--border); border-bottom: 0; border-radius: var(--r-md) var(--r-md) 0 0;
        overflow: hidden; background: var(--bg);
      }
      .frame img { display: block; width: ${OPTIONS_FRAME.width}px; height: ${OPTIONS_FRAME.height}px; }
    `,
    body: `
      <section class="copy">
        ${WORDMARK}
        <div>
          <h1>${copy.heading}</h1>
          <p class="lede muted">${copy.lede}</p>
        </div>
        <ol class="points">
          ${copy.points.map((text, index) => `<li><span class="citation">${index + 1}</span><span>${text}</span></li>`).join("\n          ")}
        </ol>
      </section>
      <section class="stage"><div class="frame"><img src="/options.png" alt="Search settings page"></div></section>
    `,
  });
}

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".html": "text/html; charset=utf-8",
};

/**
 * Renders one template to an exact-size PNG in a new page of [context]. `/ui/…` and `/fonts/…`
 * are answered from src/, other paths from [images] (`{ "/panel.png": file }`); nothing reaches
 * the network.
 */
export async function renderArt(context, { html, width, height, file, images = {}, colorScheme = "light" }) {
  const page = await context.newPage();
  try {
    await page.route(`${ORIGIN}/**`, async (route) => {
      const { pathname } = new URL(route.request().url());
      let body = null;
      if (pathname === "/index.html") body = Buffer.from(html, "utf8");
      else if (Object.hasOwn(images, pathname)) body = readFileSync(images[pathname]);
      else if (/^\/(ui|fonts)\/[\w.-]+$/.test(pathname) && existsSync(path.join(SRC, pathname))) {
        body = readFileSync(path.join(SRC, pathname));
      }
      if (body === null) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      await route.fulfill({ status: 200, contentType: CONTENT_TYPES[path.extname(pathname)], body });
    });
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.goto(`${ORIGIN}/index.html`, { waitUntil: "load" });
    const problem = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const family = "JetBrainsMonoNL Nerd Font Mono";
      const faces = [...document.fonts].filter((face) => face.family.replace(/"/g, "") === family);
      if (!faces.some((face) => face.status === "loaded")) return `${family} did not load`;
      const failed = faces.filter((face) => face.status === "error").map((face) => face.weight);
      if (failed.length > 0) return `${family} weight(s) ${failed.join(", ")} failed to load`;
      const broken = [...document.images].filter((image) => !image.complete || image.naturalWidth === 0);
      if (broken.length > 0) return `${broken.length} image(s) did not decode`;
      if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) {
        return "content overflows the canvas";
      }
      return null;
    });
    if (problem) throw new Error(`${path.basename(file)}: ${problem}`);
    mkdirSync(path.dirname(file), { recursive: true });
    await page.screenshot({ path: file, scale: "css" });
  } finally {
    await page.close();
  }
  const size = pngSize(readFileSync(file));
  if (size.width !== width || size.height !== height) {
    throw new Error(`${file} is ${size.width}x${size.height}, expected ${width}x${height}`);
  }
  return file;
}

/**
 * Draws the marketing images into [storeDir]: the small tile always, the marquee and side panel
 * composition with [panelPng], and each options composition with its raw capture
 * ([optionsLightPng], [optionsDarkPng], OPTIONS_FRAME sized). Returns the files written.
 */
export async function renderStoreArt(
  context,
  { storeDir, panelPng = null, panelWidth = 400, optionsLightPng = null, optionsDarkPng = null },
) {
  const jobs = [{ ...ART.smallTile, html: smallTileHtml() }];
  if (panelPng) {
    const images = { "/panel.png": panelPng };
    jobs.push({ ...ART.marquee, html: marqueeHtml(), images });
    jobs.push({ ...ART.sidepanel, html: sidepanelCompositionHtml(panelWidth), images });
  }
  if (optionsLightPng) {
    jobs.push({ ...ART.optionsLight, html: optionsCompositionHtml("light"), images: { "/options.png": optionsLightPng } });
  }
  if (optionsDarkPng) {
    jobs.push({
      ...ART.optionsDark,
      html: optionsCompositionHtml("dark"),
      images: { "/options.png": optionsDarkPng },
      colorScheme: "dark",
    });
  }
  const written = [];
  for (const job of jobs) {
    const file = path.join(storeDir, job.file);
    await renderArt(context, { ...job, file });
    console.log(`${file}  ${job.width}x${job.height}`);
    written.push(file);
  }
  return written;
}

export async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    return await import(pathToFileURL(path.join(globalRoot, "playwright", "index.mjs")).href);
  }
}

async function main(argv) {
  let panelPng = null;
  let storeDir = path.join(REPO, "store");
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--panel") panelPng = path.resolve(argv[++index]);
    else if (argv[index] === "--out") storeDir = path.resolve(argv[++index]);
    else {
      console.log("Usage: node tools/store-art.mjs [--panel raw-panel.png] [--out store]");
      return;
    }
  }
  let panelWidth = 400;
  if (panelPng) {
    const size = pngSize(readFileSync(panelPng));
    if (size.height !== ART.sidepanel.height) throw new Error(`--panel must be ${ART.sidepanel.height} px tall`);
    panelWidth = size.width;
  }
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    await renderStoreArt(context, { storeDir, panelPng, panelWidth });
  } finally {
    await browser.close();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`store art failed: ${error.message}`);
    process.exitCode = 1;
  });
}
