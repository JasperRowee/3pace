// @vitest-environment node
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { injectPdfPreviewBridge, injectTemplateCsp } from "../pdfPreviewBridge";

/**
 * Astra round 4 · #3 — real-browser isolation regression (local Chrome, headless, throwaway profile, mock keychain).
 * A hostile template tries every way out: inline <script>, inline event handlers, fetch, external image /
 * stylesheet, a form submit and postMessage to the parent. In the PREVIEW only the nonce-bearing bridge may run
 * (and its messages arrive from the opaque origin "null"); in the EXPORT no script runs at all. A local HTTP server
 * records every request: none may reach it.
 */
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"].find((p) => fs.existsSync(p));

let server: http.Server;
let base = "";
const leaks: string[] = [];
const pages = new Map<string, string>();
let chrome: ChildProcess | null = null;
let profile = "";
let wsUrl = "";

function hostile(leak: string) {
  return `<!DOCTYPE html><html><head><title>T</title><link rel="stylesheet" href="${leak}/css"></head><body>
<h1 id="t">原始</h1>
<img src="${leak}/img">
<script>document.title = "pwned"; try { parent.postMessage({ pwned: "inline" }, "*"); } catch (e) {} fetch("${leak}/fetch");</script>
<img src="x-broken" onerror="parent.postMessage({ pwned: 'onerror' }, '*'); fetch('${leak}/onerror')">
<form id="f" action="${leak}/form" method="get"><input name="q" value="1"></form>
<script>document.getElementById("f").submit()</script>
</body></html>`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

beforeAll(async () => {
  if (!CHROME) return;
  server = http.createServer((req, res) => {
    const page = pages.get(req.url ?? "");
    if (page !== undefined) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(page);
      return;
    }
    // every hostile request targets /leak/*; /favicon.ico is Chrome's own request for the top-level test page
    if ((req.url ?? "").startsWith("/leak")) leaks.push(req.url ?? "");
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-iso-chrome-"));
  chrome = spawn(
    CHROME,
    [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--use-mock-keychain",
      "--password-store=basic", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank",
    ],
    { stdio: "ignore" },
  );
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i += 1) await new Promise((r) => setTimeout(r, 100));
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
  for (let i = 0; i < 50; i += 1) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
      const page = list.find((t) => t.type === "page");
      if (page) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);

afterAll(async () => {
  // wait for Chrome to actually exit before deleting its profile (it keeps writing until then → ENOTEMPTY)
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((r) => chrome!.once("exit", r));
    chrome.kill("SIGKILL");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  }
  server?.close();
  if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function cdp<T>(fn: (send: (method: string, params?: object) => Promise<Record<string, unknown>>) => Promise<T>): Promise<T> {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data)) as { id?: number; result?: Record<string, unknown> };
    if (d.id && waiting.has(d.id)) waiting.get(d.id)!(d.result ?? {});
  };
  const send = (method: string, params: object = {}) =>
    new Promise<Record<string, unknown>>((r) => {
      id += 1;
      waiting.set(id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  try {
    return await fn(send);
  } finally {
    ws.close();
  }
}

async function visit(url: string, expr: string): Promise<unknown> {
  return cdp(async (send) => {
    await send("Page.enable");
    await send("Page.navigate", { url });
    await new Promise((r) => setTimeout(r, 1500));
    const res = (await send("Runtime.evaluate", { expression: expr, returnByValue: true })) as { result?: { value?: unknown } };
    return res.result?.value;
  });
}

describe.skipIf(!CHROME)("PDF template isolation in a real browser", () => {
  it("preview: only the bridge runs (opaque origin), template scripts / handlers / requests are all blocked", async () => {
    leaks.length = 0;
    const srcdoc = injectPdfPreviewBridge(hostile(`${base}/leak`), "N0NCE", "INKEY", ["http://127.0.0.1:19300"]);
    pages.set(
      "/parent",
      `<!DOCTYPE html><html><body><script>window.__msgs = []; addEventListener("message", (e) => window.__msgs.push({ origin: e.origin, data: e.data }));</script>
<iframe sandbox="allow-scripts allow-modals" srcdoc="${esc(srcdoc)}" style="width:794px;height:400px"></iframe></body></html>`,
    );
    const msgs = (await visit(`${base}/parent`, "JSON.stringify(window.__msgs)")) as string;
    const list = JSON.parse(msgs) as Array<{ origin: string; data: Record<string, unknown> }>;
    expect(list.some((m) => m.data.tp === "N0NCE" && m.data.kind === "ready" && m.origin === "null")).toBe(true);
    expect(list.filter((m) => "pwned" in m.data)).toEqual([]);
    expect(leaks).toEqual([]);
  }, 30_000);

  it("export: no template script runs and nothing is requested", async () => {
    leaks.length = 0;
    pages.set("/export", injectTemplateCsp(hostile(`${base}/leak`), ["http://127.0.0.1:19300"]));
    const title = await visit(`${base}/export`, "document.title");
    expect(title).toBe("T");
    expect(leaks).toEqual([]);
  }, 30_000);
});
