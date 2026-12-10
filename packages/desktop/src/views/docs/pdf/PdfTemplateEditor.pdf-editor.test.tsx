// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Like the real store: an optimistic update re-renders the editor with the patched doc. */
let rerenderWith: ((patch: Partial<DocItem>) => void) | null = null;
const appState = {
  theme: "light",
  updateDocOptimistic: vi.fn(async (_id: string, patch: Partial<DocItem>) => {
    rerenderWith?.(patch);
  }),
  setDocsSelectionLabel: vi.fn(),
  sendMessage: vi.fn(async (_t: string, _text: string, _o?: unknown) => {}),
  docsAiThreadId: "",
  setDocsAiThreadId: vi.fn(),
  snapshot: {
    reviewDiffs: [] as unknown[],
    groups: [] as unknown[],
    bots: [] as unknown[],
    messagesByThread: {} as Record<string, unknown[]>,
  },
};
vi.mock("../../../state/AppStateContext.tsx", () => ({ useAppState: () => appState }));
const vault = vi.hoisted(() => ({ decideHunk: vi.fn(async () => ({ ok: true })) }));
vi.mock("../../../lib/docVaultApi.ts", () => ({ docVaultApi: vault }));

/** Legacy export (prefers the Electron print bridge) — must never be used by the template editor. */
const legacyExport = vi.fn(async (_o: { html: string; filename: string }) => ({ ok: true, savedPath: "/tmp/x.pdf" }));
vi.mock("../docTemplates.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../docTemplates.ts")>()),
  exportHtmlAsVectorPdf: (o: { html: string; filename: string }) => legacyExport(o),
}));
/** The hardened server path (real `isPrintHardened` kept so the test proves what leaves the editor). */
const exportHtmlAsVectorPdf = vi.fn(async (_o: { html: string; filename: string; docId: string }) => ({ ok: true, engine: "chrome_pdf" }));
vi.mock("./templateExport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./templateExport.ts")>()),
  exportTemplatePdfViaServer: (o: { html: string; filename: string; docId: string }) => exportHtmlAsVectorPdf(o),
}));
const printBridge = vi.fn();
(window as unknown as { threePaceDesktop: unknown }).threePaceDesktop = { printToPdf: printBridge };

const oldPdfLines = [
  { str: "采购合同", transform: [16, 0, 0, 16, 72, 780], width: 64, height: 16 },
  { str: "客户名称：ACME 有限公司", transform: [11, 0, 0, 11, 72, 740], width: 140, height: 11 },
  { str: "合同金额：¥100,000", transform: [11, 0, 0, 11, 72, 720], width: 110, height: 11 },
];
const fakeOldPdf = {
  numPages: 1,
  getPage: async () => ({ rotate: 0, view: [0, 0, 595, 842], getTextContent: async () => ({ items: oldPdfLines }) }),
};
vi.mock("./pdfjsRuntime.ts", () => ({
  getPdfjs: async () => ({ getDocument: () => ({ promise: Promise.resolve(fakeOldPdf), destroy: async () => {} }) }),
  renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
}));

const { PdfTemplateEditor } = await import("../PdfTemplateEditor.tsx");
const { clearTemplatePlanCache, MEASURE_TIMEOUT_MS } = await import("./templateMeasure.ts");

let host: HTMLDivElement;
let root: Root;

function tplDoc(content: string): DocItem {
  return { id: "doc_tpl", kind: "pdf_template", title: "报价单", content } as DocItem;
}
const customHtml = `<!DOCTYPE html><html><head><title>t</title></head><body><h1>{{客户}}</h1><p>金额 {{金额}}</p><script>parent.document.title='pwned'</script></body></html>`;
const customDoc = () => tplDoc(JSON.stringify({ version: 1, mode: "custom_html", customHtml, preset: "invoice" }));
const formDoc = () => tplDoc(JSON.stringify({ version: 1, mode: "form", preset: "invoice", docTitle: "旧标题" }));

