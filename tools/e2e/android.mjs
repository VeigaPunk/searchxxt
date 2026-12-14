// Firefox for Android verification on the andypip emulator.
//
//   export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
//   NODE_PATH=$(npm root -g) node tools/e2e/android.mjs
//
// The harness:
//   - boots/uses the dedicated guest (emulator-5592 by default; 5590/5600 are
//     other tasks' devices and are refused unless ALLOW_FOREIGN_DEVICE=1),
//   - installs Mozilla's official Fenix x86_64 APK when it is missing,
//   - builds the Firefox-for-Android target from tools/browser-targets.mjs,
//   - puts a throwaway CA and proxy prefs into the guest's Firefox profile, so the
//     extension's real requests reach tools/e2e/android-proxy.mjs (a CONNECT MITM
//     stand-in) with nothing leaving the machine,
//   - installs the extension as a temporary add-on with web-ext, then drives the
//     real options page and panel tab over Firefox's remote debugging protocol,
//   - asserts the Android compat surface: no contextMenus/sidebar/sidePanel APIs,
//     the panel opening as a tab, a rejected/accepted key, a streamed answer and
//     Stop.
//
// Evidence (screenshots + android-results.json) lands in EVIDENCE.

import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { manifestFor } from "../browser-targets.mjs";
import { createCertificates } from "./mock-provider.mjs";
import { Rdp } from "./android-rdp.mjs";

const DEVICE = process.env.ANDROID_DEVICE ?? "emulator-5592";
const FOREIGN_DEVICES = new Set(["emulator-5590", "emulator-5600"]);
const SDK = process.env.ANDROID_SDK ?? path.join(homedir(), "Android/Sdk");
const ADB = process.env.ADB ?? path.join(SDK, "platform-tools/adb");
const EMULATOR = path.join(SDK, "emulator/emulator");
const REPO = path.resolve(import.meta.dirname, "../..");
const SCRATCH = process.env.SCRATCH ?? "/fast/scratch/searchxxt-store/verify/android";
const EVIDENCE = process.env.EVIDENCE ?? path.join(SCRATCH, "evidence");
const TMP = path.join(SCRATCH, "tmp");
const AVD_HOME = process.env.ANDROID_AVD_HOME ?? path.join(SCRATCH, "avd");
const AVD_NAME = process.env.ANDROID_AVD ?? "searchxxt_verify";
const DIST = path.join(TMP, "dist-firefox-android");
const PROFILE_EDIT = path.join(TMP, "profile-edit");
const CERT_DIR = path.join(SCRATCH, "mitm");
const APK = process.env.FIREFOX_APK ?? path.join(SCRATCH, "dl/fenix-162.0.multi.android-x86_64.apk");
const APK_URL =
  process.env.FIREFOX_APK_URL ??
  "https://ftp.mozilla.org/pub/fenix/releases/162.0/android/fenix-162.0-android-x86_64/fenix-162.0.multi.android-x86_64.apk";
const WEB_EXT = process.env.WEB_EXT ?? "web-ext";
const FAKE_KEY = "BSAfakekey123";
const PROVIDER = "brave";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const helpers = { webExt: null, proxy: null, rdp: null };
function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
function note(message) {
  results.push({ name: "note", ok: true, detail: message, note: true });
  console.log(`NOTE  ${message}`);
}

