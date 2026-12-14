import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { build, makeZip } from "../tools/build.mjs";
import { encodePng } from "../tools/png.mjs";
import { writeBundles } from "../tools/package.mjs";
import { loadListing } from "../tools/store-listing.mjs";
import { validateDist, validatePackageBytes } from "../tools/validate-packages.mjs";

const NAME = "Search — cited answers";
const DESCRIPTION =
  "Ask a question or highlight text to get a streamed answer with numbered citations from Exa, Parallel or Brave, using your own key.";
const VERSION = "0.2.0";
const OFL = Buffer.from(
  "This Font Software is licensed under the SIL Open Font License, Version 1.1.\n\nSIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n",
);
const FONT = Buffer.from("wOF2-fixture");

function png(size) {
  const rgba = Buffer.alloc(size * size * 4);
  for (let index = 0; index < size * size; index += 1) {
    rgba[index * 4] = 79;
    rgba[index * 4 + 1] = 70;
    rgba[index * 4 + 2] = 229;
    rgba[index * 4 + 3] = 255;
  }
  return encodePng({ width: size, height: size, rgba });
}

function chromeManifest() {
  return {
    manifest_version: 3,
    name: NAME,
    version: VERSION,
    description: DESCRIPTION,
    minimum_chrome_version: "116",
    permissions: ["storage", "sidePanel"],
    host_permissions: ["https://api.exa.ai/*"],
    background: { service_worker: "src/background.js", type: "module" },
    action: {
      default_icon: { 16: "icons/icon16.png", 48: "icons/icon48.png", 128: "icons/icon128.png" },
    },
    options_ui: { page: "src/options.html", open_in_tab: true },
    side_panel: { default_path: "src/sidepanel.html" },
    content_scripts: [{ matches: ["http://*/*", "https://*/*"], js: ["src/content/selection.js"] }],
    icons: { 16: "icons/icon16.png", 48: "icons/icon48.png", 128: "icons/icon128.png" },
  };
}

function firefoxManifest() {
  const manifest = chromeManifest();
  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;
  manifest.permissions = ["storage"];
  manifest.background = { scripts: ["src/background.js"], type: "module" };
  manifest.sidebar_action = {
    default_panel: "src/sidepanel.html",
    default_icon: { 16: "icons/icon16.png", 32: "icons/icon32.png", 48: "icons/icon48.png" },
  };
  manifest.browser_specific_settings = {
    gecko: {
      id: "search@searchxxt",
      strict_min_version: "140.0",
      data_collection_permissions: {
        required: ["authenticationInfo", "searchTerms", "websiteContent"],
      },
    },
    gecko_android: { strict_min_version: "142.0" },
  };
  return manifest;
}

function filesFor(manifest) {
  const files = {
    "manifest.json": Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    "src/background.js": Buffer.from("export {};\n"),
    "src/options.html": Buffer.from(page("Options", "options")),
    "src/options.css": Buffer.from(".page { color: var(--text); }\n"),
    "src/options.js": Buffer.from('import { load } from "./lib/storage.js";\nload();\n'),
    "src/sidepanel.html": Buffer.from(page("Search", "sidepanel")),
    "src/sidepanel.css": Buffer.from(".panel { color: var(--text); }\n"),
    "src/sidepanel.js": Buffer.from('import { load } from "./lib/storage.js";\nload();\n'),
    "src/lib/storage.js": Buffer.from("export function load() {}\n"),
    "src/ui/theme.js": Buffer.from("(() => {})();\n"),
    "src/ui/base.css": Buffer.from(
      '@font-face { font-family: "Mono"; src: url("../fonts/Mono-Regular.woff2") format("woff2"); }\n',
    ),
    "src/fonts/Mono-Regular.woff2": FONT,
    "src/fonts/OFL.txt": OFL,
    "src/content/selection.js": Buffer.from("export {};\n"),
    "icons/icon16.png": png(16),
    "icons/icon32.png": png(32),
    "icons/icon48.png": png(48),
    "icons/icon128.png": png(128),
  };
  return files;
}

