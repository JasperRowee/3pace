import { describe, expect, it } from "vitest";
import {
  BRIDGE_NS,
  buildMeasureSrcDoc,
  PREVIEW_SANDBOX,
  buildSandboxSrcDoc,
  createBridgeNonce,
  stripActiveContent,
  validateBridgeMessage,
} from "./sandboxBridge.ts";

const frame = { name: "frame" };
const other = { name: "other" };

describe("sandbox preview policy", () => {
  it("never grants allow-same-origin", () => {
    expect(PREVIEW_SANDBOX).toBe("allow-scripts");
    expect(PREVIEW_SANDBOX).not.toMatch(/allow-same-origin/);
  });

  it("generates unpredictable nonces", () => {
    const a = createBridgeNonce();
    const b = createBridgeNonce();
    expect(a).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(a).not.toBe(b);
  });
});

describe("stripActiveContent", () => {
  it("removes scripts, inline handlers, javascript: urls and embedding elements", () => {
    const dirty = `<html><head><meta http-equiv="refresh" content="0;url=https://x"><base href="https://evil/"><link rel="import" href="x"><link rel="stylesheet" href="https://cdn/x.css"></head>
<body onload="steal()"><script>alert(1)</script><SCRIPT src="//x"></SCRIPT><img src="a.png" onerror='x()'><a href="javascript:alert(1)">l</a><a href=" JaVaScRiPt:alert(1)">l2</a><iframe src="file:///etc/passwd"></iframe><object data="x"></object><embed src="x"><p style="color:red">ok</p></body></html>`;
    const out = stripActiveContent(dirty);
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/\son\w+\s*=/i);
    expect(out).not.toMatch(/javascript:/i);
    expect(out).not.toMatch(/<(iframe|object|embed|base)\b/i);
    expect(out).not.toMatch(/http-equiv="refresh"/i);
    expect(out).not.toMatch(/<link\b/i);
    expect(out).toContain('<p style="color:red">ok</p>');
  });
});

describe("buildSandboxSrcDoc", () => {
  it("injects a nonce-locked CSP and the bootstrap, and strips template scripts", () => {
    const nonce = "n0nce-ABCDEFGHIJKLMNOP";
    const doc = buildSandboxSrcDoc("<!DOCTYPE html><html><head><title>t</title></head><body><script>evil()</script><p>x</p></body></html>", {
      nonce,
      editable: false,
      landscape: false,
    });
    expect(doc).toContain(`http-equiv="Content-Security-Policy"`);
    expect(doc).toMatch(/default-src 'none'/);
    expect(doc).toContain(`script-src 'nonce-${nonce}'`);
    expect(doc).not.toContain("evil()");
    expect((doc.match(/<script\b/g) ?? []).length).toBe(1);
    expect(doc).toContain(`<script nonce="${nonce}">`);
    // CSP must come before any other content in <head>
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<title>"));
    expect(doc).toContain("<p>x</p>");
  });

  it("wraps HTML fragments into a full document", () => {
    const doc = buildSandboxSrcDoc("<p>frag</p>", { nonce: "abcdefghijklmnopq", editable: true, landscape: true });
    expect(doc).toMatch(/^<!DOCTYPE html>/i);
    expect(doc).toContain("<p>frag</p>");
    expect(doc).toContain('"editable":true');
  });

  it("does not let template content close the bootstrap early", () => {
    const doc = buildSandboxSrcDoc("<p>x</p>", { nonce: "abcdefghijklmnopq", editable: false, landscape: false });
    const boot = doc.slice(doc.indexOf("<script"), doc.indexOf("</script>"));
    expect(boot).toContain("parent.postMessage");
    expect(boot).not.toContain("allow-same-origin");
  });
});

describe("validateBridgeMessage", () => {
  const nonce = "abcdefghijklmnopq";
  const ok = (data: unknown, source: unknown = frame, origin = "null") =>
    validateBridgeMessage({ source, origin, data }, { expectedSource: frame, nonce });

  it("accepts well-formed messages from the sandboxed frame", () => {
    expect(ok({ ns: "tp-pdf-sandbox", nonce, t: "ready", height: 1123, pages: 1 })).toEqual({ t: "ready", height: 1123, pages: 1 });
    expect(ok({ ns: "tp-pdf-sandbox", nonce, t: "metrics", height: 2300, pages: 3 })).toEqual({ t: "metrics", height: 2300, pages: 3 });
  });

  it("rejects wrong source, wrong origin, wrong nonce, wrong namespace and malformed payloads", () => {
    const good = { ns: "tp-pdf-sandbox", nonce, t: "metrics", height: 10, pages: 1 };
    expect(ok(good, other)).toBeNull();
    expect(ok(good, frame, "http://127.0.0.1:15300")).toBeNull();
    expect(ok({ ...good, nonce: "nope" })).toBeNull();
    expect(ok({ ...good, ns: "x" })).toBeNull();
    expect(ok({ ...good, height: "10" })).toBeNull();
    expect(ok({ ...good, height: -1 })).toBeNull();
    expect(ok({ ...good, pages: 1e9 })).toBeNull();
    expect(ok({ ns: "tp-pdf-sandbox", nonce, t: "navigate", url: "x" })).toBeNull();
    expect(ok({ ns: "tp-pdf-sandbox", nonce, t: "edit", html: "<p>x</p>" })).toBeNull();
    expect(ok("string")).toBeNull();
    expect(ok(null)).toBeNull();
  });
});