function adb(args, options = {}) {
  return execFileSync(ADB, ["-s", DEVICE, ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
}
function adbTrim(args) {
  return adb(args).trim();
}
function screenshot(name) {
  const bytes = adb(["exec-out", "screencap", "-p"], { encoding: "buffer" });
  const file = path.join(EVIDENCE, name);
  writeFileSync(file, bytes);
  console.log(`    screenshot: ${name} (${bytes.length} bytes)`);
  return name;
}

function deviceOnline() {
  try {
    return execFileSync(ADB, ["devices"], { encoding: "utf8" }).includes(`${DEVICE}\tdevice`);
  } catch {
    return false;
  }
}

async function ensureDevice() {
  if (!existsSync(ADB)) throw new Error(`adb not found at ${ADB}; set ANDROID_SDK`);
  if (!deviceOnline()) {
    const avdConfig = path.join(AVD_HOME, `${AVD_NAME}.ini`);
    if (!existsSync(avdConfig)) {
      throw new Error(
        `${DEVICE} is not running and no AVD ${AVD_NAME} exists at ${avdConfig}. ` +
          `Start it as documented in tools/e2e/README.md, or set ANDROID_DEVICE to a running guest.`,
      );
    }
    console.log(`starting ${AVD_NAME} on ${DEVICE.replace("emulator-", "-port ")}`);
    mkdirSync(TMP, { recursive: true });
    const log = path.join(TMP, `${DEVICE}-emulator.log`);
    const child = spawn(
      EMULATOR,
      [
        "-avd", AVD_NAME,
        "-port", DEVICE.replace("emulator-", ""),
        "-no-window", "-no-audio", "-no-boot-anim", "-no-snapshot-save",
        "-gpu", "host", "-memory", "2048", "-cores", "4",
        "-selinux", "permissive", "-writable-system",
      ],
      { env: { ...process.env, ANDROID_AVD_HOME: AVD_HOME }, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk) => writeFileSync(log, chunk, { flag: "a" }));
    child.stderr.on("data", (chunk) => writeFileSync(log, chunk, { flag: "a" }));
    child.unref();
    for (let attempt = 0; attempt < 180 && !deviceOnline(); attempt += 1) await sleep(1000);
    if (!deviceOnline()) throw new Error(`the emulator did not come online; see ${log}`);
  }
  adb(["wait-for-device"]);
  // `adb root` restarts adbd a moment after it returns, which drops a later command with
  // "device offline"; ask only when needed, then wait until a root shell answers.
  const isRoot = () => {
    try {
      return adbTrim(["shell", "id", "-u"]) === "0";
    } catch {
      return false;
    }
  };
  if (!isRoot()) {
    try {
      adb(["root"]);
    } catch {
      // "adbd is already running as root" exits nonzero on some builds.
    }
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleep(1000);
      try {
        adb(["wait-for-device"]);
      } catch {
        continue;
      }
      if (isRoot()) break;
    }
  }
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (adbTrim(["shell", "getprop", "sys.boot_completed"]) === "1") return;
    await sleep(1000);
  }
  throw new Error("sys.boot_completed never became 1");
}

function firefoxVersion() {
  try {
    return adbTrim(["shell", "dumpsys", "package", "org.mozilla.firefox"])
      .split("\n")
      .find((line) => line.includes("versionName="))
      ?.split("versionName=")[1]
      ?.trim();
  } catch {
    return null;
  }
}

async function ensureFirefox() {
  if (!firefoxVersion()) {
    if (!existsSync(APK)) {
      console.log(`downloading ${APK_URL}`);
      mkdirSync(path.dirname(APK), { recursive: true });
      const response = await fetch(APK_URL);
      if (!response.ok) throw new Error(`APK download failed: HTTP ${response.status} ${APK_URL}`);
      writeFileSync(APK, Buffer.from(await response.arrayBuffer()));
    }
    console.log(`installing ${APK}`);
    adb(["install", "-r", APK], { stdio: ["ignore", "pipe", "pipe"] });
  }
  const version = firefoxVersion();
  if (!version) throw new Error("org.mozilla.firefox is not installed after install");
  const major = Number(version.split(".")[0]);
  check(`Firefox for Android is version ${version}`, major >= 142, `gecko_android.strict_min_version=142.0`);
  return version;
}

