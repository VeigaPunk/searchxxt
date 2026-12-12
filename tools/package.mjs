// Release orchestration: build all three browser packages, verify that a second
// build is byte-identical, and write the checksum manifest.
//
//   npm run release
//   node tools/package.mjs --out dist
//
// Output:
//   dist/<target>/       unpacked extension trees
//   dist/<target>.zip    upload artifacts (Firefox's zip is signed by AMO)
//   dist/release.json    versions, sizes and SHA-256 hashes
//   dist/SHA256SUMS      plain-text checksums for the zips

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "./build.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TARGET_NAMES = ["chrome", "edge", "firefox"];
const FORBIDDEN_PREFIXES = ["test/", "tools/", "store/", "node_modules/", ".git/", "dist/", ".github/"];

/**
 * Builds every target into [outDir], checks the zips are reproducible, and writes
 * `release.json` plus `SHA256SUMS`.
 *
 * @param {{ outDir?: string, verifyReproducible?: boolean }} [options]
 */
export async function packageRelease(options = {}) {
  const outDir = path.resolve(options.outDir ?? path.join(ROOT, "dist"));
  const verifyReproducible = options.verifyReproducible ?? true;
  mkdirSync(outDir, { recursive: true });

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
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  const version = JSON.parse(readFileSync(path.join(outDir, "chrome", "manifest.json"), "utf8")).version;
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
    screenshots,
  };
  const releasePath = path.join(outDir, "release.json");
  writeFileSync(releasePath, `${JSON.stringify(release, null, 2)}\n`);

  const sums = artifacts.map((artifact) => `${artifact.sha256}  ${artifact.zip}`).join("\n");
  writeFileSync(path.join(outDir, "SHA256SUMS"), `${sums}\n`);

  return { outDir, version, artifacts, releasePath };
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

  const { outDir, version, artifacts, releasePath } = await packageRelease(options);
  console.log(`Search ${version}`);
  for (const artifact of artifacts) {
    console.log(
      `${artifact.target.padEnd(8)} ${path.join(outDir, artifact.zip)} (${artifact.files} files, ${formatBytes(artifact.bytes)})\n         ${artifact.sha256}`,
    );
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
