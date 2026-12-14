// Validates the release: every zip is loadable, internally consistent, within
// each store's limits, and its listing copy fits the store's form.
//
//   node tools/validate-packages.mjs                # dist/
//   node tools/validate-packages.mjs --dir dist --json
//   node tools/validate-packages.mjs --no-web-ext   # skip the AMO linter
//
// Runs by `npm run release` and in CI. When `web-ext` is on PATH it lints the
// unpacked Firefox tree and fails on linter errors.

import { existsSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { manifestPaths } from "./build.mjs";
import { pngSize } from "./png.mjs";
import { readZip } from "./zip.mjs";
import { STORE_LIMITS, STORE_NAMES, bundleListing, loadListing, validateListing } from "./store-listing.mjs";
export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const packageVersion = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

const FORBIDDEN_PATHS = [
  { pattern: /^test\//, why: "test sources" },
  { pattern: /^tools\//, why: "release tooling" },
  { pattern: /^store\//, why: "store listing sources" },
  { pattern: /^node_modules\//, why: "node_modules" },
  { pattern: /^\.github\//, why: "CI configuration" },
  { pattern: /^dist\//, why: "previous build output" },
  { pattern: /__MACOSX\//, why: "macOS archive metadata" },
  { pattern: /\.map$/, why: "source map" },
  { pattern: /\.(crx|pem)$/, why: "signing artifact" },
];

/** True when a zip entry name must not appear in a store package. */
export function forbiddenEntry(name) {
  if (name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) {
    return "absolute or parent-relative path";
  }
  const base = name.split("/").pop();
  if (base.startsWith(".")) return "dotfile";
  for (const rule of FORBIDDEN_PATHS) {
    if (rule.pattern.test(name)) return rule.why;
  }
  if (name.endsWith("/")) return "directory entry";
  return null;
}

/** Declared icon paths in a manifest, with the pixel size each key promises. */
export function declaredIcons(manifest) {
  const icons = [];
  const addMap = (map, label) => {
    if (!map) return;
    if (typeof map === "string") {
      icons.push({ path: map, size: null, label });
      return;
    }
    for (const [size, file] of Object.entries(map)) {
      icons.push({ path: file, size: /^\d+$/.test(size) ? Number(size) : null, label: `${label}[${size}]` });
    }
  };
  addMap(manifest.icons, "icons");
  addMap(manifest.action?.default_icon, "action.default_icon");
  addMap(manifest.sidebar_action?.default_icon, "sidebar_action.default_icon");
  return icons;
}

function fail(errors, message) {
  errors.push(message);
}

const FONT_FILE = /\.(woff2?|ttf|otf)$/i;

/**
 * Bundled fonts must ship with their licence: the SIL Open Font License 1.1 requires the
 * licence text to accompany every redistributed copy, so a font directory without its
 * `OFL.txt` (holding the actual licence) is refused.
 */
export function checkFontLicenses(entries, target) {
  const errors = [];
  const fontDirs = new Set([...entries.keys()].filter((name) => FONT_FILE.test(name)).map((name) => path.posix.dirname(name)));
  for (const dir of [...fontDirs].sort()) {
    const license = `${dir}/OFL.txt`;
    if (!entries.has(license)) {
      errors.push(`${target}: fonts in ${dir}/ ship without their licence ${license}`);
    } else if (!/SIL OPEN FONT LICENSE/i.test(entries.get(license).toString("utf8"))) {
      errors.push(`${target}: ${license} does not contain the SIL Open Font License text`);
    }
  }
  return errors;
}

/**
 * Local files referenced by the package's pages, stylesheets and modules:
 * `<script src>` and `<link href>` in HTML, `url()` and `@import` in CSS, and static or
 * literal dynamic `import` specifiers that start with `./`, `../` or `/` in JavaScript.
 * Remote references are reported separately: the extension pages' CSP allows only
 * packaged scripts, stylesheets and fonts.
 *
 * @returns {Array<{ from: string, kind: string, ref: string }>}
 */
export function packageReferences(entries) {
  const refs = [];
  for (const [name, data] of entries) {
    const extension = path.posix.extname(name).toLowerCase();
    if (![".html", ".css", ".js", ".mjs"].includes(extension)) continue;
    const text = data.toString("utf8");
    if (extension === ".html") {
      const html = text.replace(/<!--[\s\S]*?-->/g, "");
      for (const match of html.matchAll(/<script\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\1/gi)) {
        refs.push({ from: name, kind: "script", ref: match[2] });
      }
      for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
        const href = /\bhref\s*=\s*(["'])(.*?)\1/i.exec(match[0]);
        if (!href) continue;
        const rel = /\brel\s*=\s*(["'])(.*?)\1/i.exec(match[0])?.[2].toLowerCase() ?? "";
        refs.push({ from: name, kind: rel.split(/\s+/).includes("stylesheet") ? "stylesheet" : `link rel="${rel}"`, ref: href[2] });
      }
    } else if (extension === ".css") {
      const css = text.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const match of css.matchAll(/@import\s+(?:url\(\s*)?(["'])(.*?)\1/gi)) {
        refs.push({ from: name, kind: "@import", ref: match[2] });
      }
      for (const match of css.matchAll(/url\(\s*(["']?)([^"')]*?)\1\s*\)/gi)) {
        refs.push({ from: name, kind: "url()", ref: match[2] });
      }
    } else {
      const patterns = [
        /^\s*import\s+(?:[\w*{}\s,$]+\s+from\s+)?(["'])([./][^"']*)\1/gm,
        /^\s*export\s+[\w*{}\s,$]+\s+from\s+(["'])([./][^"']*)\1/gm,
        /\bimport\(\s*(["'])([./][^"']*)\1\s*\)/g,
      ];
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) refs.push({ from: name, kind: "module", ref: match[2] });
      }
    }
  }
  return refs;
}

/** The one stylesheet allowed to define colours and the typeface; every other one uses its tokens. */
export const TOKEN_SOURCE = "src/ui/base.css";

// CSS named colours (CSS Color 4). System colours (Canvas, CanvasText, Highlight, …) stay
// allowed: forced-colors rules need them. transparent and currentColor are not literals.
const NAMED_COLORS = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown
  burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan
  darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid
  darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet
  deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro
  ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki
  lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow
  lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
  lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine
  mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen
  mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace
  olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred
  papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue
  saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey
  snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow
  yellowgreen`.split(/\s+/),
);

/**
 * Page stylesheets (every packaged .css except TOKEN_SOURCE) may not carry colour literals
 * (hex, rgb()/rgba(), hsl()/hsla(), hwb(), lab(), lch(), oklab(), oklch(), color(), named
 * colours) or a typeface other than `var(--font)`: colours and type come from the tokens.
 * Lines are reported 1-based.
 */
export function checkStylesheetTokens(entries, target) {
  const errors = [];
  for (const [name, data] of entries) {
    if (!name.endsWith(".css") || name === TOKEN_SOURCE) continue;
    // Blank out comments and strings but keep offsets, so line numbers stay true.
    const css = data
      .toString("utf8")
      .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
      .replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, (string) => string.replace(/[^\n]/g, " "));
    const lineAt = (offset) => css.slice(0, offset).split("\n").length;
    for (const match of css.matchAll(/([-\w]+)\s*:([^;{}]*)(?=[;}])/g)) {
      const property = match[1].toLowerCase();
      const value = match[2];
      const where = `${target}: ${name}:${lineAt(match.index)}`;
      const literal =
        /#[0-9a-f]{3,8}\b/i.exec(value)?.[0] ??
        /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i.exec(value)?.[0] ??
        value
          .replace(/url\([^)]*\)/gi, " ")
          .replace(/--[-\w]+/g, " ")
          .match(/[a-z][-a-z]*/gi)
          ?.find((word) => NAMED_COLORS.has(word.toLowerCase()));
      if (literal) errors.push(`${where} uses the colour literal "${literal}" in ${property}; use a colour token`);
      if (property === "font-family" && !/^\s*(var\(--font\)|inherit)\s*(!important)?\s*$/.test(value)) {
        errors.push(`${where} sets font-family to "${value.trim()}"; use var(--font)`);
      }
      if (property === "font" && !/var\(--font\)|^\s*inherit\s*$/.test(value)) {
        errors.push(`${where} sets a font shorthand without var(--font)`);
      }
    }
  }
  return errors;
}

/** Errors for package references that point outside the package, at nothing, or off the device. */
export function checkReferences(entries, target) {
  const errors = [];
  for (const { from, kind, ref } of packageReferences(entries)) {
    const value = ref.trim();
    if (value === "" || value.startsWith("#") || /^(data|blob|about|mailto):/i.test(value)) continue;
    if (/^([a-z][a-z\d+.-]*:)?\/\//i.test(value)) {
      // Packaged pages may not load code, styles or fonts from anywhere else (CSP).
      if (/^chrome-extension:|^moz-extension:/i.test(value)) continue;
      errors.push(`${target}: ${from} loads a remote ${kind}: ${value}`);
      continue;
    }
    let clean;
    try {
      clean = decodeURIComponent(value.replace(/[?#].*$/, ""));
    } catch {
      errors.push(`${target}: ${from} has a malformed reference: ${value}`);
      continue;
    }
    const resolved = clean.startsWith("/")
      ? path.posix.normalize(clean.slice(1))
      : path.posix.normalize(path.posix.join(path.posix.dirname(from), clean));
    if (resolved.startsWith("../") || resolved === "..") {
      errors.push(`${target}: ${from} references ${value}, outside the package`);
    } else if (!entries.has(resolved)) {
      errors.push(`${target}: ${from} references a ${kind} that is not packaged: ${resolved}`);
    }
  }
  return errors;
}

function checkManifestRules(manifest, target, errors, warnings) {
  if (manifest.manifest_version !== 3) fail(errors, `${target}: manifest_version must be 3`);
  for (const field of ["name", "version", "description"]) {
    if (typeof manifest[field] !== "string" || manifest[field].trim() === "") {
      fail(errors, `${target}: manifest is missing "${field}"`);
    }
  }
  if (typeof manifest.name === "string" && manifest.name.length > STORE_LIMITS.chrome.name) {
    fail(errors, `${target}: manifest name is ${manifest.name.length}/${STORE_LIMITS.chrome.name} characters`);
  }
  if (typeof manifest.description === "string" && manifest.description.length > STORE_LIMITS.chrome.shortDescription) {
    fail(
      errors,
      `${target}: manifest description is ${manifest.description.length}/${STORE_LIMITS.chrome.shortDescription} characters (used as the store short description)`,
    );
  }

  if (target === "firefox") {
    if (manifest.side_panel) fail(errors, "firefox: side_panel is a Chrome-only key");
    if ((manifest.permissions ?? []).includes("sidePanel")) {
      fail(errors, "firefox: the sidePanel permission is Chrome-only");
    }
    if (manifest.minimum_chrome_version) fail(errors, "firefox: minimum_chrome_version is a Chrome-only key");
    if (!manifest.sidebar_action?.default_panel) fail(errors, "firefox: sidebar_action.default_panel is required");
    if (!Array.isArray(manifest.background?.scripts) || manifest.background.scripts.length === 0) {
      fail(errors, "firefox: background.scripts is required (Firefox has no MV3 service worker)");
    }
    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko) {
      fail(errors, "firefox: browser_specific_settings.gecko is required for AMO signing");
    } else {
      if (gecko.id !== "search@searchxxt") fail(errors, `firefox: gecko.id must be search@searchxxt, got ${gecko.id}`);
      if (!/^\d+\.\d+$/.test(gecko.strict_min_version ?? "")) {
        fail(errors, "firefox: gecko.strict_min_version must be a version like 140.0");
      } else if (Number.parseFloat(gecko.strict_min_version) < 140) {
        fail(errors, "firefox: data_collection_permissions needs Firefox 140 or newer");
      }
      const declared = gecko.data_collection_permissions?.required;
      const categories = STORE_LIMITS.firefox.dataCollectionCategories;
      if (!Array.isArray(declared) || declared.length === 0) {
        fail(errors, "firefox: gecko.data_collection_permissions.required is missing or empty");
      } else {
        for (const category of declared) {
          if (!categories.includes(category)) {
            fail(errors, `firefox: unknown data collection category "${category}"`);
          }
        }
        if (declared.includes("none")) {
          fail(errors, "firefox: data_collection_permissions must not be none; the extension transmits data");
        }
      }
    }
    if (!manifest.sidebar_action?.default_icon) {
      warnings.push("firefox: sidebar_action.default_icon is missing; Firefox will use a generic icon");
    }
  } else {
    if (manifest.browser_specific_settings) fail(errors, `${target}: browser_specific_settings is Firefox-only`);
    if (manifest.sidebar_action) fail(errors, `${target}: sidebar_action is Firefox-only`);
    if (!manifest.background?.service_worker) fail(errors, `${target}: background.service_worker is required`);
    if (!manifest.side_panel?.default_path) fail(errors, `${target}: side_panel.default_path is required`);
    if (!(manifest.permissions ?? []).includes("sidePanel")) {
      fail(errors, `${target}: the sidePanel permission is required by the Chrome/Edge UI`);
    }
  }
}

/**
 * Validates one zip in memory.
 *
 * @param {{ target: "chrome"|"edge"|"firefox", buffer: Buffer, packageVersion: string, listing?: object, checkListing?: boolean }} options
 * @returns {{ errors: string[], warnings: string[], manifest: object|null, names: string[] }}
 */
export function validatePackageBytes({ target, buffer, packageVersion: version, listing, checkListing = true }) {
  const errors = [];
  const warnings = [];
  if (!STORE_NAMES.includes(target)) throw new Error(`unknown target: ${target}`);

  let zip;
  try {
    zip = readZip(buffer);
  } catch (error) {
    return { errors: [`${target}: cannot read zip: ${error.message}`], warnings, manifest: null, names: [] };
  }
  const names = new Set(zip.names);
  const limit = STORE_LIMITS[target];

  if (!names.has("manifest.json")) fail(errors, `${target}: manifest.json is not at the archive root`);
  for (const name of zip.names) {
    const reason = forbiddenEntry(name);
    if (reason) fail(errors, `${target}: ${name} must not ship (${reason})`);
  }

  const sizeLimit = limit.packageBytes;
  if (sizeLimit && buffer.length > sizeLimit) {
    fail(errors, `${target}: package is ${buffer.length} bytes; limit is ${sizeLimit}`);
  }
  if (limit.packageWarnBytes && buffer.length > limit.packageWarnBytes) {
    warnings.push(
      `${target}: package is ${(buffer.length / 1024 ** 2).toFixed(1)} MiB; Partner Center uploads have failed above ~100 MiB`,
    );
  }

  let manifest = null;
  if (names.has("manifest.json")) {
    try {
      manifest = JSON.parse(zip.entries.get("manifest.json").toString("utf8"));
    } catch (error) {
      fail(errors, `${target}: manifest.json is not valid JSON: ${error.message}`);
    }
  }
  if (!manifest) return { errors, warnings, manifest, names: zip.names };

  if (manifest.version !== version) {
    fail(errors, `${target}: manifest version ${manifest.version} != package.json version ${version}`);
  }
  checkManifestRules(manifest, target, errors, warnings);

  for (const referenced of manifestPaths(manifest)) {
    if (!names.has(referenced)) fail(errors, `${target}: manifest references a file that is not packaged: ${referenced}`);
  }
  errors.push(...checkFontLicenses(zip.entries, target));
  errors.push(...checkReferences(zip.entries, target));
  errors.push(...checkStylesheetTokens(zip.entries, target));
  for (const icon of declaredIcons(manifest)) {
    if (!names.has(icon.path)) {
      fail(errors, `${target}: ${icon.label} points at a missing file: ${icon.path}`);
      continue;
    }
    if (icon.size === null) continue;
    try {
      const size = pngSize(zip.entries.get(icon.path));
      if (size.width !== icon.size || size.height !== icon.size) {
        fail(errors, `${target}: ${icon.path} is ${size.width}x${size.height}, but the manifest declares ${icon.size}`);
      }
    } catch (error) {
      fail(errors, `${target}: ${icon.path} is not a readable PNG: ${error.message}`);
    }
  }

  if (checkListing && listing) {
    if (listing.version !== manifest.version) {
      fail(errors, `${target}: listing version ${listing.version} != manifest version ${manifest.version}`);
    }
    const copy = listing.stores?.[target];
    if (copy && target !== "firefox" && copy.shortDescription !== manifest.description) {
      fail(errors, `${target}: store short description must equal the manifest description`);
    }
    if (copy && target === "firefox" && copy.name.length > STORE_LIMITS.firefox.name) {
      fail(errors, `firefox: AMO name is ${copy.name.length}/${STORE_LIMITS.firefox.name} characters`);
    }
    const declared = new Set([...(manifest.permissions ?? []), ...(manifest.host_permissions ?? [])]);
    const justified = new Set(
      (listing.permissions ?? []).filter((entry) => entry.appliesTo?.includes(target)).map((entry) => entry.permission),
    );
    for (const permission of declared) {
      if (!justified.has(permission)) fail(errors, `${target}: no listing justification for permission ${permission}`);
    }
    if (target === "firefox") {
      const manifestCategories = manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required ?? [];
      const listingCategories = copy?.dataCollection?.required ?? [];
      if ([...manifestCategories].sort().join(",") !== [...listingCategories].sort().join(",")) {
        fail(errors, "firefox: listing data collection categories do not match the manifest");
      }
    }
  }

  return { errors, warnings, manifest, names: zip.names };
}

/** Verifies that every image the listing promises exists at its declared size. */
export function validateListingImages(listing) {
  const errors = [];
  for (const store of STORE_NAMES) {
    for (const image of bundleListing(listing, store).fields.images) {
      const file = path.join(ROOT, image.source);
      if (!existsSync(file)) {
        errors.push(`listing: ${store} image is missing: ${image.source}`);
        continue;
      }
      try {
        const size = pngSize(readFileSync(file));
        if (size.width !== image.width || size.height !== image.height) {
          errors.push(`listing: ${image.source} is ${size.width}x${size.height}, expected ${image.width}x${image.height}`);
        }
      } catch (error) {
        errors.push(`listing: ${image.source} is not a PNG: ${error.message}`);
      }
    }
  }
  return errors;
}

function runWebExtLint(distDir) {
  const sourceDir = path.join(distDir, "firefox");
  if (!existsSync(sourceDir)) {
    return { skipped: "dist/firefox is missing", errors: [], warnings: [] };
  }
  const result = spawnSync("web-ext", ["lint", "--source-dir", sourceDir, "--output", "json", "--pretty"], {
    encoding: "utf8",
    timeout: 120_000,
  });
  if (result.error?.code === "ENOENT") {
    return { skipped: "web-ext is not on PATH", errors: [], warnings: [] };
  }
  if (result.error) {
    return { skipped: null, errors: [`web-ext lint could not run: ${result.error.message}`], warnings: [] };
  }
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    // Older web-ext versions write text to stderr.
  }
  const linterErrors = report?.summary?.errors ?? (result.status === 0 ? 0 : 1);
  const linterWarnings = report?.summary?.warnings ?? 0;
  const errors =
    linterErrors > 0
      ? [
          `firefox: web-ext lint reported ${linterErrors} error(s): ${JSON.stringify(
            (report?.errors ?? []).map((item) => item.message),
          ).slice(0, 600)}`,
        ]
      : [];
  const warnings = linterWarnings > 0 ? [`firefox: web-ext lint reported ${linterWarnings} warning(s)`] : [];
  if (!report && result.status !== 0 && errorText(result)) {
    errors.push(`firefox: web-ext lint failed: ${errorText(result)}`);
  }
  return { skipped: null, errors, warnings, version: report?.metadata?.firefoxMinVersion };
}

function errorText(result) {
  return `${result.stderr ?? ""} ${result.stdout ?? ""}`.replace(/\s+/g, " ").trim().slice(0, 600);
}

/** Validates the whole dist directory, including the per-store bundles. */
export function validateDist({ distDir = path.join(ROOT, "dist"), runWebExt = true, listing = loadListing() } = {}) {
  const errors = [];
  const warnings = [];
  const results = [];

  const listingCheck = validateListing(listing);
  errors.push(...listingCheck.errors);
  warnings.push(...listingCheck.warnings);
  errors.push(...validateListingImages(listing));

  for (const target of STORE_NAMES) {
    const zipPath = path.join(distDir, `${target}.zip`);
    if (!existsSync(zipPath)) {
      errors.push(`${target}: missing ${zipPath}; run npm run release`);
      continue;
    }
    const result = validatePackageBytes({
      target,
      buffer: readFileSync(zipPath),
      packageVersion,
      listing,
    });
    errors.push(...result.errors);
    warnings.push(...result.warnings);
    results.push({ target, bytes: statSync(zipPath).size, files: result.names.length });
  }

  if (runWebExt) {
    const lint = runWebExtLint(distDir);
    errors.push(...lint.errors);
    warnings.push(...lint.warnings);
    results.push({ target: "firefox-lint", skipped: lint.skipped ?? null });
  }

  // Bundles, when present, must match the canonical listing exactly.
  const submission = path.join(distDir, "submission");
  if (existsSync(submission)) {
    for (const store of STORE_NAMES) {
      const dir = path.join(submission, store);
      const bundleFile = path.join(dir, "listing.json");
      if (!existsSync(bundleFile)) {
        errors.push(`bundle: ${store}: missing listing.json`);
        continue;
      }
      const expected = bundleListing(listing, store);
      const actual = JSON.parse(readFileSync(bundleFile, "utf8"));
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        errors.push(`bundle: ${store}: listing.json does not match store/listing.json`);
      }
      const zip = path.join(dir, `${store}.zip`);
      const topZip = path.join(distDir, `${store}.zip`);
      if (!existsSync(zip)) errors.push(`bundle: ${store}: missing ${store}.zip`);
      else if (existsSync(topZip) && !readFileSync(zip).equals(readFileSync(topZip))) {
        errors.push(`bundle: ${store}: zip bytes differ from dist/${store}.zip`);
      }
      if (!existsSync(path.join(dir, "CHECKLIST.md"))) errors.push(`bundle: ${store}: missing CHECKLIST.md`);
      for (const image of expected.fields.images) {
        const file = path.join(dir, "images", image.name);
        if (!existsSync(file)) {
          errors.push(`bundle: ${store}: missing images/${image.name}`);
          continue;
        }
        try {
          const size = pngSize(readFileSync(file));
          if (size.width !== image.width || size.height !== image.height) {
            errors.push(`bundle: ${store}: images/${image.name} is ${size.width}x${size.height}`);
          }
        } catch (error) {
          errors.push(`bundle: ${store}: images/${image.name} is not a PNG: ${error.message}`);
        }
      }
    }
  }

  return { errors, warnings, results, listing };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function main(argv) {
  const options = { distDir: path.join(ROOT, "dist"), runWebExt: true, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--dir") options.distDir = path.resolve(argv[++index] ?? options.distDir);
    else if (argument === "--no-web-ext") options.runWebExt = false;
    else if (argument === "--json") options.json = true;
    else if (argument === "--help" || argument === "-h") {
      console.log("Usage: node tools/validate-packages.mjs [--dir dist] [--no-web-ext] [--json]");
      return;
    } else throw new Error(`unknown argument: ${argument}`);
  }

  const { errors, warnings, results } = validateDist(options);
  if (options.json) {
    console.log(JSON.stringify({ ok: errors.length === 0, results, warnings, errors }, null, 2));
  } else {
    for (const result of results) {
      if (result.target === "firefox-lint") {
        console.log(`firefox lint: ${result.skipped ? `skipped (${result.skipped})` : "ok"}`);
      } else {
        console.log(`${result.target}: ${result.files} files, ${formatBytes(result.bytes)}`);
      }
    }
    for (const warning of warnings) console.warn(`warning: ${warning}`);
    for (const error of errors) console.error(`error: ${error}`);
    console.log(
      errors.length === 0
        ? "package validation passed"
        : `package validation failed with ${errors.length} error(s)`,
    );
  }
  process.exitCode = errors.length > 0 ? 1 : 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`validation failed: ${error.message}`);
    process.exitCode = 1;
  });
}
