// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { hardenForPrint } from "./sandboxBridge.ts";
import { exportTemplatePdfViaServer, isPrintHardened } from "./templateExport.ts";

/**
 * Astra rework #2: pdf_template export must not go through the Electron print bridge (JS + network on in its
 * window, fixed delay). The only path is the hardened server renderer, and only pre-hardened HTML may leave.
 */
const bridge = vi.fn(async () => ({ ok: true, savedPath: "/tmp/bridge.pdf" }));
(window as unknown as { threePaceDesktop: unknown }).threePaceDesktop = { printToPdf: bridge };
(window as unknown as { threePace: unknown }).threePace = { printToPdf: bridge };

afterEach(() => {
  bridge.mockClear();
});

const hardened = hardenForPrint(`<!DOCTYPE html><html><head><title>t</title></head><body><p>合同</p><script>x()</script></body></html>`);

describe("isPrintHardened", () => {
  it("accepts only documents whose first head element is the print CSP and that carry no active content", () => {
    expect(isPrintHardened(hardened)).toBe(true);
    expect(isPrintHardened(`<html><head><title>t</title></head><body>x</body></html>`)).toBe(false);
    expect(isPrintHardened(hardened.replace("<p>合同</p>", "<p>合同</p><script>y()</script>"))).toBe(false);
    expect(isPrintHardened(hardened.replace("<p>合同</p>", `<img src="x" onerror="y()">`))).toBe(false);
    expect(isPrintHardened(hardened.replace("<p>合同</p>", `<iframe src="https://e"></iframe>`))).toBe(false);
    // a CSP placed after other head content does not count
    expect(isPrintHardened(hardened.replace(/<head>(<meta[^>]*>)/, "<head><title>a</title>$1"))).toBe(false);
  });
});

describe("exportTemplatePdfViaServer", () => {
  it("posts hardened HTML to the server renderer and never touches the Electron print bridge", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, filename: "合同.pdf", url: "/api/attachments/att_1/合同.pdf", engine: "chrome_pdf" }), { status: 200 }),
    );
    const clicks: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.href);
    });
    const out = await exportTemplatePdfViaServer({ docId: "doc 1", html: hardened, landscape: true, filename: "合同.pdf", fetchImpl, apiOrigin: "http://127.0.0.1:19300" });
    click.mockRestore();
    expect(out).toMatchObject({ ok: true, engine: "chrome_pdf" });
    expect(bridge).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:19300/api/docs/doc%201/export-pdf");
    const body = JSON.parse(String(init.body)) as { html: string; landscape: boolean; filename: string };
    expect(body).toMatchObject({ landscape: true, filename: "合同.pdf" });
    expect(isPrintHardened(body.html)).toBe(true);
    expect(clicks).toEqual(["http://127.0.0.1:19300/api/attachments/att_1/%E5%90%88%E5%90%8C.pdf"]);
  });

  it("refuses un-hardened HTML before any request; surfaces server html-only fallback as an error", async () => {
    const fetchImpl = vi.fn();
    const bad = await exportTemplatePdfViaServer({ docId: "d", html: "<html><body><script>x()</script></body></html>", filename: "a", fetchImpl });
    expect(bad).toMatchObject({ ok: false, code: "NOT_HARDENED" });
    expect(fetchImpl).not.toHaveBeenCalled();

    const htmlOnly = vi.fn(async () => new Response(JSON.stringify({ ok: true, filename: "a.html", url: "/api/attachments/x/a.html", engine: "html_only" }), { status: 200 }));
    const out = await exportTemplatePdfViaServer({ docId: "d", html: hardened, filename: "a", fetchImpl: htmlOnly });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/Chrome/);
    const failed = vi.fn(async () => new Response("boom", { status: 500 }));
    expect((await exportTemplatePdfViaServer({ docId: "d", html: hardened, filename: "a", fetchImpl: failed })).ok).toBe(false);
    expect(bridge).not.toHaveBeenCalled();
  });
});