describe("hardenForPrint", () => {
  it("pins the print CSP first and strips scripts / file urls", async () => {
    const { hardenForPrint, PRINT_CSP } = await import("./sandboxBridge.ts");
    const out = hardenForPrint('<html><head><title>x</title></head><body><script>x()</script><img src="file:///etc/hosts"><p>ok</p></body></html>');
    expect(out.indexOf(PRINT_CSP)).toBeLessThan(out.indexOf("<title>"));
    expect(out).not.toMatch(/<script|file:\/\//i);
    expect(PRINT_CSP).not.toMatch(/script-src/);
    expect(out).toContain("<p>ok</p>");
  });
});

describe("Astra rework #3 · field-only edits and measurement", () => {
  const frame = {};
  const ok = (data: Record<string, unknown>, fields?: string[]) =>
    validateBridgeMessage({ source: frame, origin: "null", data: { ns: BRIDGE_NS, nonce: "n1", ...data } }, { expectedSource: frame, nonce: "n1", fields });

  it("accepts a known field key with a plain-text value up to 10,000 chars", () => {
    expect(ok({ t: "field", key: "客户名称", value: "ACME\n有限公司" }, ["客户名称"])).toEqual({ t: "field", key: "客户名称", value: "ACME\n有限公司" });
    expect(ok({ t: "field", key: "客户名称", value: "x".repeat(10_000) }, ["客户名称"])).not.toBeNull();
  });

  it("rejects whole-HTML edits, unknown / malformed keys, oversized or non-text values", () => {
    expect(ok({ t: "edit", html: "<p>x</p>" })).toBeNull();
    expect(ok({ t: "field", key: "未知", value: "x" }, ["客户名称"])).toBeNull();
    expect(ok({ t: "field", key: "a b", value: "x" }, ["a b"])).toBeNull();
    expect(ok({ t: "field", key: "客户名称", value: "x".repeat(10_001) }, ["客户名称"])).toBeNull();
    expect(ok({ t: "field", key: "客户名称", value: { html: "<b>" } }, ["客户名称"])).toBeNull();
    // control characters are dropped, never forwarded
    expect(ok({ t: "field", key: "客户名称", value: "A\u0000B\u001bC" }, ["客户名称"])).toEqual({ t: "field", key: "客户名称", value: "ABC" });
  });

  it("accepts bounded block measurements only", () => {
    expect(ok({ t: "measure", blocks: [{ h: 30 }, { h: 830, headH: 30, rows: [40, 40] }] })).toEqual({
      t: "measure",
      blocks: [{ h: 30 }, { h: 830, headH: 30, rows: [40, 40] }],
    });
    expect(ok({ t: "measure", blocks: [{ h: 10, path: [0, 2], over: 76 }] })).toEqual({ t: "measure", blocks: [{ h: 10, path: [0, 2], over: 76 }] });
    for (const blocks of [[{ h: 1, path: [] }], [{ h: 1, path: [-1] }], [{ h: 1, path: [1.5] }], [{ h: 1, path: Array.from({ length: 33 }, () => 0) }], [{ h: 1, over: -2 }], [{ h: -1 }], [{ h: Number.NaN }], "x", Array.from({ length: 5001 }, () => ({ h: 1 })), [{ h: 1, rows: Array.from({ length: 20001 }, () => 1) }]]) {
      expect(ok({ t: "measure", blocks })).toBeNull();
    }
  });

  it("editable previews make only the field spans editable and never serialise the document back", () => {
    const doc = buildSandboxSrcDoc('<p>客户：<span data-tp-field="客户名称">ACME</span></p>', { nonce: "n1", editable: true, landscape: false });
    expect(doc).not.toMatch(/<body[^>]*contenteditable/);
    expect(doc).toContain("[data-tp-field]");
    expect(doc).not.toContain("outerHTML");
    expect(doc).toContain('t:"field"');
  });

  it("the measuring document lays content out at the page's content width", () => {
    const doc = buildMeasureSrcDoc("<p>A</p>", { nonce: "n1", contentWidth: 680.3, contentHeight: 900 });
    expect(doc).toContain('"limit":900');
    expect(doc).toContain("width:680.3px");
    expect(doc).toContain('t:"measure"');
    expect(doc).toContain("script-src 'nonce-n1'");
  });
});
