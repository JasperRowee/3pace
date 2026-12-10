import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error — plain .mjs harness shared by the viewport scripts
import { Cdp, HEADLESS_CHROME_ARGS, formatHarnessError, launchHeadlessChrome, runCleanupsAndRemove } from "./cdp-harness.mjs";

/**
 * Track 7 #5 — the viewport scripts must never hang and must say why Chrome failed: bounded CDP connect /
 * request / target discovery, pending requests rejected on close, Chrome exit code + stderr kept, and every
 * headless launch carries --use-mock-keychain --password-store=basic.
 */
let tmp: string;
const closers: Array<() => unknown> = [];
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tp-cdp-harness-"));
});
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function fakeChrome(body: string) {
  const bin = path.join(tmp, "fake-chrome.sh");
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${tmp}/argv.txt"\n${body}\n`, { mode: 0o755 });
  return bin;
}

class FakeWs extends EventTarget {
  sent: string[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.dispatchEvent(new Event("close"));
  }
}

describe("cdp-harness", () => {
  it("every headless launch carries the keychain-safe flags", () => {
    expect(HEADLESS_CHROME_ARGS).toEqual(expect.arrayContaining(["--use-mock-keychain", "--password-store=basic", "--headless=new"]));
  });

  it("a CDP request with no answer rejects after its timeout (never hangs)", async () => {
    const cdp = new Cdp(new FakeWs(), { requestTimeoutMs: 80 });
    const t0 = Date.now();
    await expect(cdp.send("Page.navigate", { url: "x" })).rejects.toThrow(/Page\.navigate.*timed out/);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(cdp.pendingCount()).toBe(0);
  });

  it("closing the socket rejects every pending request and clears their timers", async () => {
    const ws = new FakeWs();
    const cdp = new Cdp(ws, { requestTimeoutMs: 60_000 });
    const a = cdp.send("A");
    const b = cdp.send("B");
    ws.close();
    await expect(a).rejects.toThrow(/closed/);
    await expect(b).rejects.toThrow(/closed/);
    expect(cdp.pendingCount()).toBe(0);
    await expect(cdp.send("C")).rejects.toThrow(/closed/);
  });

  it("connect to an endpoint that never completes the handshake times out", async () => {
    const sockets: net.Socket[] = [];
    const server = net.createServer((s) => sockets.push(s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    closers.push(() => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r(undefined)); }));
    const { port } = server.address() as net.AddressInfo;
    await expect(Cdp.connect(`ws://127.0.0.1:${port}/devtools/page/x`, { connectTimeoutMs: 150 })).rejects.toThrow(/connect.*timed out/i);
  });

  it("Chrome exiting early: rejects quickly with its exit code and stderr; flags were passed", async () => {
    const bin = fakeChrome(`echo "boom: keychain unavailable" >&2\nexit 7`);
    const t0 = Date.now();
    const err = await launchHeadlessChrome({ bin, profileDir: path.join(tmp, "p"), startTimeoutMs: 30_000 }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).toMatch(/exit(ed)? .*7/);
    expect(String((err as Error).message)).toContain("boom: keychain unavailable");
    // the exit is reported as soon as it happens — never by waiting out the 30s start window
    expect(Date.now() - t0).toBeLessThan(15_000);
    const argv = fs.readFileSync(path.join(tmp, "argv.txt"), "utf8");
    expect(argv).toContain("--use-mock-keychain");
    expect(argv).toContain("--password-store=basic");
  });

  it("DevToolsActivePort never appears: start timeout, process killed, stderr reported", async () => {
    const bin = fakeChrome(`echo "stuck" >&2\nexec sleep 30`);
    // the window must outlast a loaded machine's shell start-up so the stderr line exists when it expires
    const err = await launchHeadlessChrome({ bin, profileDir: path.join(tmp, "p"), startTimeoutMs: 6000 }).catch((e: Error) => e);
    expect(String((err as Error).message)).toMatch(/DevToolsActivePort.*timed out/i);
    expect(String((err as Error).message)).toContain("stuck");
  });

  it("no page target ever shows up: target discovery times out", async () => {
    const server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end("[]"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    closers.push(() => new Promise((r) => server.close(() => r(undefined))));
    const { port } = server.address() as net.AddressInfo;
    const profileDir = path.join(tmp, "p");
    const bin = fakeChrome(`mkdir -p "${profileDir}"\nprintf '${port}\\n/devtools/browser/x\\n' > "${profileDir}/DevToolsActivePort"\nexec sleep 30`);
    // only discovery may time out here: the start window is generous (the fake writes DevToolsActivePort at once)
    const err = await launchHeadlessChrome({ bin, profileDir, startTimeoutMs: 20_000, discoveryTimeoutMs: 300 }).catch((e: Error) => e);
    expect(String((err as Error).message)).toMatch(/page target.*timed out/i);
  });

  /**
   * Track 7 #4 — Chrome dies AFTER the CDP connection is up. A fake "chrome" (node script) writes
   * DevToolsActivePort, serves /json/list and a real WebSocket upgrade; as soon as the first CDP frame arrives
   * it prints a stderr marker and exits with code 7 (which also drops the socket).
   */
  function fakeChromeThatDiesMidCommand() {
    const bin = path.join(tmp, "fake-chrome-ws.mjs");
    const src = `#!${process.execPath}
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const dir = process.argv.find((a) => a.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
fs.writeFileSync(${JSON.stringify(path.join(tmp, "argv.txt"))}, process.argv.slice(2).join("\\n"));
const server = http.createServer((req, res) => {
  const { port } = server.address();
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify([{ type: "page", id: "p1", webSocketDebuggerUrl: "ws://127.0.0.1:" + port + "/devtools/page/p1" }]));
});
server.on("upgrade", (req, socket) => {
  const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
  socket.once("data", () => {
    process.stderr.write("FAKE_CHROME_CRASH_MARKER: GPU process gone\\n", () => process.exit(7));
  });
});
server.listen(0, "127.0.0.1", () => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "DevToolsActivePort"), server.address().port + "\\n/devtools/browser/x\\n");
});
`;
    fs.writeFileSync(bin, src, { mode: 0o755 });
    return bin;
  }

  it("Chrome exits after CDP connected: the in-flight command rejects promptly with code, stderr tail and method", async () => {
    const bin = fakeChromeThatDiesMidCommand();
    const chrome = await launchHeadlessChrome({ bin, profileDir: path.join(tmp, "p"), startTimeoutMs: 10_000, requestTimeoutMs: 20_000 });
    closers.push(() => chrome.close());
    const t0 = Date.now();
    const err = await chrome.cdp.send("Page.navigate", { url: "http://127.0.0.1:1/" }).catch((e: Error) => e);
    const elapsed = Date.now() - t0;
    expect(err).toBeInstanceOf(Error);
    const msg = String((err as Error).message);
    expect(msg).toContain("Page.navigate");
    expect(msg).toContain("code=7");
    expect(msg).toContain("FAKE_CHROME_CRASH_MARKER: GPU process gone");
    expect(elapsed).toBeLessThan(5000);
    expect(chrome.cdp.pendingCount()).toBe(0);

    // later commands fail immediately with the same diagnosis
    const t1 = Date.now();
    const later = await chrome.cdp.send("Runtime.evaluate", { expression: "1" }).catch((e: Error) => e);
    expect(Date.now() - t1).toBeLessThan(500);
    const laterMsg = String((later as Error).message);
    expect(laterMsg).toContain("Runtime.evaluate");
    expect(laterMsg).toContain("code=7");
    expect(laterMsg).toContain("FAKE_CHROME_CRASH_MARKER");

    const argv = fs.readFileSync(path.join(tmp, "argv.txt"), "utf8");
    expect(argv).toContain("--use-mock-keychain");
    expect(argv).toContain("--password-store=basic");
  }, 20_000);

  it("Chrome killed by a signal after connect: the rejection names the signal", async () => {
    const bin = fakeChromeThatDiesMidCommand();
    fs.writeFileSync(bin, fs.readFileSync(bin, "utf8").replace('() => process.exit(7)', '() => process.kill(process.pid, "SIGTERM")'));
    const chrome = await launchHeadlessChrome({ bin, profileDir: path.join(tmp, "p"), startTimeoutMs: 10_000, requestTimeoutMs: 20_000 });
    closers.push(() => chrome.close());
    const err = await chrome.cdp.send("Page.navigate", { url: "x" }).catch((e: Error) => e);
    const msg = String((err as Error).message);
    expect(msg).toContain("signal=SIGTERM");
    expect(msg).toContain("Page.navigate");
    expect(msg).toContain("FAKE_CHROME_CRASH_MARKER");
  }, 20_000);

  it("formatHarnessError keeps the full diagnosis (message + stack)", () => {
    const e = new Error("Page.navigate: chrome exited (code=7, signal=null)\n--- chrome stderr (tail) ---\nX");
    const out = formatHarnessError(e);
    expect(out).toContain("code=7");
    expect(out).toContain("--- chrome stderr (tail) ---\nX");
    expect(formatHarnessError("plain")).toBe("plain");
  });

  it("both viewport scripts print the harness error via formatHarnessError on failure", () => {
    const here = path.dirname(new URL(import.meta.url).pathname);
    for (const rel of ["editor-shell-viewport.mjs", "../src/views/docs/pdf/viewport/pdf-viewport.mjs"]) {
      const src = fs.readFileSync(path.join(here, rel), "utf8");
      expect(src, rel).toMatch(/import\s*\{[^}]*formatHarnessError[^}]*\}\s*from\s*"[^"]*cdp-harness\.mjs"/);
      expect(src, rel).toMatch(/catch \(err\) \{[^}]*formatHarnessError\(err\)/);
    }
  });
});

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Track 7 final · temp cleanup waits for Chrome and never masks the CDP diagnostic", () => {
  it("a Chrome whose helper keeps writing into the profile after the main process dies: launch rejects with the diagnostic, the helper is gone, the profile removes cleanly", async () => {
    const profile = path.join(tmp, "profile");
    const bin = fakeChrome(
      `( i=0; while [ $i -lt 40 ]; do mkdir -p "${profile}/Helper/d$i" && echo x > "${profile}/Helper/d$i/f"; i=$((i+1)); sleep 0.05; done ) &\n` +
        `echo "FAKE_HELPER_CRASH_MARKER" >&2\nsleep 0.1\nexit 3`,
    );
    const err = await launchHeadlessChrome({ bin, profileDir: profile, startTimeoutMs: 5000 }).then(() => null, (e: unknown) => e);
    const msg = formatHarnessError(err);
    expect(msg).toContain("code 3");
    expect(msg).toContain("FAKE_HELPER_CRASH_MARKER");
    // the whole Chrome process group is gone: nothing keeps writing into the profile
    const count = () => (fs.existsSync(path.join(profile, "Helper")) ? fs.readdirSync(path.join(profile, "Helper")).length : 0);
    const before = count();
    await sleepMs(400);
    expect(count()).toBe(before);
    const res = await runCleanupsAndRemove([], profile);
    expect(res.warnings).toEqual([]);
    expect(fs.existsSync(profile)).toBe(false);
  }, 20_000);

  it("async cleanups (Chrome close) are awaited before the temp dir is removed", async () => {
    const dir = path.join(tmp, "root");
    fs.mkdirSync(dir);
    let writing = true;
    const cleanup = async () => {
      // simulates Chrome flushing its profile while shutting down
      for (let i = 0; i < 10; i++) {
        fs.mkdirSync(path.join(dir, `p${i}`), { recursive: true });
        fs.writeFileSync(path.join(dir, `p${i}`, "f"), "x");
        await sleepMs(20);
      }
      writing = false;
    };
    const res = await runCleanupsAndRemove([cleanup], dir);
    expect(writing).toBe(false);
    expect(res.warnings).toEqual([]);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("a removal that keeps failing (ENOTEMPTY) and a throwing cleanup become warnings — never a throw", async () => {
    const dir = path.join(tmp, "stuck");
    fs.mkdirSync(dir);
    const spy = vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw Object.assign(new Error("ENOTEMPTY: directory not empty"), { code: "ENOTEMPTY" });
    });
    try {
      const res = await runCleanupsAndRemove([() => { throw new Error("close boom"); }], dir, { retries: 2, retryDelayMs: 1 });
      expect(res.warnings.join("\n")).toContain("ENOTEMPTY");
      expect(res.warnings.join("\n")).toContain("close boom");
    } finally {
      spy.mockRestore();
    }
  });

  it("both viewport scripts await Chrome close and remove the temp root through runCleanupsAndRemove (exit code comes from the checks)", () => {
    const here = path.dirname(new URL(import.meta.url).pathname);
    for (const rel of ["editor-shell-viewport.mjs", "../src/views/docs/pdf/viewport/pdf-viewport.mjs"]) {
      const src = fs.readFileSync(path.join(here, rel), "utf8");
      expect(src, rel).toMatch(/import\s*\{[^}]*runCleanupsAndRemove[^}]*\}\s*from\s*"[^"]*cdp-harness\.mjs"/);
      expect(src, rel).toMatch(/await runCleanupsAndRemove\(cleanups/);
      expect(src, rel).not.toMatch(/void chrome\.close\(\)/);
      expect(src, rel).not.toMatch(/fs\.rmSync\(tmpRoot/);
    }
  });
});

