// Publishes the built packages to the three stores, or prints exactly what it
// would send. Dependency-free: uses global fetch and Node's child_process.
//
//   node tools/publish.mjs --store all                    # dry run (default)
//   node tools/publish.mjs --store chrome --no-dry-run    # real upload
//   node tools/publish.mjs --store edge --notes "..." --no-dry-run
//
// Dry run prints every request with credentials redacted. Real mode reads the
// credentials from the environment and refuses to start when one is missing.
// The APIs and their current documentation:
//
//   Chrome Web Store API v2 (v1 stopped being supported on 2026-10-15)
//     https://developer.chrome.com/docs/webstore/using-api
//   Microsoft Edge Add-ons API v1.1
//     https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api
//   Firefox AMO via `web-ext sign --channel=listed`
//     https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign
//
// Nothing is submitted automatically from CI until the publish workflow is
// dispatched with real credentials; there are no credentials in this repository.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const STORE_NAMES = ["chrome", "edge", "firefox"];
export const DEFAULT_EDGE_PRODUCT_ID = "bb0d37df-3552-465d-853e-1730900ba5c6";

export const STORE_LABELS = {
  chrome: "Chrome Web Store",
  edge: "Microsoft Edge Add-ons",
  firefox: "Firefox AMO",
};

/** Credentials and identifiers each store's plan needs. */
export const REQUIRED_ENV = {
  chrome: [
    { name: "CHROME_CLIENT_ID", secret: true, what: "OAuth client ID" },
    { name: "CHROME_CLIENT_SECRET", secret: true, what: "OAuth client secret" },
    { name: "CHROME_REFRESH_TOKEN", secret: true, what: "OAuth refresh token" },
    { name: "CHROME_PUBLISHER_ID", secret: false, what: "Chrome Web Store publisher ID" },
    { name: "CHROME_ITEM_ID", secret: false, what: "32-character extension item ID" },
  ],
  edge: [
    { name: "EDGE_CLIENT_ID", secret: true, what: "Partner Center client ID" },
    { name: "EDGE_API_KEY", secret: true, what: "Partner Center API key" },
    {
      name: "EDGE_PRODUCT_ID",
      secret: false,
      what: "Partner Center product ID (defaults to the Search product)",
      default: DEFAULT_EDGE_PRODUCT_ID,
    },
  ],
  firefox: [
    { name: "AMO_API_KEY", secret: true, what: "AMO API key / JWT issuer" },
    { name: "AMO_API_SECRET", secret: true, what: "AMO API secret / JWT signing secret" },
  ],
};

class MissingEnvironmentError extends Error {
  constructor(missing) {
    super(`missing environment variables: ${missing.map((item) => item.name).join(", ")}`);
    this.missing = missing;
  }
}

/** True when every required value is present (after defaults). */
export function missingEnvironment(store, env = process.env) {
  return REQUIRED_ENV[store].filter((item) => !item.default && !env[item.name]);
}

/**
 * Describes every request needed to publish one store's package. No network
 * calls and no secret values in the returned plan (secrets are referenced by
 * environment variable name).
 *
 * @param {{ store: string, env?: object, distDir?: string, notes?: string, version?: string }} options
 */
export function buildPlan({ store, env = process.env, distDir = path.join(ROOT, "dist"), notes = "", version = "" }) {
  if (!STORE_NAMES.includes(store)) throw new Error(`unknown store: ${store}`);
  const scope = {
    env,
    values: {},
    notes: notes || "Search store submission",
    distDir,
  };
  const steps =
    store === "chrome" ? chromeSteps(scope) : store === "edge" ? edgeSteps(scope) : firefoxSteps(scope);
  return {
    store,
    label: STORE_LABELS[store],
    version,
    distDir,
    notes: scope.notes,
    steps,
    missing: missingEnvironment(store, env),
  };
}

