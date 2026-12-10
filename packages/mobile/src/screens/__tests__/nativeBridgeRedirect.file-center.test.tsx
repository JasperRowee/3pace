// @vitest-environment happy-dom
import http from "node:http";
import type { AddressInfo } from "node:net";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openNativeQuickLookChecked } from "../../lib/nativeQuickLook.ts";
import { shareExternally } from "../../lib/nativeShare.ts";
import { MobileRichFileBody } from "../MobileRichFileBody.tsx";

/**
 * Track 9 final · #2 (redirect boundary) — based on the #2 harness below.
 * Track 9 #2 · 移动预览凭据. Native QuickLook, native share, the archive listing and the Office HTML preview follow
 * the same credential rule as trustedFileUrl.ts:
 *   - only the paired server's exact origin (scheme + host + port) AND a trusted file API path get credentials;
 *   - native bridges never receive the token inside a URL — only as `authToken`, and only for trusted URLs;
 *   - untrusted / third-party / cross-port URLs are refused by the native bridges (nothing is posted);
 *   - network fetches never follow a redirect, so a redirect target receives zero requests.
 *
 * Assertions are made on the ACTUAL payloads posted to `window.webkit.messageHandlers.*` and on the requests that
 * reach two real node HTTP servers (the paired API and a different-port "other" host).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "tok_secret_pair_B";

interface Hit {
  who: "api" | "other";
  url: string;
  auth?: string;
}

const servers: http.Server[] = [];
let hits: Hit[] = [];
let apiOrigin = "";
let otherOrigin = "";
let apiHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void = (_req, res) => res.end("ok");

async function serve(who: Hit["who"], handler: () => (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  const s = http.createServer((req, res) => {
    hits.push({ who, url: req.url ?? "", auth: req.headers.authorization });
    handler()(req, res);
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

/** fetch over real HTTP with browser redirect semantics (`follow` replays the request to the Location target). */
async function nodeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  let url = String(input instanceof Request ? input.url : input);
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((v, k) => {
    headers[k] = v;
  });
  for (let hop = 0; hop < 5; hop += 1) {
    const { status, resHeaders, body } = await new Promise<{ status: number; resHeaders: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const req = http.request(url, { method: init.method ?? "GET", headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, resHeaders: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on("error", reject);
      req.end();
    });
    if (status >= 300 && status < 400 && resHeaders.location) {
      if (init.redirect === "error") throw new TypeError("redirect mode is error");
      if (init.redirect === "manual") return new Response(null, { status: 200, headers: { "x-opaque-redirect": "1" } });
      url = new URL(resHeaders.location, url).toString();
      continue;
    }
    return new Response(status === 204 ? null : new Uint8Array(body), {
      status,
      headers: { "content-type": String(resHeaders["content-type"] ?? "application/octet-stream") },
    });
  }
  throw new TypeError("too many redirects");
}

type Payload = Record<string, unknown>;
let quickLookPosts: Payload[] = [];
let legacyPosts: Payload[] = [];
let sharePosts: Payload[] = [];

type Handlers = Record<string, { postMessage: (p: Payload) => void }>;
function installBridges(which: Array<"threePaceNative" | "threePace" | "threePaceShare">) {
  const handlers: Handlers = {};
  if (which.includes("threePaceNative")) handlers.threePaceNative = { postMessage: (p) => void quickLookPosts.push(p) };
  if (which.includes("threePace")) handlers.threePace = { postMessage: (p) => void legacyPosts.push(p) };
  if (which.includes("threePaceShare")) handlers.threePaceShare = { postMessage: (p) => void sharePosts.push(p) };
  (window as unknown as { webkit?: unknown }).webkit = { messageHandlers: handlers };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  hits = [];
  quickLookPosts = [];
  legacyPosts = [];
  sharePosts = [];
  apiHandler = (_req, res) => res.end("ok");
  otherOrigin = await serve("other", () => (_req, res) => res.end("stolen"));
  apiOrigin = await serve("api", () => apiHandler);
  (window as unknown as { __THREEPACE_NATIVE_CONFIG__?: unknown }).__THREEPACE_NATIVE_CONFIG__ = { pairToken: TOKEN };
  vi.stubGlobal("fetch", vi.fn(nodeFetch));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as { __THREEPACE_NATIVE_CONFIG__?: unknown }).__THREEPACE_NATIVE_CONFIG__;
  delete (window as unknown as { webkit?: unknown }).webkit;
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

