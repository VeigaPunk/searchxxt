// Local stand-ins for the three provider APIs, shared by the Chromium and Firefox
// verification harnesses. Node built-ins only; the recorded stream shapes come from
// fixtures.mjs.
//
// Two transports serve the same handler:
//   - startDirectMock: a plain HTTPS server. Chromium reaches it through
//     --host-resolver-rules, so the provider host names never leave the machine.
//   - startConnectProxyMock: an HTTP CONNECT proxy that terminates TLS itself for the
//     provider hosts. Firefox's `network.proxy.ssl` is pointed at it, so the extension
//     page reaches the mock with no DNS changes and no privileged port.

import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createNetServer } from "node:net";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import path from "node:path";
import tls from "node:tls";
import { STREAM_WRITERS } from "./fixtures.mjs";

const run = promisify(execFile);

export const PROVIDER_HOSTS = ["api.exa.ai", "api.parallel.ai", "api.search.brave.com"];

async function openssl(args) {
  try {
    await run("openssl", args);
  } catch (error) {
    const stderr = String(error.stderr ?? "").trim();
    throw new Error(`openssl ${args[0]} failed: ${stderr || error.message}`);
  }
}

/**
 * A throwaway CA plus a leaf it signs for every provider host. The leaf file holds the
 * leaf certificate followed by the CA certificate, so a TLS server can hand out the
 * chain and a client that trusts `caCert` verifies it.
 */
export async function createCertificates(tmpDir) {
  const dir = path.resolve(tmpDir);
  mkdirSync(dir, { recursive: true });
  const caKeyPath = path.join(dir, "mock-ca-key.pem");
  const caPath = path.join(dir, "mock-ca-cert.pem");
  const keyPath = path.join(dir, "mock-key.pem");
  const certPath = path.join(dir, "mock-cert.pem");
  const leafPath = path.join(dir, "mock-leaf.pem");
  const csrPath = path.join(dir, "mock-leaf.csr");
  const extPath = path.join(dir, "mock-leaf-ext.cnf");

  writeFileSync(
    extPath,
    [
      "[leaf]",
      "basicConstraints = critical,CA:FALSE",
      "keyUsage = critical,digitalSignature,keyEncipherment",
      "extendedKeyUsage = serverAuth",
      `subjectAltName = ${PROVIDER_HOSTS.map((host) => `DNS:${host}`).join(",")}`,
      "",
    ].join("\n"),
  );

  await openssl([
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", caKeyPath,
    "-out", caPath,
    "-days", "2",
    "-subj", "/CN=searchxxt-e2e-ca",
    "-addext", "basicConstraints=critical,CA:TRUE",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign",
  ]);
  await openssl([
    "req", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath,
    "-out", csrPath,
    "-subj", "/CN=provider-mock",
  ]);
  await openssl([
    "x509", "-req",
    "-in", csrPath,
    "-CA", caPath,
    "-CAkey", caKeyPath,
    "-CAcreateserial",
    "-out", leafPath,
    "-days", "2",
    "-extfile", extPath,
    "-extensions", "leaf",
  ]);

  const chain = `${readFileSync(leafPath, "utf8").trimEnd()}\n${readFileSync(caPath, "utf8")}`;
  writeFileSync(certPath, chain);

  return {
    key: readFileSync(keyPath),
    cert: Buffer.from(chain),
    caCert: readFileSync(caPath),
    caKey: readFileSync(caKeyPath),
    caPath,
    certPath,
    keyPath,
  };
}

/** The full SSE body each provider sends, rendered from fixtures.mjs. */
export async function fixtureBodies() {
  const bodies = {};
  for (const provider of Object.keys(STREAM_WRITERS)) {
    const chunks = [];
    await STREAM_WRITERS[provider]({
      enqueue: (chunk) => chunks.push(Buffer.from(chunk)),
      close: () => {},
    });
    bodies[provider] = Buffer.concat(chunks);
  }
  return { exa: bodies.exa, parallel: bodies.parallel, brave: bodies.brave };
}

export function createMockState() {
  return { answerMode: "stream", refuseParallelKey: true };
}

/**
 * The provider request handler, carried over from verify.mjs: record the request, answer
 * the three key-check URLs, then follow the configured answer mode.
 */
