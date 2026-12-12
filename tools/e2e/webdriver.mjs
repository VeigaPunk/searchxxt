// Firefox end-to-end lane: a geckodriver process plus a small WebDriver client.
//
// Playwright's Firefox build cannot load extensions, so the Firefox lane drives the
// installed Firefox over Marionette through geckodriver. Node's `fetch` and
// `child_process` keep this module dependency-free.
//
//   const geckodriver = await startGeckodriver({ logPath });
//   const driver = await launchFirefox({ port: geckodriver.port, profileBase64, proxy });
//   await driver.get("https://example.test/");
//   const title = await driver.execute("return document.title;");
//   await driver.close(); // ends the session and stops the geckodriver it found by port
//
// A driver owns its geckodriver only when that process was started by startGeckodriver in
// this process; an externally managed geckodriver is left running after close(). Such a
// process must itself set MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1, or executeChrome() fails.

import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const REQUEST_TIMEOUT = 60_000;
const CLOSE_TIMEOUT = 10_000;
const GECKODRIVER_START_TIMEOUT = 20_000;
const GECKODRIVER_STOP_TIMEOUT = 5_000;
const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 960;
const ELEMENT_KEY = "element-6066-11e4-a52e-4f735466cecf";
const EXECUTE_SCRIPT = "execute/sync";

/** geckodriver port -> the stop function of the process started for it. */
const runningDrivers = new Map();
/** Every live geckodriver child, so an abnormal exit does not leave one behind. */
const liveChildren = new Set();

process.once("exit", () => {
  for (const child of liveChildren) {
    try {
      child.kill("SIGKILL");
    } catch {
      // The child is already gone.
    }
  }
});

function defaultGeckodriver() {
  return process.env.GECKODRIVER ?? path.join(homedir(), ".local/bin/geckodriver");
}

function defaultFirefox() {
  return path.join(homedir(), ".local/bin/firefox");
}

/** A WebDriver response error, carrying the protocol error code and the driver's message. */
export class WebDriverError extends Error {
  constructor({ error, message, stacktrace, status }) {
    super(`${error}: ${message}`);
    this.name = "WebDriverError";
    this.error = error;
    this.detail = message;
    this.stacktrace = stacktrace;
    this.status = status;
  }
}

function requireBinary(binary, label) {
  if (binary.includes(path.sep) && !existsSync(binary)) {
    throw new Error(`${label} not found at ${binary}`);
  }
}

/**
 * Starts geckodriver on an ephemeral port and waits for it to report the port.
 * Output, when logPath is given, is written there; the port is parsed from it either way.
 */
export async function startGeckodriver({ logPath } = {}) {
  const binary = defaultGeckodriver();
  requireBinary(binary, "geckodriver");

  let log = null;
  if (logPath) {
    mkdirSync(path.dirname(path.resolve(logPath)), { recursive: true });
    // Create the file synchronously so an unwritable path fails before Firefox starts.
    writeFileSync(logPath, "");
    log = createWriteStream(logPath, { flags: "a" });
    log.on("error", () => {});
  }

  // Firefox 138+ refuses the chrome context unless the browser process carries this
  // variable; the browser inherits it from the geckodriver we start. It also must use
  // the DISPLAY it is given (xvfb-run) rather than a Wayland session inherited from the
  // desktop, which would ignore both DISPLAY and the 1280x960 window rect.
  const child = spawn(binary, ["--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      MOZ_ENABLE_WAYLAND: "0",
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1",
    },
  });
  liveChildren.add(child);

  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  let buffer = "";
  let startSettled = false;
  let startError = null;
  let startTimer = null;
  let startResolve;
  let startReject;
  const portPromise = new Promise((resolve, reject) => {
    startResolve = resolve;
    startReject = reject;
  });

  const settleStart = (settle, value) => {
    if (startSettled) return;
    startSettled = true;
    clearTimeout(startTimer);
    settle(value);
  };

  const onOutput = (chunk) => {
    const text = chunk.toString();
    buffer = (buffer + text).slice(-8192);
    if (log && !log.writableEnded) log.write(text);
    const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(buffer);
    if (match && !startSettled) settleStart(startResolve, Number(match[1]));
  };
  child.stdout.on("data", onOutput);
  child.stderr.on("data", onOutput);

  startTimer = setTimeout(() => {
    settleStart(
      startReject,
      new Error(
        `geckodriver did not report its port within ${GECKODRIVER_START_TIMEOUT}ms\n${buffer.slice(-2000)}`,
      ),
    );
  }, GECKODRIVER_START_TIMEOUT);
  startTimer.unref();

  child.once("error", (error) => {
    startError = error;
    settleStart(startReject, error);
  });
  child.once("exit", (code, signal) => {
    if (!startSettled) {
      settleStart(
        startReject,
        new Error(
          `geckodriver exited before reporting its port (code ${code}, signal ${signal})\n${buffer.slice(-2000)}`,
        ),
      );
    }
  });

  let port;
  try {
    port = await portPromise;
  } catch (error) {
    liveChildren.delete(child);
    child.kill("SIGKILL");
    if (log && !log.writableEnded) log.end();
    throw startError ?? error;
  }

  const finishLog = () => {
    if (log && !log.writableEnded) log.end();
  };

  let stopPromise = null;
  const stop = () => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      runningDrivers.delete(port);
      liveChildren.delete(child);
      if (child.exitCode !== null || child.signalCode !== null) {
        finishLog();
        return;
      }
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => child.kill("SIGKILL"), GECKODRIVER_STOP_TIMEOUT);
      killTimer.unref();
      await exitPromise;
      clearTimeout(killTimer);
      finishLog();
    })();
    return stopPromise;
  };

  runningDrivers.set(port, stop);
  return { port, stop, pid: child.pid ?? null };
}

