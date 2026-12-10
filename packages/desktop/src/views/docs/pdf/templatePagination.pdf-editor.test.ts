// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATE_LAYOUT, type PdfTemplateLayout } from "./templateLayout.ts";
import { MM_TO_PX, pageBox, paginateBlocks, paginateDocument, type PagePlan } from "./templatePagination.ts";

/**
 * Astra rework #3: preview and export share ONE pagination result. The preview's sandboxed measuring frame reports
 * block heights; `paginateBlocks` turns them into a plan; `paginateDocument` renders explicit fixed-size A4 pages
 * from the same plan for both the on-screen sheets and the printed PDF — so a cross-page table, the margins and
 * the header / footer land on the same page in both.
 */
const layout: PdfTemplateLayout = {
  ...DEFAULT_TEMPLATE_LAYOUT,
  marginsMm: { top: 20, right: 15, bottom: 20, left: 15 },
  headerText: "ACME 采购合同",
  footerText: "机密",
  logo: { src: "data:image/png;base64,AAAA", widthMm: 20 },
  seal: { src: "data:image/png;base64,BBBB", widthMm: 30 },
};

describe("page box", () => {
  it("A4 minus margins minus header / footer bands", () => {
    const box = pageBox(layout, false);
    expect(box.width).toBeCloseTo(210 * MM_TO_PX, 6);
    expect(box.height).toBeCloseTo(297 * MM_TO_PX, 6);
    expect(box.contentWidth).toBeCloseTo((210 - 30) * MM_TO_PX, 6);
    expect(box.bandHeight).toBeGreaterThan(0);
    expect(box.contentHeight).toBeCloseTo((297 - 40) * MM_TO_PX - 2 * box.bandHeight, 6);
    const bare = pageBox(DEFAULT_TEMPLATE_LAYOUT, true);
    expect(bare.width).toBeCloseTo(297 * MM_TO_PX, 6);
    expect(bare.contentHeight).toBeCloseTo(210 * MM_TO_PX, 6);
    expect(bare.bandHeight).toBe(0);
  });
});

describe("paginateBlocks", () => {
  const rows = Array.from({ length: 20 }, () => 40);
  it("splits a table across pages by rows (header repeated) and keeps blocks in order", () => {
    const plan = paginateBlocks([{ h: 300 }, { h: 30 + 800, headH: 30, rows }, { h: 200 }], 600);
    expect(plan.pages).toEqual([
      [{ block: 0 }, { block: 1, rowStart: 0, rowEnd: 6 }],
      [{ block: 1, rowStart: 6, rowEnd: 20 }],
      [{ block: 2 }],
    ]);
  });
  it("an oversized non-table block gets a page of its own; an empty document still has one page", () => {
    expect(paginateBlocks([{ h: 100 }, { h: 900 }, { h: 100 }], 600).pages).toEqual([[{ block: 0 }], [{ block: 1 }], [{ block: 2 }]]);
    expect(paginateBlocks([], 600).pages).toEqual([[]]);
  });
});

