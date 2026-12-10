import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { recordExportArtifact } from "../runtime/export-artifacts.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { TEMPLATE_ISOLATED_HEAD, isolateTemplateHtml } from "../runtime/pdf-export.ts";

/**
 * Track 1 final closeout —
 *  #1 artifact download authorization and the file read use ONE attachment-id resolution: a non-canonical id that
 *     the reader would have "cleaned" into an artifact's id is refused on GET and HEAD (no bytes, no file opened);
 *  #2 HTML isolation never trusts a pre-existing server head: every input is cleaned (http-equiv / scripts /
 *     navigation-capable links) and gets exactly one server-built head; a real browser opening the JSON htmlFallback
 *     of such an input performs no navigation and no network request.
 */
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"].find((p) => fs.existsSync(p));
const policy = (read: boolean) => ({ allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: false, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false });

let probe: http.Server;
let probeBase = "";
const hits: string[] = [];
beforeAll(async () => {
  probe = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<h1>NAVIGATED-AWAY</h1>");
  });
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
  probeBase = `http://127.0.0.1:${(probe.address() as AddressInfo).port}`;
});
afterAll(() => probe.close());

let tmp: string;
let dataDir: string;
let srv: RunningThreePaceServer;
const savedDisable = process.env.THREE_PACE_DISABLE_CHROME_PDF;
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-doc-final-")));
  dataDir = path.join(tmp, "data");
  fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "attachments", "att_out-成品.pdf"), "%PDF-1.4 SECRET-ARTIFACT");
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.store.mutate("seed", (snap) => {
    snap.bots.push({ id: "bot_noread", name: "bot_noread", ownerId: snap.me.id, dmThreadId: "th_dm_n", busy: false, skillIds: [], callPolicy: policy(false), createdAt: 1 } as unknown as Bot);
    snap.docs.unshift({ id: "doc_src", kind: "doc", title: "来源", ownerId: snap.me.id, grants: [], visibility: "private", createdAt: 1, updatedAt: 1, content: "正文" } as never);
  });
  recordExportArtifact(dataDir, "att_out-成品.pdf", { docId: "doc_src" });
});
afterEach(async () => {
  await srv.close();
  if (savedDisable === undefined) delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
  else process.env.THREE_PACE_DISABLE_CHROME_PDF = savedDisable;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("#1 one attachment-id resolution for download authorization and file read", () => {
  const session = { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_noread", "th_dm_n") };
  it("canonical id: the denied bot gets 403 on GET and HEAD (control)", async () => {
    for (const method of ["GET", "HEAD"]) {
      const res = await fetch(`${srv.baseUrl}/api/attachments/att_out/${encodeURIComponent("成品.pdf")}`, { method, headers: session });
      expect(res.status, method).toBe(403);
      expect(await res.text()).not.toContain("SECRET-ARTIFACT");
    }
  });

  it("non-canonical ids that would be cleaned into the artifact id are refused on GET and HEAD; no bytes served", async () => {
    for (const rawId of ["att_o!ut", "att_out~", "att_o'ut", "att_o(u)t"]) {
      for (const method of ["GET", "HEAD"]) {
        const res = await fetch(`${srv.baseUrl}/api/attachments/${rawId}/${encodeURIComponent("成品.pdf")}`, { method, headers: session });
        expect(res.status, `${method} ${rawId}`).not.toBe(200);
        expect(res.headers.get("content-type") ?? "", `${method} ${rawId}`).not.toContain("pdf");
        if (method === "GET") expect(await res.text()).not.toContain("SECRET-ARTIFACT");
      }
    }
  });
});

describe("#2 isolation never trusts a pre-existing server head", () => {
  const hostile = (base: string) =>
    `${TEMPLATE_ISOLATED_HEAD}\n<meta http-equiv="refresh" content="0;url=${base}/nav-meta">` +
    `<link rel="dns-prefetch" href="${base}/dns"><link rel="prefetch" href="${base}/prefetch">` +
    `<base href="${base}/base/"><script>location.href="${base}/nav-script"</script><p>FALLBACK-MARK</p></body></html>`;

  it("a server-head-prefixed input is still cleaned and ends up with exactly one server head (idempotent)", () => {
    const out = isolateTemplateHtml(hostile("https://evil.example"));
    expect(out.startsWith(TEMPLATE_ISOLATED_HEAD)).toBe(true);
    expect(out.split(TEMPLATE_ISOLATED_HEAD).length - 1).toBe(1);
    expect((out.match(/http-equiv/gi) ?? []).length).toBe(1); // only the server CSP meta
    expect(out).not.toMatch(/<script\b/i);
    expect(out).not.toMatch(/<base\b/i);
    expect(out).not.toMatch(/<link\b/i);
    expect(out).toContain("FALLBACK-MARK");
    expect(isolateTemplateHtml(out)).toBe(out);
  });

  it.skipIf(!CHROME)("real browser opening the JSON htmlFallback: no navigation, zero network requests", async () => {
    process.env.THREE_PACE_DISABLE_CHROME_PDF = "1";
    const res = await fetch(`${srv.baseUrl}/api/docs/doc_src/export-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html: hostile(probeBase) }),
    });
    const out = (await res.json()) as { engine: string; htmlFallback?: string };
    expect(out.engine).toBe("html_only");
    const page = path.join(tmp, "fallback.html");
    fs.writeFileSync(page, out.htmlFallback ?? "");
    hits.length = 0;
    // a plain browser (NO network black-hole flags), only the keychain isolation and a throwaway profile
    const dom = await new Promise<string>((resolve, reject) => {
      const child = spawn(CHROME!, [
        "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
        "--use-mock-keychain", "--password-store=basic", `--user-data-dir=${path.join(tmp, "profile")}`,
        "--virtual-time-budget=4000", "--dump-dom", `file://${page}`,
      ], { stdio: ["ignore", "pipe", "ignore"] });
      let stdout = "";
      child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
      const t = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("chrome timeout")); }, 30_000);
      child.on("exit", () => { clearTimeout(t); resolve(stdout); });
    });
    expect(dom).toContain("FALLBACK-MARK");
    expect(dom).not.toContain("NAVIGATED-AWAY");
    expect(hits).toEqual([]);
  }, 45_000);

  /**
   * Astra REJECT · a single void `<link>` or `<base>` must not swallow the body: the cleaner used to turn them into
   * an unclosed `<template>`, so the real browser parsed everything after it into inert template content and
   * `<body>` was empty. The page is inspected over CDP (DevTools evaluation is not subject to the page CSP).
   */
  const voidOnly: Array<[string, (base: string) => string]> = [
    ["link only", (base) => `<link rel="stylesheet" href="${base}/style.css"><style>#mk{color:rgb(1, 2, 3)}</style><div id="mk" style="width:200px;height:40px">BODY-MARK</div>`],
    ["base only", (base) => `<base href="${base}/base/"><style>#mk{color:rgb(1, 2, 3)}</style><div id="mk" style="width:200px;height:40px">BODY-MARK</div>`],
  ];
  for (const [label, build] of voidOnly) {
    it.skipIf(!CHROME)(`${label}: the body element stays inside <body>, visible and styled; no navigation, zero probe requests`, async () => {
      process.env.THREE_PACE_DISABLE_CHROME_PDF = "1";
      const res = await fetch(`${srv.baseUrl}/api/docs/doc_src/export-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ html: build(probeBase) }),
      });
      const out = (await res.json()) as { engine: string; htmlFallback?: string };
      expect(out.engine).toBe("html_only");
      const page = path.join(tmp, `void-${label.replace(/\W+/g, "_")}.html`);
      fs.writeFileSync(page, out.htmlFallback ?? "");
      hits.length = 0;
      const probeResult = await inspectInChrome(page, tmp);
      expect(probeResult).toMatchObject({ found: true, inBody: true, visible: true, bodyText: true, color: "rgb(1, 2, 3)", templates: 0 });
      expect(probeResult.href).toBe(`file://${page}`);
      expect(hits).toEqual([]);
    }, 45_000);
  }

  /**
   * Astra 6.2 #1 · removing a tag must not re-assemble `http-equiv` (or anything else already cleaned): a single
   * cleaning pass — what the JSON htmlFallback returns — is already final, and in a real browser a glued meta
   * refresh neither navigates nor reaches the probe.
   */
  const glued = (base: string) =>
    `${TEMPLATE_ISOLATED_HEAD}\n` +
    `<meta http-<script></script>equiv="refresh" content="0;url=${base}/nav-glued-script">` +
    `<meta http-<link rel="x">equiv="refresh" content="0;url=${base}/nav-glued-link">` +
    `<meta http-<base href="x">equiv="refresh" content="0;url=${base}/nav-glued-base">` +
    `<meta http-<script>x</script>equiv="Content-Type" content="text/html">` +
    `<p>GLUE-MARK</p>`;

  it("tag removal cannot re-assemble http-equiv: one pass is final (idempotent), only the server CSP meta remains", () => {
    const once = isolateTemplateHtml(glued("https://evil.example"));
    expect((once.match(/http-equiv/gi) ?? []).length).toBe(1);
    expect(once.slice(TEMPLATE_ISOLATED_HEAD.length)).not.toMatch(/http-\s*equiv/i); // nothing after the server head
    expect(isolateTemplateHtml(once)).toBe(once);
    expect(once).toContain("GLUE-MARK");
  });

  it.skipIf(!CHROME)("glued meta refresh behind a pre-existing server head: real browser, JSON htmlFallback — no navigation, zero probe requests", async () => {
    process.env.THREE_PACE_DISABLE_CHROME_PDF = "1";
    const res = await fetch(`${srv.baseUrl}/api/docs/doc_src/export-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html: glued(probeBase) }),
    });
    const out = (await res.json()) as { engine: string; htmlFallback?: string };
    expect(out.engine).toBe("html_only");
    expect((out.htmlFallback?.match(/http-equiv/gi) ?? []).length).toBe(1);
    const page = path.join(tmp, "glued.html");
    fs.writeFileSync(page, out.htmlFallback ?? "");
    hits.length = 0;
    const dom = await dumpDom(page, tmp);
    expect(dom).toContain("GLUE-MARK");
    expect(dom).not.toContain("NAVIGATED-AWAY");
    expect(hits).toEqual([]);
  }, 45_000);

  /** Astra 6.2 #2 · only the exact tag names script / link / base are removed; custom elements keep their body. */
  const custom = `<script-note>SCRIPT-NOTE-BODY</script-note><link-card href="#a">LINK-CARD-BODY</link-card><base-line>BASE-LINE-BODY</base-line><scripts>PLURAL-BODY</scripts>`;
  it("custom elements whose names merely start with script / link / base keep their tags and text", () => {
    const out = isolateTemplateHtml(custom);
    for (const t of ["<script-note>", "SCRIPT-NOTE-BODY", "</script-note>", "<link-card", "LINK-CARD-BODY", "<base-line>", "BASE-LINE-BODY", "<scripts>", "PLURAL-BODY"]) expect(out, t).toContain(t);
    expect(isolateTemplateHtml(out)).toBe(out);
    // the real tags right next to them are still removed
    const mixed = isolateTemplateHtml(`<script>bad()</script><script-note>KEEP</script-note><script\tsrc=x></script><link/rel=x><BASE\nhref=x>`);
    expect(mixed).not.toMatch(/<script[\s/>]|<link[\s/>]|<base[\s/>]/i);
    expect(mixed).toContain("<script-note>KEEP</script-note>");
  });

  it.skipIf(!CHROME)("real browser: a <script-note> custom element is inside <body>, visible and styled", async () => {
    process.env.THREE_PACE_DISABLE_CHROME_PDF = "1";
    const html = `<style>#mk{color:rgb(1, 2, 3)}</style><script-note id="mk" style="display:block;width:200px;height:40px">BODY-MARK</script-note>`;
    const res = await fetch(`${srv.baseUrl}/api/docs/doc_src/export-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html }),
    });
    const out = (await res.json()) as { engine: string; htmlFallback?: string };
    const page = path.join(tmp, "custom.html");
    fs.writeFileSync(page, out.htmlFallback ?? "");
    hits.length = 0;
    const r = await inspectInChrome(page, tmp);
    expect(r).toMatchObject({ found: true, inBody: true, visible: true, bodyText: true, color: "rgb(1, 2, 3)" });
    expect(hits).toEqual([]);
  }, 45_000);
});

/** `--dump-dom` of `page` in a plain throwaway headless Chrome (keychain isolated, no network black-hole flags). */
function dumpDom(page: string, root: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(CHROME!, [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      "--use-mock-keychain", "--password-store=basic", `--user-data-dir=${path.join(root, `profile-dump-${Date.now()}`)}`,
      "--virtual-time-budget=4000", "--dump-dom", `file://${page}`,
    ], { stdio: ["ignore", "pipe", "ignore"], detached: true });
    let stdout = "";
    child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    // the whole process group: helpers that outlive the main process must not keep writing into the profile
    const killGroup = () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } };
    const t = setTimeout(() => { killGroup(); reject(new Error("chrome timeout")); }, 30_000);
    child.on("exit", () => { clearTimeout(t); killGroup(); resolve(stdout); });
  });
}

