// @vitest-environment happy-dom
import type { DocItem } from "@3pace/shared";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Astra rework #6 · PDF template preview isolation. The custom-HTML A4 preview runs template HTML (scripts allowed)
 * in an OPAQUE origin — no `allow-same-origin` — so template scripts cannot reach the app's DOM, storage or
 * same-origin API. Height measurement and inline text editing go through a nonce-bound postMessage bridge instead
 * of `contentDocument`.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Like the real store: an optimistic update re-renders the editor with the patched doc. */
let rerenderWith: ((patch: Partial<DocItem>) => void) | null = null;
const updateDocOptimistic = vi.fn(async (_id: string, patch: Partial<DocItem>) => {
  rerenderWith?.(patch);
  return true;
});
const appState = {
  theme: "light",
  updateDocOptimistic,
  setDocsSelectionLabel: () => {},
  sendMessage: vi.fn(async () => {}),
  docsAiThreadId: "",
  setDocsAiThreadId: vi.fn(),
  snapshot: { docs: [], bots: [], groups: [], reviewDiffs: [], messagesByThread: {} },
};
vi.mock("../../../state/AppStateContext.tsx", () => ({ useAppState: () => appState }));
vi.mock("../../../lib/docVaultApi.ts", () => ({ docVaultApi: { decideHunk: vi.fn(async () => ({ ok: true })) } }));
/** Template exports go to the hardened server renderer (real `isPrintHardened` kept to check what leaves the editor). */
const serverExport = vi.fn(async (_o: { html: string; filename: string; docId: string }) => ({ ok: true, engine: "chrome_pdf" }));
vi.mock("../pdf/templateExport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pdf/templateExport.ts")>()),
  exportTemplatePdfViaServer: (o: { html: string; filename: string; docId: string }) => serverExport(o),
}));

const bridge = await import("../pdfPreviewBridge");
const { PdfTemplateEditor } = await import("../PdfTemplateEditor");
const { clearTemplatePlanCache, MEASURE_TIMEOUT_MS } = await import("../pdf/templateMeasure.ts");
const { BRIDGE_MAX_FIELD_VALUE, BRIDGE_NS } = await import("../pdf/sandboxBridge.ts");
const { isPrintHardened } = await import("../pdf/templateExport.ts");

const NONCE_RE = /\)\(window, parent, "([^"]+)"/;
const HTML = `<!DOCTYPE html><html><head><title>发票</title></head><body><h1 id="t">原始标题</h1><p>金额 100</p></body></html>`;