const settle = async (n = 20) => {
  for (let i = 0; i < n; i += 1) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};



// Wave 2 merge: PDFs open in Track 7's in-app pdf.js reader (QuickLook is its "open with" fallback), so the
// auto-QuickLook flows below use a Word file — every credential / redirect / stale-preflight assertion is unchanged.
describe("native bridges · disallowCredentialRedirect + redirect:error preflight", () => {
  it.each(["threePaceNative", "threePace"] as const)("QuickLook over %s: trusted file → preflight with redirect:error, payload carries disallowCredentialRedirect", async (bridge) => {
    installBridges([bridge]);
    const res = await openNativeQuickLookChecked({ url: `/api/attachments/att_1-a.pdf?token=${TOKEN}`, filename: "a.pdf", mimeType: "application/pdf", apiBase: apiOrigin });
    expect(res.ok).toBe(true);
    const posts = bridge === "threePaceNative" ? quickLookPosts : legacyPosts;
    expect(posts).toHaveLength(1);
    expect(posts[0]!.disallowCredentialRedirect).toBe(true);
    expect(String(posts[0]!.url)).not.toContain(TOKEN);
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c[1]?.redirect).toBe("error");
  });

  it("QuickLook: the trusted URL 302s to another port → refused before the bridge; the target receives zero requests", async () => {
    installBridges(["threePaceNative"]);
    apiHandler = (_req, res) => res.writeHead(302, { location: `${otherOrigin}/api/files/raw?path=x` }).end();
    const res = await openNativeQuickLookChecked({ url: "/api/attachments/att_1-a.pdf", filename: "a.pdf", apiBase: apiOrigin });
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
    expect(quickLookPosts).toEqual([]);
    expect(hits.filter((h) => h.who === "other")).toEqual([]);
  });

  it("MobileRichFileBody auto-QuickLook with a cross-port 302: no bridge call, error shown, zero requests to the target", async () => {
    installBridges(["threePaceNative"]);
    apiHandler = (_req, res) => res.writeHead(302, { location: `${otherOrigin}/collect` }).end();
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="合同.docx" mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" rawUrl={`${apiOrigin}/api/attachments/att_1-a.pdf`} />));
    await settle(10);
    expect(quickLookPosts).toEqual([]);
    expect(hits.filter((h) => h.who === "other")).toEqual([]);
    expect(host.textContent ?? "").toContain("重定向");
  });

  it("share: trusted file → preflight redirect:error and disallowCredentialRedirect in the payload", async () => {
    installBridges(["threePaceShare"]);
    const res = await shareExternally({ fileUrl: "/api/attachments/att_2-b.pdf", fileName: "b.pdf", apiBase: apiOrigin });
    expect(res.ok).toBe(true);
    expect(sharePosts).toHaveLength(1);
    expect(sharePosts[0]!.disallowCredentialRedirect).toBe(true);
    for (const c of vi.mocked(fetch).mock.calls) expect(c[1]?.redirect).toBe("error");
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0);
  });

  it("share: a cross-port 302 is refused before the bridge; the target receives zero requests (no credential forwarded)", async () => {
    installBridges(["threePaceShare"]);
    apiHandler = (_req, res) => res.writeHead(302, { location: `${otherOrigin}/collect` }).end();
    const res = await shareExternally({ fileUrl: "/api/attachments/att_2-b.pdf", fileName: "b.pdf", apiBase: apiOrigin });
    expect(res.ok).toBe(false);
    expect(sharePosts).toEqual([]);
    expect(hits.filter((h) => h.who === "other")).toEqual([]);
  });
});