function chromeSteps() {
  const publisherId = "{{CHROME_PUBLISHER_ID}}";
  const itemId = "{{CHROME_ITEM_ID}}";
  const base = `https://chromewebstore.googleapis.com/v2/publishers/${publisherId}/items/${itemId}`;
  const auth = [{ name: "Authorization", value: "Bearer {{accessToken}}" }];
  return [
    {
      id: "token",
      kind: "http",
      method: "POST",
      url: "https://oauth2.googleapis.com/token",
      headers: [{ name: "Content-Type", value: "application/x-www-form-urlencoded" }],
      body: {
        type: "form",
        fields: [
          { name: "client_id", env: "CHROME_CLIENT_ID", secret: true },
          { name: "client_secret", env: "CHROME_CLIENT_SECRET", secret: true },
          { name: "grant_type", value: "refresh_token" },
          { name: "refresh_token", env: "CHROME_REFRESH_TOKEN", secret: true },
        ],
      },
      capture: { from: "json", path: "access_token", as: "accessToken" },
      describe: "exchange the refresh token for an access token",
    },
    {
      id: "upload",
      kind: "http",
      method: "POST",
      url: `https://chromewebstore.googleapis.com/upload/v2/publishers/${publisherId}/items/${itemId}:upload`,
      headers: [...auth, { name: "Content-Type", value: "application/zip" }],
      body: { type: "file", file: "chrome.zip" },
      capture: { from: "json", path: "uploadState", as: "uploadState" },
      describe: "upload chrome.zip to the item's draft",
    },
    {
      id: "upload-status",
      kind: "poll",
      method: "GET",
      url: `${base}:fetchStatus`,
      headers: auth,
      field: "lastAsyncUploadState",
      success: ["SUCCEEDED"],
      failure: ["FAILED", "NOT_FOUND"],
      intervalMs: 5_000,
      maxAttempts: 60,
      describe: "poll the upload until it reaches SUCCEEDED",
    },
    {
      id: "publish",
      kind: "http",
      method: "POST",
      url: `${base}:publish`,
      headers: [...auth, { name: "Content-Type", value: "application/json" }],
      body: { type: "json", value: { publishType: "DEFAULT_PUBLISH" } },
      capture: { from: "json", path: "state", as: "publishState" },
      describe: "submit the new version for review",
    },
    {
      id: "review-status",
      kind: "report",
      method: "GET",
      url: `${base}:fetchStatus`,
      headers: auth,
      describe: "report the submitted revision state after publishing",
    },
  ];
}

function edgeSteps() {
  const product = "{{EDGE_PRODUCT_ID}}";
  const root = `https://api.addons.microsoftedge.microsoft.com/v1/products/${product}`;
  const auth = [
    { name: "Authorization", value: "ApiKey {{EDGE_API_KEY}}" },
    { name: "X-ClientID", value: "{{EDGE_CLIENT_ID}}" },
  ];
  return [
    {
      id: "upload",
      kind: "http",
      method: "POST",
      url: `${root}/submissions/draft/package`,
      headers: [...auth, { name: "Content-Type", value: "application/zip" }],
      body: { type: "file", file: "edge.zip" },
      capture: { from: "header", name: "location", as: "operationId" },
      expectStatus: [202],
      describe: "upload edge.zip to the draft submission",
    },
    {
      id: "upload-status",
      kind: "poll",
      method: "GET",
      url: `${root}/submissions/draft/package/operations/{{operationId}}`,
      headers: auth,
      field: "status",
      success: ["Succeeded"],
      failure: ["Failed"],
      intervalMs: 5_000,
      maxAttempts: 60,
      describe: "poll the package operation until it succeeds",
    },
    {
      id: "publish",
      kind: "http",
      method: "POST",
      url: `${root}/submissions`,
      headers: [...auth, { name: "Content-Type", value: "application/json" }],
      body: { type: "json", value: { notes: "{{notes}}" } },
      capture: { from: "header", name: "location", as: "operationId" },
      expectStatus: [202],
      fallbackPlainText: true,
      describe: "create the submission with certification notes",
    },
    {
      id: "publish-status",
      kind: "poll",
      method: "GET",
      url: `${root}/submissions/operations/{{operationId}}`,
      headers: auth,
      field: "status",
      success: ["Succeeded"],
      failure: ["Failed"],
      intervalMs: 5_000,
      maxAttempts: 60,
      describe: "poll the submission operation until it succeeds",
    },
  ];
}

function firefoxSteps(scope) {
  const artifacts = path.join(scope.distDir, "submission", "firefox", "signed");
  return [
    {
      id: "sign",
      kind: "command",
      command: "web-ext",
      args: [
        "sign",
        "--channel=listed",
        "--source-dir={{distDir}}/firefox",
        `--artifacts-dir=${artifacts}`,
        "--amo-metadata={{distDir}}/submission/firefox/amo-metadata.json",
        "--approval-timeout=0",
      ],
      env: [
        { name: "WEB_EXT_API_KEY", env: "AMO_API_KEY", secret: true },
        { name: "WEB_EXT_API_SECRET", env: "AMO_API_SECRET", secret: true },
      ],
      describe: "upload to AMO and request a listed-channel signature (approval is not awaited)",
    },
  ];
}

