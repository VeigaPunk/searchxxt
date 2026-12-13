// Builds the per-browser extension packages.
//
//   node tools/build.mjs                     # all targets
//   node tools/build.mjs --target firefox    # one target
//   node tools/build.mjs --out dist --list   # print every archive entry
//
// Each target gets an unpacked tree at `dist/<target>/` and a zip at
// `dist/<target>.zip`. The zips are reproducible: entries are sorted, timestamps
// are fixed at 1980-01-01 00:00, and permissions are normalized.
//
// The browser-support lead owns `tools/browser-targets.mjs`; when it exists, this
// script imports it and uses its per-target manifest objects. The accepted shapes
// are documented next to `manifestTable()` below. Without it, the single
// `manifest.json` is used for Chrome and Edge, and adapted for Firefox.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_OUT = path.join(ROOT, "dist");
const TARGET_NAMES = ["chrome", "edge", "firefox", "safari"];

/** Files and directories copied into every package, relative to the repo root. */
const PACKAGE_ENTRIES = ["manifest.json", "src", "icons", "LICENSE", "PRIVACY.md"];

/** Sources that never ship, even if they sit inside a packaged directory. */
const EXCLUDED_NAMES = new Set([".DS_Store", ".git", "node_modules", "dist", ".github"]);

/** Fixed DOS timestamp: 1980-01-01 00:00:00, the earliest a zip can represent. */
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

/**
 * Builds every target (or only [targets]) and writes the unpacked trees and zips.
 *
 * @param {{ targets?: string[], outDir?: string, zip?: boolean }} [options]
 * @returns {Promise<Array<{ target: string, dir: string, zip: string|null, files: string[], zipBytes: number, sha256: string|null }>>}
 */
export async function build(options = {}) {
  const targets = options.targets ?? TARGET_NAMES;
  const outDir = path.resolve(options.outDir ?? DEFAULT_OUT);
  const zip = options.zip ?? true;
  const table = await manifestTable();
  const results = [];

  for (const target of targets) {
    if (!TARGET_NAMES.includes(target)) throw new Error(`Unknown target: ${target}`);
    const manifest = await resolveManifest(table, target);
    const files = packageFiles();
    validateManifest(manifest, target, files);

    const dir = path.join(outDir, target);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });

    // The browser-support module may provide the exact serialization; otherwise
    // the manifest object is written with stable two-space formatting.
    const manifestJson = table.manifestJsonFor ? await table.manifestJsonFor(target) : null;
    const manifestBytes = Buffer.from(
      manifestJson === null || manifestJson === undefined
        ? `${JSON.stringify(manifest, null, 2)}\n`
        : manifestJson.endsWith("\n")
          ? manifestJson
          : `${manifestJson}\n`,
      "utf8",
    );
    writeFileSync(path.join(dir, "manifest.json"), manifestBytes);

    const entries = [{ name: "manifest.json", data: manifestBytes }];
    for (const file of files) {
      if (file === "manifest.json") continue;
      const data = readFileSync(path.join(ROOT, file));
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), data);
      entries.push({ name: file, data });
    }

    let zipPath = null;
    let zipBytes = 0;
    let sha256 = null;
    if (zip) {
      const archive = makeZip(entries);
      zipPath = path.join(outDir, `${target}.zip`);
      writeFileSync(zipPath, archive);
      zipBytes = archive.length;
      sha256 = createHash("sha256").update(archive).digest("hex");
    }

    results.push({
      target,
      dir,
      zip: zipPath,
      files: entries.map((entry) => entry.name).sort(),
      zipBytes,
      sha256,
    });
  }

  return results;
}

/** The repo files that belong in a package, sorted. */
export function packageFiles() {
  const files = [];
  for (const entry of PACKAGE_ENTRIES) {
    const absolute = path.join(ROOT, entry);
    if (!existsSync(absolute)) continue;
    if (statSync(absolute).isDirectory()) walk(entry);
    else files.push(entry);
  }
  return files.sort();

  function walk(relative) {
    for (const child of readdirSync(path.join(ROOT, relative), { withFileTypes: true })) {
      if (EXCLUDED_NAMES.has(child.name)) continue;
      const childRelative = `${relative}/${child.name}`;
      if (child.isDirectory()) walk(childRelative);
      else if (child.isFile()) files.push(childRelative);
    }
  }
}

/**
 * Loads the per-target manifest table.
 *
 * Contract for `tools/browser-targets.mjs` (any one of these):
 *   export const TARGETS = { chrome: manifest, edge: manifest, firefox: manifest };
 *   export function manifestFor(target) { return manifest; }
 *   export const chrome = manifest; export const edge = manifest; export const firefox = manifest;
 *   export default { chrome, edge, firefox };
 * A table entry may also be a function returning a manifest, or `{ manifest }`.
 *
 * @returns {Promise<{ source: string, table: Map<string, unknown>|null, manifestFor: Function|null }>}
 */
