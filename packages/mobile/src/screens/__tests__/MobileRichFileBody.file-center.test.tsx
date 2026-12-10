// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobileRichFileBody } from "../MobileRichFileBody.tsx";

/** Astra rework round 3 · #1: Office HTML previews on mobile run in an iframe with an EMPTY sandbox (no same-origin). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.unstubAllGlobals());

describe("mobile Office preview isolation", () => {
  it("renders the converted HTML with sandbox=\"\" — no allow-same-origin, no scripts", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, html: "<p>合同正文</p><script>parent.x=1</script>" }), { status: 200 })));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<MobileRichFileBody apiBase="http://127.0.0.1:19300" fileName="合同.docx" rawUrl="/api/attachments/att_1/a.docx" docId="doc_1" />));
    for (let i = 0; i < 10 && !host.querySelector("iframe"); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
    const frame = host.querySelector("iframe");
    expect(frame).not.toBeNull();
    expect(frame!.getAttribute("sandbox")).toBe("");
    expect(frame!.getAttribute("srcdoc")).toContain("合同正文");
    act(() => root.unmount());
    host.remove();
  });
});