// ---------------------------------------------------------------------------
// Dry-run rendering

/** Resolves {{PLACEHOLDERS}} from environment names and captured values. */
export const CAPTURED_VALUES = new Set(["accessToken", "uploadState", "publishState", "operationId"]);

export function resolveTemplate(template, scope) {
  return String(template).replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, name) => {
    if (name in scope.values) return scope.values[name];
    if (CAPTURED_VALUES.has(name)) return `<captured:${name}>`;
    if (name === "notes") return scope.notes;
    if (name === "distDir") return scope.distDir;
    for (const list of Object.values(REQUIRED_ENV)) {
      const entry = list.find((item) => item.name === name);
      if (entry) {
        const value = scope.env[name] ?? entry.default;
        return value === undefined ? `<unset:${name}>` : value;
      }
    }
    return match;
  });
}

function redactedValue(header, scope) {
  if (/authorization|api[-_]?key|client[-_]?id|secret/i.test(header.name)) return "<redacted>";
  return resolveTemplate(header.value, scope);
}

function describeBody(step, scope) {
  const body = step.body;
  if (!body || body.type === "none") return [];
  if (body.type === "form") {
    const parts = body.fields.map((field) =>
      field.secret ? `${field.name}=<redacted:${field.env}>` : `${field.name}=${field.value}`,
    );
    return [`  body: ${parts.join(" & ")}`];
  }
  if (body.type === "json") {
    const rendered = JSON.stringify(body.value).replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, name) =>
      name === "notes" ? scope.notes : resolveTemplate(match, scope),
    );
    return [`  body: ${rendered}`];
  }
  if (body.type === "file") {
    const file = path.join(scope.distDir, body.file);
    const exists = existsSync(file);
    const size = exists ? `${statSync(file).size} bytes` : "missing, run `npm run release` first";
    return [`  body: file ${body.file} (${size})`];
  }
  return [];
}

/** Printable lines for one plan. Secrets never appear. */
export function describePlan(plan, env = process.env, { dryRun = true } = {}) {
  const scope = {
    env,
    values: {},
    notes: plan.notes ?? "Search store submission",
    distDir: plan.distDir,
  };
  const lines = [];
  lines.push(`${plan.label}${plan.version ? ` — Search ${plan.version}` : ""}`);
  lines.push(dryRun ? "  mode: dry run (no request is sent)" : "  mode: live");
  for (const item of REQUIRED_ENV[plan.store]) {
    const value = env[item.name] ?? item.default;
    if (value === undefined) lines.push(`  ${item.name}: <unset> (${item.what})`);
    else if (item.secret) lines.push(`  ${item.name}: <set, redacted> (${item.what})`);
    else lines.push(`  ${item.name}: ${value} (${item.what})`);
  }
  plan.steps.forEach((step, index) => {
    lines.push(`  ${index + 1}. ${step.describe}`);
    if (step.kind === "command") {
      const args = step.args.map((argument) => resolveTemplate(argument, scope));
      lines.push(`     command: ${step.command} ${args.join(" ")}`);
      for (const entry of step.env ?? []) {
        const value = env[entry.env];
        lines.push(`     env: ${entry.name}=${entry.secret ? `<redacted:${entry.env}>` : value}`);
      }
      return;
    }
    lines.push(`     ${step.method} ${resolveTemplate(step.url, scope)}`);
    for (const header of step.headers ?? []) {
      lines.push(`     ${header.name}: ${redactedValue(header, scope)}`);
    }
    for (const line of describeBody(step, scope)) lines.push(`     ${line.trim()}`);
    if (step.kind === "poll") {
      lines.push(`     until ${step.field} ∈ {${step.success.join(", ")}} (every ${step.intervalMs} ms)`);
    }
    if (step.kind === "report") lines.push("     (result only; not part of publishing)");
  });
  return lines;
}

// ---------------------------------------------------------------------------
// Execution

function resolveHeaders(headers, scope) {
  const result = {};
  for (const header of headers ?? []) {
    let value = resolveTemplate(header.value, scope);
    if (header.value === "Bearer {{accessToken}}") value = `Bearer ${scope.values.accessToken}`;
    if (header.value === "ApiKey {{EDGE_API_KEY}}") value = `ApiKey ${scope.env.EDGE_API_KEY}`;
    result[header.name] = value;
  }
  return result;
}