async function manifestTable() {
  const file = path.join(ROOT, "tools/browser-targets.mjs");
  const base = readManifest();
  if (!existsSync(file)) {
    return { source: "manifest.json", table: null, manifestFor: null, base };
  }

  const module = await import(pathToFileURL(file).href);
  const table = module.TARGETS ?? module.targets ?? module.BROWSER_TARGETS ?? module.default ?? null;
  const manifestFor =
    typeof module.manifestFor === "function"
      ? module.manifestFor
      : typeof module.buildManifest === "function"
        ? module.buildManifest
        : null;
  const manifestJsonFor = typeof module.manifestJsonFor === "function" ? module.manifestJsonFor : null;

  if (manifestFor) {
    return { source: "tools/browser-targets.mjs", table: null, manifestFor, manifestJsonFor, base };
  }
  if (table && typeof table === "object") {
    return {
      source: "tools/browser-targets.mjs",
      table: new Map(
        TARGET_NAMES.filter((target) => table[target] !== undefined).map((target) => [target, table[target]]),
      ),
      manifestFor: null,
      base,
    };
  }
  if (TARGET_NAMES.some((target) => module[target] !== undefined)) {
    return {
      source: "tools/browser-targets.mjs",
      table: new Map(
        TARGET_NAMES.filter((target) => module[target] !== undefined).map((target) => [target, module[target]]),
      ),
      manifestFor: null,
      base,
    };
  }
  throw new Error(
    "tools/browser-targets.mjs must export TARGETS, a manifestFor(target) function, or chrome/edge/firefox objects.",
  );
}

async function resolveManifest(table, target) {
  let value;
  if (table.manifestFor) value = await table.manifestFor(target);
  else if (table.table?.has(target)) value = table.table.get(target);
  if (typeof value === "function") value = await value();
  if (value && typeof value === "object" && value.manifest) value = value.manifest;
  if (value && typeof value === "object") return structuredClone(value);
  return fallbackManifest(table.base, target);
}

