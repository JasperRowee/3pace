// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  PREVIEW_INNER_FRAME_ID,
  PREVIEW_WRAPPER_CSP,
  wrapPreviewDocument,
  buildPreviewSrcDoc,
  classifyPreviewSource,
  isTrustedConsoleMessage,
  PREVIEW_CSP,
  PREVIEW_SANDBOX,
} from "./sandboxDocument.ts";

const cspMeta = (doc: string) => doc.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];

describe("code-ide preview sandbox document", () => {
  it("sandbox is exactly allow-scripts (no same-origin, popups, top navigation, forms)", () => {
    expect(PREVIEW_SANDBOX).toBe("allow-scripts");
  });

  it("CSP blocks every network channel while allowing inline script/style", () => {
    expect(PREVIEW_CSP).toContain("default-src 'none'");
    expect(PREVIEW_CSP).toContain("connect-src 'none'");
    expect(PREVIEW_CSP).toContain("script-src 'unsafe-inline'");
    expect(PREVIEW_CSP).toContain("style-src 'unsafe-inline'");
    expect(PREVIEW_CSP).toContain("form-action 'none'");
    expect(PREVIEW_CSP).toContain("base-uri 'none'");
    expect(PREVIEW_CSP).not.toMatch(/https?:|\*/);
  });

  it("classifies sources", () => {
    expect(classifyPreviewSource("   ")).toBe("empty");
    expect(classifyPreviewSource("<!doctype html><html></html>")).toBe("html");
    expect(classifyPreviewSource("<div>hi</div>")).toBe("html");
    expect(classifyPreviewSource("const a: number = 1; console.log(a)")).toBe("script");
    expect(classifyPreviewSource("export default function App() { return <div/> }")).toBe("script");
  });

  it("injects the CSP before any user markup for every kind of document", () => {
    const full = buildPreviewSrcDoc({ kind: "html", html: "<!DOCTYPE html><script>fetch('https://x')</script><html><head></head><body></body></html>" }, "c1");
    expect(full.startsWith("<!DOCTYPE html><meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
    expect(full.indexOf("Content-Security-Policy")).toBeLessThan(full.indexOf("fetch("));
    expect(cspMeta(full)).toBe(PREVIEW_CSP);

    const frag = buildPreviewSrcDoc({ kind: "html", html: "<script>console.log(1)</script>" }, "c1");
    expect(frag.indexOf("Content-Security-Policy")).toBeLessThan(frag.indexOf("console.log(1)"));

    for (const doc of [
      buildPreviewSrcDoc({ kind: "script", js: "console.log(1)" }, "c1"),
      buildPreviewSrcDoc({ kind: "empty" }, "c1"),
      buildPreviewSrcDoc({ kind: "error", diagnostics: [{ line: 1, column: 2, text: "<b>bad</b>" }] }, "c1"),
    ]) {
      expect(cspMeta(doc)).toBe(PREVIEW_CSP);
    }
  });

  it("strips meta refresh redirects and escapes diagnostics", () => {
    const doc = buildPreviewSrcDoc({ kind: "html", html: '<meta http-equiv="refresh" content="0;url=https://evil.example"><p>x</p>' }, "c1");
    expect(doc).not.toMatch(/http-equiv="refresh"/i);
    const err = buildPreviewSrcDoc({ kind: "error", diagnostics: [{ line: 3, column: 4, text: "<img src=x onerror=alert(1)>" }] }, "c1");
    expect(err).not.toContain("<img src=x");
    expect(err).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(err).toContain("3:4");
  });

  it("script documents ship a self-contained JSX runtime and mount a default export", () => {
    const doc = buildPreviewSrcDoc({ kind: "script", js: "var __tpDefault = function(){ return __tpH('b', null, 'ok') };" }, "c1");
    expect(doc).toContain("function __tpH(");
    expect(doc).toContain("__tpFragment");
    expect(doc).toContain("__tpDefault");
  });

  it("only trusts console messages from our own iframe window and channel", () => {
    const frame = {} as Window;
    const data = { __tpDemoConsole: true, channelId: "c1", level: "log", text: "hi" };
    expect(isTrustedConsoleMessage({ source: frame, data }, frame, "c1")).toBe(true);
    expect(isTrustedConsoleMessage({ source: {} as Window, data }, frame, "c1")).toBe(false);
    expect(isTrustedConsoleMessage({ source: frame, data: { ...data, channelId: "c2" } }, frame, "c1")).toBe(false);
    expect(isTrustedConsoleMessage({ source: frame, data: "x" }, frame, "c1")).toBe(false);
    expect(isTrustedConsoleMessage({ source: frame, data }, null, "c1")).toBe(false);
  });
});


describe("code-ide preview navigation-blocking wrapper", () => {
  it("wrapper policy blocks every nested navigation (frame-src 'none') and is set before anything else", () => {
    expect(PREVIEW_WRAPPER_CSP).toContain("frame-src 'none'");
    expect(PREVIEW_WRAPPER_CSP).toContain("child-src 'none'");
    expect(PREVIEW_WRAPPER_CSP).toContain("default-src 'none'");
    const w = wrapPreviewDocument(buildPreviewSrcDoc({ kind: "empty" }, "c1"), "c1");
    expect(w.indexOf("Content-Security-Policy")).toBeLessThan(w.indexOf("<script"));
    expect(w).toContain(`content="${PREVIEW_WRAPPER_CSP}"`);
  });

  it("runs the user document only inside the inner allow-scripts frame (attribute-escaped, no breakout)", () => {
    const evil = buildPreviewSrcDoc({ kind: "html", html: '<p>"></iframe><script>location.href="https://evil.example"</script>&amp;</p>' }, "c1");
    const w = wrapPreviewDocument(evil, "c1");
    const parsed = new DOMParser().parseFromString(w, "text/html");
    const frames = parsed.querySelectorAll("iframe");
    expect(frames).toHaveLength(1);
    expect(frames[0]!.id).toBe(PREVIEW_INNER_FRAME_ID);
    expect(frames[0]!.getAttribute("sandbox")).toBe(PREVIEW_SANDBOX);
    expect(frames[0]!.getAttribute("srcdoc")).toBe(evil);
    // wrapper-level scripts are only our relay
    const scripts = Array.from(parsed.querySelectorAll("script")).map((x) => x.textContent ?? "");
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).not.toContain("evil.example");
  });

  it("relay forwards only messages from its own inner frame", () => {
    const w = wrapPreviewDocument(buildPreviewSrcDoc({ kind: "empty" }, "c1"), "c1");
    expect(w).toContain("e.source !== f.contentWindow");
    expect(w).toContain("securitypolicyviolation");
  });
});
