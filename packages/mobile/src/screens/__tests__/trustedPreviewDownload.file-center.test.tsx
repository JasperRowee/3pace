// @vitest-environment happy-dom
import http from "node:http";
import type { AddressInfo } from "node:net";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../../api.ts";
import { MobileFilePreviewSheet } from "../MobileFilePreviewSheet.tsx";
import { MobileRichFileBody } from "../MobileRichFileBody.tsx";

/**
 * Review blocker A · media previews and downloads must not hand a token-bearing URL to the browser (element src /
 * href / navigation), because the browser follows redirects with it. Trusted API bytes are fetched through the
 * no-redirect credential gate and shown / saved from a blob: object URL.
 *
 * Network: a real pair of node HTTP servers (paired API + an external host). `fetch` is a spy that performs the
 * request over real HTTP and applies browser redirect semantics (`follow` replays the URL, incl. a query token, to
 * the redirect target; `error` rejects), so a leak shows up as a request on the external server.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "tok_secret_pair_A";

interface Hit {
  who: "api" | "external";
  url: string;
  auth?: string;
}

const servers: http.Server[] = [];
let hits: Hit[] = [];
let apiOrigin = "";
let externalOrigin = "";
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

/** fetch over real HTTP with browser-like redirect handling. */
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

let host: HTMLDivElement;
let root: Root;
let clicked: Array<{ href: string; download: string }> = [];

beforeEach(async () => {
  hits = [];
  clicked = [];
  apiHandler = (_req, res) => {
    res.writeHead(200, { "content-type": "image/png" }).end("PNGBYTES");
  };
  externalOrigin = await serve("external", () => (_req, res) => res.end("stolen"));
  apiOrigin = await serve("api", () => apiHandler);
  (window as unknown as { __THREEPACE_NATIVE_CONFIG__?: unknown }).__THREEPACE_NATIVE_CONFIG__ = { pairToken: TOKEN };
  vi.stubGlobal("fetch", vi.fn(nodeFetch));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, download: this.download });
  });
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
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

const settle = async (n = 20) => {
  for (let i = 0; i < n; i += 1) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};

/** Every URL the DOM currently exposes to the browser (src / href / data / poster). */
function domUrls(): string[] {
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll("*"))) {
    for (const attr of ["src", "href", "data", "poster", "srcset"]) {
      const v = el.getAttribute(attr);
      if (v) out.push(v);
    }
  }
  return out;
}

const tokenLeaks = () => [...domUrls(), ...clicked.map((c) => c.href)].filter((u) => u.includes(TOKEN));