/** Builds the Firefox-for-Android target exactly as tools/browser-targets.mjs defines it. */
function buildTarget() {
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });
  cpSync(path.join(REPO, "src"), path.join(DIST, "src"), { recursive: true });
  cpSync(path.join(REPO, "icons"), path.join(DIST, "icons"), { recursive: true });
  const manifest = manifestFor("firefox-android");
  writeFileSync(path.join(DIST, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  check("the Android target has no sidebar_action", !manifest.sidebar_action);
  check(
    "the Android target declares gecko_android 142.0",
    manifest.browser_specific_settings?.gecko_android?.strict_min_version === "142.0",
    String(manifest.browser_specific_settings?.gecko_android?.strict_min_version),
  );
  return manifest;
}

function certutil(args) {
  return execFileSync("certutil", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** Injects the stand-in CA and proxy prefs into the guest's Firefox profile. */
async function prepareProfile() {
  const findProfile = () => {
    try {
      return adbTrim(["shell", "ls", "-dt", "/data/data/org.mozilla.firefox/files/mozilla/*.default"]).split("\n")[0].trim();
    } catch {
      return "";
    }
  };
  // A freshly installed Fenix has no profile until it has run once.
  if (!findProfile()) {
    adb(["shell", "monkey", "-p", "org.mozilla.firefox", "-c", "android.intent.category.LAUNCHER", "1"], { stdio: ["ignore", "pipe", "pipe"] });
    await until(async () => findProfile() && adbTrim(["shell", `ls ${findProfile()}/prefs.js 2>/dev/null || true`]), {
      label: "Fenix's first profile",
      timeout: 60_000,
      interval: 1_000,
    });
    await sleep(3000);
  }
  adb(["shell", "am", "force-stop", "org.mozilla.firefox"]);
  const profile = findProfile();
  // web-ext needs Fenix's "Remote debugging via USB", off in a fresh install; it is a Fenix
  // app preference, not a Gecko one. Onboarding is marked done so the tab is not covered.
  const fenixPrefs = "/data/data/org.mozilla.firefox/shared_prefs/fenix_preferences.xml";
  for (const key of ["pref_key_remote_debugging", "pref_key_terms_accepted"]) {
    adb(["shell", `sed -i '/name="${key}"/d' ${fenixPrefs} && sed -i 's#</map>#    <boolean name="${key}" value="true" />\\n</map>#' ${fenixPrefs}`]);
  }
  if (!adb(["shell", `cat ${fenixPrefs}`]).includes('name="pref_key_remote_debugging" value="true"')) {
    throw new Error("could not turn on Fenix remote debugging");
  }
  if (!profile) throw new Error("no Firefox profile on the device");
  rmSync(PROFILE_EDIT, { recursive: true, force: true });
  mkdirSync(PROFILE_EDIT, { recursive: true });
  for (const file of ["cert9.db", "key4.db", "prefs.js"]) {
    const bytes = adb(["exec-out", "cat", `${profile}/${file}`], { encoding: "buffer" });
    writeFileSync(path.join(PROFILE_EDIT, file), bytes);
  }
  if (!existsSync(path.join(CERT_DIR, "mock-ca-cert.pem"))) {
    await createCertificates(CERT_DIR);
  }
  const ca = path.join(CERT_DIR, "mock-ca-cert.pem");
  try {
    certutil(["-D", "-n", "searchxxt-e2e-ca", "-d", `sql:${PROFILE_EDIT}`]);
  } catch {
    // No previous entry.
  }
  certutil(["-A", "-n", "searchxxt-e2e-ca", "-t", "C,C,C", "-i", ca, "-d", `sql:${PROFILE_EDIT}`]);
  const prefsPath = path.join(PROFILE_EDIT, "prefs.js");
  const prefs = readFileSync(prefsPath, "utf8");
  if (!prefs.includes("network.proxy.ssl_port")) {
    writeFileSync(
      prefsPath,
      `${prefs}${[
        'user_pref("network.proxy.type", 1);',
        'user_pref("network.proxy.http", "127.0.0.1");',
        'user_pref("network.proxy.http_port", 8080);',
        'user_pref("network.proxy.ssl", "127.0.0.1");',
        'user_pref("network.proxy.ssl_port", 8080);',
        'user_pref("network.proxy.no_proxies_on", "localhost, 127.0.0.1, ::1");',
        'user_pref("network.proxy.share_proxy_settings", true);',
        'user_pref("security.OCSP.enabled", 0);',
        "",
      ].join("\n")}`,
    );
  }
  const uid = adbTrim(["shell", "stat", "-c", "%u", "/data/data/org.mozilla.firefox"]);
  for (const file of ["cert9.db", "key4.db", "prefs.js"]) {
    adb(["push", path.join(PROFILE_EDIT, file), `${profile}/${file}`], { stdio: ["ignore", "pipe", "pipe"] });
  }
  adb(["shell", `chown ${uid}:${uid} ${profile}/cert9.db ${profile}/key4.db ${profile}/prefs.js`]);
  adb(["shell", `chmod 600 ${profile}/cert9.db ${profile}/key4.db ${profile}/prefs.js`]);
  adb(["shell", `restorecon -R ${profile} 2>/dev/null || true`]);
  console.log(`    prepared ${profile}`);
  return profile;
}

function startProxy() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "android-proxy.mjs"), "--cert-dir", CERT_DIR], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("the provider stand-in did not start")), 15_000);
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const line = buffer.split("\n").find((entry) => entry.trim().startsWith("{"));
      if (!line) return;
      clearTimeout(timer);
      resolve({ child, ...JSON.parse(line) });
    });
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.on("exit", (code) => {
      if (code) reject(new Error(`provider stand-in exited with ${code}`));
    });
  });
}