async function mount(doc: DocItem, readOnly = false) {
  let current = doc;
  rerenderWith = (patch) => {
    current = { ...current, ...patch };
    root.render(<PdfTemplateEditor doc={current} readOnly={readOnly} />);
  };
  await act(async () => root.render(<PdfTemplateEditor doc={doc} readOnly={readOnly} />));
}
async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  }
}
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const qa = (sel: string) => Array.from(host.querySelectorAll<HTMLElement>(sel));
const previewFrame = () => q<HTMLIFrameElement>("[data-tp-a4-preview] iframe")!;
function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (label: string) => {
  const b = qa("button").find((el) => el.getAttribute("aria-label") === label || el.textContent?.trim() === label);
  if (!b) throw new Error(`button ${label} not found`);
  return b as HTMLButtonElement;
};
function lastSavedContent(): Record<string, unknown> {
  const calls = appState.updateDocOptimistic.mock.calls as unknown as [string, { content: string }][];
  expect(calls.length).toBeGreaterThan(0);
  return JSON.parse(calls[calls.length - 1]![1].content);
}
async function uploadFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  // FileReader / Blob.arrayBuffer / lazy pdf.js resolve over several macrotasks
  await settle(80);
}

/** No sandbox scripts run under happy-dom: let pending measurements time out → shared flow fallback. */
async function flushMeasure() {
  await advance(MEASURE_TIMEOUT_MS + 10);
  await settle();
}
const nonceOf = (f: HTMLIFrameElement) => /<script nonce="([A-Za-z0-9_-]+)">/.exec(f.getAttribute("srcdoc") ?? "")?.[1];
/** Plays the measuring frame's bootstrap: answers every pending measurement with the given block heights. */
async function answerMeasurements(blocks: unknown[]) {
  const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe[data-tp-measure-frame]"));
  expect(frames.length).toBeGreaterThan(0);
  for (const f of frames) {
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { ns: "tp-pdf-sandbox", nonce: nonceOf(f), t: "measure", blocks }, origin: "null", source: f.contentWindow as Window }),
      );
    });
  }
  await settle();
}
async function postFromPreview(data: Record<string, unknown>) {
  const f = previewFrame();
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: { ns: "tp-pdf-sandbox", nonce: nonceOf(f), ...data }, origin: "null", source: f.contentWindow as Window }));
  });
}

beforeEach(() => {
  clearTemplatePlanCache();
  vi.useFakeTimers({ shouldAdvanceTime: false });
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("pdf_template sandboxed A4 preview", () => {
  it("custom HTML preview runs with allow-scripts ONLY, a nonce CSP and no template scripts", async () => {
    await mount(customDoc());
    await settle();
    const frame = previewFrame();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    const srcdoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain("Content-Security-Policy");
    expect(srcdoc).not.toContain("pwned");
    expect(srcdoc).toMatch(/<script nonce="[A-Za-z0-9_-]{16,}">/);
  });

  it("form mode preview is the real export HTML in the same sandbox (no React re-implementation)", async () => {
    await mount(formDoc());
    await settle();
    const frame = previewFrame();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc")).toContain("旧标题");
  });

  it("debounces form input: preview and persistence update once, 300ms after the last keystroke", async () => {
    await mount(formDoc());
    await settle();
    const title = q<HTMLInputElement>('[data-tp-field="docTitle"]')!;
    for (const v of ["新", "新标", "新标题"]) {
      await act(async () => typeInto(title, v));
      await advance(100);
    }
    expect(previewFrame().getAttribute("srcdoc")).not.toContain("新标题");
    expect(appState.updateDocOptimistic).not.toHaveBeenCalled();
    await advance(300);
    await settle();
    expect(previewFrame().getAttribute("srcdoc")).toContain("新标题");
    expect(appState.updateDocOptimistic).toHaveBeenCalledTimes(1);
    expect(lastSavedContent()).toMatchObject({ docTitle: "新标题" });
  });

  it("ignores bridge messages that do not come from the preview frame with the right nonce", async () => {
    await mount(customDoc());
    await settle();
    const before = previewFrame().style.height;
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { data: { ns: "tp-pdf-sandbox", nonce: "guess", t: "metrics", height: 99999, pages: 88 }, origin: "null" }));
    });
    expect(previewFrame().style.height).toBe(before);
    expect(host.textContent).not.toContain("88 页");
  });
});