describe("MobileRichFileBody · media previews use the no-redirect credential gate", () => {
  it.each([
    ["image", "photo.png", "image/png", "img"],
    ["video", "clip.mp4", "video/mp4", "video"],
    ["audio", "voice.mp3", "audio/mpeg", "audio"],
  ])("%s preview: element src is a blob: URL, never the token URL; bytes come via Bearer", async (_kind, name, mime, tag) => {
    // callers historically pass an already-credentialed URL; it must never reach the element
    const rawUrl = `${apiOrigin}/api/attachments/att_1-${name}?token=${TOKEN}`;
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName={name} mimeType={mime} rawUrl={rawUrl} downloadUrl={`${rawUrl}&download=1`} />));
    await settle();
    const el = host.querySelector(tag);
    expect(el, `${tag} rendered`).not.toBeNull();
    expect(el!.getAttribute("src")).toMatch(/^blob:/);
    expect(tokenLeaks()).toEqual([]);
    const apiHits = hits.filter((h) => h.who === "api");
    expect(apiHits.length).toBeGreaterThan(0);
    for (const h of apiHits) {
      expect(h.url).not.toContain(TOKEN);
      expect(h.auth).toBe(`Bearer ${TOKEN}`);
    }
  });

  // Wave 2 merge: a PDF opens in Track 7's in-app pdf.js reader (no <iframe>); the reader fetches the bytes itself
  // with the same rule — Bearer to the paired API only, redirects refused, the token never in a URL or the DOM.
  it("pdf preview: the pdf.js reader fetches via Bearer; the token URL never reaches the DOM or the request line", async () => {
    apiHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/pdf" }).end("%PDF-1.7\n%%EOF\n");
    };
    const rawUrl = `${apiOrigin}/api/attachments/att_1-report.pdf?token=${TOKEN}`;
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="report.pdf" mimeType="application/pdf" rawUrl={rawUrl} downloadUrl={`${rawUrl}&download=1`} />));
    await settle();
    expect(host.querySelector("[data-mobile-pdf-entry]"), "pdf.js reader rendered").not.toBeNull();
    expect(host.querySelector("iframe")).toBeNull();
    expect(tokenLeaks()).toEqual([]);
    const apiHits = hits.filter((h) => h.who === "api");
    expect(apiHits.length).toBeGreaterThan(0);
    for (const h of apiHits) {
      expect(h.url).not.toContain(TOKEN);
      expect(h.auth).toBe(`Bearer ${TOKEN}`);
    }
    expect(hits.filter((h) => h.who === "external")).toEqual([]);
  });

  it("revokes the object URL when the preview unmounts", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="a.png" mimeType="image/png" rawUrl="/api/attachments/att_1-a.png" />));
    await settle();
    const src = host.querySelector("img")!.getAttribute("src")!;
    expect(src).toMatch(/^blob:/);
    act(() => root.render(<div />));
    expect(revoke).toHaveBeenCalledWith(src);
  });

  it("a 302 from the paired API to another origin is never followed: zero requests reach the external server", async () => {
    apiHandler = (_req, res) => {
      res.writeHead(302, { location: `${externalOrigin}/collect` }).end();
    };
    for (const [name, mime] of [["p.png", "image/png"], ["v.mp4", "video/mp4"], ["a.mp3", "audio/mpeg"], ["d.pdf", "application/pdf"]] as const) {
      act(() => root.render(<MobileRichFileBody key={name} apiBase={apiOrigin} fileName={name} mimeType={mime} rawUrl={`/api/attachments/att_1-${name}?token=${TOKEN}`} />));
      await settle();
      expect(tokenLeaks()).toEqual([]);
    }
    expect(hits.filter((h) => h.who === "api").length).toBeGreaterThan(0);
    expect(hits.filter((h) => h.who === "external")).toEqual([]);
  });

  it("a third-party media URL gets no credentials: token stripped from src, no Authorization sent", async () => {
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="x.png" mimeType="image/png" rawUrl={`${externalOrigin}/x.png?token=${TOKEN}`} />));
    await settle();
    const src = host.querySelector("img")?.getAttribute("src") ?? "";
    expect(src).not.toContain(TOKEN);
    expect(tokenLeaks()).toEqual([]);
    for (const h of hits.filter((x) => x.who === "external")) {
      expect(h.auth).toBeUndefined();
      expect(h.url).not.toContain(TOKEN);
    }
  });

  it("the generic “下载原文件” action downloads from a blob: URL fetched with Bearer, never a token href", async () => {
    apiHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/octet-stream" }).end("BIN");
    };
    act(() => root.render(<MobileRichFileBody apiBase={apiOrigin} fileName="data.bin" mimeType="application/octet-stream" rawUrl={`${apiOrigin}/api/files/raw?path=%2Fa.bin&token=${TOKEN}`} downloadUrl={`${apiOrigin}/api/files/raw?path=%2Fa.bin&download=1&token=${TOKEN}`} />));
    await settle();
    expect(tokenLeaks()).toEqual([]);
    const action = Array.from(host.querySelectorAll<HTMLElement>("a,button")).find((e) => e.textContent?.includes("下载原文件"));
    expect(action).toBeTruthy();
    act(() => action!.click());
    await settle();
    expect(clicked.map((c) => c.href.slice(0, 5))).toEqual(["blob:"]);
    expect(clicked[0]!.download).toBe("data.bin");
    expect(tokenLeaks()).toEqual([]);
    const apiHits = hits.filter((h) => h.who === "api");
    expect(apiHits).toHaveLength(1);
    expect(apiHits[0]!.auth).toBe(`Bearer ${TOKEN}`);
    expect(apiHits[0]!.url).not.toContain(TOKEN);
  });
});

describe("MobileFilePreviewSheet · download action", () => {
  const renderSheet = () => {
    const api = { baseUrl: apiOrigin, fetchArtifactContent: async () => null } as unknown as MobileApiClient;
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_9", name: "report.bin", mimeType: "application/octet-stream", sizeBytes: 3, kind: "file", url: "/api/attachments/att_9-report.bin" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
  };

  it("never exposes the token in an href; downloads via Bearer fetch → blob: object URL", async () => {
    apiHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/octet-stream" }).end("BIN");
    };
    renderSheet();
    await settle();
    expect(tokenLeaks()).toEqual([]);
    const action = document.querySelector<HTMLElement>('[aria-label="下载文件"]');
    expect(action).not.toBeNull();
    act(() => action!.click());
    await settle();
    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.href).toMatch(/^blob:/);
    expect(clicked[0]!.download).toBe("report.bin");
    expect(tokenLeaks()).toEqual([]);
    const apiHits = hits.filter((h) => h.who === "api");
    expect(apiHits).toHaveLength(1);
    expect(apiHits[0]!.url).toContain("/api/attachments/att_9-report.bin");
    expect(apiHits[0]!.url).not.toContain(TOKEN);
    expect(apiHits[0]!.auth).toBe(`Bearer ${TOKEN}`);
  });

  it("a 302 on download is not followed: zero requests reach the external server, nothing is saved", async () => {
    apiHandler = (_req, res) => {
      res.writeHead(302, { location: `${externalOrigin}/collect` }).end();
    };
    renderSheet();
    await settle();
    act(() => document.querySelector<HTMLElement>('[aria-label="下载文件"]')!.click());
    await settle();
    expect(hits.filter((h) => h.who === "api").length).toBeGreaterThan(0);
    expect(hits.filter((h) => h.who === "external")).toEqual([]);
    expect(clicked).toEqual([]);
    expect(tokenLeaks()).toEqual([]);
  });
});
