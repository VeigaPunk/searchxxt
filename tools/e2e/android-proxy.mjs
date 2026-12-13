// Provider stand-in for the Firefox for Android lane: a CONNECT MITM proxy on a
// fixed port plus a control endpoint the harness uses to switch answer modes while
// Firefox runs. Certificates are created once and reused, because the CA is also
// injected into the device's Firefox profile; minting a new CA would break trust.
//
//   node tools/e2e/android-proxy.mjs [--cert-dir DIR] [--port 8080] [--control 8099]
//
// Prints one JSON line when ready: {"proxy":8080,"control":8099,"ca":"<path>"}
// GET /mode?value=stream|never|unauthorized   switches the answer mode
// GET /state                                 -> {mode, requests:[url]}

import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import {
  createCertificates,
  createMockState,
  fixtureBodies,
  startConnectProxyMock,
} from "./mock-provider.mjs";

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const CERT_DIR = path.resolve(argument("cert-dir", "/fast/scratch/searchxxt-store/verify/android/mitm"));
const PROXY_PORT = Number(argument("port", 8080));
const CONTROL_PORT = Number(argument("control", 8099));

const generated = existsSync(path.join(CERT_DIR, "mock-ca-cert.pem"))
  ? null
  : await createCertificates(CERT_DIR);
const certificate = generated ?? {
  key: readFileSync(path.join(CERT_DIR, "mock-key.pem")),
  cert: readFileSync(path.join(CERT_DIR, "mock-cert.pem")),
  caCert: readFileSync(path.join(CERT_DIR, "mock-ca-cert.pem")),
  caKey: readFileSync(path.join(CERT_DIR, "mock-ca-key.pem")),
  caPath: path.join(CERT_DIR, "mock-ca-cert.pem"),
  certPath: path.join(CERT_DIR, "mock-cert.pem"),
  keyPath: path.join(CERT_DIR, "mock-key.pem"),
};

const state = createMockState();
const requests = [];
const proxy = await startConnectProxyMock({
  requests,
  bodies: await fixtureBodies(),
  state,
  certificate,
  port: PROXY_PORT,
});

const control = createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/mode") {
    const value = url.searchParams.get("value") ?? "stream";
    if (!["stream", "never", "unauthorized"].includes(value)) {
      response.writeHead(400).end("bad mode");
      return;
    }
    state.answerMode = value;
    response.end(value);
    return;
  }
  if (url.pathname === "/state") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ mode: state.answerMode, requests: requests.map((entry) => entry.url) }));
    return;
  }
  response.writeHead(404).end();
});
control.listen(CONTROL_PORT, "127.0.0.1", () => {
  console.log(JSON.stringify({ proxy: PROXY_PORT, control: CONTROL_PORT, ca: certificate.caPath }));
});

const shutdown = () => proxy.close().finally(() => process.exit(0));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