/** Opens `page` in a throwaway headless Chrome (keychain isolated) and evaluates the marker state over CDP pipe. */
async function inspectInChrome(page: string, root: string): Promise<Record<string, unknown>> {
  const child = spawn(CHROME!, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--use-mock-keychain", "--password-store=basic", `--user-data-dir=${path.join(root, `profile-${Date.now()}`)}`,
    "--remote-debugging-pipe", `file://${page}`,
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], detached: true });
  const toChrome = child.stdio[3] as NodeJS.WritableStream;
  const fromChrome = child.stdio[4] as NodeJS.ReadableStream;
  let nextId = 0;
  let buf = "";
  const waiting = new Map<number, (msg: { result?: unknown; error?: unknown }) => void>();
  fromChrome.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let i: number;
    while ((i = buf.indexOf("\0")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i)) as { id?: number; result?: unknown; error?: unknown };
      buf = buf.slice(i + 1);
      if (msg.id !== undefined) waiting.get(msg.id)?.(msg);
    }
  });
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<any>((resolve, reject) => {
      const id = ++nextId;
      waiting.set(id, (m) => (m.error ? reject(new Error(`${method}: ${JSON.stringify(m.error)}`)) : resolve(m.result)));
      toChrome.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  const deadline = Date.now() + 30_000;
  try {
    let targetId: string | undefined;
    while (!targetId && Date.now() < deadline) {
      const { targetInfos } = await send("Target.getTargets");
      targetId = (targetInfos as Array<{ type: string; targetId: string }>).find((t) => t.type === "page")?.targetId;
      if (!targetId) await new Promise((r) => setTimeout(r, 100));
    }
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const expr = `(() => {
      const m = document.getElementById("mk");
      const base = { href: location.href, templates: document.querySelectorAll("template").length, readyState: document.readyState };
      if (!m) return { ...base, found: false };
      const r = m.getBoundingClientRect();
      return { ...base, found: true, inBody: document.body.contains(m),
        visible: r.width > 0 && r.height > 0 && m.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
        bodyText: document.body.innerText.includes("BODY-MARK"), color: getComputedStyle(m).color };
    })()`;
    let value: Record<string, unknown> = {};
    while (Date.now() < deadline) {
      const { result } = await send("Runtime.evaluate", { expression: expr, returnByValue: true }, sessionId);
      value = result.value as Record<string, unknown>;
      if (value.readyState === "complete") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 1500)); // leave time for any (forbidden) prefetch / navigation
    const { result } = await send("Runtime.evaluate", { expression: expr, returnByValue: true }, sessionId);
    return result.value as Record<string, unknown>;
  } finally {
    // wait for the browser to be gone before the caller removes its profile (no ENOTEMPTY cleanup race)
    const exited = new Promise<void>((r) => (child.exitCode !== null || child.signalCode !== null ? r() : child.once("exit", () => r())));
    try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
  }
}