/**
 * Astra 6.2 · Track 7 #4 — script level. The PDF viewport script polls with Runtime.evaluate; when Chrome dies in
 * the middle of such a poll, the script's error output must name Runtime.evaluate (the method that was in flight),
 * Chrome's exit code and its stderr tail — the poll must not swallow the terminal CDP error and let a LATER command
 * (Page.printToPDF) be blamed. A fake "chrome" answers every CDP command over a real WebSocket and dies on the
 * first Runtime.evaluate.
 */
describe("pdf-viewport.mjs · Chrome exits during a Runtime.evaluate poll", () => {
  function fakeChromeDyingOnEvaluate() {
    const bin = path.join(tmp, "fake-chrome-eval.mjs");
    const src = `#!${process.execPath}
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const dir = process.argv.find((a) => a.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
const server = http.createServer((req, res) => {
  const { port } = server.address();
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify([{ type: "page", id: "p1", webSocketDebuggerUrl: "ws://127.0.0.1:" + port + "/devtools/page/p1" }]));
});
const frame = (text) => {
  const body = Buffer.from(text);
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
  return Buffer.concat([head, body]);
};
server.on("upgrade", (req, socket) => {
  const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
  let buf = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      let len = buf[1] & 127;
      let off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len)).map((b, i) => b ^ mask[i % 4]);
      buf = buf.subarray(off + 4 + len);
      {
        let msg;
        try { msg = JSON.parse(Buffer.from(data).toString("utf8")); } catch { continue; }
        if (msg.method === "Runtime.evaluate") {
          process.stderr.write("FAKE_CHROME_EVAL_CRASH: renderer gone\\n", () => process.exit(9));
          return;
        }
        socket.write(frame(JSON.stringify({ id: msg.id, result: {} })));
      }
    }
  });
});
server.listen(0, "127.0.0.1", () => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "DevToolsActivePort"), server.address().port + "\\n/devtools/browser/x\\n");
});
`;
    fs.writeFileSync(bin, src, { mode: 0o755 });
    return bin;
  }

  it("the script's error output names Runtime.evaluate with the exit code and Chrome's stderr tail (not Page.printToPDF)", async () => {
    const { spawn } = await import("node:child_process");
    const here = path.dirname(new URL(import.meta.url).pathname);
    const script = path.join(here, "../src/views/docs/pdf/viewport/pdf-viewport.mjs");
    const dist = path.join(tmp, "dist");
    fs.mkdirSync(dist);
    const env = { ...process.env, CHROME_PATH: fakeChromeDyingOnEvaluate(), PDF_VIEWPORT_DIST: dist, VIEWPORT_OUT: path.join(tmp, "out"), TMPDIR: tmp };
    fs.mkdirSync(env.VIEWPORT_OUT);
    const t0 = Date.now();
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [script], { env, stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
      const t = setTimeout(() => child.kill("SIGKILL"), 40_000);
      child.on("close", (c) => { clearTimeout(t); resolve({ code: c, stderr: err }); });
    });
    expect(code).toBe(1);
    expect(stderr).toMatch(/crash: (?:Error: )?Runtime\.evaluate: chrome exited while CDP was connected \(code=9/);
    expect(stderr).toContain("FAKE_CHROME_EVAL_CRASH: renderer gone");
    expect(stderr).not.toContain("Page.printToPDF");
    expect(Date.now() - t0).toBeLessThan(14_000); // the poll fails fast, it does not run out its 15s budget (+ node start-up)
  }, 45_000);
});
