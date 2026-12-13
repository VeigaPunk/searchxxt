import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  DEFAULT_EDGE_PRODUCT_ID,
  buildPlan,
  describePlan,
  executePlan,
  missingEnvironment,
} from "../tools/publish.mjs";

const CHROME_ENV = {
  CHROME_CLIENT_ID: "client-id-value",
  CHROME_CLIENT_SECRET: "client-secret-value",
  CHROME_REFRESH_TOKEN: "refresh-token-value",
  CHROME_PUBLISHER_ID: "publisher-value",
  CHROME_ITEM_ID: "item-value",
};

const EDGE_ENV = {
  EDGE_CLIENT_ID: "edge-client-value",
  EDGE_API_KEY: "edge-api-key-value",
};

const AMO_ENV = {
  AMO_API_KEY: "amo-key-value",
  AMO_API_SECRET: "amo-secret-value",
};

function response(status, body, headers = {}) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: new Headers(headers),
    text: async () => text,
  };
}

function tempDist() {
  const dir = mkdtempSync(path.join(tmpdir(), "search-publish-"));
  writeFileSync(path.join(dir, "chrome.zip"), Buffer.from("chrome"));
  writeFileSync(path.join(dir, "edge.zip"), Buffer.from("edge"));
  mkdirSync(path.join(dir, "firefox"), { recursive: true });
  return dir;
}

test("the dry-run plan redacts every Chrome secret and names the v2 endpoints", () => {
  const plan = buildPlan({ store: "chrome", env: CHROME_ENV, distDir: tempDist() });
  const output = describePlan(plan, CHROME_ENV).join("\n");
  for (const secret of [
    CHROME_ENV.CHROME_CLIENT_ID,
    CHROME_ENV.CHROME_CLIENT_SECRET,
    CHROME_ENV.CHROME_REFRESH_TOKEN,
  ]) {
    assert.equal(output.includes(secret), false, "a credential leaked into the dry run");
  }
  assert.match(output, /publisher-value/);
  assert.match(output, /chromewebstore\.googleapis\.com\/upload\/v2\/publishers\/publisher-value\/items\/item-value:upload/);
  assert.match(output, /items\/item-value:publish/);
  assert.match(output, /items\/item-value:fetchStatus/);
  assert.match(output, /Authorization: <redacted>/);
  assert.equal(missingEnvironment("chrome", CHROME_ENV).length, 0);
});

test("Chrome execution exchanges the token, uploads, publishes and reports", async () => {
  const distDir = tempDist();
  const calls = [];
  const replies = [
    response(200, { access_token: "access-token-1", expires_in: 3600 }),
    response(200, { uploadState: "SUCCEEDED" }),
    response(200, { lastAsyncUploadState: "SUCCEEDED" }),
    response(200, { state: "PENDING_REVIEW" }),
    response(200, { submittedItemRevisionStatus: { state: "PENDING_REVIEW" } }),
  ];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = replies.shift();
    assert.ok(next, `unexpected request: ${url}`);
    return next;
  };
  try {
    const plan = buildPlan({ store: "chrome", env: CHROME_ENV, distDir });
    await executePlan(plan, { env: CHROME_ENV, fetchImpl, sleep: async () => {}, log: () => {} });
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }

  assert.equal(calls.length, 5);
  assert.match(calls[0].init.body, /client_id=client-id-value/);
  assert.match(calls[0].init.body, /refresh_token=refresh-token-value/);
  assert.equal(calls[1].url, "https://chromewebstore.googleapis.com/upload/v2/publishers/publisher-value/items/item-value:upload");
  assert.equal(calls[1].init.headers.Authorization, "Bearer access-token-1");
  assert.equal(Buffer.isBuffer(calls[1].init.body), true);
  assert.equal(calls[1].init.body.toString("utf8"), "chrome");
  assert.equal(calls[3].url, "https://chromewebstore.googleapis.com/v2/publishers/publisher-value/items/item-value:publish");
  assert.equal(calls[3].init.body, JSON.stringify({ publishType: "DEFAULT_PUBLISH" }));
});