describe("paginateDocument renders the plan as explicit pages", () => {
  const html = `<!DOCTYPE html><html><head><style>h1{margin:0}</style></head><body>
<h1>采购合同</h1>
<table><thead><tr><th>品名</th><th>数量</th></tr></thead><tbody>${Array.from({ length: 20 }, (_, i) => `<tr><td>物料${i + 1}</td><td>${i}</td></tr>`).join("")}</tbody></table>
<p>签署页</p>
</body></html>`;
  const plan: PagePlan = { v: 1, pages: [[{ block: 0 }, { block: 1, rowStart: 0, rowEnd: 6 }], [{ block: 1, rowStart: 6, rowEnd: 20 }], [{ block: 2 }]] };

  it("one fixed-size page per plan entry, table split with the header repeated", () => {
    const out = paginateDocument(html, plan, layout, false);
    const d = new DOMParser().parseFromString(out, "text/html");
    const pages = [...d.querySelectorAll("[data-tp-page]")];
    expect(pages).toHaveLength(3);
    expect(out).toMatch(/@page\s*\{\s*size:\s*210mm 297mm;\s*margin:\s*0/);
    expect(pages[0]!.querySelectorAll("tbody tr")).toHaveLength(6);
    expect(pages[1]!.querySelectorAll("tbody tr")).toHaveLength(14);
    expect(pages[1]!.querySelector("thead th")?.textContent).toBe("品名");
    expect(pages[1]!.querySelector("tbody td")?.textContent).toBe("物料7");
    expect(pages[2]!.textContent).toContain("签署页");
    // every block exactly once, in order
    const text = pages.map((p) => p.querySelector("[data-tp-page-body]")!.textContent).join("|");
    expect(text.indexOf("采购合同")).toBeLessThan(text.indexOf("物料1"));
    expect(text.match(/物料20/g)).toHaveLength(1);
  });

  it("margins, header / footer with page numbers on every page; logo on the first, seal on the last", () => {
    const d = new DOMParser().parseFromString(paginateDocument(html, plan, layout, false), "text/html");
    const pages = [...d.querySelectorAll<HTMLElement>("[data-tp-page]")];
    for (const [i, p] of pages.entries()) {
      expect(p.querySelector("[data-tp-page-header]")?.textContent).toBe("ACME 采购合同");
      expect(p.querySelector("[data-tp-page-footer]")?.textContent).toContain(`${i + 1} / 3`);
      expect(p.querySelector("[data-tp-page-footer]")?.textContent).toContain("机密");
      expect(p.getAttribute("style")).toContain("padding:20mm 15mm 20mm 15mm");
    }
    expect(pages[0]!.querySelector(".tp-layout-logo")).not.toBeNull();
    expect(pages[1]!.querySelector(".tp-layout-logo")).toBeNull();
    expect(pages[2]!.querySelector(".tp-layout-seal")).not.toBeNull();
    expect(pages[0]!.querySelector(".tp-layout-seal")).toBeNull();
  });

  it("a stale plan (blocks that no longer exist) is ignored safely: remaining blocks are appended, nothing lost", () => {
    const short = `<body><p>A</p><p>B</p><p>C</p></body>`;
    const d = new DOMParser().parseFromString(paginateDocument(short, { v: 1, pages: [[{ block: 0 }], [{ block: 9 }]] }, DEFAULT_TEMPLATE_LAYOUT, false), "text/html");
    expect([...d.querySelectorAll("[data-tp-page-body]")].map((b) => b.textContent).join("")).toBe("ABC");
  });
});

describe("wrapper templates (built-in form: one .page container) are fragmented, not clipped", () => {
  const rows = Array.from({ length: 30 }, (_, i) => `<tr><td>行${i + 1}</td></tr>`).join("");
  const html = `<body><div class="page" style="padding:10mm"><div class="top"><h1>报价单</h1><table><thead><tr><th>项</th></tr></thead><tbody>${rows}</tbody></table></div><div class="sig">签署栏</div></div></body>`;

  it("paginateBlocks keeps block paths and reserves the wrappers' padding on every page", () => {
    const plan = paginateBlocks(
      [
        { h: 120, path: [0, 0, 0], over: 76 },
        { h: 30 + 30 * 40, headH: 30, rows: Array.from({ length: 30 }, () => 40), path: [0, 0, 1], over: 76 },
        { h: 60, path: [0, 1], over: 76 },
      ],
      1000,
    );
    expect(plan.paths).toEqual([[0, 0, 0], [0, 0, 1], [0, 1]]);
    // capacity 1000 - 76 = 924: h1 120 → 924-120-30 = 774 → 19 rows; then 924-30 = 894 → 11 rows + sig
    expect(plan.pages).toEqual([
      [{ block: 0 }, { block: 1, rowStart: 0, rowEnd: 19 }],
      [{ block: 1, rowStart: 19, rowEnd: 30 }, { block: 2 }],
    ]);
  });

  it("each page re-creates the ancestor wrappers around its fragments (classes / inline styles kept)", () => {
    const plan: PagePlan = {
      v: 1,
      paths: [[0, 0, 0], [0, 0, 1], [0, 1]],
      pages: [[{ block: 0 }, { block: 1, rowStart: 0, rowEnd: 19 }], [{ block: 1, rowStart: 19, rowEnd: 30 }, { block: 2 }]],
    };
    const d = new DOMParser().parseFromString(paginateDocument(html, plan, DEFAULT_TEMPLATE_LAYOUT, false), "text/html");
    const pages = [...d.querySelectorAll("[data-tp-page]")];
    expect(pages).toHaveLength(2);
    for (const p of pages) {
      const wrap = p.querySelector("[data-tp-page-body] > .page")!;
      expect(wrap.getAttribute("style")).toBe("padding:10mm");
    }
    expect(pages[0]!.querySelector(".page > .top > h1")?.textContent).toBe("报价单");
    expect(pages[0]!.querySelectorAll("tbody tr")).toHaveLength(19);
    expect(pages[1]!.querySelectorAll(".page > .top > table tbody tr")).toHaveLength(11);
    expect(pages[1]!.querySelector(".page > .top > table thead th")?.textContent).toBe("项");
    expect(pages[1]!.querySelector(".page > .sig")?.textContent).toBe("签署栏");
    expect(pages[0]!.querySelector(".sig")).toBeNull();
  });
});