function resolveBody(step, scope) {
  if (!step.body || step.body.type === "none") return undefined;
  if (step.body.type === "form") {
    const params = new URLSearchParams();
    for (const field of step.body.fields) {
      params.set(field.name, field.value ?? scope.env[field.env] ?? "");
    }
    return { body: params.toString() };
  }
  if (step.body.type === "json") {
    const rendered = JSON.parse(
      JSON.stringify(step.body.value).replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, name) =>
        name === "notes" ? scope.notes : resolveTemplate(match, scope),
      ),
    );
    return { body: JSON.stringify(rendered) };
  }
  if (step.body.type === "file") {
    const file = path.join(scope.distDir, step.body.file);
    if (!existsSync(file)) throw new Error(`package not found: ${file}; run \`npm run release\` first`);
    return { body: readFileSync(file) };
  }
  throw new Error(`unknown body type: ${step.body.type}`);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readResponse(response) {
  const text = await response.text();
  return { text, json: parseJson(text) };
}

function errorSnippet(text, limit = 400) {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
}

function operationIdFrom(location) {
  if (!location) throw new Error("response has no Location header");
  const clean = location.split("?")[0].replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1);
}

function capture(step, response, payload) {
  if (!step.capture) return undefined;
  const { from, path: pathExpression, name, as } = step.capture;
  let value;
  if (from === "header") value = response.headers.get(name);
  else if (from === "json") value = pathExpression.split(".").reduce((object, key) => object?.[key], payload);
  if (as === "operationId") value = operationIdFrom(value);
  if (value === undefined || value === null) {
    throw new Error(`${step.id}: response did not contain ${from} ${pathExpression ?? name}`);
  }
  return value;
}

/**
 * Runs a plan. Injected fetch/sleep/spawn make this testable without network.
 *
 * @param {ReturnType<typeof buildPlan>} plan
 * @param {{ env?: object, fetchImpl?: Function, sleep?: Function, spawnImpl?: Function, log?: Function }} options
 */
export async function executePlan(plan, options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((line) => console.log(line));
  const missing = missingEnvironment(plan.store, env);
  if (missing.length > 0) throw new MissingEnvironmentError(missing);

  const scope = {
    env,
    values: {},
    notes: plan.notes ?? "Search store submission",
    distDir: plan.distDir,
  };

  for (const step of plan.steps) {
    if (step.kind === "command") {
      await runCommand(step, scope, options);
      continue;
    }
    if (step.kind === "report") {
      const url = resolveTemplate(step.url, scope);
      const response = await fetchImpl(url, { method: step.method, headers: resolveHeaders(step.headers, scope) });
      const payload = (await readResponse(response)).json;
      log(`  ${step.id}: ${JSON.stringify(payload?.submittedItemRevisionStatus ?? payload ?? {})}`);
      continue;
    }
    if (step.kind === "http") {
      const url = resolveTemplate(step.url, scope);
      const headers = resolveHeaders(step.headers, scope);
      const resolved = resolveBody(step, scope);
      Object.assign(headers, resolved?.headers ?? {});
      const init = { method: step.method, headers };
      if (resolved) init.body = resolved.body;
      log(`→ ${step.method} ${url}`);
      let response = await fetchImpl(url, init);
      let { text, json } = await readResponse(response);
      if (step.fallbackPlainText && response.status === 400) {
        // Microsoft's docs describe this body as JSON in one page and plain
        // text in the reference; try the documented plain-text fallback.
        log(`  ${step.id}: 400 from the JSON body, retrying as plain text`);
        response = await fetchImpl(url, {
          method: step.method,
          headers: { ...headers, "Content-Type": "text/plain" },
          body: scope.notes,
        });
        ({ text, json } = await readResponse(response));
      }
      const expected = step.expectStatus ?? [];
      if (!response.ok && !expected.includes(response.status)) {
        throw new Error(
          `${plan.store} ${step.id}: HTTP ${response.status} ${response.statusText}: ${errorSnippet(text)}`,
        );
      }
      const captured = capture(step, response, json);
      if (captured !== undefined) scope.values[step.capture.as] = captured;
      log(`  ${step.id}: ${response.status}${captured === undefined ? "" : ` ${step.capture.as}=${captured}`}`);
      continue;
    }
    if (step.kind === "poll") {
      const url = resolveTemplate(step.url, scope);
      const headers = resolveHeaders(step.headers, scope);
      for (let attempt = 1; attempt <= step.maxAttempts; attempt += 1) {
        const response = await fetchImpl(url, { method: step.method, headers });
        const { text, json } = await readResponse(response);
        if (!response.ok) {
          throw new Error(`${plan.store} ${step.id}: HTTP ${response.status}: ${errorSnippet(text)}`);
        }
        const last = json?.[step.field];
        if (step.success.includes(last)) {
          log(`  ${step.id}: ${step.field}=${last}`);
          break;
        }
        if (step.failure.includes(last)) {
          throw new Error(`${plan.store} ${step.id}: ${step.field}=${last} ${errorSnippet(text, 200)}`);
        }
        if (attempt === step.maxAttempts) {
          throw new Error(`${plan.store} ${step.id}: timed out waiting for ${step.field} (last ${last})`);
        }
        log(`  ${step.id}: ${step.field}=${last}, retrying in ${step.intervalMs} ms`);
        await sleep(step.intervalMs);
      }
    }
  }
  return scope.values;
}