test("the Edge plan uses ApiKey and X-ClientID and the default product", () => {
  const plan = buildPlan({ store: "edge", env: EDGE_ENV, distDir: tempDist(), notes: "Notes 0.1.1" });
  const output = describePlan(plan, EDGE_ENV).join("\n");
  assert.equal(output.includes(EDGE_ENV.EDGE_API_KEY), false);
  assert.equal(output.includes(EDGE_ENV.EDGE_CLIENT_ID), false);
  assert.match(output, new RegExp(`/v1/products/${DEFAULT_EDGE_PRODUCT_ID}/submissions/draft/package`));
  assert.match(output, /X-ClientID: <redacted>/);
  assert.match(output, /"notes":"Notes 0\.1\.1"/);
});

test("Edge execution polls the package and submission operations", async () => {
  const distDir = tempDist();
  const calls = [];
  const replies = [
    response(202, undefined, { location: "https://api.addons.microsoftedge.microsoft.com/v1/products/x/operations/op-upload" }),
    response(200, { status: "InProgress" }),
    response(200, { status: "Succeeded" }),
    response(202, undefined, { location: "https://api.addons.microsoftedge.microsoft.com/v1/products/x/operations/op-publish" }),
    response(200, { status: "Succeeded" }),
  ];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return replies.shift() ?? response(500, { error: "unexpected" });
  };
  try {
    const plan = buildPlan({ store: "edge", env: EDGE_ENV, distDir, notes: "Review me" });
    await executePlan(plan, { env: EDGE_ENV, fetchImpl, sleep: async () => {}, log: () => {} });
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }

  assert.equal(calls.length, 5);
  assert.match(calls[0].url, new RegExp(`/v1/products/${DEFAULT_EDGE_PRODUCT_ID}/submissions/draft/package$`));
  assert.equal(calls[0].init.headers.Authorization, "ApiKey edge-api-key-value");
  assert.equal(calls[0].init.headers["X-ClientID"], "edge-client-value");
  assert.match(calls[1].url, /operations\/op-upload$/);
  assert.match(calls[3].url, /\/submissions$/);
  assert.equal(calls[3].init.body, JSON.stringify({ notes: "Review me" }));
  assert.match(calls[4].url, /operations\/op-publish$/);
});

test("a live run refuses to start without credentials", async () => {
  const plan = buildPlan({ store: "firefox", env: {}, distDir: tempDist() });
  await assert.rejects(
    executePlan(plan, { env: {} }),
    (error) => error.message.includes("AMO_API_KEY") && error.message.includes("AMO_API_SECRET"),
  );
});

test("the Firefox plan runs web-ext sign with secrets only in the environment", async () => {
  const distDir = tempDist();
  const output = describePlan(buildPlan({ store: "firefox", env: AMO_ENV, distDir }), AMO_ENV).join("\n");
  assert.equal(output.includes(AMO_ENV.AMO_API_KEY), false);
  assert.equal(output.includes(AMO_ENV.AMO_API_SECRET), false);
  assert.match(output, /command: web-ext sign --channel=listed/);
  assert.match(output, /WEB_EXT_API_KEY=<redacted:AMO_API_KEY>/);

  const spawns = [];
  const spawnImpl = (command, args, options) => {
    spawns.push({ command, args, env: options.env });
    const child = new EventEmitter();
    setImmediate(() => child.emit("exit", 0));
    return child;
  };
  const plan = buildPlan({ store: "firefox", env: AMO_ENV, distDir });
  await executePlan(plan, { env: AMO_ENV, spawnImpl, log: () => {} });
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].command, "web-ext");
  assert.ok(spawns[0].args.includes("--channel=listed"));
  assert.ok(spawns[0].args.some((argument) => argument.startsWith("--amo-metadata=")));
  assert.equal(spawns[0].env.WEB_EXT_API_KEY, AMO_ENV.AMO_API_KEY);
  assert.equal(spawns[0].env.WEB_EXT_API_SECRET, AMO_ENV.AMO_API_SECRET);
  assert.equal(spawns[0].args.join(" ").includes(AMO_ENV.AMO_API_SECRET), false);
});

test("the CLI is a dry run by default", () => {
  const output = execFileSync(process.execPath, ["tools/publish.mjs", "--store", "edge"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { PATH: process.env.PATH },
    encoding: "utf8",
  });
  assert.match(output, /mode: dry run \(no request is sent\)/);
  assert.match(output, /body: file edge\.zip/);
});