describe("bridge (runs inside the sandboxed preview)", () => {
  function runInFrame(html: string) {
    const win = new Window();
    const posted: Array<Record<string, unknown>> = [];
    win.document.write(html);
    const parent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
    const api = bridge.pdfPreviewBridgeMain(win as unknown as globalThis.Window, parent, "n0nce", bridge.PDF_BRIDGE_IDS);
    return { win, posted, api };
  }

  it("announces itself with a height and never serializes its own traces", () => {
    const { win, posted, api } = runInFrame(HTML);
    expect(posted[0]).toMatchObject({ tp: "n0nce", kind: "ready" });
    expect(posted.some((m) => m.kind === "height" && typeof m.h === "number")).toBe(true);
    api.setInline(true);
    expect(win.document.body.getAttribute("contenteditable")).toBe("true");
    win.document.getElementById("t")!.textContent = "改后的标题";
    win.document.dispatchEvent(new win.Event("focusout", { bubbles: true }));
    const html = posted.filter((m) => m.kind === "html").at(-1)!;
    expect(html).toMatchObject({ commit: true });
    expect(String(html.html)).toContain("改后的标题");
    expect(String(html.html)).not.toMatch(/contenteditable|data-tp-inline-edit|__tp-a4-edit-style|__tp-a4-bridge/);
    api.setInline(false);
    expect(win.document.body.hasAttribute("contenteditable")).toBe(false);
  });

  it("only reacts to parent messages carrying its nonce", () => {
    const { win, api } = runInFrame(HTML);
    api.onMessage({ tp: "wrong", kind: "inline", enabled: true });
    expect(win.document.body.hasAttribute("contenteditable")).toBe(false);
    api.onMessage({ tp: "n0nce", kind: "inline", enabled: true });
    expect(win.document.body.getAttribute("contenteditable")).toBe("true");
  });

  it("injection + stripping are exact inverses and the stored HTML never carries the bridge or the CSP", () => {
    const injected = bridge.injectPdfPreviewBridge(HTML, "abc");
    expect(injected).toContain('id="__tp-a4-bridge"');
    expect(injected).toContain('"abc"');
    expect(bridge.stripPdfPreviewBridge(injected)).toBe(HTML);
  });

  it("the bridge runs before any template script, removes itself and leaves no global: templates cannot learn the nonce", () => {
    const tpl = `<!DOCTYPE html><html><head><script>window.__early = 1</script></head><body><p>x</p><script>document.title = "t"</script></body></html>`;
    const injected = bridge.injectPdfPreviewBridge(tpl, "abc");
    const bridgeAt = injected.indexOf('id="__tp-a4-bridge"');
    const firstTemplateScript = injected.indexOf("<script>window.__early");
    expect(bridgeAt).toBeGreaterThan(0);
    expect(bridgeAt).toBeLessThan(firstTemplateScript);
    expect(injected.indexOf('id="__tp-a4-csp"')).toBeLessThan(bridgeAt);
    const script = /<script id="__tp-a4-bridge" nonce="[^"]+">([\s\S]*?)<\/script>/.exec(injected)![1]!;
    expect(script).toMatch(/^\(function \(\)/);
    expect(script).toContain("currentScript");
    expect(script).not.toMatch(/^var /);
  });

  it("template CSP blocks outbound requests (fetch / XHR / beacons / forms / frames / external images and scripts)", () => {
    const csp = bridge.buildTemplateCsp(["http://127.0.0.1:19300"]);
    const dir = (name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "";
    expect(dir("default-src")).toBe("default-src 'none'");
    expect(dir("connect-src")).toBe("connect-src 'none'");
    expect(dir("form-action")).toBe("form-action 'none'");
    expect(dir("frame-src")).toBe("frame-src 'none'");
    expect(dir("base-uri")).toBe("base-uri 'none'");
    // export / default: no script at all; preview: only the nonce-bearing bridge
    expect(dir("script-src")).toBe("script-src 'none'");
    const previewCsp = bridge.buildTemplateCsp(["http://127.0.0.1:19300"], { scriptNonce: "k3y" });
    expect(previewCsp).toContain("script-src 'nonce-k3y'");
    expect(previewCsp.split(";").find((d) => d.trim().startsWith("script-src"))).not.toContain("unsafe");
    expect(dir("img-src")).toBe("img-src data: blob: http://127.0.0.1:19300");
    expect(csp).not.toMatch(/https:|\*/);
    const withCsp = bridge.injectTemplateCsp(HTML, ["http://127.0.0.1:19300"]);
    expect(withCsp.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(withCsp).toContain(`<meta id="__tp-a4-csp" http-equiv="Content-Security-Policy" content="${csp}">`);
    expect(bridge.injectTemplateCsp(withCsp, ["http://127.0.0.1:19300"]).match(/__tp-a4-csp/g)).toHaveLength(1);
  });

  it("write-back sanitiser keeps text / layout / styles but drops active content, and refuses oversized HTML", () => {
    const dirty = `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=https://evil"><base href="https://evil/"><style>h1{color:red}</style><script>steal()</script><link rel="prefetch" href="https://evil/x"></head><body onload="x()"><h1 onclick="y()" style="font-size:20px">标题</h1><a href="javascript:alert(1)">a</a><a href="https://ok.example/">b</a><iframe src="https://evil"></iframe><object data="x"></object><embed src="x"><form action="https://evil"><input formaction="https://evil"></form><img src="/api/attachments/a/b.png" onerror="z()"><svg><script>q()</script><a xlink:href="javascript:1">s</a></svg></body></html>`;
    const clean = bridge.sanitizeTemplateWriteback(dirty)!;
    expect(clean).toContain("标题");
    expect(clean).toContain("h1{color:red}");
    expect(clean).toContain('style="font-size:20px"');
    expect(clean).toContain('href="https://ok.example/"');
    expect(clean).toContain('src="/api/attachments/a/b.png"');
    expect(clean).not.toMatch(/<script|onload|onclick|onerror|javascript:|<iframe|<object|<embed|<base|http-equiv|formaction|action=|prefetch/i);
    expect(bridge.sanitizeTemplateWriteback("x".repeat(bridge.PDF_WRITEBACK_MAX_CHARS + 1))).toBeNull();
  });
});

/**
 * Wave 2 merge: `PdfTemplateEditor` is Track 7's version. Its custom-HTML preview is `A4PagedPreview` (sandbox
 * `allow-scripts` ONLY, nonce CSP, source + origin + nonce validated bridge) and inline editing sends back plain-text
 * FIELD values, never HTML. Every Track 1 guarantee below is asserted on that implementation.
 */
describe("PdfTemplateEditor custom HTML preview", () => {
  const TPL = `<!DOCTYPE html><html><head><title>发票</title><script>parent.document.title='pwned'</script></head><body><h1 id="t">{{标题}}</h1><p>金额 100</p><img src="x" onerror="fetch(1)"></body></html>`;
  const tplDoc = (): DocItem =>
    ({
      id: "doc_pdf",
      title: "发票",
      kind: "pdf_template",
      content: JSON.stringify({ version: 1, mode: "custom_html", customHtml: TPL, preset: "invoice", layout: { v: 1, variables: { 标题: "原始标题" } } }),
      createdAt: 1,
      updatedAt: 1,
    }) as DocItem;
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    clearTemplatePlanCache();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    updateDocOptimistic.mockClear();
    serverExport.mockClear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const settle = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
  };
  const advance = async (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  const frame = () => host.querySelector<HTMLIFrameElement>("[data-tp-a4-preview] iframe")!;
  const nonceOf = (f: HTMLIFrameElement) => /<script nonce="([A-Za-z0-9_-]+)">/.exec(f.getAttribute("srcdoc") ?? "")?.[1] ?? "";
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label) || b.getAttribute("aria-label") === label)!;
  function saved(): { customHtml: string; layout: { variables: Record<string, string> } } {
    const calls = updateDocOptimistic.mock.calls as unknown as [string, { content: string }][];
    return JSON.parse(calls.at(-1)![1].content);
  }

  async function mount() {
    let current = tplDoc();
    rerenderWith = (patch) => {
      current = { ...current, ...patch };
      root.render(<PdfTemplateEditor doc={current} />);
    };
    await act(async () => root.render(<PdfTemplateEditor doc={current} />));
    await settle();
    return frame();
  }
  async function fromFrame(data: Record<string, unknown>, opts: { source?: unknown; origin?: string; nonce?: string } = {}) {
    const f = frame();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { ns: BRIDGE_NS, nonce: opts.nonce ?? nonceOf(f), ...data },
          source: (opts.source === undefined ? f.contentWindow : opts.source) as MessageEventSource,
          origin: opts.origin ?? "null",
        }),
      );
    });
  }
  async function inlineOn() {
    await act(async () => button("直接点选改字").click());
    await advance(300);
    await settle();
  }

  it("sandbox allows scripts but never same-origin; srcdoc carries a nonce-bound bridge", async () => {
    const iframe = await mount();
    const sandbox = (iframe.getAttribute("sandbox") ?? "").split(/\s+/);
    expect(sandbox).toEqual(["allow-scripts"]);
    expect(sandbox).not.toContain("allow-same-origin");
    const srcdoc = iframe.getAttribute("srcdoc") ?? "";
    const nonce = nonceOf(iframe);
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(srcdoc).toContain(`"nonce":"${nonce}"`);
    expect(srcdoc).toContain("原始标题");
    expect(srcdoc).not.toContain("pwned");
  });

  it("height comes from the bridge (bounded), only from this iframe with the right nonce", async () => {
    const iframe = await mount();
    const h = () => parseFloat(frame().style.height);
    await fromFrame({ t: "metrics", height: 2400, pages: 3 });
    const accepted = h();
    expect(accepted).toBeGreaterThanOrEqual(2400);
    await fromFrame({ t: "metrics", height: 9000, pages: 9 }, { nonce: "forged" });
    await fromFrame({ t: "metrics", height: 9000, pages: 9 }, { source: window });
    await fromFrame({ t: "metrics", height: 9000, pages: 9 }, { origin: "http://evil.example" });
    expect(h()).toBe(accepted);
    await fromFrame({ t: "metrics", height: 1e9, pages: 1e6 });
    expect(h()).toBe(accepted);
    expect(h()).toBeLessThanOrEqual(1123 * 500);
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
  });

  it("inline edits arrive over the bridge and are committed clean (no bridge, no editing attributes)", async () => {
    await mount();
    // edits are ignored until the user turns on inline editing
    await fromFrame({ t: "field", key: "标题", value: "偷偷改" });
    await advance(400);
    expect(updateDocOptimistic).not.toHaveBeenCalled();

    await inlineOn();
    updateDocOptimistic.mockClear();
    // whole-HTML write-backs are not part of the protocol at all
    await fromFrame({ t: "html", html: TPL.replace("{{标题}}", "偷偷改"), commit: true });
    await fromFrame({ t: "edit", html: "<h1>hijack</h1>" });
    await advance(400);
    expect(updateDocOptimistic).not.toHaveBeenCalled();

    await fromFrame({ t: "field", key: "标题", value: "改后的标题" });
    await advance(400);
    await settle();
    const doc = saved();
    expect(doc.layout.variables.标题).toBe("改后的标题");
    // the stored template is the original source: no bridge, CSP, editing attributes or field spans persist
    expect(doc.customHtml).toBe(TPL);
    expect(doc.customHtml).not.toMatch(/contenteditable|data-tp-field|tp-sandbox-csp|nonce=|hijack/);
  });

  it("write-back is bounded and sanitised: oversized HTML is refused, active content never persists", async () => {
    await mount();
    await inlineOn();
    updateDocOptimistic.mockClear();
    await fromFrame({ t: "field", key: "标题", value: "x".repeat(BRIDGE_MAX_FIELD_VALUE + 1) });
    await advance(400);
    expect(updateDocOptimistic).not.toHaveBeenCalled();

    await fromFrame({ t: "field", key: "标题", value: '改了<img src="x" onerror="fetch(1)"><script>steal()</script>' });
    await advance(400);
    await settle();
    const doc = saved();
    // stored only as a plain-text variable; the template source is untouched
    expect(doc.layout.variables.标题).toContain("改了");
    expect(doc.customHtml).toBe(TPL);
    // rendered back into the preview as text, never as markup
    await advance(1000);
    await settle();
    expect(frame().getAttribute("srcdoc") ?? "").not.toMatch(/<script>steal|<img src="x" onerror/);
  });

  it("messages from a non-opaque origin are ignored even with the right source and nonce", async () => {
    await mount();
    await inlineOn();
    updateDocOptimistic.mockClear();
    await fromFrame({ t: "field", key: "标题", value: "伪造" }, { origin: "http://evil.example" });
    await advance(400);
    expect(updateDocOptimistic).not.toHaveBeenCalled();
  });

  it("the preview runs ONLY the nonce-bearing bridge: CSP script-src is the bridge nonce and the bridge tag carries it", async () => {
    const iframe = await mount();
    const srcdoc = iframe.getAttribute("srcdoc") ?? "";
    const m = /script-src 'nonce-([A-Za-z0-9_-]+)'/.exec(srcdoc);
    expect(m).toBeTruthy();
    expect(srcdoc).toContain(`<script nonce="${m![1]}">`);
    expect(srcdoc).not.toMatch(/script-src[^;"]*unsafe-inline/);
    expect(srcdoc.match(/<script\b/g)).toHaveLength(1);
  });

  it("the preview srcdoc carries the template CSP before the bridge; export HTML gets the same CSP", async () => {
    const printToPdf = vi.fn(async (_p: { html: string }) => ({ ok: true, savedPath: "/tmp/x.pdf" }));
    (window as unknown as { threePace?: unknown }).threePace = { printToPdf };
    try {
      const iframe = await mount();
      const srcdoc = iframe.getAttribute("srcdoc") ?? "";
      expect(srcdoc.indexOf("Content-Security-Policy")).toBeGreaterThan(-1);
      expect(srcdoc.indexOf("Content-Security-Policy")).toBeLessThan(srcdoc.indexOf("<script nonce="));
      expect((iframe.getAttribute("sandbox") ?? "").split(/\s+/)).not.toContain("allow-forms");
      await act(async () => button("导出当前页 PDF").click());
      await advance(MEASURE_TIMEOUT_MS + 10);
      await settle();
      expect(serverExport).toHaveBeenCalledTimes(1);
      const html = serverExport.mock.calls[0]![0].html;
      expect(isPrintHardened(html)).toBe(true);
      expect(html).toContain("default-src 'none'");
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toContain("pwned");
      // template exports never use the Electron print window (the server renderer isolates them)
      expect(printToPdf).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as { threePace?: unknown }).threePace;
    }
  });
});