function runCommand(step, scope, options) {
  const spawnImpl = options.spawnImpl ?? spawn;
  const log = options.log ?? ((line) => console.log(line));
  const args = step.args.map((argument) => resolveTemplate(argument, scope));
  const childEnv = { ...scope.env };
  for (const entry of step.env ?? []) {
    const value = scope.env[entry.env];
    if (value === undefined) throw new Error(`missing environment variable: ${entry.env}`);
    childEnv[entry.name] = value;
  }
  log(`→ ${step.command} ${args.join(" ")}`);
  return new Promise((resolve, reject) => {
    const child = spawnImpl(step.command, args, { env: childEnv, stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${step.command} exited with ${code}`));
    });
  });
}

// ---------------------------------------------------------------------------
// CLI

function parseArgs(argv) {
  const options = {
    stores: [],
    dryRun: true,
    distDir: path.join(ROOT, "dist"),
    notes: `Search ${JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version}: store submission with listing assets and package validation.`,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--store") {
      const value = argv[++index];
      if (!value) throw new Error("--store needs a value");
      options.stores = value === "all" ? STORE_NAMES : value.split(",");
      for (const store of options.stores) {
        if (!STORE_NAMES.includes(store)) throw new Error(`unknown store: ${store}`);
      }
    } else if (argument === "--dry-run") options.dryRun = true;
    else if (argument === "--no-dry-run") options.dryRun = false;
    else if (argument === "--dist") options.distDir = path.resolve(argv[++index] ?? options.distDir);
    else if (argument === "--notes") options.notes = argv[++index] ?? options.notes;
    else if (argument === "--help" || argument === "-h") {
      console.log(
        "Usage: node tools/publish.mjs --store chrome|edge|firefox|all [--dry-run|--no-dry-run] [--dist DIR] [--notes TEXT]",
      );
      process.exitCode = 0;
      return null;
    } else throw new Error(`unknown argument: ${argument}`);
  }
  if (options.stores.length === 0) options.stores = STORE_NAMES;
  return options;
}

async function main(argv) {
  const options = parseArgs(argv);
  if (!options) return;
  const errors = [];
  for (const store of options.stores) {
    const plan = buildPlan({
      store,
      env: process.env,
      distDir: options.distDir,
      notes: options.notes,
      version: JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version,
    });
    for (const line of describePlan(plan, process.env, { dryRun: options.dryRun })) console.log(line);
    if (options.dryRun) {
      if (plan.missing.length > 0) {
        console.log(`  credentials missing for a real run: ${plan.missing.map((item) => item.name).join(", ")}`);
      }
      console.log("");
      continue;
    }
    if (plan.missing.length > 0) {
      errors.push(`${store}: missing ${plan.missing.map((item) => item.name).join(", ")}`);
      console.error(`error: ${store}: missing ${plan.missing.map((item) => item.name).join(", ")}`);
      continue;
    }
    try {
      await executePlan(plan, { env: process.env });
      console.log(`${store}: done\n`);
    } catch (error) {
      errors.push(`${store}: ${error.message}`);
      console.error(`error: ${store}: ${error.message}`);
    }
  }
  if (errors.length > 0) process.exitCode = 1;
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`publish failed: ${error.message}`);
    process.exitCode = 1;
  });
}
