import { describe, expect, it } from "vitest";
import {
  DEFAULT_TEMPLATE_LAYOUT,
  MAX_LAYOUT_IMAGE_BYTES,
  applyTemplateLayout,
  isSafeLayoutImage,
  readTemplateLayout,
  sanitizeFontFamily,
  withTemplateLayout,
} from "./templateLayout.ts";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("templateLayout", () => {
  it("reads defaults from legacy content and round-trips through the persisted payload", () => {
    expect(readTemplateLayout("")).toEqual(DEFAULT_TEMPLATE_LAYOUT);
    expect(readTemplateLayout("<!DOCTYPE html><html></html>")).toEqual(DEFAULT_TEMPLATE_LAYOUT);
    expect(readTemplateLayout(JSON.stringify({ version: 1, preset: "invoice" }))).toEqual(DEFAULT_TEMPLATE_LAYOUT);
    const layout = { ...DEFAULT_TEMPLATE_LAYOUT, headerText: "机密", marginsMm: { top: 20, right: 15, bottom: 20, left: 15 }, variables: { 客户: "ACME" } };
    const payload = withTemplateLayout({ version: 1, preset: "invoice" }, layout);
    expect(readTemplateLayout(JSON.stringify(payload))).toEqual(layout);
  });

  it("clamps margins and drops unsafe images / fonts when reading", () => {
    const raw = JSON.stringify({
      layout: {
        v: 1,
        marginsMm: { top: -5, right: 999, bottom: "x", left: 12 },
        fontFamily: "Evil'; } body{background:url(https://x)",
        logo: { src: "https://evil/logo.png", widthMm: 30 },
        seal: { src: PNG, widthMm: 500 },
        variables: { ok: "1", bad: { nested: true } },
      },
    });
    const l = readTemplateLayout(raw);
    expect(l.marginsMm).toEqual({ top: 0, right: 60, bottom: DEFAULT_TEMPLATE_LAYOUT.marginsMm.bottom, left: 12 });
    expect(l.fontFamily).not.toMatch(/[;{}'"()]/);
    expect(l.logo).toBeUndefined();
    expect(l.seal).toEqual({ src: PNG, widthMm: 80 });
    expect(l.variables).toEqual({ ok: "1" });
  });

  it("only accepts small raster data-url images (no svg / remote / file)", () => {
    expect(isSafeLayoutImage(PNG)).toBe(true);
    expect(isSafeLayoutImage("data:image/jpeg;base64,/9j/")).toBe(true);
    expect(isSafeLayoutImage("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isSafeLayoutImage("file:///Users/x/seal.png")).toBe(false);
    expect(isSafeLayoutImage(`data:image/png;base64,${"A".repeat(MAX_LAYOUT_IMAGE_BYTES * 2)}`)).toBe(false);
  });

  it("sanitizes local font names", () => {
    expect(sanitizeFontFamily("PingFang SC")).toBe("PingFang SC");
    expect(sanitizeFontFamily("思源宋体 CN-Bold")).toBe("思源宋体 CN-Bold");
    expect(sanitizeFontFamily("a\"; } * {x")).toBe("a x");
  });

  it("applies @page margins, font, header/footer, logo and seal to the printable HTML", () => {
    const html = "<!DOCTYPE html><html><head><title>x</title></head><body><p>{{客户}}</p></body></html>";
    const out = applyTemplateLayout(html, {
      ...DEFAULT_TEMPLATE_LAYOUT,
      marginsMm: { top: 20, right: 15, bottom: 18, left: 15 },
      fontFamily: "PingFang SC",
      headerText: "<b>机密</b>",
      footerText: "第 X 页",
      logo: { src: PNG, widthMm: 30 },
      seal: { src: PNG, widthMm: 40 },
      variables: { 客户: "<ACME>" },
    });
    expect(out).toMatch(/@page\s*\{[^}]*margin:\s*20mm 15mm 18mm 15mm/);
    expect(out).toContain(`font-family: "PingFang SC"`);
    expect(out).toContain("&lt;b&gt;机密&lt;/b&gt;");
    expect(out).toContain('class="tp-layout-logo"');
    expect(out).toContain('class="tp-layout-seal"');
    expect(out).toContain("<p>&lt;ACME&gt;</p>");
    expect(out.indexOf("tp-layout-style")).toBeLessThan(out.indexOf("</head>"));
  });

  it("is a no-op on HTML when the layout is default and there are no variables", () => {
    const html = "<html><head></head><body><p>x</p></body></html>";
    expect(applyTemplateLayout(html, DEFAULT_TEMPLATE_LAYOUT)).toBe(html);
  });
});

describe("variable values (Astra rework #3: inline field values up to 10,000 chars)", () => {
  it("keeps a 10,000-char value intact and caps longer ones", async () => {
    const { normalizeTemplateLayout } = await import("./templateLayout.ts");
    const ok = normalizeTemplateLayout({ variables: { a: "x".repeat(10_000), b: "y".repeat(12_000) } });
    expect(ok.variables?.a).toHaveLength(10_000);
    expect(ok.variables?.b).toHaveLength(10_000);
  });
});
