// Release orchestration: build all three browser packages, verify that a second
// build is byte-identical, write the per-store submission bundles, validate the
// result, and write the checksum manifest.
//
//   npm run release
//   node tools/package.mjs --out dist
//
// Output:
//   dist/<target>/                     unpacked extension trees
//   dist/<target>.zip                  upload artifacts (Firefox's zip is signed by AMO)
//   dist/submission/<store>/           zip + listing.json + images + CHECKLIST.md
//   dist/release.json                  versions, sizes and SHA-256 hashes
//   dist/SHA256SUMS                    plain-text checksums for the zips

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "./build.mjs";
import { pngSize } from "./png.mjs";
import {
  STORE_NAMES,
  bundleListing,
  checklistLines,
  listingMarkdownState,
  loadListing,
} from "./store-listing.mjs";
import { validateDist } from "./validate-packages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TARGET_NAMES = ["chrome", "edge", "firefox", "safari"];
const FORBIDDEN_PREFIXES = ["test/", "tools/", "store/", "node_modules/", ".git/", "dist/", ".github/"];

/**
 * Builds every target into [outDir], writes the submission bundles, checks the
 * archives and bundles are reproducible, validates the result, and writes
 * `release.json` plus `SHA256SUMS`.
 *
 * @param {{ outDir?: string, verifyReproducible?: boolean }} [options]
 */
