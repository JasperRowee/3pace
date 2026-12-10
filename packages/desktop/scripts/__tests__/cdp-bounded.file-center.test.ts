/**
 * Bounded CDP / headless-Chrome layer shared by the real-viewport scripts (file-center + EditorShell).
 * Every wait is bounded: Chrome early exit, /json discovery, WebSocket connect, each CDP command, socket close.
 * No real Chrome and no 3pace ports: fake Chrome = a tiny shell script, fake DevTools = local servers on port 0.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs helper module without type declarations
import { Cdp, CHROME_HEADLESS_ARGS, discoverPageTarget, launchChrome } from "../cdp-bounded.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "../..");
const FILE_CENTER = path.join(desktopDir, "src/views/docs/files/viewport/file-center-viewport.mjs");
const EDITOR_SHELL = path.join(desktopDir, "scripts/editor-shell-viewport.mjs");

let tmp: string;
const closers: Array<() => void> = [];
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tp-cdp-bounded-"));
});
afterEach(() => {
  for (const c of closers.splice(0)) {
    try {
      c();
    } catch {
      /* ignore */
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function fakeChrome(body: string): string {
  const bin = path.join(tmp, "fake-chrome.sh");
  fs.writeFileSync(bin, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return bin;
}

/** Plain HTTP server that never answers any request (a hung DevTools endpoint). */
async function hangingHttpServer(): Promise<number> {
  const sockets = new Set<Socket>();
  const server = http.createServer(() => {
    /* never respond */
  });
  server.on("connection", (s) => sockets.add(s));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  closers.push(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

/**
 * Minimal WebSocket server: completes the RFC 6455 handshake (unless `handshake` is false) and then ignores every
 * frame — a CDP endpoint that accepts but never responds. Returns the url and the server-side sockets.
 */
async function silentWsServer(handshake = true): Promise<{ url: string; sockets: Set<Socket> }> {
  const sockets = new Set<Socket>();
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  server.on("upgrade", (req, socket: Socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    if (!handshake) return; // accept TCP, never upgrade
    const accept = createHash("sha1")
      .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", () => {
      /* swallow CDP commands */
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  closers.push(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { url: `ws://127.0.0.1:${port}/devtools/page/X`, sockets };
}

async function elapsed<T>(p: Promise<T>): Promise<{ err: Error; ms: number }> {
  const t0 = Date.now();
  try {
    await p;
  } catch (err) {
    return { err: err as Error, ms: Date.now() - t0 };
  }
  throw new Error("expected rejection");
}

describe("bounded headless Chrome launch", () => {
  it("(a) Chrome exiting early rejects fast with exit code and the stderr tail", async () => {
    const bin = fakeChrome('echo "argv: $*" >&2\necho "FATAL: sandbox could not start (fake)" >&2\nexit 3');
    const { err, ms } = await elapsed(
      launchChrome({ bin, profileDir: path.join(tmp, "profile"), startTimeoutMs: 20_000, timeoutMs: 20_000 }),
    );
    expect(ms).toBeLessThan(3_000);
    expect(err.message).toMatch(/exited/i);
    expect(err.message).toContain("code=3");
    expect(err.message).toContain("FATAL: sandbox could not start (fake)");
    expect(err.message).toMatch(/stderr/i);
    // the real argv Chrome got: keychain-safe flags are always present
    expect(err.message).toContain("--use-mock-keychain");
    expect(err.message).toContain("--password-store=basic");
    expect(err.message).toContain("--remote-debugging-port=0");
  });

  it("Chrome that never opens the DevTools port is bounded by the start timeout and still reports stderr", async () => {
    const bin = fakeChrome('echo "stuck before devtools" >&2\nexec sleep 30');
    const launched: { kill: () => void }[] = [];
    const { err, ms } = await elapsed(
      launchChrome({
        bin,
        profileDir: path.join(tmp, "profile"),
        // wide enough for the fake shell to write stderr even under full-suite load; still far below the 30s sleep
        startTimeoutMs: 6_000,
        timeoutMs: 400,
        onProcess: (proc: { kill: () => void }) => launched.push(proc),
      }),
    );
    for (const p of launched) p.kill();
    expect(ms).toBeGreaterThanOrEqual(5_900); // ended by the start timeout …
    expect(ms).toBeLessThan(15_000); // … never by the fake's 30s sleep
    expect(err.message).toMatch(/DevToolsActivePort/);
    expect(err.message).toContain("stuck before devtools");
  });

  it("(c) a hanging /json discovery endpoint rejects within the timeout (with Chrome stderr tail)", async () => {
    const port = await hangingHttpServer();
    const profile = path.join(tmp, "profile");
    const bin = fakeChrome(
      `echo "devtools listening (fake)" >&2\nprintf '${port}\\n/devtools/browser/x\\n' > "${profile}/DevToolsActivePort"\nexec sleep 30`,
    );
    const launched: { kill: () => void }[] = [];
    // readiness signal: DevToolsActivePort written by the fake — discovery time is measured from there, so process
    // start-up latency on a loaded machine is not counted against the 400ms discovery bound
    let readyAt = 0;
    const launching = launchChrome({
      bin,
      profileDir: profile,
      startTimeoutMs: 20_000,
      timeoutMs: 400,
      onProcess: (proc: { kill: () => void }) => launched.push(proc),
    });
    const watch = (async () => {
      for (let end = Date.now() + 20_000; !readyAt && Date.now() < end; ) {
        if (fs.existsSync(path.join(profile, "DevToolsActivePort"))) readyAt = Date.now();
        else await new Promise((r) => setTimeout(r, 5));
      }
    })();
    const err = (await launching.then(() => null, (e: Error) => e)) as Error;
    const ms = Date.now() - readyAt;
    await watch;
    for (const p of launched) p.kill();
    expect(readyAt).toBeGreaterThan(0);
    expect(ms).toBeLessThan(3_000);
    expect(err.message).toMatch(/discovery/i);
    expect(err.message).toMatch(/timeout/i);
    expect(err.message).toContain("devtools listening (fake)");
  });

  it("(c) discoverPageTarget alone is bounded", async () => {
    const port = await hangingHttpServer();
    const { err, ms } = await elapsed(discoverPageTarget(port, { timeoutMs: 300 }));
    expect(ms).toBeLessThan(2_000);
    expect(err.message).toMatch(/timeout/i);
    expect(err.message).toContain("/json/list");
  });
});

describe("bounded CDP connection", () => {
  it("WebSocket connect is bounded when the server never completes the handshake", async () => {
    const { url } = await silentWsServer(false);
    const { err, ms } = await elapsed(Cdp.connect(url, { timeoutMs: 300 }));
    expect(ms).toBeLessThan(2_000);
    expect(err.message).toMatch(/timeout/i);
    expect(err.message).toMatch(/connect/i);
  });

  it("(b) a CDP command the server never answers rejects within the timeout, naming the method", async () => {
    const { url } = await silentWsServer();
    const cdp = await Cdp.connect(url, { timeoutMs: 300 });
    closers.push(() => cdp.close());
    const { err, ms } = await elapsed(cdp.send("Page.navigate", { url: "about:blank" }));
    expect(ms).toBeGreaterThanOrEqual(250);
    expect(ms).toBeLessThan(2_000);
    expect(err.message).toMatch(/timeout/i);
    expect(err.message).toContain("Page.navigate");
  });

  it("connection close rejects pending commands immediately with a clear error, and later sends fail fast", async () => {
    const { url, sockets } = await silentWsServer();
    const cdp = await Cdp.connect(url, { timeoutMs: 10_000 });
    const pending = elapsed(cdp.send("Runtime.evaluate", { expression: "1" }));
    await new Promise((r) => setTimeout(r, 50));
    for (const s of sockets) s.destroy();
    const { err, ms } = await pending;
    expect(ms).toBeLessThan(2_000);
    expect(err.message).toContain("Runtime.evaluate");
    expect(err.message).toMatch(/closed/i);
    const later = await elapsed(cdp.send("Page.enable"));
    expect(later.ms).toBeLessThan(500);
    expect(later.err.message).toMatch(/closed|not open/i);
  });
});

describe("viewport scripts share the bounded layer", () => {
  it("headless args never touch the macOS keychain", () => {
    expect(CHROME_HEADLESS_ARGS).toEqual(expect.arrayContaining(["--use-mock-keychain", "--password-store=basic", "--headless=new"]));
  });

  for (const [name, file] of [
    ["file-center-viewport.mjs", FILE_CENTER],
    ["editor-shell-viewport.mjs", EDITOR_SHELL],
  ] as const) {
    it(`${name} uses a shared bounded CDP module (no private unbounded copy)`, () => {
      const src = fs.readFileSync(file, "utf8");
      // Wave 2 merge: editor-shell-viewport.mjs launches through Track 7's bounded harness (cdp-harness.mjs: exit
      // code + stderr tail + in-flight CDP method when Chrome dies after connect); file-center keeps cdp-bounded.mjs
      expect(src).toMatch(/from\s+["'][./]*(?:[\w-]+\/)*(?:cdp-bounded|cdp-harness)\.mjs["']/);
      expect(src).not.toMatch(/class\s+Cdp\b/);
      expect(src).not.toMatch(/stdio:\s*["']ignore["']/);
      expect(src).not.toMatch(/await\s*\(\s*await\s+fetch\(/);
      expect(src).toMatch(/launchChrome\(|launchHeadlessChrome\(/);
    });
  }

  it("file-center-viewport.mjs launches Chrome with both keychain flags", () => {
    const src = fs.readFileSync(FILE_CENTER, "utf8");
    const shared = fs.readFileSync(path.join(desktopDir, "scripts/cdp-bounded.mjs"), "utf8");
    // the flags live in the shared args the file-center launch goes through
    expect(shared).toContain('"--use-mock-keychain"');
    expect(shared).toContain('"--password-store=basic"');
    expect(src).not.toMatch(/extraArgs[\s\S]{0,200}--password-store=(?!basic)/);
    expect(src).not.toMatch(/--use-mock-keychain=false/);
  });
});