function readManifest() {
  const file = path.join(ROOT, "manifest.json");
  const value = JSON.parse(readFileSync(file, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("manifest.json is not an object.");
  }
  return value;
}

/**
 * Pre-integration fallback: Chrome and Edge use `manifest.json` unchanged (Edge is
 * Chromium), Firefox gets the equivalent MV3 keys it actually implements.
 */
function fallbackManifest(base, target) {
  const manifest = structuredClone(base);
  if (target !== "firefox") return manifest;

  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;
  manifest.permissions = (manifest.permissions ?? []).filter((permission) => permission !== "sidePanel");

  const background = manifest.background ?? {};
  const script = background.service_worker ?? "src/background.js";
  manifest.background = { scripts: [script], type: "module" };

  manifest.sidebar_action = {
    default_title: manifest.name ?? "Search",
    default_panel: "src/sidepanel.html",
    default_icon: manifest.icons ?? {},
  };

  // New AMO submissions must declare the data they transmit. This extension sends
  // the user's API key and their question/selection to the provider they chose.
  manifest.browser_specific_settings = {
    gecko: {
      id: "search@searchxxt",
      strict_min_version: "140.0",
      data_collection_permissions: {
        required: ["authenticationInfo", "searchTerms", "websiteContent"],
      },
    },
  };
  return manifest;
}

function validateManifest(manifest, target, files) {
  if (manifest.manifest_version !== 3) throw new Error(`${target}: manifest_version must be 3`);
  for (const field of ["name", "version", "description"]) {
    if (typeof manifest[field] !== "string" || manifest[field].trim() === "") {
      throw new Error(`${target}: manifest is missing "${field}"`);
    }
  }

  if (target === "firefox") {
    if (manifest.side_panel) throw new Error("firefox: side_panel is a Chrome-only key");
    if ((manifest.permissions ?? []).includes("sidePanel")) {
      throw new Error("firefox: the sidePanel permission is Chrome-only");
    }
    if (!manifest.sidebar_action?.default_panel) {
      throw new Error("firefox: sidebar_action.default_panel is required");
    }
    if (!Array.isArray(manifest.background?.scripts) || manifest.background.scripts.length === 0) {
      throw new Error("firefox: background.scripts is required (Firefox has no MV3 service worker)");
    }
  } else if (!manifest.background?.service_worker) {
    throw new Error(`${target}: background.service_worker is required`);
  }
  if (target === "safari") {
    if (manifest.side_panel || (manifest.permissions ?? []).includes("sidePanel")) {
      throw new Error("safari: Safari has no side panel; side_panel and sidePanel must not ship");
    }
    if (!manifest.action?.default_popup) {
      throw new Error("safari: action.default_popup is required (the panel is the toolbar popup)");
    }
  }

  const present = new Set(files);
  for (const referenced of manifestPaths(manifest)) {
    if (!present.has(referenced)) {
      throw new Error(`${target}: manifest references a file that is not packaged: ${referenced}`);
    }
  }
}

/** Every local file path a manifest points at. */
export function manifestPaths(manifest) {
  const paths = new Set();
  const add = (value) => {
    if (typeof value === "string" && value && !value.includes("://") && !value.startsWith("/")) {
      paths.add(value.replace(/^\.\//, ""));
    }
  };
  const addIcon = (value) => {
    if (typeof value === "string") add(value);
    else if (value && typeof value === "object") Object.values(value).forEach(add);
  };

  add(manifest.background?.service_worker);
  add(manifest.background?.page);
  for (const script of manifest.background?.scripts ?? []) add(script);
  for (const contentScript of manifest.content_scripts ?? []) {
    for (const script of contentScript.js ?? []) add(script);
    for (const style of contentScript.css ?? []) add(style);
  }
  add(manifest.options_ui?.page);
  add(manifest.side_panel?.default_path);
  add(manifest.sidebar_action?.default_panel);
  add(manifest.action?.default_popup);
  addIcon(manifest.action?.default_icon);
  addIcon(manifest.icons);
  addIcon(manifest.sidebar_action?.default_icon);
  for (const resourceGroup of manifest.web_accessible_resources ?? []) {
    for (const resource of resourceGroup.resources ?? []) {
      if (!resource.includes("*")) add(resource);
    }
  }
  return paths;
}

/**
 * Writes a deterministic zip: sorted entries, fixed 1980 timestamps, deflate
 * unless stored is smaller, mode 0644.
 *
 * @param {Array<{name: string, data: Buffer}>} entries
 * @returns {Buffer}
 */
export function makeZip(entries) {
  const sorted = [...entries].sort((left, right) =>
    Buffer.compare(Buffer.from(left.name, "utf8"), Buffer.from(right.name, "utf8")),
  );
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of sorted) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const deflated = deflateRawSync(entry.data, { level: 9 });
    const stored = deflated.length >= entry.data.length;
    const payload = stored ? entry.data : deflated;
    const method = stored ? 0 : 8;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, name, payload);
    central.push({
      name,
      crc,
      method,
      compressedSize: payload.length,
      size: entry.data.length,
      offset,
    });
    offset += local.length + name.length + payload.length;
  }

  const centralStart = offset;
  for (const entry of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x031e, 4); // made by Unix, version 3.0
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.compressedSize, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.name.length, 28);
    header.writeUInt16LE(0, 30); // extra
    header.writeUInt16LE(0, 32); // comment
    header.writeUInt16LE(0, 34); // disk
    header.writeUInt16LE(0, 36); // internal attributes
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attributes: regular 0644
    header.writeUInt32LE(entry.offset, 42);
    chunks.push(header, entry.name);
    offset += header.length + entry.name.length;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, end]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** CLI entry point. */
async function main(argv) {
  const args = { targets: [], outDir: DEFAULT_OUT, zip: true, list: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--target") {
      const value = argv[++index];
      if (!value) throw new Error("--target needs a value");
      args.targets = value === "all" ? TARGET_NAMES : value.split(",");
    } else if (argument === "--out") {
      args.outDir = argv[++index] ?? DEFAULT_OUT;
    } else if (argument === "--no-zip") {
      args.zip = false;
    } else if (argument === "--list") {
      args.list = true;
    } else if (argument === "--help" || argument === "-h") {
      console.log("Usage: node tools/build.mjs [--target chrome|edge|firefox|safari|all] [--out DIR] [--no-zip] [--list]");
      return;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  const results = await build({
    targets: args.targets.length > 0 ? args.targets : TARGET_NAMES,
    outDir: args.outDir,
    zip: args.zip,
  });

  for (const result of results) {
    const relativeDir = path.relative(ROOT, result.dir) || result.dir;
    console.log(`${result.target}: ${relativeDir} (${result.files.length} files)`);
    if (result.zip) {
      console.log(
        `${result.target}: ${path.relative(ROOT, result.zip)} (${formatBytes(result.zipBytes)}, sha256 ${result.sha256})`,
      );
    }
    if (args.list) {
      for (const file of result.files) console.log(`  ${file}`);
    }
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`build failed: ${error.message}`);
    process.exitCode = 1;
  });
}