export async function packageRelease(options = {}) {
  const outDir = path.resolve(options.outDir ?? path.join(ROOT, "dist"));
  const verifyReproducible = options.verifyReproducible ?? true;
  mkdirSync(outDir, { recursive: true });

  const listing = loadListing();
  const markdown = listingMarkdownState(listing);
  if (!markdown.inSync) {
    throw new Error("store/listing.md is stale; run `npm run listing` and commit the result");
  }

  const results = await build({ targets: TARGET_NAMES, outDir });

  for (const result of results) {
    for (const file of result.files) {
      if (FORBIDDEN_PREFIXES.some((prefix) => file.startsWith(prefix))) {
        throw new Error(`${result.target}: development path leaked into the package: ${file}`);
      }
    }
    if (!result.files.includes("manifest.json")) {
      throw new Error(`${result.target}: the package has no manifest.json`);
    }
  }

  const bundles = writeBundles(outDir, listing);

  if (verifyReproducible) {
    const scratch = path.join(outDir, ".repro-check");
    rmSync(scratch, { recursive: true, force: true });
    try {
      const second = await build({ targets: TARGET_NAMES, outDir: scratch });
      for (let index = 0; index < results.length; index += 1) {
        if (results[index].sha256 !== second[index].sha256) {
          throw new Error(`${results[index].target}: two consecutive builds produced different zips`);
        }
      }
      const secondBundles = writeBundles(scratch, listing);
      for (let index = 0; index < bundles.length; index += 1) {
        const left = bundleHashes(bundles[index].dir);
        const right = bundleHashes(secondBundles[index].dir);
        const names = new Set([...left.keys(), ...right.keys()]);
        for (const name of names) {
          if (left.get(name) !== right.get(name)) {
            throw new Error(`${bundles[index].store}: two consecutive bundles differ at ${name}`);
          }
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  const version = JSON.parse(readFileSync(path.join(outDir, "chrome", "manifest.json"), "utf8")).version;
  if (version !== listing.version) {
    throw new Error(`manifest version ${version} does not match store/listing.json version ${listing.version}`);
  }
  const screenshots = screenshotList();
  const artifacts = results.map((result) => ({
    target: result.target,
    zip: `${result.target}.zip`,
    bytes: result.zipBytes,
    sha256: result.sha256,
    files: result.files.length,
    unpacked: `${result.target}/`,
  }));

  const release = {
    generatedBy: "tools/package.mjs",
    version,
    targets: artifacts,
    submission: bundles.map((bundle) => ({
      store: bundle.store,
      dir: `submission/${bundle.store}/`,
      package: `submission/${bundle.store}/${bundle.store}.zip`,
      listing: `submission/${bundle.store}/listing.json`,
      checklist: `submission/${bundle.store}/CHECKLIST.md`,
      images: bundle.images,
    })),
    screenshots,
  };
  const releasePath = path.join(outDir, "release.json");
  writeFileSync(releasePath, `${JSON.stringify(release, null, 2)}\n`);

  const sums = artifacts.map((artifact) => `${artifact.sha256}  ${artifact.zip}`).join("\n");
  writeFileSync(path.join(outDir, "SHA256SUMS"), `${sums}\n`);

  const validation = validateDist({ distDir: outDir, listing });
  for (const warning of validation.warnings) console.warn(`warning: ${warning}`);
  if (validation.errors.length > 0) {
    for (const error of validation.errors) console.error(`error: ${error}`);
    throw new Error(`package validation failed with ${validation.errors.length} error(s)`);
  }
  const lint = validation.results.find((result) => result.target === "firefox-lint");
  console.log(
    `validation: passed (${STORE_NAMES.length} packages, bundles; web-ext lint ${
      lint?.skipped ? `skipped: ${lint.skipped}` : "ok"
    })`,
  );

  return { outDir, version, artifacts, bundles, releasePath };
}

/**
 * Writes dist/submission/<store>/ for all three stores: the exact package zip,
 * the form fields as listing.json, the images that store takes, and a checklist.
 */
export function writeBundles(outDir, listing) {
  const root = path.join(outDir, "submission");
  rmSync(root, { recursive: true, force: true });
  const bundles = [];
  for (const store of STORE_NAMES) {
    const dir = path.join(root, store);
    mkdirSync(path.join(dir, "images"), { recursive: true });
    const zip = path.join(outDir, `${store}.zip`);
    if (!existsSync(zip)) throw new Error(`cannot bundle ${store}: ${zip} is missing`);
    copyFileSync(zip, path.join(dir, `${store}.zip`));

    const bundle = bundleListing(listing, store);
    writeFileSync(path.join(dir, "listing.json"), `${JSON.stringify(bundle, null, 2)}\n`);
    writeFileSync(path.join(dir, "CHECKLIST.md"), checklistLines(listing, store));
    if (store === "firefox") {
      // web-ext sign needs this for the first listed version: summary,
      // categories and the version-level license. Updates inherit the listing.
      const metadata = {
        summary: { "en-US": listing.stores.firefox.shortDescription },
        categories: listing.stores.firefox.amoCategories,
        version: { license: listing.license.name },
      };
      writeFileSync(path.join(dir, "amo-metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`);
    }

    const copied = new Set();
    for (const image of bundle.fields.images) {
      if (copied.has(image.name)) continue;
      const source = path.join(ROOT, image.source);
      if (!existsSync(source)) throw new Error(`${store}: listing image is missing: ${image.source}`);
      const size = pngSize(readFileSync(source));
      if (size.width !== image.width || size.height !== image.height) {
        throw new Error(
          `${store}: ${image.source} is ${size.width}x${size.height}, expected ${image.width}x${image.height}`,
        );
      }
      copyFileSync(source, path.join(dir, "images", image.name));
      copied.add(image.name);
    }

    bundles.push({
      store,
      dir,
      images: copied.size,
      listingSha256: sha256File(path.join(dir, "listing.json")),
      checklistSha256: sha256File(path.join(dir, "CHECKLIST.md")),
    });
  }
  return bundles;
}

function bundleHashes(dir) {
  const hashes = new Map();
  const walk = (relative) => {
    for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else hashes.set(child, sha256File(path.join(dir, child)));
    }
  };
  walk("");
  return hashes;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function screenshotList() {
  const dir = path.join(ROOT, "store", "screenshots");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".png"))
    .map((entry) => `store/screenshots/${entry.name}`)
    .sort();
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function main(argv) {
  const options = { outDir: path.join(ROOT, "dist"), verifyReproducible: true };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--out") options.outDir = argv[++index] ?? options.outDir;
    else if (argument === "--no-repro-check") options.verifyReproducible = false;
    else if (argument === "--help" || argument === "-h") {
      console.log("Usage: node tools/package.mjs [--out DIR] [--no-repro-check]");
      return;
    } else throw new Error(`Unknown argument: ${argument}`);
  }

  const { outDir, version, artifacts, bundles, releasePath } = await packageRelease(options);
  console.log(`Search ${version}`);
  for (const artifact of artifacts) {
    console.log(
      `${artifact.target.padEnd(8)} ${path.join(outDir, artifact.zip)} (${artifact.files} files, ${formatBytes(artifact.bytes)})\n         ${artifact.sha256}`,
    );
  }
  for (const bundle of bundles) {
    console.log(`bundle   ${path.relative(ROOT, bundle.dir)}/ (${bundle.images} images)`);
  }
  console.log(`checksums: ${path.relative(ROOT, releasePath)}`);
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`release failed: ${error.message}`);
    process.exitCode = 1;
  });
}