/**
 * Creates a Firefox session through geckodriver. The caller supplies the profile as a
 * base64 zip; proxy, when given, is a local HTTPS stand-in used as sslProxy.
 */
export async function launchFirefox({
  port,
  binary = defaultFirefox(),
  profileBase64,
  proxy,
  headless = false,
  extraArgs = [],
  prefs = {},
  logPath,
} = {}) {
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`launchFirefox needs a positive geckodriver port, got ${port}`);
  }
  requireBinary(binary, "Firefox");
  if (profileBase64 !== undefined && typeof profileBase64 !== "string") {
    throw new TypeError("profileBase64 must be a base64-encoded zip string");
  }

  const args = [];
  if (headless) args.push("-headless");
  args.push(...extraArgs);

  const firefoxOptions = { binary, args, prefs: { ...prefs } };
  if (profileBase64) firefoxOptions.profile = profileBase64;
  const capabilities = {
    browserName: "firefox",
    acceptInsecureCerts: true,
    "moz:firefoxOptions": firefoxOptions,
  };
  if (proxy) {
    const host = proxy.host || "127.0.0.1";
    if (!proxy.port) throw new Error("proxy needs a port");
    capabilities.proxy = {
      proxyType: "manual",
      sslProxy: `${host}:${proxy.port}`,
      noProxy: ["127.0.0.1", "localhost"],
    };
  }

  const base = `http://127.0.0.1:${port}`;
  const stopOwnGeckodriver = async () => {
    const stop = runningDrivers.get(port);
    if (stop) await stop().catch(() => {});
  };
  let session;
  try {
    session = await request(base, "POST", "/session", {
      capabilities: { alwaysMatch: capabilities },
    });
  } catch (error) {
    await stopOwnGeckodriver();
    throw error;
  }
  const sessionId = session?.sessionId;
  if (!sessionId) throw new Error(`geckodriver returned no session id: ${JSON.stringify(session)}`);
  const returned = session.capabilities ?? {};
  const profilePath = returned["moz:profile"] ?? "";
  const executePath = `/session/${sessionId}/${EXECUTE_SCRIPT}`;
  const elementPath = (elementId) => `/session/${sessionId}/element/${elementId}`;
  let context = "content";
  let closed = false;

  const send = (method, pathname, body, options) =>
    request(base, method, pathname, body, options);

  const setContext = async (next) => {
    await send("POST", `/session/${sessionId}/moz/context`, { context: next });
    context = next;
  };

  const ensureContent = async () => {
    if (context !== "content") await setContext("content");
  };

  const element = async (css) => {
    const found = await send("POST", `/session/${sessionId}/element`, {
      using: "css selector",
      value: css,
    });
    const elementId = found?.[ELEMENT_KEY] ?? found?.ELEMENT;
    if (!elementId) throw new Error(`no WebDriver element for selector ${JSON.stringify(css)}`);
    return elementId;
  };

  const withElement = async (css, action) => action(await element(css));

  // Firefox ignores -width/-height on its command line, so the session's window rect is
  // the reliable way to open at 1280x960.
  try {
    await send("POST", `/session/${sessionId}/window/rect`, {
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
    });
  } catch (error) {
    await send("DELETE", `/session/${sessionId}`).catch(() => {});
    await stopOwnGeckodriver();
    throw error;
  }

  const driver = {
    sessionId,
    profilePath,

    async installAddon(xpiPath) {
      return send("POST", `/session/${sessionId}/moz/addon/install`, {
        path: path.resolve(xpiPath),
        temporary: true,
      });
    },

    async uninstallAddon(id) {
      await send("POST", `/session/${sessionId}/moz/addon/uninstall`, { id });
    },

    async get(url) {
      await send("POST", `/session/${sessionId}/url`, { url });
    },

    async execute(script, scriptArgs = []) {
      await ensureContent();
      return send("POST", executePath, { script, args: scriptArgs });
    },

    async executeChrome(script, scriptArgs = []) {
      await setContext("chrome");
      let result;
      try {
        result = await send("POST", executePath, { script, args: scriptArgs });
      } catch (error) {
        await setContext("content").catch(() => {});
        throw error;
      }
      await setContext("content");
      return result;
    },

    find: (css) => element(css),

    text: (css) => withElement(css, (id) => send("GET", `${elementPath(id)}/text`)),

    async click(css) {
      await withElement(css, (id) => send("POST", `${elementPath(id)}/click`, {}));
    },

    async type(css, value) {
      const text = String(value);
      await withElement(css, async (id) => {
        await send("POST", `${elementPath(id)}/clear`, {});
        await send("POST", `${elementPath(id)}/value`, { text, value: [...text] });
      });
    },

    property: (css, name) =>
      withElement(css, (id) =>
        send("GET", `${elementPath(id)}/property/${encodeURIComponent(name)}`),
      ),

    attribute: (css, name) =>
      withElement(css, (id) =>
        send("GET", `${elementPath(id)}/attribute/${encodeURIComponent(name)}`),
      ),

    async selectOption(css, value) {
      return driver.execute(
        `const select = document.querySelector(arguments[0]);
if (!select) throw new Error("selectOption: no element matches " + arguments[0]);
const wanted = String(arguments[1]);
const option = Array.from(select.options).find(
  (candidate) =>
    candidate.value === wanted ||
    candidate.label === wanted ||
    candidate.textContent.trim() === wanted,
);
if (!option) throw new Error("selectOption: no option matches " + wanted);
select.value = option.value;
select.dispatchEvent(new Event("input", { bubbles: true }));
select.dispatchEvent(new Event("change", { bubbles: true }));
return option.value;`,
        [css, String(value)],
      );
    },

    async screenshot() {
      const encoded = await send("GET", `/session/${sessionId}/screenshot`);
      if (typeof encoded !== "string" || !encoded) throw new Error("WebDriver returned no screenshot");
      return Buffer.from(encoded, "base64");
    },

    windowHandles: () => send("GET", `/session/${sessionId}/window/handles`),

    currentWindowHandle: () => send("GET", `/session/${sessionId}/window`),

    async switchToWindow(handle) {
      await send("POST", `/session/${sessionId}/window`, { handle });
    },

    async newTab(url) {
      const created = await send("POST", `/session/${sessionId}/window/new`, { type: "tab" });
      const handle = typeof created === "string" ? created : created?.handle;
      if (typeof handle !== "string" || !handle) {
        throw new Error(`geckodriver returned no window handle: ${JSON.stringify(created)}`);
      }
      await send("POST", `/session/${sessionId}/window`, { handle });
      if (url) await send("POST", `/session/${sessionId}/url`, { url });
      return handle;
    },

    async close() {
      if (closed) return;
      closed = true;
      let failure = null;
      try {
        await send("DELETE", `/session/${sessionId}`, undefined, { timeout: CLOSE_TIMEOUT });
      } catch (error) {
        if (error?.error !== "invalid session id") failure = error;
      }
      try {
        await runningDrivers.get(port)?.();
      } catch (error) {
        failure ??= error;
      }
      if (failure) throw failure;
    },
  };

  if (logPath) {
    const loggedOptions = { ...firefoxOptions };
    if (loggedOptions.profile) {
      loggedOptions.profile = `<base64 zip, ${loggedOptions.profile.length} characters>`;
    }
    try {
      mkdirSync(path.dirname(path.resolve(logPath)), { recursive: true });
      writeFileSync(
        logPath,
        JSON.stringify(
          {
            request: { ...capabilities, "moz:firefoxOptions": loggedOptions },
            sessionId,
            profilePath,
            capabilities: {
              browserVersion: returned.browserVersion,
              platformName: returned.platformName,
              geckodriverVersion: returned["moz:geckodriverVersion"],
            },
          },
          null,
          2,
        ),
      );
    } catch (error) {
      await send("DELETE", `/session/${sessionId}`).catch(() => {});
      await stopOwnGeckodriver();
      throw error;
    }
  }

  return driver;
}

/** One WebDriver HTTP exchange; every protocol error becomes a WebDriverError. */
async function request(base, method, pathname, body, { timeout = REQUEST_TIMEOUT } = {}) {
  const init = { method, headers: {}, signal: AbortSignal.timeout(timeout) };
  if (body !== undefined) {
    init.headers["content-type"] = "application/json; charset=utf-8";
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${base}${pathname}`, init);
  } catch (cause) {
    const error = new Error(`WebDriver ${method} ${pathname} failed: ${cause?.message ?? cause}`);
    error.cause = cause;
    throw error;
  }

  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(
      `WebDriver ${method} ${pathname} returned non-JSON (HTTP ${response.status}): ${text.slice(0, 500)}`,
    );
  }

  const value = payload?.value;
  if (!response.ok || (value && typeof value === "object" && value.error)) {
    throw new WebDriverError({
      error: value?.error ?? `http ${response.status}`,
      message: value?.message ?? text.slice(0, 500),
      stacktrace: value?.stacktrace,
      status: response.status,
    });
  }
  return value;
}
