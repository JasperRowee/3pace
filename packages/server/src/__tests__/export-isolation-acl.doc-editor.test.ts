import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { TEMPLATE_ISOLATED_HEAD } from "../runtime/pdf-export.ts";

/**
 * Astra round 3 · Track 1 #2 / #3 — server export of ANY custom HTML (doc or pdf_template, client flag or not) is
 * isolated by the server for the Chrome input, the JSON HTML fallback and `download=1`, top-level navigation
 * (meta refresh) is neutralised and Chrome's network is black-holed; attachment images are inlined only when they
 * belong to the exported doc (decided before opening); artifacts get a unique name, a source record, and both
 * download routes re-authorize GET / HEAD against that source.
 */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082",
  "hex",
);
const HOSTILE = `<meta http-equiv="refresh" content="0;url=https://evil.example/x"><META HTTP-EQUIV=Refresh content="0;url=file:///etc/passwd"><script>location='https://evil.example/'</script><h1>HOSTILE-MARK</h1>`;
const policy = (read: boolean) => ({ allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: false, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false });

let tmp: string;
let dataDir: string;
let srv: RunningThreePaceServer;
const saved = { chrome: process.env.THREE_PACE_CHROME_PATH, disable: process.env.THREE_PACE_DISABLE_CHROME_PDF };
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-export-iso-")));
  dataDir = path.join(tmp, "data");
  fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "attachments", "att_own-own.png"), PNG);
  fs.writeFileSync(path.join(dataDir, "attachments", "att_foreign-foreign.png"), PNG);
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.server.prependListener("request", (req: IncomingMessage) => {
    const ip = req.headers["x-test-lan-ip"];
    if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
  });
  srv.store.mutate("seed", (snap) => {
    for (const [id, read] of [["bot_noread", false], ["bot_reader", true]] as const) {
      snap.bots.push({ id, name: id, ownerId: snap.me.id, dmThreadId: `th_dm_${id}`, busy: false, skillIds: [], callPolicy: policy(read), createdAt: 1 } as unknown as Bot);
      snap.threads.push({ id: `th_dm_${id}`, kind: "bot_dm", title: id, botId: id, createdAt: 1, updatedAt: 1 } as never);
      snap.messagesByThread[`th_dm_${id}`] = [];
    }
    snap.docs.unshift({ id: "doc_x", kind: "doc", title: "文档", ownerId: snap.me.id, grants: [], visibility: "private", createdAt: 1, updatedAt: 1, content: "正文 ![logo](/api/attachments/att_own/own.png)" } as never);
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await srv.close();
  for (const [k, v] of [["THREE_PACE_CHROME_PATH", saved.chrome], ["THREE_PACE_DISABLE_CHROME_PDF", saved.disable]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const capture = () => path.join(tmp, "chrome-input.html");
const argsFile = () => path.join(tmp, "chrome-args.txt");
/** fake Chrome: records its args and input HTML, then writes a PDF (or fails) */
function fakeChrome(mode: "pdf" | "fail") {
  const f = path.join(tmp, `chrome-${mode}.sh`);
  fs.writeFileSync(
    f,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile()}"\nout=""\nfor a in "$@"; do case "$a" in --print-to-pdf=*) out="\${a#--print-to-pdf=}";; esac; last="$a"; done\ncp "\${last#file://}" "${capture()}"\n` +
      (mode === "pdf" ? `printf '%%PDF-1.7\\n1 0 obj<<>>endobj\\ntrailer<<>>\\n%%%%EOF\\n' > "$out"\nexit 0\n` : `echo boom >&2\nexit 1\n`),
    { mode: 0o755 },
  );
  delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
  process.env.THREE_PACE_CHROME_PATH = f;
}
const noChrome = () => {
  process.env.THREE_PACE_DISABLE_CHROME_PDF = "1";
};
const exportPdf = (body: Record<string, unknown>, query = "", headers: Record<string, string> = {}) =>
  fetch(`${srv.baseUrl}/api/docs/doc_x/export-pdf${query}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

const expectIsolated = (html: string) => {
  expect(html.startsWith(TEMPLATE_ISOLATED_HEAD)).toBe(true);
  // the only http-equiv left is the server's own CSP meta: no template refresh / navigation survives
  expect(html.match(/(?<![-\w])http-equiv/gi)?.length).toBe(1);
  expect(html).toContain("HOSTILE-MARK");
};

describe("#2 custom HTML export is isolated by the server (no client flag needed)", () => {
  it("PDF render: Chrome input is the isolated HTML and Chrome's network is black-holed", async () => {
    fakeChrome("pdf");
    const res = await exportPdf({ html: HOSTILE });
    const out = (await res.json()) as { engine: string };
    expect(out.engine).toBe("chrome_pdf");
    expectIsolated(fs.readFileSync(capture(), "utf8"));
    const args = fs.readFileSync(argsFile(), "utf8");
    expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND");
    expect(args).toContain("--proxy-server=http://127.0.0.1:9");
    expect(args).toContain("--use-mock-keychain");
    expect(args).toContain("--password-store=basic");
  });

  for (const [label, setup] of [["no Chrome", noChrome], ["Chrome render failure", () => fakeChrome("fail")]] as const) {
    it(`${label}: JSON htmlFallback is the isolated HTML`, async () => {
      setup();
      const out = (await (await exportPdf({ html: HOSTILE })).json()) as { engine: string; htmlFallback?: string };
      expect(out.engine).toBe("html_only");
      expectIsolated(out.htmlFallback ?? "");
    });
    it(`${label}: download=1 serves the isolated HTML under a sandboxing CSP`, async () => {
      setup();
      const res = await exportPdf({ html: HOSTILE }, "?download=1");
      expect(res.headers.get("content-type")).toContain("text/html");
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("sandbox");
      expect(csp).toContain("script-src 'none'");
      expectIsolated(await res.text());
    });
  }
});

describe("#3 attachment images · source authorization before opening", () => {
  it("only the exported doc's own attachment is inlined; a foreign attachment named by request HTML is never opened", async () => {
    noChrome();
    const reads = vi.spyOn(fs, "readFileSync");
    const html = `<img src="/api/attachments/att_own/own.png"><img src="/api/attachments/att_foreign/foreign.png"><p>IMG</p>`;
    const out = (await (await exportPdf({ html })).json()) as { htmlFallback?: string };
    expect(reads.mock.calls.filter((c) => String(c[0]).includes("att_foreign")).length).toBe(0);
    expect(out.htmlFallback ?? "").toContain("data:image/png;base64,");
    expect(out.htmlFallback ?? "").not.toContain("att_foreign");
  });

  it("an export denied by the bot's read policy opens no image and produces no artifact", async () => {
    fakeChrome("pdf");
    const before = fs.readdirSync(path.join(dataDir, "attachments")).sort();
    const reads = vi.spyOn(fs, "readFileSync");
    const res = await exportPdf({ html: `<img src="/api/attachments/att_own/own.png">` }, "", { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_noread", "th_dm_bot_noread") });
    const out = (await res.json()) as { ok: boolean };
    expect(out.ok).toBe(false);
    expect(reads.mock.calls.filter((c) => String(c[0]).includes("att_own")).length).toBe(0);
    expect(fs.readdirSync(path.join(dataDir, "attachments")).sort()).toEqual(before);
  });
});

describe("#3 exported artifacts · unique name, source record, GET / HEAD re-authorized", () => {
  it("same-name exports never overwrite; downloads are re-authorized against the source on both routes", async () => {
    fakeChrome("pdf");
    const a = (await (await exportPdf({ html: "<p>A</p>", filename: "same.pdf" })).json()) as { url: string };
    const b = (await (await exportPdf({ html: "<p>B</p>", filename: "same.pdf" })).json()) as { url: string };
    expect(a.url).toMatch(/^\/api\/attachments\/att_[a-f0-9]+\/same\.pdf$/);
    expect(a.url).not.toBe(b.url);
    const reg = JSON.parse(fs.readFileSync(path.join(dataDir, "export-artifacts.json"), "utf8")) as Record<string, { docId: string }>;
    expect(Object.values(reg).map((e) => e.docId)).toEqual(["doc_x", "doc_x"]);

    const stored = Object.keys(reg)[0]!;
    const urls = [a.url, `/api/attachments/${encodeURIComponent(stored)}`];
    for (const u of urls) {
      for (const method of ["GET", "HEAD"]) {
        const lan = await fetch(`${srv.baseUrl}${u}`, { method, headers: { "x-test-lan-ip": "192.168.1.66" } });
        expect(lan.status, `LAN ${method} ${u}`).toBe(401);
        const bot = await fetch(`${srv.baseUrl}${u}`, { method, headers: { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_noread", "th_dm_bot_noread") } });
        expect(bot.status, `bot ${method} ${u}`).toBe(403);
        if (method === "GET") expect(await bot.text()).not.toContain("%PDF");
      }
    }
    // the owner and a reading bot still download it
    expect((await fetch(`${srv.baseUrl}${a.url}`)).status).toBe(200);
    expect((await fetch(`${srv.baseUrl}${a.url}`, { headers: { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_reader", "th_dm_bot_reader") } })).status).toBe(200);
    // ordinary attachments are not affected
    expect((await fetch(`${srv.baseUrl}/api/attachments/att_own/own.png`)).status).toBe(200);
  });

  it("source doc deleted: only the local owner may still download the artifact", async () => {
    fakeChrome("pdf");
    const a = (await (await exportPdf({ html: "<p>A</p>", filename: "gone.pdf" })).json()) as { url: string };
    srv.store.mutate("rm", (snap) => {
      snap.docs = snap.docs.filter((d) => d.id !== "doc_x");
    });
    expect((await fetch(`${srv.baseUrl}${a.url}`, { headers: { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_reader", "th_dm_bot_reader") } })).status).toBe(403);
    expect((await fetch(`${srv.baseUrl}${a.url}`)).status).toBe(200);
  });
});
