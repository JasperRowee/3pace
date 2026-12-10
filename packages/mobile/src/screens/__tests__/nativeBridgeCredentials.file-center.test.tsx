// @vitest-environment happy-dom
import http from "node:http";
import type { AddressInfo } from "node:net";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openNativeQuickLook } from "../../lib/nativeQuickLook.ts";
import { shareExternally } from "../../lib/nativeShare.ts";
import { MobileRichFileBody } from "../MobileRichFileBody.tsx";

/**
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

const untrustedCases = (): Array<[string, string]> => [
  ["third-party origin", `https://evil.example.com/api/files/raw?path=%2Fa.pdf&token=${TOKEN}`],
  ["same host, different port", `${otherOrigin}/api/files/raw?path=%2Fa.pdf&token=${TOKEN}`],
  ["paired origin, non-file path", `${apiOrigin}/collect?token=${TOKEN}`],
];

function expectNoTokenAnywhere(payloads: Payload[]) {
  for (const p of payloads) expect(JSON.stringify(p)).not.toContain(TOKEN);
}

// Wave 2 merge: PDFs open in Track 7's in-app pdf.js reader (QuickLook is its "open with" fallback), so the
// auto-QuickLook flows below use a Word file — every credential / redirect / stale-preflight assertion is unchanged.
describe("native QuickLook bridge payload", () => {
  it.each(["threePaceNative", "threePace"] as const)("untrusted URLs are refused over %s: nothing posted, no token, no authToken", (bridge) => {
    installBridges([bridge]);
    for (const [label, url] of untrustedCases()) {
      const res = openNativeQuickLook({ url, filename: "a.pdf", mimeType: "application/pdf", apiBase: apiOrigin });
      expect(res.ok, label).toBe(false);
      expect(res.error, label).toBeTruthy();
    }
    expect(quickLookPosts).toEqual([]);
    expect(legacyPosts).toEqual([]);
  });

  it("an explicit authToken is still never attached to an untrusted URL", () => {
    installBridges(["threePaceNative"]);
    const res = openNativeQuickLook({ url: `${otherOrigin}/api/files/raw?path=a`, filename: "a.pdf", apiBase: apiOrigin, authToken: TOKEN });
    expect(res.ok).toBe(false);
    expectNoTokenAnywhere(quickLookPosts);
    expect(quickLookPosts).toEqual([]);
  });

  it.each(["threePaceNative", "threePace"] as const)("a trusted same-origin API URL is opened over %s with the token ONLY as authToken", (bridge) => {
    installBridges([bridge]);
    const res = openNativeQuickLook({
      url: `/api/attachments/att_1-a.pdf?token=${TOKEN}`,
      filename: "a.pdf",
      mimeType: "application/pdf",
      apiBase: apiOrigin,
    });
    expect(res.ok).toBe(true);
    const posts = bridge === "threePaceNative" ? quickLookPosts : legacyPosts;
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe(`${apiOrigin}/api/attachments/att_1-a.pdf`);
    expect(String(posts[0]!.url)).not.toContain("token=");
    expect(posts[0]!.authToken).toBe(TOKEN);
  });

  it("MobileRichFileBody auto-QuickLook of a trusted attachment: URL without token, authToken = pair token", async () => {
    installBridges(["threePaceNative"]);
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="合同.docx" mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" rawUrl={`${apiOrigin}/api/attachments/att_1-a.pdf?token=${TOKEN}`} />));
    await settle(4);
    expect(quickLookPosts).toHaveLength(1);
    expect(String(quickLookPosts[0]!.url)).not.toContain(TOKEN);
    expect(String(quickLookPosts[0]!.url)).not.toContain("token=");
    expect(quickLookPosts[0]!.authToken).toBe(TOKEN);
  });

  it("MobileRichFileBody with an external / cross-port file: no bridge call carries the token; a clear error is shown", async () => {
    installBridges(["threePaceNative"]);
    for (const [label, url] of untrustedCases()) {
      act(() => root.render(<MobileRichFileBody key={label} apiBase={apiOrigin} fileName="report.docx" mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" rawUrl={url} />));
      await settle(4);
      expect(host.textContent ?? "", label).toContain("不支持系统预览");
    }
    expect(quickLookPosts).toEqual([]);
  });
});

describe("native share bridge payload", () => {
  it.each([0, 1, 2])("untrusted file URL #%i is refused: nothing with a token / authToken reaches threePaceShare", async (i) => {
    installBridges(["threePaceShare"]);
    const [label, url] = untrustedCases()[i]!;
    const res = await shareExternally({ fileUrl: url, fileName: "a.pdf", mimeType: "application/pdf", apiBase: apiOrigin });
    expect(res.ok, label).toBe(false);
    expect(res.message, label).toBeTruthy();
    expectNoTokenAnywhere(sharePosts);
    for (const p of sharePosts) expect(p.authToken).toBeUndefined();
    expect(sharePosts).toEqual([]);
    expect(hits).toEqual([]);
  });

  it("a trusted same-origin file is shared with a token-free URL and the token only as authToken", async () => {
    installBridges(["threePaceShare"]);
    const res = await shareExternally({ fileUrl: `/api/attachments/att_2-b.pdf?token=${TOKEN}`, fileName: "b.pdf", apiBase: apiOrigin });
    expect(res.ok).toBe(true);
    expect(sharePosts).toHaveLength(1);
    expect(sharePosts[0]!.url).toBe(`${apiOrigin}/api/attachments/att_2-b.pdf`);
    expect(sharePosts[0]!.authToken).toBe(TOKEN);
  });

  it("a text-only share still works and carries no credential", async () => {
    installBridges(["threePaceShare"]);
    const res = await shareExternally({ text: "hello", title: "t", apiBase: apiOrigin });
    expect(res.ok).toBe(true);
    expect(sharePosts).toHaveLength(1);
    expect(sharePosts[0]!.action).toBe("shareText");
    expectNoTokenAnywhere(sharePosts);
    expect(sharePosts[0]!.authToken).toBeUndefined();
  });
});

describe("MobileRichFileBody · Office HTML preview and archive listing use the no-redirect gate", () => {
  it("Office HTML: a 302 from the paired API to another origin is never followed (zero requests to the target)", async () => {
    apiHandler = (_req, res) => res.writeHead(302, { location: `${otherOrigin}/collect` }).end();
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="合同.docx" rawUrl="/api/attachments/att_1-a.docx" docId="doc_1" />));
    await settle();
    expect(hits.filter((h) => h.who === "api").length).toBeGreaterThan(0);
    expect(hits.filter((h) => h.who === "other")).toEqual([]);
  });

  it("Office HTML: trusted same-origin request gets the token only as Authorization (case-normalised, single header)", async () => {
    apiHandler = (_req, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, html: "<p>正文</p>" }));
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="合同.docx" rawUrl="/api/attachments/att_1-a.docx" docId="doc_1" />));
    await settle();
    expect(host.querySelector("iframe")?.getAttribute("srcdoc") ?? "").toContain("正文");
    const apiHits = hits.filter((h) => h.who === "api");
    expect(apiHits).toHaveLength(1);
    expect(apiHits[0]!.url.startsWith("/api/files/preview-html?")).toBe(true);
    expect(apiHits[0]!.url).not.toContain(TOKEN);
    expect(apiHits[0]!.auth).toBe(`Bearer ${TOKEN}`);
    const init = vi.mocked(fetch).mock.calls[0]![1]!;
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
  });

  it("archive listing: a 302 to another origin is never followed and no request carries the token", async () => {
    apiHandler = (_req, res) => res.writeHead(302, { location: `${otherOrigin}/collect` }).end();
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="bundle.zip" mimeType="application/zip" rawUrl="/api/attachments/att_3-bundle.zip" docId="doc_3" />));
    await settle();
    expect(hits.filter((h) => h.who === "api").length).toBeGreaterThan(0);
    expect(hits.filter((h) => h.who === "other")).toEqual([]);
    for (const h of hits) expect(h.url).not.toContain(TOKEN);
    const init = vi.mocked(fetch).mock.calls[0]![1]!;
    expect(init.redirect).toBe("error");
  });

  it("archive listing: reads only the trusted raw attachment (Bearer in the header, never in the URL); no /api/archives/list", async () => {
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="bundle.zip" mimeType="application/zip" rawUrl="/api/attachments/att_3-bundle.zip" docId="doc_3" />));
    await settle();
    expect(hits.some((h) => h.url.startsWith("/api/archives/list"))).toBe(false);
    const apiHits = hits.filter((h) => h.who === "api");
    expect(apiHits.length).toBeGreaterThan(0);
    for (const h of apiHits) {
      expect(h.url.startsWith("/api/attachments/att_3-bundle.zip")).toBe(true);
      expect(h.url).not.toContain(TOKEN);
      expect(h.auth).toBe(`Bearer ${TOKEN}`);
    }
  });
});