function startWebExt() {
  return new Promise((resolve, reject) => {
    const logFile = path.join(EVIDENCE, "web-ext.log");
    mkdirSync(EVIDENCE, { recursive: true });
    const child = spawn(
      WEB_EXT,
      [
        "run",
        "--target=firefox-android",
        `--android-device=${DEVICE}`,
        "--firefox-apk=org.mozilla.firefox",
        `--source-dir=${DIST}`,
        "--no-reload",
      ],
      { env: process.env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let log = "";
    let port = null;
    let installed = false;
    const timer = setTimeout(() => reject(new Error(`web-ext did not install the add-on in time. Log:\n${log.slice(-2000)}`)), 120_000);
    const onData = (chunk) => {
      log += chunk.toString("utf8");
      writeFileSync(logFile, log);
      const portMatch = log.match(/TCP port (\d+)/);
      if (portMatch) port = Number(portMatch[1]);
      if (/Installed .* as a temporary add-on/.test(log)) installed = true;
      if (port && installed) {
        clearTimeout(timer);
        resolve({ child, port, log: () => log, logFile });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`web-ext exited early (${code}). Log:\n${log.slice(-2000)}`));
    });
  });
}

function extensionUuid(profile) {
  const prefs = adb(["exec-out", "cat", `${profile}/prefs.js`], { encoding: "buffer" }).toString("utf8");
  const match = prefs.match(/search@searchxxt\\?":\\?"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/);
  return match?.[1] ?? null;
}

/** Tap Fenix's confirm button when its "extension was added" dialog is up. */
function dismissFirefoxDialog() {
  try {
    adb(["shell", "uiautomator", "dump", "/sdcard/ax-dump.xml"]);
    const xml = adb(["exec-out", "cat", "/sdcard/ax-dump.xml"]);
    const node = /resource-id="org\.mozilla\.firefox:id\/confirm_button"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml);
    if (!node) return;
    const x = Math.round((Number(node[1]) + Number(node[3])) / 2);
    const y = Math.round((Number(node[2]) + Number(node[4])) / 2);
    adb(["shell", "input", "tap", String(x), String(y)]);
    sleep(500);
  } catch {
    // No dialog to dismiss; the intent below opens the tab anyway.
  }
}

/** The current screen's UI tree (uiautomator), or "" when it cannot be read. */
function uiDump() {
  // A failed dump ("could not get idle state") leaves the previous file behind, so it is
  // removed first and the dump's own report is checked.
  try {
    adb(["shell", "rm", "-f", "/sdcard/ax-dump.xml"]);
    const report = adb(["shell", "uiautomator", "dump", "/sdcard/ax-dump.xml"], { stdio: ["ignore", "pipe", "pipe"] });
    if (!report.includes("dumped to")) return "";
    return adb(["exec-out", "cat", "/sdcard/ax-dump.xml"]);
  } catch {
    return "";
  }
}

/**
 * A fresh Fenix opens on its welcome cards, which cover every tab, then asks to become the
 * default browser (a system dialog, then its own card). Walk through them the way a user would:
 * Continue, Cancel, Not now. Each step is keyed to the screen's own heading, so nothing else on
 * screen is ever tapped. Returns the steps taken.
 */