/** A page that loads the shared foundation the way the real pages do. */
function page(title, name) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<script src="ui/theme.js"></script>
<link rel="stylesheet" href="ui/base.css">
<link rel="stylesheet" href="${name}.css">
<!-- <link rel="stylesheet" href="commented-out.css"> -->
</head><body><script type="module" src="${name}.js"></script></body></html>
`;
}

function zipOf(files) {
  return makeZip(Object.entries(files).map(([name, data]) => ({ name, data })));
}

function listingFixture() {
  return {
    version: VERSION,
    stores: {
      chrome: { name: NAME, shortDescription: DESCRIPTION },
      edge: { name: NAME, shortDescription: DESCRIPTION },
      firefox: {
        name: NAME,
        shortDescription: "Ask a question or highlight text and get a cited answer.",
        dataCollection: { required: ["authenticationInfo", "searchTerms", "websiteContent"] },
      },
    },
    permissions: [
      { permission: "storage", appliesTo: ["chrome", "edge", "firefox"] },
      { permission: "sidePanel", appliesTo: ["chrome", "edge"] },
      { permission: "https://api.exa.ai/*", appliesTo: ["chrome", "edge", "firefox"] },
    ],
  };
}

function validate(files, { target = "chrome", version = VERSION, listing = listingFixture() } = {}) {
  return validatePackageBytes({ target, buffer: zipOf(files), packageVersion: version, listing });
}

test("accepts a well-formed Chrome package", () => {
  const result = validate(filesFor(chromeManifest()));
  assert.deepEqual(result.errors, []);
});

test("accepts a well-formed Firefox package", () => {
  const result = validate(filesFor(firefoxManifest()), { target: "firefox" });
  assert.deepEqual(result.errors, []);
});

test("catches a manifest that points at a missing file", () => {
  const files = filesFor(chromeManifest());
  delete files["src/background.js"];
  const result = validate(files);
  assert.ok(
    result.errors.some((error) => error.includes("manifest references a file that is not packaged: src/background.js")),
    result.errors.join("\n"),
  );
});

test("catches an icon whose pixels do not match the declared size", () => {
  const files = filesFor(chromeManifest());
  files["icons/icon128.png"] = png(48);
  const result = validate(files);
  assert.ok(
    result.errors.some((error) => error.includes("icons/icon128.png") && error.includes("declares 128")),
    result.errors.join("\n"),
  );
});

test("catches a package version that differs from package.json", () => {
  const result = validate(filesFor(chromeManifest()), { version: "0.3.0" });
  assert.ok(
    result.errors.some((error) => error.includes("manifest version 0.2.0 != package.json version 0.3.0")),
    result.errors.join("\n"),
  );
});

test("refuses fonts shipped without their OFL licence", () => {
  const files = filesFor(chromeManifest());
  delete files["src/fonts/OFL.txt"];
  const result = validate(files);
  assert.ok(
    result.errors.some((error) => error.includes("ship without their licence src/fonts/OFL.txt")),
    result.errors.join("\n"),
  );
});

test("refuses an OFL.txt that is not the licence", () => {
  const files = filesFor(chromeManifest());
  files["src/fonts/OFL.txt"] = Buffer.from("TODO\n");
  const result = validate(files);
  assert.ok(result.errors.some((error) => error.includes("does not contain the SIL Open Font License")));
});

test("refuses a stylesheet that points at a font the package lacks", () => {
  const files = filesFor(chromeManifest());
  delete files["src/fonts/Mono-Regular.woff2"];
  const result = validate(files);
  assert.ok(
    result.errors.some((error) =>
      error.includes("src/ui/base.css references a url() that is not packaged: src/fonts/Mono-Regular.woff2"),
    ),
    result.errors.join("\n"),
  );
  // With no font left, the licence on its own is fine.
  assert.ok(!result.errors.some((error) => error.includes("licence")));
});

test("refuses a page whose script or stylesheet is not packaged", () => {
  const files = filesFor(chromeManifest());
  delete files["src/ui/theme.js"];
  delete files["src/sidepanel.css"];
  const result = validate(files);
  for (const expected of [
    "src/options.html references a script that is not packaged: src/ui/theme.js",
    "src/sidepanel.html references a script that is not packaged: src/ui/theme.js",
    "src/sidepanel.html references a stylesheet that is not packaged: src/sidepanel.css",
  ]) {
    assert.ok(result.errors.includes(`chrome: ${expected}`), `${expected}\n${result.errors.join("\n")}`);
  }
  assert.ok(!result.errors.some((error) => error.includes("commented-out.css")));
});

test("refuses a module import of a file that is not packaged", () => {
  const files = filesFor(chromeManifest());
  delete files["src/lib/storage.js"];
  const result = validate(files);
  assert.ok(
    result.errors.some((error) => error.includes("src/options.js references a module that is not packaged: src/lib/storage.js")),
    result.errors.join("\n"),
  );
});

test("refuses remote stylesheets, scripts and fonts", () => {
  const files = filesFor(chromeManifest());
  files["src/options.html"] = Buffer.from(
    '<!doctype html><link rel="stylesheet" href="https://fonts.example.com/a.css"><script src="//cdn.example.com/x.js"></script>',
  );
  files["src/ui/base.css"] = Buffer.from('@font-face { src: url(https://fonts.example.com/m.woff2); }\n');
  delete files["src/fonts/Mono-Regular.woff2"];
  delete files["src/fonts/OFL.txt"];
  const result = validate(files);
  assert.equal(result.errors.filter((error) => error.includes("loads a remote")).length, 3, result.errors.join("\n"));
});

test("refuses colour literals and other typefaces in page stylesheets", () => {
  const files = filesFor(chromeManifest());
  files["src/options.css"] = Buffer.from(
    [
      "/* #fff in a comment is fine, so is red */",
      ".page { color: var(--text); background: var(--bg); }",
      ".a { color: #1f40ed; }",
      ".b { border: 1px solid rgb(0 0 0 / 0.1); }",
      ".c { box-shadow: 0 0 0 1px hsl(220 50% 50%); }",
      ".d { outline-color: White; }",
      ".e { font-family: system-ui, sans-serif; }",
      ".f { font: 500 12px/1 Arial; }",
      '.g::before { content: "black"; }',
      "@media (forced-colors: active) { .h { border: 1px solid CanvasText; color: currentColor; background: transparent; } }",
      ".i { font-family: var(--font); font: inherit; color: var(--green-ish, var(--accent)); }",
      "#add, .k:hover { color: var(--text); }",
    ].join("\n"),
  );
  const result = validate(files);
  const tokenErrors = result.errors.filter((error) => error.startsWith("chrome: src/options.css:"));
  assert.deepEqual(
    tokenErrors.map((error) => error.split(" ")[1]),
    ["src/options.css:3", "src/options.css:4", "src/options.css:5", "src/options.css:6", "src/options.css:7", "src/options.css:8"],
    tokenErrors.join("\n"),
  );
  assert.ok(tokenErrors.some((error) => error.includes('"#1f40ed"')));
  assert.ok(tokenErrors.some((error) => error.includes("use var(--font)")));
});

test("the token source itself may define colours and the typeface", () => {
  const files = filesFor(chromeManifest());
  files["src/ui/base.css"] = Buffer.from(
    ':root { --accent: #1f40ed; --font: "Mono", monospace; }\nbody { font-family: var(--font); }\n',
  );
  const result = validate(files);
  assert.ok(!result.errors.some((error) => error.includes("colour literal") || error.includes("font-family")), result.errors.join("\n"));
});

test("refuses references that climb out of the package", () => {
  const files = filesFor(chromeManifest());
  files["src/ui/base.css"] = Buffer.from('@import "../../../secret.css";\n');
  const result = validate(files);
  assert.ok(result.errors.some((error) => error.includes("outside the package")), result.errors.join("\n"));
});

test("catches a package version that differs from the listing", () => {
  const listing = listingFixture();
  listing.version = "0.1.0";
  const result = validate(filesFor(chromeManifest()), { listing });
  assert.ok(result.errors.some((error) => error.includes("listing version 0.1.0")));
});

test("rejects dotfiles, tooling and source maps inside a package", () => {
  const files = filesFor(chromeManifest());
  files[".env"] = Buffer.from("SECRET=1\n");
  files["tools/leak.mjs"] = Buffer.from("export {};\n");
  files["src/background.js.map"] = Buffer.from("{}");
  const result = validate(files);
  for (const name of [".env", "tools/leak.mjs", "src/background.js.map"]) {
    assert.ok(
      result.errors.some((error) => error.includes(name)),
      `${name}: ${result.errors.join("\n")}`,
    );
  }
});

test("rejects Chrome-only keys in the Firefox package", () => {
  const manifest = firefoxManifest();
  manifest.side_panel = { default_path: "src/sidepanel.html" };
  manifest.permissions.push("sidePanel");
  const result = validate(filesFor(manifest), { target: "firefox" });
  assert.ok(result.errors.some((error) => error.includes("side_panel is a Chrome-only key")));
  assert.ok(result.errors.some((error) => error.includes("sidePanel permission is Chrome-only")));
});

test("rejects Firefox keys in the Chrome package", () => {
  const manifest = chromeManifest();
  manifest.browser_specific_settings = { gecko: { id: "search@searchxxt" } };
  manifest.sidebar_action = { default_panel: "src/sidepanel.html" };
  const result = validate(filesFor(manifest));
  assert.ok(result.errors.some((error) => error.includes("browser_specific_settings is Firefox-only")));
  assert.ok(result.errors.some((error) => error.includes("sidebar_action is Firefox-only")));
});

test("requires a gecko id and a data-collection declaration for Firefox", () => {
  const manifest = firefoxManifest();
  delete manifest.browser_specific_settings;
  const result = validate(filesFor(manifest), { target: "firefox" });
  assert.ok(result.errors.some((error) => error.includes("browser_specific_settings.gecko is required")));
});

test("rejects an AMO declaration of none when data is transmitted", () => {
  const manifest = firefoxManifest();
  manifest.browser_specific_settings.gecko.data_collection_permissions.required = ["none"];
  const listing = listingFixture();
  listing.stores.firefox.dataCollection.required = ["none"];
  const result = validate(filesFor(manifest), { target: "firefox", listing });
  assert.ok(result.errors.some((error) => error.includes("must not be none")));
});

test("catches a missing permission justification", () => {
  const listing = listingFixture();
  listing.permissions = listing.permissions.filter((entry) => entry.permission !== "sidePanel");
  const result = validate(filesFor(chromeManifest()), { listing });
  assert.ok(result.errors.some((error) => error.includes("no listing justification for permission sidePanel")));
});

test("catches a store short description that drifted from the manifest", () => {
  const listing = listingFixture();
  listing.stores.chrome.shortDescription = "Something else.";
  const result = validate(filesFor(chromeManifest()), { listing });
  assert.ok(result.errors.some((error) => error.includes("store short description must equal the manifest description")));
});

test("the real build, bundles and listing validate end to end", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "search-validate-"));
  try {
    await build({ outDir: dir });
    const listing = loadListing();
    writeBundles(dir, listing);
    const result = validateDist({ distDir: dir, runWebExt: false, listing });
    assert.deepEqual(result.errors, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateDist reports a broken bundle listing", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "search-validate-broken-"));
  try {
    await build({ outDir: dir });
    const listing = loadListing();
    writeBundles(dir, listing);
    const file = path.join(dir, "submission", "chrome", "listing.json");
    const broken = JSON.parse(readFileSync(file, "utf8"));
    broken.fields.name = "Drifted";
    const { writeFileSync } = await import("node:fs");
    writeFileSync(file, `${JSON.stringify(broken, null, 2)}\n`);
    const result = validateDist({ distDir: dir, runWebExt: false, listing });
    assert.ok(result.errors.some((error) => error.includes("listing.json does not match store/listing.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
