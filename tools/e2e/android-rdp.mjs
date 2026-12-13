// Minimal Firefox remote-debugging-protocol client for the Android lane.
//
// Firefox replies with `from` set to the actor that was addressed, so replies are
// matched to in-flight requests by target actor (the rule web-ext's
// firefox/rdp-client.js uses), not by arrival order. `getRoot` also sends an
// unsolicited connection greeting, and frame targets emit `frameUpdate` events;
// both are routed separately. Evaluations answer twice: a resultID packet for the
// request, then an `evaluationResult` event carrying the value.

import net from "node:net";

export class Rdp {
  constructor(port, host = "127.0.0.1") {
    this.socket = net.connect(port, host);
    this.buffer = "";
    this.active = new Map();
    this.evaluations = new Map();
    this.evaluationResults = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.socket.once("connect", resolve);
      this.socket.once("error", reject);
    });
    this.socket.on("data", (chunk) => this.onData(chunk));
    this.socket.on("error", () => {});
  }

  onData(chunk) {
    this.buffer += chunk.toString("utf8");
    for (;;) {
      const match = this.buffer.match(/^(\d+):/);
      if (!match) return;
      const length = Number(match[1]);
      if (this.buffer.length < match[0].length + length) return;
      const raw = this.buffer.slice(match[0].length, match[0].length + length);
      this.buffer = this.buffer.slice(match[0].length + length);
      let reply;
      try {
        reply = JSON.parse(raw);
      } catch {
        continue;
      }
      this.deliver(reply);
    }
  }

  deliver(reply) {
    if (reply.type === "evaluationResult") {
      const waiter = this.evaluations.get(reply.resultID);
      if (waiter) {
        this.evaluations.delete(reply.resultID);
        waiter(reply);
      } else {
        this.evaluationResults.set(reply.resultID, reply);
      }
      return;
    }
    if (
      reply.type === "frameUpdate" ||
      reply.type === "watchTargets" ||
      reply.type === "target-available-form" ||
      reply.type === "tabListChanged" ||
      reply.type === "addonListChanged"
    ) {
      this.events.push(reply);
      return;
    }
    if (reply.testConnectionPrefix !== undefined) {
      this.greeting = reply;
      return;
    }
    if (reply.from === undefined) return;
    const waiter = this.active.get(reply.from);
    if (!waiter) return;
    this.active.delete(reply.from);
    waiter(reply);
  }

  request(target, type, extra = {}, timeout = 20_000) {
    const message = { to: target, type, ...extra };
    const body = Buffer.from(JSON.stringify(message));
    this.socket.write(Buffer.concat([Buffer.from(`${body.length}:`), body]));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.active.delete(target);
        reject(new Error(`RDP timeout: ${type} -> ${target}`));
      }, timeout);
      this.active.set(target, (reply) => {
        clearTimeout(timer);
        if (reply.error) reject(new Error(`${type}: ${reply.message ?? reply.error}`));
        else resolve(reply);
      });
    });
  }

  async root() {
    const reply = await this.request("root", "getRoot");
    if (!reply.addonsActor) await this.request("root", "listTabs");
    return reply;
  }

  async listTabs() {
    return (await this.request("root", "listTabs")).tabs ?? [];
  }

  async addons(timeout = 20_000) {
    return (await this.request("root", "listAddons", {}, timeout)).addons ?? [];
  }

  async targetFor(tabActor) {
    const reply = await this.request(tabActor, "getTarget");
    return reply.frame ?? null;
  }

  async navigate(tabActor, url, waitForLoad = true) {
    await this.request(tabActor, "navigateTo", { url, waitForLoad }, 30_000);
  }

  /** Evaluates `script` in the tab's content console and returns its value. */
  async evaluate(tabActor, script, timeout = 20_000) {
    const target = await this.targetFor(tabActor);
    if (!target?.consoleActor) throw new Error("the tab has no console actor");
    const reply = await this.request(target.consoleActor, "evaluateJSAsync", { text: script }, timeout);
    const settle = (message) => {
      if (message.exception) {
        throw new Error(`evaluation failed: ${message.exceptionMessage ?? JSON.stringify(message.exception)}`);
      }
      if (message.timeout) throw new Error(`evaluation timed out: ${script.slice(0, 80)}`);
      return message.result;
    };
    const early = this.evaluationResults.get(reply.resultID);
    if (early) {
      this.evaluationResults.delete(reply.resultID);
      return settle(early);
    }
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.evaluations.delete(reply.resultID);
        reject(new Error(`evaluation timed out: ${script.slice(0, 80)}`));
      }, timeout);
      this.evaluations.set(reply.resultID, (message) => {
        clearTimeout(timer);
        try {
          resolve(settle(message));
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  /** Evaluates a script that returns a JSON string and parses it. */
  async evaluateJson(tabActor, script, timeout) {
    const raw = await this.evaluate(tabActor, script, timeout);
    if (typeof raw !== "string") throw new Error(`expected a JSON string, got ${typeof raw}`);
    return JSON.parse(raw);
  }

  close() {
    this.socket.destroy();
  }
}