export function handleProviderRequest(request, response, { requests, bodies, state }) {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const host = String(request.headers.host ?? "").toLowerCase();
    const url = `https://${request.headers.host}${request.url}`;
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    const provider = host.startsWith("api.exa.ai")
      ? "exa"
      : host.startsWith("api.parallel.ai")
        ? "parallel"
        : "brave";
    requests.push({
      provider,
      url,
      method: request.method,
      headers: Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value])),
      body,
    });

    const isKeyCheck =
      url.endsWith("/websets/v0/teams/me") ||
      url.endsWith("/v1/monitors/stats") ||
      url.includes("/res/v1/web/search");
    if (isKeyCheck) {
      if (provider === "parallel" && state.refuseParallelKey) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "invalid" } }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, web: { results: [] } }));
      return;
    }
    if (state.answerMode === "unauthorized") {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "INVALID_API_KEY" }));
      return;
    }
    if (state.answerMode === "never") {
      // Leaves the request pending, which is what the Stop button is for.
      return;
    }
    if (state.answerMode === "script") {
      // A scripted answer: `state.script.chunks` (raw SSE text) are written at once; with
      // `hold` the stream stays open in `state.held`, so a test can write more and end it.
      response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
      for (const chunk of state.script?.chunks ?? []) response.write(chunk);
      if (state.script?.hold) {
        state.held = response;
        response.on("close", () => {
          if (state.held === response) state.held = null;
        });
      } else {
        response.end();
      }
      return;
    }
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(bodies[provider]);
  });
}

function track(sockets, socket) {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => {});
  return socket;
}

/** Closes a server and every connection it accepted, resolving even if they linger. */
function shutdown(server, sockets) {
  return new Promise((resolve) => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    server.closeAllConnections?.();
    if (!server.listening) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      resolve();
    }, 1000);
    timer.unref?.();
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Chromium/Edge: a normal HTTPS server bound to loopback. */
export async function startDirectMock({ requests, bodies, state, certificate, port = 0 }) {
  const sockets = new Set();
  const server = createHttpsServer(
    { key: certificate.key, cert: certificate.cert },
    (request, response) => handleProviderRequest(request, response, { requests, bodies, state }),
  );
  server.on("connection", (socket) => track(sockets, socket));
  server.on("secureConnection", (socket) => track(sockets, socket));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    server,
    port: server.address().port,
    close: () => shutdown(server, sockets),
  };
}

/**
 * Firefox: an HTTP CONNECT proxy that answers the provider hosts itself. For a
 * whitelisted `CONNECT host:443` it returns 200, wraps the client socket in a server-side
 * TLS socket with the mock certificate, and hands that decrypted socket to an HTTPS
 * server that never listens, so the normal HTTP/1.1 keep-alive machinery handles the
 * request. Every other host gets 502.
 */
export async function startConnectProxyMock({ requests, bodies, state, certificate, port = 0 }) {
  const secureContext = tls.createSecureContext({ key: certificate.key, cert: certificate.cert });
  const sockets = new Set();
  const httpsServer = createHttpsServer(
    { key: certificate.key, cert: certificate.cert },
    (request, response) => handleProviderRequest(request, response, { requests, bodies, state }),
  );
  httpsServer.on("connection", (socket) => track(sockets, socket));

  const server = createNetServer((socket) => {
    track(sockets, socket);
    let buffer = Buffer.alloc(0);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf("\r\n\r\n");
      if (end === -1) {
        if (buffer.length > 16 * 1024) socket.destroy();
        return;
      }
      socket.off("data", onData);
      const head = buffer.subarray(0, end).toString("latin1");
      const rest = buffer.subarray(end + 4);
      const [method, target = ""] = head.split(" ");
      const host = target.split(":")[0].toLowerCase();
      if (method !== "CONNECT" || !PROVIDER_HOSTS.includes(host)) {
        socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (rest.length) socket.unshift(rest);
      const tlsSocket = new tls.TLSSocket(socket, { isServer: true, secureContext });
      track(sockets, tlsSocket);
      httpsServer.emit("secureConnection", tlsSocket);
    };
    socket.on("data", onData);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    server,
    port: server.address().port,
    close: async () => {
      await shutdown(server, sockets);
      await shutdown(httpsServer, sockets);
    },
  };
}

/** The fixture page the extension's selection handling is exercised on. */
export async function startPageServer() {
  const server = createHttpServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><meta charset="utf-8"><title>fixture</title>
      <style>body{font:16px/1.6 system-ui;margin:24px}p{margin:14px 0}</style>
      <p id="long">The quick brown fox jumps over the lazy dog and keeps running far away.</p>
      <p id="nine"><span id="nine-text">abcdefghi</span></p>
      <p id="eight"><span id="eight-text">abcdefgh</span></p>
      <p id="spaces"><span id="spaces-text">   a b   </span></p>`);
  });
  const sockets = new Set();
  server.on("connection", (socket) => track(sockets, socket));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    server,
    port: server.address().port,
    close: () => shutdown(server, sockets),
  };
}
