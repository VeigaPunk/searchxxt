#!/usr/bin/env node
// Dependency-free syntax check: node tools/check.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROOTS = ["src", "test", "tools"];
const SKIP_DIRS = new Set(["dist", "node_modules", ".git"]);
const EXTENSIONS = new Set([".js", ".mjs"]);

function collect(dir, files) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      collect(join(dir, entry.name), files);
    } else if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) {
      files.push(join(dir, entry.name));
    }
  }
}

const files = [];
for (const dir of ROOTS) {
  const absolute = join(ROOT, dir);
  if (existsSync(absolute)) collect(absolute, files);
}
files.sort();

const failures = [];
for (const file of files) {
  try {
    execFileSync(process.execPath, ["--check", file], {
      stdio: ["ignore", "inherit", "pipe"],
    });
  } catch (error) {
    const stderr = error.stderr?.toString() ?? "";
    failures.push({ file, stderr });
  }
}

for (const { file, stderr } of failures) {
  console.error(`FAIL ${relative(ROOT, file)}`);
  if (stderr.trim()) console.error(stderr.trimEnd());
}
console.log(`checked ${files.length} files, ${failures.length} failed`);
process.exitCode = failures.length > 0 ? 1 : 0;