async function completeOnboarding() {
  const steps = [
    { screen: "Welcome to Firefox", tap: "Continue" },
    { screen: "Set Firefox as your default browser app?", tap: "Cancel" },
    { screen: "Set as default browser", tap: "Not now" },
  ];
  const taken = [];
  let idle = 0;
  for (let attempt = 0; attempt < 40 && idle < 10; attempt += 1) {
    const xml = uiDump();
    const step = steps.find((entry) => xml.includes(`text="${entry.screen}"`));
    const node = step && new RegExp(`text="${step.tap}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(xml);
    if (node) {
      const x = Math.round((Number(node[1]) + Number(node[3])) / 2);
      const y = Math.round((Number(node[2]) + Number(node[4])) / 2);
      adb(["shell", "input", "tap", String(x), String(y)]);
      console.log(`    onboarding: "${step.screen}" -> ${step.tap}`);
      taken.push(step.tap);
      idle = 0;
    } else {
      idle += 1;
    }
    await sleep(1000);
  }
  return taken;
}

async function until(fn, { timeout = 15_000, interval = 300, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      // The content console can be briefly unresponsive while the page runs a
      // request; keep polling instead of failing the whole run.
      last = error.message;
    }
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(last)?.slice(0, 200)}`);
}

function control(port, pathname) {
  return fetch(`http://127.0.0.1:${port}${pathname}`).then((response) => response.text());
}

/**
 * What a phone user would notice first: horizontal overflow, the bundled font missing, or a
 * control smaller than a 44px touch target. Inline text links are reported separately; the
 * contract's 44px rule is for controls.
 */
const LAYOUT_PROBE = `JSON.stringify((() => {
  const width = document.documentElement.clientWidth;
  const visible = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.opacity !== "0";
  };
  const size = (element) => {
    const box = element.getBoundingClientRect();
    return { id: element.id || element.getAttribute("aria-label") || element.className || element.tagName, w: Math.round(box.width), h: Math.round(box.height) };
  };
  const controls = [...document.querySelectorAll('button, textarea, select, input:not([type=radio]):not([type=checkbox]):not([type=hidden]), label.tile, label.segment, .key-reveal')]
    .filter(visible).map(size).filter((box) => box.h < 44 || box.w < 44);
  const links = [...document.querySelectorAll("a")].filter(visible).map(size).filter((box) => box.h < 44);
  const family = "JetBrainsMonoNL Nerd Font Mono";
  return {
    width,
    dpr: devicePixelRatio,
    overflow: document.documentElement.scrollWidth > width + 1,
    coarse: matchMedia("(pointer: coarse)").matches,
    anyCoarse: matchMedia("(any-pointer: coarse)").matches,
    fontsLoaded: [...document.fonts].filter((face) => face.family.replace(/"/g, "") === family && face.status === "loaded").length,
    bodyFont: getComputedStyle(document.body).fontFamily.split(",")[0],
    smallControls: controls,
    smallLinks: links.length,
  };
})())`;

async function checkLayout(rdp, actor, page) {
  const layout = await rdp.evaluateJson(actor, LAYOUT_PROBE);
  check(`${page}: the tab is a phone-width viewport`, layout.width >= 320 && layout.width <= 420, `width=${layout.width} dpr=${layout.dpr} coarse=${layout.coarse}`);
  check(`${page}: nothing overflows horizontally`, layout.overflow === false);
  check(`${page}: the bundled font is loaded and used`, layout.fontsLoaded > 0 && layout.bodyFont.includes("JetBrainsMonoNL"), `${layout.fontsLoaded} face(s), body ${layout.bodyFont}`);
  if (layout.coarse) {
    check(`${page}: every control is at least 44px under a coarse pointer`, layout.smallControls.length === 0, JSON.stringify(layout.smallControls).slice(0, 400));
  } else {
    // The emulator's virtio touchscreen also declares a stylus, so Gecko reports a fine primary
    // pointer and the pages' (pointer: coarse) sizing is not in effect; a phone without a
    // stylus reports coarse. Record what this device gets instead of asserting it.
    note(
      `${page}: Gecko reports pointer: fine (any-pointer: coarse ${layout.anyCoarse}) on this emulator, so the 44px touch sizing is not in effect; ${layout.smallControls.length} control(s) under 44px: ${JSON.stringify(layout.smallControls.slice(0, 6))}`,
    );
  }
  if (layout.smallLinks) note(`${page}: ${layout.smallLinks} inline text link(s) are shorter than 44px`);
  return layout;
}

const optionsCard = `[...document.querySelectorAll(".provider-card")].find((card) => /Brave Search/.test(card.textContent))`;

async function run() {
  if (FOREIGN_DEVICES.has(DEVICE) && !process.env.ALLOW_FOREIGN_DEVICE) {
    throw new Error(`${DEVICE} belongs to another task; set ALLOW_FOREIGN_DEVICE=1 only if that task released it`);
  }
  mkdirSync(EVIDENCE, { recursive: true });
  mkdirSync(TMP, { recursive: true });

  await ensureDevice();
  const androidVersion = adbTrim(["shell", "getprop", "ro.build.version.release"]);
  const abi = adbTrim(["shell", "getprop", "ro.product.cpu.abi"]);
  console.log(`device ${DEVICE}: Android ${androidVersion} ${abi}`);
  check("the guest is Android 16 on x86_64", androidVersion === "16" && abi === "x86_64", `${androidVersion} ${abi}`);

  const version = await ensureFirefox();
  const manifest = buildTarget();

  const profile = await prepareProfile();
  const proxy = await startProxy();
  helpers.proxy = proxy;
  console.log(`provider stand-in on ${proxy.proxy}, control ${proxy.control}`);
  adb(["reverse", `tcp:${proxy.proxy}`, `tcp:${proxy.proxy}`]);
  check("the guest reaches the stand-in through adb reverse", adbTrim(["reverse", "--list"]).includes(`tcp:${proxy.proxy}`));

  const webExt = await startWebExt();
  helpers.webExt = webExt;
  console.log(`web-ext installed the add-on; RDP on ${webExt.port}`);
  check("web-ext installs the extension as a temporary add-on", /Installed .* as a temporary add-on/.test(webExt.log()));
  const uuid = await until(() => extensionUuid(profile), { label: "the extension UUID" });
  const extensionId = uuid;
  console.log(`extension uuid: ${uuid}`);

  const rdp = new Rdp(webExt.port);
  helpers.rdp = rdp;
  await rdp.ready;
  await rdp.root();
  let tabs = await rdp.listTabs();
  if (!tabs.length) {
    // A fresh Fenix profile can sit on its home screen with no content tab, and
    // RDP lists only real tabs. Dismiss the "extension was added" dialog if it
    // is up, then hand Fenix a real https URL: a package-only VIEW intent opens
    // a browser tab, while an explicit `-n .App` component only resumes the
    // home screen. The page itself is irrelevant; the harness navigates the tab
    // to the extension next.
    dismissFirefoxDialog();
    adb(["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", "https://example.com", "org.mozilla.firefox"]);
    tabs = await until(async () => {
      const list = await rdp.listTabs();
      return list.length ? list : null;
    }, { label: "a Fenix content tab", timeout: 30_000, interval: 1_000 });
  }
  const tab = tabs[0];
  // Fenix shows its first-run cards once a tab is up; they cover the page until dismissed.
  const onboarding = await completeOnboarding();
  if (onboarding.length) note(`Fenix onboarding walked: ${onboarding.join(" -> ")}`);
  check("Firefox exposes a content tab over RDP", Boolean(tab), tab?.url);

  const base = `moz-extension://${uuid}`;
  const findTab = async (prefix) =>
    until(async () => (await rdp.listTabs()).find((entry) => entry.url?.startsWith(prefix)) ?? null, {
      label: `the ${prefix} tab`,
    });
  await rdp.navigate(tab.actor, `${base}/src/options.html`);
  let current = await findTab(`${base}/src/options.html`);
  const options = await until(async () => {
    try {
      return await rdp.evaluateJson(
        current.actor,
        `JSON.stringify({title:document.title,cards:document.querySelectorAll(".provider-card").length,password:document.querySelectorAll(".provider-card input[type=password]").length})`,
      );
    } catch {
      return null;
    }
  }, { label: "the options page" });
  check("the options page renders on Android", options.cards === 3 && options.password === 3, JSON.stringify(options));
  screenshot("01-options.png");
  await checkLayout(rdp, current.actor, "options");

  await rdp.evaluate(
    current.actor,
    `(function(){const card=${optionsCard};const input=card.querySelector("input[type=password]");input.value=${JSON.stringify(FAKE_KEY)};input.dispatchEvent(new Event("input",{bubbles:true}));card.querySelector(".key-check").click();return "clicked";})()`,
  );
  await sleep(1500);
  const status = await until(async () => {
    const value = await rdp.evaluateJson(
      current.actor,
      `JSON.stringify({status:${optionsCard}.querySelector(".status").textContent.trim()})`,
      6000,
    );
    return value.status.includes("works") ? value.status : null;
  }, { label: "the key check", timeout: 30_000 });
  check("a stand-in-accepted key is stored after Check", status.includes("works. Saved."), status);

  await rdp.evaluate(
    current.actor,
    `(function(){const tile=document.querySelector('#default-provider input[type=radio][value=${JSON.stringify(PROVIDER)}]').closest("label");tile.click();return "chosen";})()`,
  );
  const settings = await until(async () => {
    await rdp.evaluate(current.actor, `(function(){browser.storage.local.get("search.settings").then((value)=>{window.__e2eSettings=value["search.settings"];});return "pending";})()`);
    await sleep(400);
    const value = await rdp.evaluateJson(current.actor, `JSON.stringify(window.__e2eSettings ?? null)`);
    return value?.defaultProvider === PROVIDER ? value : null;
  }, { label: "the saved default provider" });
  check("the key and default provider are stored", settings.keys?.[PROVIDER] === FAKE_KEY && settings.defaultProvider === PROVIDER, JSON.stringify(settings));
  await rdp.evaluate(current.actor, `(function(){const tile=document.querySelector("#default-provider");tile.closest("section").scrollIntoView({block:"start"});return "scrolled";})()`);
  await sleep(600);
  screenshot("01b-options-saved.png");
  await checkLayout(rdp, current.actor, "options with a key");

  await rdp.navigate(current.actor, `${base}/src/sidepanel.html`);
  current = await findTab(`${base}/src/sidepanel.html`);
  const panel = await until(async () => {
    try {
      return await rdp.evaluateJson(current.actor, `JSON.stringify({title:document.title,askDisabled:document.getElementById("ask").disabled,errorHidden:document.getElementById("error").hidden})`);
    } catch {
      return null;
    }
  }, { label: "the panel page" });
  check("the toolbar action's panel opens as a tab", panel.title === "Search" && panel.askDisabled === false, JSON.stringify(panel));
  screenshot("02-panel-ready.png");

  await rdp.evaluate(
    current.actor,
    `(function(){const query=document.getElementById("query");query.value="what is the capital of france";query.dispatchEvent(new Event("input",{bubbles:true}));document.getElementById("ask-form").requestSubmit();return "asked";})()`,
  );
  const answer = await until(async () => {
    const value = await rdp.evaluateJson(
      current.actor,
      `JSON.stringify({answer:document.getElementById("answer").textContent,stopHidden:document.getElementById("stop").hidden,errorHidden:document.getElementById("error").hidden,sources:document.querySelectorAll("#sources li").length,pills:document.querySelectorAll("#answer .citation").length})`,
    );
    return value.answer.includes("Paris is the capital") ? value : null;
  }, { label: "the streamed answer" });
  check("a question streams a mock answer into the panel", answer.answer.includes("Paris is the capital"), answer.answer);
  check("the answer lists its source", answer.sources === 1, `sources=${answer.sources}`);
  check("the answer renders a citation pill", answer.pills >= 1, `pills=${answer.pills}`);
  check("the finished answer shows no error", answer.errorHidden === true);
  const mocked = JSON.parse(await control(proxy.control, "/state"));
  check(
    "the extension asked the provider endpoint itself",
    mocked.requests.some((url) => url.includes("/res/v1/chat/completions")),
    mocked.requests.join(", "),
  );
  screenshot("03-panel-answer.png");
  await checkLayout(rdp, current.actor, "panel");

  await control(proxy.control, "/mode?value=never");
  await rdp.evaluate(
    current.actor,
    `(function(){const query=document.getElementById("query");query.value="hold this request";query.dispatchEvent(new Event("input",{bubbles:true}));document.getElementById("ask-form").requestSubmit();return "asked";})()`,
  );
  await until(async () => !(await rdp.evaluateJson(current.actor, `JSON.stringify({hidden:document.getElementById("stop").hidden})`)).hidden, {
    label: "the Stop button",
  });
  check("Stop appears while a request is in flight", true);
  screenshot("04-panel-stop.png");
  await rdp.evaluate(current.actor, `(function(){document.getElementById("stop").click();return "clicked";})()`);
  const stopped = await until(async () => {
    const value = await rdp.evaluateJson(
      current.actor,
      `JSON.stringify({stopHidden:document.getElementById("stop").hidden,status:document.getElementById("status").textContent,errorHidden:document.getElementById("error").hidden})`,
    );
    return value.status === "Stopped." ? value : null;
  }, { label: "Stop to end the run" });
  check("Stop ends the run without an error", stopped.stopHidden === true && stopped.errorHidden === true, JSON.stringify(stopped));
  screenshot("05-panel-stopped.png");
  await control(proxy.control, "/mode?value=stream");

  // A real tap on the question box opens the on-screen keyboard; the composer must stay above it.
  const field = await rdp.evaluateJson(
    current.actor,
    `JSON.stringify((() => { const box = document.getElementById("query").getBoundingClientRect(); return { x: (window.mozInnerScreenX + box.left + box.width / 2) * devicePixelRatio, y: (window.mozInnerScreenY + box.top + box.height / 2) * devicePixelRatio }; })())`,
  );
  adb(["shell", "input", "tap", String(Math.round(field.x)), String(Math.round(field.y))]);
  const keyboardShown = await until(
    async () => /mInputShown=true|isInputViewShown=true/.test(adb(["shell", "dumpsys", "input_method"])),
    { label: "the on-screen keyboard", timeout: 10_000, interval: 500 },
  ).catch(() => false);
  await sleep(1200);
  const withKeyboard = await rdp.evaluateJson(
    current.actor,
    `JSON.stringify((() => { const form = document.getElementById("ask-form").getBoundingClientRect(); const viewport = window.visualViewport; return { focused: document.activeElement?.id ?? null, composerTop: Math.round(form.top), composerBottom: Math.round(form.bottom), visibleTop: Math.round(viewport.offsetTop), visibleBottom: Math.round(viewport.offsetTop + viewport.height), innerHeight }; })())`,
  );
  check("tapping the question box focuses it and opens the keyboard", keyboardShown && withKeyboard.focused === "query", JSON.stringify(withKeyboard));
  check(
    "the composer stays above the on-screen keyboard",
    withKeyboard.composerBottom <= withKeyboard.visibleBottom + 1 && withKeyboard.composerTop >= withKeyboard.visibleTop,
    JSON.stringify(withKeyboard),
  );
  screenshot("06-panel-keyboard.png");
  adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);

  const surface = await rdp.evaluateJson(
    current.actor,
    `JSON.stringify({contextMenus:typeof browser.contextMenus,menus:typeof browser.menus,sidebarAction:typeof browser.sidebarAction,sidePanel:typeof browser.sidePanel,tabs:typeof browser.tabs,storage:typeof browser.storage})`,
  );
  check(
    "Android exposes no contextMenus/sidebar/sidePanel APIs",
    surface.contextMenus === "undefined" && surface.sidebarAction === "undefined" && surface.sidePanel === "undefined",
    JSON.stringify(surface),
  );
  check("the tabs and storage APIs are present", surface.tabs === "object" && surface.storage === "object", JSON.stringify(surface));

  // Fenix answers listAddons slowly while pages are busy, and a miss here must
  // not discard the live evidence above. Retry once, then record what Firefox
  // said; the add-on pages themselves were already driven over RDP.
  let addon = null;
  let addonsError = "";
  for (let attempt = 0; attempt < 2 && !addon; attempt += 1) {
    try {
      const addons = await rdp.addons(40_000);
      addon = addons.find((entry) => entry.id === "search@searchxxt") ?? null;
      addonsError = addon ? "" : "the add-on is not in Firefox's listAddons reply";
    } catch (error) {
      addonsError = error.message;
    }
  }
  if (addon) {
    check(
      "the extension's background is running on Android",
      addon.backgroundScriptStatus === "RUNNING",
      String(addon.backgroundScriptStatus),
    );
    if (addon.warnings?.length) {
      note(`Firefox's add-on descriptor warns about the manifest: ${addon.warnings.join(" | ").slice(0, 500)}`);
    }
  } else {
    note(`listAddons gave no descriptor (${addonsError}); the extension pages above came from the installed add-on`);
  }
  check(
    "the Android manifest drops sidebar_action and the unsupported contextMenus permission",
    !manifest.sidebar_action && !manifest.permissions.includes("contextMenus"),
    "Fenix does not implement menus; the background skips menu wiring when the API is absent",
  );

  const pid = adbTrim(["shell", "pidof", "org.mozilla.firefox"]);
  const logcat = pid ? adb(["shell", `logcat -d --pid=${pid} -t 4000`]) : "";
  const errors = logcat
    .split("\n")
    .filter((line) => /search@searchxxt/i.test(line) && /(error|exception|uncaught|failed)/i.test(line));
  check("no extension runtime errors in logcat", errors.length === 0, errors.slice(0, 3).join(" | "));

  const apkHash = existsSync(APK) ? createHash("sha256").update(readFileSync(APK)).digest("hex") : null;
  writeFileSync(
    path.join(EVIDENCE, "android-results.json"),
    JSON.stringify(
      {
        device: DEVICE,
        androidVersion,
        abi,
        firefoxVersion: version,
        apk: { url: APK_URL, sha256: apkHash },
        extensionId,
        rdpPort: webExt.port,
        provider: PROVIDER,
        results,
        requests: mocked.requests,
        screenshots: ["01-options.png", "01b-options-saved.png", "02-panel-ready.png", "03-panel-answer.png", "04-panel-stop.png", "05-panel-stopped.png", "06-panel-keyboard.png"],
      },
      null,
      2,
    ),
  );

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) console.log(`failed: ${failed.map((result) => result.name).join(" | ")}`);
  console.log(`screenshots and android-results.json in ${EVIDENCE}`);

  adb(["shell", "am", "force-stop", "org.mozilla.firefox"]).trim();
  webExt.child.kill("SIGTERM");
  proxy.child.kill("SIGTERM");
  try {
    adb(["reverse", `--remove`, `tcp:${proxy.proxy}`]);
  } catch {
    // The forward may already be gone.
  }
  rdp.close();
  process.exit(failed.length ? 1 : 0);
}

run().catch((error) => {
  console.error(`\nandroid verification failed: ${error.message}`);
  helpers.webExt?.child.kill("SIGTERM");
  helpers.proxy?.child.kill("SIGTERM");
  helpers.rdp?.close();
  process.exit(1);
});
