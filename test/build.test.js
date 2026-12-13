import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { build, makeZip } from "../tools/build.mjs";

const TARGETS = ["chrome", "edge", "firefox", "safari"];

function withTempDir(run) {
  const dir = mkdtempSync(path.join(tmpdir(), "search-build-test-"));
  return Promise.resolve()
    .then(() => run(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("zip entries are sorted, reproducible and stamped 1980-01-01", () => {
  const entries = [
    { name: "z-last.txt", data: Buffer.from("last") },
    { name: "a-first.txt", data: Buffer.from("first") },
    { name: "src/middle.js", data: Buffer.from("export {};\n") },
  ];
  const archive = makeZip(entries);
  const second = makeZip([...entries].reverse());

  assert.ok(archive.equals(second));
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  assert.equal(archive.readUInt16LE(10), 0); // 00:00:00
  assert.equal(archive.readUInt16LE(12), 0x0021); // 1980-01-01
  assert.equal(archive.subarray(30, 41).toString("utf8"), "a-first.txt");

  const first = archive.indexOf(Buffer.from("a-first.txt"));
  const middle = archive.indexOf(Buffer.from("src/middle.js"));
  const last = archive.indexOf(Buffer.from("z-last.txt"));
  assert.ok(first < middle && middle < last);
});

test("build creates a loadable tree per target without development files", async () => {
  await withTempDir(async (outDir) => {
    const results = await build({ outDir });
    assert.deepEqual(results.map((result) => result.target), TARGETS);

    for (const result of results) {
      assert.ok(result.files.includes("manifest.json"));
      assert.ok(result.files.includes("src/background.js"));
      assert.ok(result.files.includes("src/sidepanel.html"));
      assert.ok(result.files.includes("icons/icon128.png"));
      assert.ok(!result.files.some((file) => /^(test|tools|store|node_modules|\.git|dist)\//.test(file)));
      assert.ok(result.zipBytes > 1000);
      assert.match(result.sha256, /^[0-9a-f]{64}$/);

      const manifest = JSON.parse(readFileSync(path.join(result.dir, "manifest.json"), "utf8"));
      assert.equal(manifest.manifest_version, 3);
      if (result.target === "firefox") {
        assert.equal(manifest.side_panel, undefined);
        assert.ok(!manifest.permissions.includes("sidePanel"));
        assert.ok(manifest.background.scripts.includes("src/background.js"));
        assert.equal(manifest.background.type, "module");
        assert.equal(manifest.sidebar_action.default_panel, "src/sidepanel.html");
      } else if (result.target === "safari") {
        // Safari has neither side panel nor sidebar: the panel is the toolbar popup.
        assert.equal(manifest.side_panel, undefined);
        assert.equal(manifest.sidebar_action, undefined);
        assert.equal(manifest.minimum_chrome_version, undefined);
        assert.ok(!manifest.permissions.includes("sidePanel"));
        assert.equal(manifest.action.default_popup, "src/sidepanel.html");
        assert.equal(manifest.background.service_worker, "src/background.js");
        assert.equal(manifest.background.type, "module");
        assert.equal(manifest.browser_specific_settings.safari.strict_min_version, "16.4");
        assert.equal(manifest.browser_specific_settings.gecko, undefined);
      } else {
        assert.equal(manifest.background.service_worker, "src/background.js");
        assert.equal(manifest.side_panel.default_path, "src/sidepanel.html");
      }
    }
  });
});

test("two independent build directories produce byte-identical archives", async () => {
  const first = mkdtempSync(path.join(tmpdir(), "search-build-first-"));
  const second = mkdtempSync(path.join(tmpdir(), "search-build-second-"));
  try {
    const left = await build({ outDir: first });
    const right = await build({ outDir: second });
    for (let index = 0; index < TARGETS.length; index += 1) {
      assert.equal(left[index].sha256, right[index].sha256, TARGETS[index]);
      assert.ok(
        readFileSync(left[index].zip).equals(readFileSync(right[index].zip)),
        `${TARGETS[index]} zip bytes differ`,
      );
    }
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});