describe("visual field form: layout, variables, batch, extraction", () => {
  it("lists {{fields}} of custom HTML, binds typed values into the preview and persists them", async () => {
    await mount(customDoc());
    await settle();
    const field = q<HTMLInputElement>('[data-tp-variable="客户"]')!;
    expect(field).not.toBeNull();
    expect(q('[data-tp-variable="金额"]')).not.toBeNull();
    await act(async () => typeInto(field, "<ACME>"));
    await advance(300);
    await settle();
    expect(previewFrame().getAttribute("srcdoc")).toContain("<h1>&lt;ACME&gt;</h1>");
    expect(lastSavedContent()).toMatchObject({ layout: { variables: { 客户: "<ACME>" } } });
  });

  it("applies page margins, header/footer and local font to the preview and persisted layout", async () => {
    await mount(formDoc());
    await settle();
    await act(async () => typeInto(q<HTMLInputElement>('[data-tp-margin="top"]')!, "20"));
    await act(async () => typeInto(q<HTMLInputElement>("[data-tp-header]")!, "机密文件"));
    const font = q<HTMLSelectElement>("[data-tp-font]")!;
    expect(Array.from(font.options).map((o) => o.value)).toContain("PingFang SC");
    await act(async () => {
      font.value = "PingFang SC";
      font.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await advance(300);
    await settle();
    const srcdoc = previewFrame().getAttribute("srcdoc") ?? "";
    expect(srcdoc).toMatch(/@page \{ margin: 20mm/);
    expect(srcdoc).toContain("机密文件");
    expect(srcdoc).toContain('font-family: "PingFang SC"');
    expect(lastSavedContent()).toMatchObject({ layout: { marginsMm: { top: 20 }, headerText: "机密文件", fontFamily: "PingFang SC" } });
  });

  it("uploads a seal image (raster only) into the layout", async () => {
    await mount(formDoc());
    await settle();
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "seal.png", { type: "image/png" });
    await uploadFile(q<HTMLInputElement>("[data-tp-upload-seal]")!, png);
    await advance(300);
    await settle();
    expect(previewFrame().getAttribute("srcdoc")).toContain('class="tp-layout-seal"');
    const saved = lastSavedContent() as { layout: { seal: { src: string } } };
    expect(saved.layout.seal.src).toMatch(/^data:image\/png;base64,/);

    appState.updateDocOptimistic.mockClear();
    const svg = new File(["<svg onload=alert(1)>"], "x.svg", { type: "image/svg+xml" });
    await uploadFile(q<HTMLInputElement>("[data-tp-upload-logo]")!, svg);
    await advance(300);
    expect(host.textContent).toContain("PNG、JPEG 或 WebP");
    expect(previewFrame().getAttribute("srcdoc")).not.toContain('class="tp-layout-logo"');
  });

  it("batch-exports one A4 page per pasted row (chat-filled data)", async () => {
    await mount(customDoc());
    await settle();
    await act(async () => typeInto(q<HTMLTextAreaElement>("[data-tp-batch-input]")!, "客户,金额\nACME,100\nBeta,200"));
    await act(async () => button("批量出片").click());
    await flushMeasure();
    expect(exportHtmlAsVectorPdf).toHaveBeenCalledTimes(1);
    const { html, filename } = exportHtmlAsVectorPdf.mock.calls[0]![0];
    expect(html.match(/data-tp-section="\d+"/g)).toHaveLength(2);
    expect(html).toContain("<h1>ACME</h1>");
    expect(html).toContain("<h1>Beta</h1>");
    expect(filename).toContain("2");
  });

  it("current, all-pages and batch exports go only to the hardened server renderer (never the Electron print bridge)", async () => {
    const { isPrintHardened } = await import("./templateExport.ts");
    await mount(customDoc());
    await settle();
    await act(async () => button("导出当前页 PDF").click());
    await flushMeasure();
    await act(async () => typeInto(q<HTMLTextAreaElement>("[data-tp-batch-input]")!, "客户,金额\nACME,100"));
    await act(async () => button("批量出片").click());
    await flushMeasure();
    expect(exportHtmlAsVectorPdf).toHaveBeenCalledTimes(2);
    for (const [call] of exportHtmlAsVectorPdf.mock.calls) {
      expect(call.docId).toBe("doc_tpl");
      expect(isPrintHardened(call.html)).toBe(true);
    }
    expect(legacyExport).not.toHaveBeenCalled();
    expect(printBridge).not.toHaveBeenCalled();
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../PdfTemplateEditor.tsx"), "utf8");
    expect(src).not.toMatch(/exportHtmlAsVectorPdf|printToPdf/);
  });

  it("export HTML is hardened (CSP, no scripts) before it reaches printToPDF / the server", async () => {
    await mount(customDoc());
    await settle();
    await act(async () => button("导出当前页 PDF").click());
    await flushMeasure();
    const { html } = exportHtmlAsVectorPdf.mock.calls[0]![0];
    expect(html).toContain("Content-Security-Policy");
    expect(html).toMatch(/default-src 'none'/);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain("pwned");
  });

  it("turns an old PDF into a reusable template with {{fields}} pre-filled from the source", async () => {
    await mount(formDoc());
    await settle();
    const pdfFile = new File([new TextEncoder().encode("%PDF-1.4 old")], "old.pdf", { type: "application/pdf" });
    await uploadFile(q<HTMLInputElement>("[data-tp-extract-pdf]")!, pdfFile);
    await advance(300);
    await settle();
    expect(q('[data-tp-variable="客户名称"]')).not.toBeNull();
    const saved = lastSavedContent() as { mode: string; customHtml: string; layout: { variables: Record<string, string> } };
    expect(saved.mode).toBe("custom_html");
    expect(saved.customHtml).toContain("{{客户名称}}");
    expect(saved.customHtml).toContain("{{合同金额}}");
    expect(saved.layout.variables).toMatchObject({ 客户名称: "ACME 有限公司", 合同金额: "¥100,000" });
  });
});

describe("robustness", () => {
  it("flushes a pending layout edit onto the PREVIOUS doc when switching docs within the debounce window", async () => {
    await mount(formDoc());
    await settle();
    await act(async () => typeInto(q<HTMLInputElement>("[data-tp-header]")!, "旧文档页眉"));
    await advance(100);
    const other = { ...formDoc(), id: "doc_other", content: JSON.stringify({ version: 1, mode: "form", preset: "invoice", docTitle: "另一份" }) } as DocItem;
    rerenderWith = null;
    await act(async () => root.render(<PdfTemplateEditor doc={other} />));
    await settle();
    const calls = appState.updateDocOptimistic.mock.calls as unknown as [string, { content: string }][];
    const forOld = calls.filter(([id]) => id === "doc_tpl");
    expect(forOld.length).toBeGreaterThan(0);
    expect(JSON.parse(forOld[forOld.length - 1]![1].content)).toMatchObject({ layout: { headerText: "旧文档页眉" } });
    expect(calls.some(([id, p]) => id === "doc_other" && p.content.includes("旧文档页眉"))).toBe(false);
  });

  it("falls back to one scrollable frame when the sandbox bootstrap never reports (no clipped pages)", async () => {
    await mount(customDoc());
    await settle();
    expect(qa("[data-tp-a4-sheet]").length).toBe(1);
    await advance(2100);
    await settle();
    expect(qa("[data-tp-a4-sheet]").length).toBe(0);
    expect(parseFloat(previewFrame().style.height)).toBeGreaterThan(1123);
    expect(previewFrame().getAttribute("sandbox")).toBe("allow-scripts");
  });
});

describe("PdfTemplateEditor source guards", () => {
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../PdfTemplateEditor.tsx"), "utf8");
  it("never grants allow-same-origin nor reaches into the frame document", () => {
    expect(src).not.toMatch(/allow-same-origin/);
    expect(src).not.toMatch(/contentDocument/);
  });
  it("uses tokens instead of hard-coded warning yellows / blues", () => {
    expect(src).not.toMatch(/#FEFCE8|#FDE68A|#854D0E|#D97706|#FDE047|29,\s*78,\s*216/i);
  });
});

describe("pdf_template · AI field edits are reviewed per field (Astra rework #4)", () => {
  it("shows each AI-changed field as before → after with Vault accept / reject", async () => {
    const { diffLines } = await import("@3pace/shared");
    const mk = (who: string) =>
      JSON.stringify({ version: 1, mode: "custom_html", customHtml, preset: "invoice", layout: { v: 1, variables: { 客户: who, 金额: "100" } } }, null, 2);
    const hunks = diffLines(mk("ACME"), mk("Beta 公司"), "rev_tpl");
    appState.snapshot.reviewDiffs = [
      { id: "rev_tpl", docId: "doc_tpl", kind: "doc", status: "pending", hunks, beforeText: "", afterText: "", threadId: "t", botId: "b", botName: "Bot", targetTitle: "x", summary: "", additions: 1, deletions: 1, createdAt: 1 },
    ];
    await mount(tplDoc(mk("Beta 公司")));
    await settle();
    const row = q("[data-tp-review-hunk]")!;
    expect(row.textContent).toContain("客户");
    expect(row.textContent).toContain("ACME");
    expect(row.textContent).toContain("Beta 公司");
    await act(async () => row.querySelector<HTMLButtonElement>('[data-decision="reject"]')!.click());
    await settle();
    expect(vault.decideHunk).toHaveBeenCalledWith("rev_tpl", hunks[0]!.id, "reject");
    appState.snapshot.reviewDiffs = [];
  });
});

describe("Astra rework #3 · one pagination for preview and export; field-only inline edits", () => {
  const rows = Array.from({ length: 30 }, (_, i) => `<tr><td>物料${i + 1}</td><td>${i + 1}</td></tr>`).join("");
  const longHtml = `<!DOCTYPE html><html><head><title>t</title></head><body><h1>{{客户}}</h1><table><thead><tr><th>品名</th><th>数量</th></tr></thead><tbody>${rows}</tbody></table><p>签署页</p></body></html>`;
  const longDoc = () =>
    tplDoc(
      JSON.stringify({
        version: 1,
        mode: "custom_html",
        customHtml: longHtml,
        preset: "invoice",
        layout: { v: 1, marginsMm: { top: 20, right: 15, bottom: 20, left: 15 }, headerText: "ACME 合同", footerText: "机密", variables: { 客户: "ACME" } },
      }),
    );
  const measured = [{ h: 100 }, { h: 30 + 30 * 40, headH: 30, rows: Array.from({ length: 30 }, () => 40) }, { h: 60 }];
  const pagesOf = (html: string) =>
    Array.from(new DOMParser().parseFromString(html, "text/html").querySelectorAll("[data-tp-page]")).map((p) => p.outerHTML);

  it("the preview shows exactly the pages the export prints: cross-page table, margins, header / footer", async () => {
    await mount(longDoc());
    await settle();
    await answerMeasurements(measured);
    const preview = q("[data-tp-a4-preview]")!;
    expect(preview.getAttribute("data-tp-a4-paginated")).toBe("1");
    const previewPages = pagesOf(previewFrame().getAttribute("srcdoc") ?? "");
    expect(previewPages.length).toBeGreaterThan(1);
    expect(Number(preview.getAttribute("data-tp-a4-pages"))).toBe(previewPages.length);
    expect(qa("[data-tp-a4-sheet]")).toHaveLength(previewPages.length);

    await act(async () => button("导出当前页 PDF").click());
    await settle(); // plan reused from the preview: no second measurement, no timeout needed
    expect(exportHtmlAsVectorPdf).toHaveBeenCalledTimes(1);
    const exported = exportHtmlAsVectorPdf.mock.calls[0]![0].html;
    expect(pagesOf(exported)).toEqual(previewPages);
    const { isPrintHardened } = await import("./templateExport.ts");
    expect(isPrintHardened(exported)).toBe(true);
    const d = new DOMParser().parseFromString(exported, "text/html");
    const pages = Array.from(d.querySelectorAll("[data-tp-page]"));
    expect(pages[1]!.querySelector("thead th")?.textContent).toBe("品名");
    expect(pages.map((p) => p.querySelector("[data-tp-page-header]")?.textContent)).toEqual(pages.map(() => "ACME 合同"));
    expect(pages.at(-1)!.querySelector("[data-tp-page-footer]")?.textContent).toContain(`${pages.length} / ${pages.length}`);
    for (const p of pages) expect(p.getAttribute("style")).toContain("padding:20mm 15mm 20mm 15mm");
    expect(d.body.textContent?.match(/物料30/g)).toHaveLength(1);
  });

  it("inline edits arrive as {key, plain text} and become template variables; the template source is never rewritten", async () => {
    await mount(longDoc());
    await settle();
    await act(async () => button("直接点选改字").click());
    await advance(300);
    await settle();
    expect(previewFrame().getAttribute("srcdoc")).toContain('<span data-tp-field="客户">ACME</span>');
    appState.updateDocOptimistic.mockClear();
    await postFromPreview({ t: "edit", html: "<h1>hijack</h1>" });
    await postFromPreview({ t: "field", key: "未知字段", value: "x" });
    await advance(400);
    expect(appState.updateDocOptimistic).not.toHaveBeenCalled();
    await postFromPreview({ t: "field", key: "客户", value: "Beta <有限公司>" });
    await advance(400);
    await settle();
    const saved = lastSavedContent() as { customHtml: string; layout: { variables: Record<string, string> } };
    expect(saved.layout.variables.客户).toBe("Beta <有限公司>");
    expect(saved.customHtml).toBe(longHtml);
    expect(saved.customHtml).not.toContain("hijack");
  });
});

describe("Astra round 2 · #4: chat fill-in → preview confirm → batch export", () => {
  beforeEach(() => {
    appState.docsAiThreadId = "";
    appState.snapshot.groups = [{ id: "g1", name: "报价群", threadId: "th_g1" }];
    appState.snapshot.bots = [{ id: "b1", name: "填数 Bot", dmThreadId: "th_b1" }];
    appState.snapshot.messagesByThread = {};
  });

  it("needs an explicit conversation, sends the template capsule, previews AI rows and exports them after confirmation", async () => {
    await mount(customDoc());
    await settle();
    await act(async () => typeInto(q<HTMLTextAreaElement>("[data-tp-ai-fill-request]")!, "给 ACME 和 Beta 各出一份"));
    // no conversation picked yet: nothing can be sent
    expect(q("[data-ai-target-required]")).not.toBeNull();
    expect(button("让 AI 填数").disabled).toBe(true);
    await act(async () => q<HTMLButtonElement>('[data-ai-target="th_b1"]')!.click());
    expect(appState.setDocsAiThreadId).toHaveBeenCalledWith("th_b1");
    await act(async () => button("让 AI 填数").click());
    await settle();
    expect(appState.sendMessage).toHaveBeenCalledTimes(1);
    const [threadId, text, opts] = appState.sendMessage.mock.calls[0]! as unknown as [string, string, { contextCapsules: Array<Record<string, unknown>>; clientMsgId: string; targetBotId?: string }];
    expect(threadId).toBe("th_b1");
    expect(opts.clientMsgId).toMatch(/^msg_/);
    expect(opts.targetBotId).toBe("b1");
    const reqId = opts.clientMsgId;
    expect(text).toContain("给 ACME 和 Beta 各出一份");
    expect(opts.contextCapsules[0]).toMatchObject({ v: 1, editorKind: "pdf_template", targetId: "doc_tpl", excerpt: "客户\n金额" });
    expect(q("[data-tp-ai-fill-waiting]")).not.toBeNull();

    // the bot answers in chat with a JSON block (unknown keys are dropped)
    appState.snapshot.messagesByThread = {
      th_b1: [
        {
          id: "m1", role: "bot", kind: "text", senderBotId: "b1", replyToId: reqId, createdAt: Date.now() + 1000,
          text: '好的：\n```json\n[{"客户":"ACME","金额":"100","恶意":"<script>x</script>"},{"客户":"Beta","金额":"200"}]\n```',
        },
      ],
    };
    await act(async () => rerenderWith!({}));
    await settle();
    const rows = qa("[data-tp-ai-fill-row]");
    expect(rows).toHaveLength(2);
    await act(async () => rows[1]!.querySelector<HTMLButtonElement>("[data-tp-ai-fill-preview]")!.click());
    await advance(300);
    await settle();
    expect(previewFrame().getAttribute("srcdoc")).toContain("<h1>Beta</h1>");
    expect(exportHtmlAsVectorPdf).not.toHaveBeenCalled(); // nothing is exported before confirmation

    await act(async () => q<HTMLButtonElement>("[data-tp-ai-fill-confirm]")!.click());
    await flushMeasure();
    expect(exportHtmlAsVectorPdf).toHaveBeenCalledTimes(1);
    const { html } = exportHtmlAsVectorPdf.mock.calls[0]![0];
    expect(html.match(/data-tp-section="\d+"/g)).toHaveLength(2);
    expect(html).toContain("<h1>ACME</h1>");
    expect(html).toContain("<h1>Beta</h1>");
    expect(html).not.toContain("恶意");
  });

  it("group target: the answering bot is chosen at send time; another group bot answering first is never used", async () => {
    appState.snapshot.groups = [{ id: "g1", name: "报价群", threadId: "th_g1", memberBotIds: ["b1", "b2"] }];
    appState.snapshot.bots = [
      { id: "b1", name: "填数 Bot", dmThreadId: "th_b1" },
      { id: "b2", name: "抢答 Bot", dmThreadId: "th_b2" },
    ];
    await mount(customDoc());
    await settle();
    await act(async () => q<HTMLButtonElement>('[data-ai-target="th_g1"]')!.click());
    // several bots in the group: nothing can be sent until one is picked
    expect(button("让 AI 填数").disabled).toBe(true);
    await act(async () => q<HTMLButtonElement>('[data-tp-ai-fill-bot="b1"]')!.click());
    await act(async () => button("让 AI 填数").click());
    await settle();
    const [threadId, , opts] = appState.sendMessage.mock.calls[0]! as unknown as [string, string, { clientMsgId: string; targetBotId?: string }];
    expect(threadId).toBe("th_g1");
    expect(opts.targetBotId).toBe("b1");
    const reqId = opts.clientMsgId;
    const reply = (id: string, bot: string, json: string) => ({ id, role: "bot", kind: "text", senderBotId: bot, replyToId: reqId, createdAt: Date.now() + 1000, text: "```json\n" + json + "\n```" });
    appState.snapshot.messagesByThread = { th_g1: [reply("fast", "b2", '[{"客户":"抢答的"}]')] };
    await act(async () => rerenderWith!({}));
    await settle();
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(0);
    appState.snapshot.messagesByThread = { th_g1: [...appState.snapshot.messagesByThread.th_g1!, reply("ok", "b1", '[{"客户":"ACME","金额":"1"}]')] };
    await act(async () => rerenderWith!({}));
    await settle();
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(1);
    await act(async () => q<HTMLButtonElement>("[data-tp-ai-fill-confirm]")!.click());
    await flushMeasure();
    const { html } = exportHtmlAsVectorPdf.mock.calls[0]![0];
    expect(html).toContain("<h1>ACME</h1>");
    expect(html).not.toContain("抢答的");
  });

  it("binds rows to this request + target bot and freezes the batch once previewed: later / foreign replies never replace it", async () => {
    await mount(customDoc());
    await settle();
    await act(async () => q<HTMLButtonElement>('[data-ai-target="th_b1"]')!.click());
    await act(async () => button("让 AI 填数").click());
    await settle();
    const reqId = (appState.sendMessage.mock.calls[0]![2] as { clientMsgId: string }).clientMsgId;
    const now = Date.now();
    const reply = (id: string, extra: Record<string, unknown>, json: string) => ({ id, role: "bot", kind: "text", createdAt: now + 1000, text: "```json\n" + json + "\n```", ...extra });
    // JSON replies to other requests / from other bots / unbound arrive first: none of them is picked up
    appState.snapshot.messagesByThread = {
      th_b1: [
        reply("x1", { senderBotId: "b1", replyToId: "msg_otherreq" }, '[{"客户":"别人的请求"}]'),
        reply("x2", { senderBotId: "b9", replyToId: reqId }, '[{"客户":"别的 Bot"}]'),
        reply("x3", { senderBotId: "b1" }, '[{"客户":"未绑定"}]'),
      ],
    };
    await act(async () => rerenderWith!({}));
    await settle();
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(0);
    appState.snapshot.messagesByThread = {
      th_b1: [...appState.snapshot.messagesByThread.th_b1!, reply("ok", { senderBotId: "b1", replyToId: reqId }, '[{"客户":"ACME","金额":"1"}]')],
    };
    await act(async () => rerenderWith!({}));
    await settle();
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(1);
    await act(async () => qa("[data-tp-ai-fill-row]")[0]!.querySelector<HTMLButtonElement>("[data-tp-ai-fill-preview]")!.click());
    await advance(300);
    await settle();
    // a second reply to the same request (and an edit of the bound one) after preview: pending batch is frozen
    appState.snapshot.messagesByThread = {
      th_b1: [
        ...appState.snapshot.messagesByThread.th_b1!.map((m) => ((m as { id: string }).id === "ok" ? { ...(m as object), text: '[{"客户":"被篡改"}]' } : m)),
        reply("late", { senderBotId: "b1", replyToId: reqId }, '[{"客户":"LATE1"},{"客户":"LATE2"}]'),
      ],
    };
    await act(async () => rerenderWith!({}));
    await settle();
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(1);
    await act(async () => q<HTMLButtonElement>("[data-tp-ai-fill-confirm]")!.click());
    await flushMeasure();
    expect(exportHtmlAsVectorPdf).toHaveBeenCalledTimes(1);
    const { html } = exportHtmlAsVectorPdf.mock.calls[0]![0];
    expect(html).toContain("<h1>ACME</h1>");
    expect(html).not.toContain("LATE");
    expect(html).not.toContain("被篡改");
    expect(html).not.toContain("别人的请求");
  });

  it("a stale AI-panel thread that is no longer a group / bot is not used as the target", async () => {
    appState.docsAiThreadId = "th_deleted";
    await mount(customDoc());
    await settle();
    expect(q("[data-ai-target-required]")).not.toBeNull();
    expect(button("让 AI 填数").disabled).toBe(true);
  });
});