describe("QuickLook · a delayed preflight never opens a stale file (Astra 6.2)", () => {
  /** HEADs for `a.pdf` are held until `releaseA()`; everything else answers immediately. */
  function holdA(): () => void {
    const held: Array<() => void> = [];
    apiHandler = (req, res) => {
      if ((req.url ?? "").includes("a.pdf")) held.push(() => res.end("ok"));
      else res.end("ok");
    };
    return () => held.splice(0).forEach((f) => f());
  }
  const waitFor = async (cond: () => boolean) => {
    for (let i = 0; i < 100 && !cond(); i += 1) await settle(1);
  };

  it("unmount (exit preview) while the HEAD is pending: the late 200 posts nothing to the bridge", async () => {
    installBridges(["threePaceNative"]);
    const releaseA = holdA();
    const h = document.createElement("div");
    document.body.appendChild(h);
    const r = createRoot(h);
    act(() => r.render(<MobileRichFileBody apiBase={apiOrigin} fileName="a.docx" mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" rawUrl={`${apiOrigin}/api/attachments/att_1-a.pdf`} />));
    await waitFor(() => hits.some((x) => x.url.includes("a.pdf")));
    expect(hits.some((x) => x.url.includes("a.pdf"))).toBe(true);
    act(() => r.unmount());
    h.remove();
    releaseA();
    await settle(10);
    expect(quickLookPosts).toEqual([]);
  });

  it("switch file while A's HEAD is pending: only B is opened; A's late 200 posts nothing", async () => {
    installBridges(["threePaceNative"]);
    const releaseA = holdA();
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="a.docx" mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" rawUrl={`${apiOrigin}/api/attachments/att_1-a.pdf`} />));
    await waitFor(() => hits.some((x) => x.url.includes("a.pdf")));
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="b.docx" mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" rawUrl={`${apiOrigin}/api/attachments/att_2-b.pdf`} />));
    await waitFor(() => quickLookPosts.length > 0);
    releaseA();
    await settle(10);
    expect(quickLookPosts.map((p) => String(p.url))).toEqual([`${apiOrigin}/api/attachments/att_2-b.pdf`]);
  });

  it("openNativeQuickLookChecked with an aborted signal after the preflight: no bridge call", async () => {
    installBridges(["threePaceNative"]);
    const releaseA = holdA();
    const ctl = new AbortController();
    const p = openNativeQuickLookChecked({ url: "/api/attachments/att_1-a.pdf", filename: "a.pdf", apiBase: apiOrigin, signal: ctl.signal });
    await waitFor(() => hits.some((x) => x.url.includes("a.pdf")));
    ctl.abort();
    releaseA();
    const res = await p;
    expect(res.ok).toBe(false);
    expect(quickLookPosts).toEqual([]);
  });
});

describe("QuickLook · StrictMode dev entry (Astra 6.2 round 2)", () => {
  const waitFor = async (cond: () => boolean) => {
    for (let i = 0; i < 100 && !cond(); i += 1) await settle(1);
  };

  it("StrictMode mount (effect cleanup aborts the first preflight, then re-runs): exactly one bridge message", async () => {
    installBridges(["threePaceNative"]);
    act(() =>
      root.render(
        <StrictMode>
          <MobileRichFileBody apiBase={apiOrigin} fileName="a.docx" mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" rawUrl={`${apiOrigin}/api/attachments/att_1-a.pdf`} />
        </StrictMode>,
      ),
    );
    await waitFor(() => quickLookPosts.length > 0);
    await settle(10);
    expect(quickLookPosts).toHaveLength(1);
    expect(String(quickLookPosts[0]!.url)).toBe(`${apiOrigin}/api/attachments/att_1-a.pdf`);
    expect(quickLookPosts[0]!.disallowCredentialRedirect).toBe(true);
    // a later re-render of the same file does not open it a second time
    act(() =>
      root.render(
        <StrictMode>
          <MobileRichFileBody apiBase={apiOrigin} fileName="a.docx" mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" rawUrl={`${apiOrigin}/api/attachments/att_1-a.pdf`} />
        </StrictMode>,
      ),
    );
    await settle(10);
    expect(quickLookPosts).toHaveLength(1);
  });
});
