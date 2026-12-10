// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* ------------------------------------------------------------------ */
/* fakes                                                              */
/* ------------------------------------------------------------------ */

const NUM_PAGES = 50;
const renders = new Map<number, { cancel: ReturnType<typeof vi.fn> }[]>();
const cleanups = new Map<number, number>();

function fakePage(n: number) {
  return {
    rotate: 0,
    view: [0, 0, 595, 842],
    getViewport: ({ scale, rotation = 0 }: { scale: number; rotation?: number }) => ({
      width: 595 * scale,
      height: 842 * scale,
      scale,
      rotation,
      transform: [scale, 0, 0, -scale, 0, 842 * scale],
    }),
    getTextContent: async () => ({
      items: [
        { str: `第${n}页`, transform: [12, 0, 0, 12, 72, 760], width: 30, height: 12 },
        ...(n === 7 ? [{ str: "关键词出现在这里", transform: [12, 0, 0, 12, 72, 740], width: 90, height: 12 }] : []),
        ...(n === 1
          ? [
              { str: "品名", transform: [10, 0, 0, 10, 50, 700], width: 20, height: 10 },
              { str: "数量", transform: [10, 0, 0, 10, 150, 700], width: 20, height: 10 },
              { str: "笔记本", transform: [10, 0, 0, 10, 50, 680], width: 30, height: 10 },
              { str: "2", transform: [10, 0, 0, 10, 150, 680], width: 6, height: 10 },
            ]
          : []),
      ],
    }),
    render: () => {
      const task = { promise: Promise.resolve(), cancel: vi.fn() };
      renders.set(n, [...(renders.get(n) ?? []), task]);
      return task;
    },
    cleanup: () => {
      cleanups.set(n, (cleanups.get(n) ?? 0) + 1);
      return true;
    },
  };
}

const fakeDoc = {
  numPages: NUM_PAGES,
  getPage: async (n: number) => fakePage(n),
  getOutline: async () => [{ title: "第一章 总则", dest: [{ num: 9, gen: 0 }], items: [] }],
  getPageIndex: async () => 4,
};
const loadingDestroy = vi.fn(async () => {});
const fakePdfjs = { getDocument: vi.fn((_params: Record<string, unknown>) => ({ promise: Promise.resolve(fakeDoc), destroy: loadingDestroy })) };

vi.mock("./pdfjsRuntime.ts", () => ({
  getPdfjs: async () => fakePdfjs,
  renderTextLayer: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
}));

const appState = {
  theme: "light",
  updateDocOptimistic: vi.fn(async () => {}),
  sendMessage: vi.fn(async () => {}),
  docsAiThreadId: "thread_ai",
  setDocsAiThreadId: vi.fn(),
  setDocsAiPanelOpen: vi.fn(),
  setDocsSelectionLabel: vi.fn(),
  setCapsuleDetached: vi.fn(),
  openDocInWorkspace: vi.fn(),
  snapshot: {
    groups: [{ id: "g_team", name: "合同评审群", threadId: "thread_group" }] as unknown[],
    bots: [{ id: "bot_ai", name: "阅读助手", dmThreadId: "thread_ai" }] as unknown[],
    threads: [{ id: "thread_any" }],
    reviewDiffs: [] as unknown[],
    messagesByThread: {} as Record<string, unknown[]>,
  },
};
const vault = vi.hoisted(() => ({ decideHunk: vi.fn(async () => ({ ok: true })) }));
vi.mock("../../../lib/docVaultApi.ts", () => ({ docVaultApi: vault }));
vi.mock("../../../state/AppStateContext.tsx", () => ({ useAppState: () => appState }));
vi.mock("../shell/headVersion.ts", () => ({ useHeadVersionId: () => "ver_head" }));
const createDoc = vi.fn(async (p: Record<string, unknown>) => ({ id: "sheet_new", ...p }));
vi.mock("../../../lib/api.ts", () => ({ desktopApi: { createDoc: (p: Record<string, unknown>) => createDoc(p) } }));

const { PdfFileViewer } = await import("../PdfFileViewer.tsx");
const { diffLines } = await import("@3pace/shared");
const { serializeAnnotationDoc } = await import("./pdfAnnotations.ts");

/* ------------------------------------------------------------------ */

let host: HTMLDivElement;
let root: Root;

function pdfDoc(over: Partial<DocItem> = {}): DocItem {
  return {
    id: "doc_pdf",
    kind: "pdf",
    title: "采购合同",
    content: "",
    pdfUrl: "/api/attachments/att_1/contract.pdf",
    pdfFileName: "contract.pdf",
    pdfSizeBytes: 1234,
    ...over,
  } as DocItem;
}

async function flush(times = 8) {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(doc: DocItem, readOnly = false) {
  await act(async () => root.render(<PdfFileViewer doc={doc} readOnly={readOnly} />));
  await flush();
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const qa = (sel: string) => Array.from(host.querySelectorAll<HTMLElement>(sel));
const button = (label: string) => {
  const b = qa("button").find((el) => el.getAttribute("aria-label") === label || el.textContent?.trim() === label);
  if (!b) throw new Error(`button ${label} not found: ${qa("button").map((x) => x.getAttribute("aria-label") ?? x.textContent).join(" | ")}`);
  return b as HTMLButtonElement;
};
function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const enter = (el: Element) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

beforeEach(() => {
  renders.clear();
  cleanups.clear();
  vi.clearAllMocks();
  appState.snapshot.reviewDiffs = [];
  appState.snapshot.messagesByThread = {};
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({ setTransform() {}, clearRect() {} });
  globalThis.fetch = vi.fn(async () => new Response(new TextEncoder().encode("%PDF-1.7\n%fake\n"), { status: 200 })) as typeof fetch;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("PdfFileViewer (pdf.js virtual pages)", () => {
  it("lays out ALL pages but only renders a bounded window of canvases", async () => {
    await mount(pdfDoc());
    expect(fakePdfjs.getDocument).toHaveBeenCalledTimes(1);
    expect(fakePdfjs.getDocument.mock.calls[0]![0]).toMatchObject({ enableXfa: false, disableAutoFetch: true });
    expect(qa("[data-pdf-page]")).toHaveLength(NUM_PAGES);
    const canvases = qa("[data-pdf-page] canvas");
    expect(canvases.length).toBeGreaterThan(0);
    expect(canvases.length).toBeLessThanOrEqual(8);
    expect(q("[data-pdf-page-indicator]")?.textContent).toContain(`/ ${NUM_PAGES}`);
    expect(q("iframe")).toBeNull();
  });

  it("jumping to page 30 renders that page and releases far-away pages (cancel + cleanup)", async () => {
    await mount(pdfDoc());
    expect(renders.has(1)).toBe(true);
    const input = q<HTMLInputElement>("[data-pdf-page-input]")!;
    await act(async () => {
      typeInto(input, "30");
      enter(input);
    });
    await flush();
    expect(q('[data-pdf-page="30"] canvas')).not.toBeNull();
    expect(q('[data-pdf-page="1"] canvas')).toBeNull();
    expect(renders.has(30)).toBe(true);
    expect(cleanups.get(1) ?? 0).toBeGreaterThan(0);
    expect(qa("[data-pdf-page] canvas").length).toBeLessThanOrEqual(8);
    expect(q("[data-pdf-page-indicator]")?.textContent).toContain("30");
  });

  it("full-text search finds the hit page and jumps there", async () => {
    await mount(pdfDoc());
    const search = q<HTMLInputElement>("[data-pdf-search-input]")!;
    await act(async () => {
      typeInto(search, "关键词");
      enter(search);
    });
    await flush(12);
    expect(q("[data-pdf-search-count]")?.textContent).toMatch(/1\s*\/\s*1/);
    expect(q("[data-pdf-page-indicator]")?.textContent).toContain("7");
  });

  it("opens the outline (TOC) and navigates to the destination page", async () => {
    await mount(pdfDoc());
    await act(async () => button("目录").click());
    await flush();
    const item = qa("button").find((b) => b.textContent?.includes("第一章 总则"))!;
    expect(item).toBeTruthy();
    await act(async () => item.click());
    await flush();
    expect(q("[data-pdf-page-indicator]")?.textContent).toContain("5");
  });

  it("captures a handwritten signature as an ink annotation and persists it into doc.content", async () => {
    await mount(pdfDoc());
    await act(async () => button("手写签名").click());
    const layer = q<HTMLElement>('[data-pdf-page="1"] [data-pdf-annotation-layer]')!;
    expect(layer).not.toBeNull();
    await act(async () => {
      layer.dispatchEvent(new PointerEvent("pointerdown", { clientX: 10, clientY: 10, bubbles: true, pointerId: 1 }));
      layer.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, clientY: 30, bubbles: true, pointerId: 1 }));
      layer.dispatchEvent(new PointerEvent("pointermove", { clientX: 80, clientY: 20, bubbles: true, pointerId: 1 }));
      layer.dispatchEvent(new PointerEvent("pointerup", { clientX: 80, clientY: 20, bubbles: true, pointerId: 1 }));
    });
    await flush();
    expect(appState.updateDocOptimistic).toHaveBeenCalledTimes(1);
    const [docId, patch] = appState.updateDocOptimistic.mock.calls[0] as unknown as [string, { content: string }];
    expect(docId).toBe("doc_pdf");
    const saved = JSON.parse(patch.content);
    expect(saved).toMatchObject({ v: 1, kind: "pdf-annotations" });
    expect(saved.items[0]).toMatchObject({ type: "ink", page: 1 });
    expect(q('[data-pdf-page="1"] [data-pdf-annotation="ink"]')).not.toBeNull();
  });

  it("drags a seal on the page, saves its new PDF rect into doc.content, and reopening places it there (Astra rework #5)", async () => {
    const PNG = "data:image/png;base64,iVBORw0KGgo=";
    const content = JSON.stringify({
      v: 1,
      kind: "pdf-annotations",
      items: [{ id: "seal1", page: 1, type: "stamp", src: PNG, rect: [100, 100, 210, 210], tone: "neutral", author: "我", createdAt: 1 }],
    });
    await mount(pdfDoc({ content }));
    const stamp = q<HTMLElement>('[data-pdf-page="1"] [data-pdf-annotation="stamp"]')!;
    const scale = parseFloat(stamp.style.width) / 110;
    expect(scale).toBeGreaterThan(0);
    const [left0, top0] = [parseFloat(stamp.style.left), parseFloat(stamp.style.top)];
    await act(async () => {
      stamp.dispatchEvent(new PointerEvent("pointerdown", { clientX: 50, clientY: 50, bubbles: true, pointerId: 1, button: 0 }));
      stamp.dispatchEvent(new PointerEvent("pointermove", { clientX: 90, clientY: 30, bubbles: true, pointerId: 1 }));
      stamp.dispatchEvent(new PointerEvent("pointerup", { clientX: 90, clientY: 30, bubbles: true, pointerId: 1 }));
    });
    await flush();
    expect(appState.updateDocOptimistic).toHaveBeenCalledTimes(1);
    const patch = (appState.updateDocOptimistic.mock.calls[0] as unknown as [string, { content: string }])[1];
    const moved = JSON.parse(patch.content).items[0].rect as number[];
    const expected = [100 + 40 / scale, 100 + 20 / scale, 210 + 40 / scale, 210 + 20 / scale];
    moved.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 1));

    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(pdfDoc({ content: patch.content }));
    const reopened = q<HTMLElement>('[data-pdf-page="1"] [data-pdf-annotation="stamp"]')!;
    expect(parseFloat(reopened.style.left)).toBeCloseTo(left0 + 40, 0);
    expect(parseFloat(reopened.style.top)).toBeCloseTo(top0 - 20, 0);
  });

  it("never overwrites foreign doc.content: annotation tools are disabled", async () => {
    await mount(pdfDoc({ content: "这是一段旧笔记，不是批注 JSON" }));
    expect(button("手写签名").disabled).toBe(true);
    expect(button("高亮").disabled).toBe(true);
    expect(appState.updateDocOptimistic).not.toHaveBeenCalled();
  });

  it("read-only docs show annotations but cannot edit them", async () => {
    const content = JSON.stringify({
      v: 1,
      kind: "pdf-annotations",
      items: [{ id: "a1", page: 1, type: "highlight", rects: [[72, 750, 120, 772]], tone: "neutral", author: "x", createdAt: 1 }],
    });
    await mount(pdfDoc({ content }), true);
    expect(q('[data-pdf-page="1"] [data-pdf-annotation="highlight"]')).not.toBeNull();
    expect(button("高亮").disabled).toBe(true);
  });

  it("asks AI about a page range with a page-cited capsule (EditorSelectionCapsule → P2–3)", async () => {
    await mount(pdfDoc());
    await act(async () => button("问 AI").click());
    await flush();
    const range = q<HTMLInputElement>("[data-pdf-ask-range]")!;
    const question = q<HTMLTextAreaElement>("[data-pdf-ask-question]")!;
    await act(async () => {
      typeInto(range, "2-3");
      typeInto(question, "这两页讲了什么？");
    });
    await act(async () => button("发送").click());
    await flush();
    expect(appState.setDocsAiPanelOpen).toHaveBeenCalledWith(true);
    expect(appState.setDocsSelectionLabel).toHaveBeenCalledWith("P2–3");
    expect(appState.sendMessage).toHaveBeenCalledTimes(1);
    const [threadId, prompt, opts] = appState.sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsule: unknown }];
    expect(threadId).toBe("thread_ai");
    expect(prompt).toContain("P2–3");
    // Track 7 #3: the excerpt travels ONLY inside the capsule (server injects it after authorization) — never in
    // the message body, where it would reach the bot / peers / history unauthorized.
    expect(prompt).not.toContain("第2页");
    expect(prompt).not.toContain("第3页");
    expect(prompt).toContain("[P页码]");
    expect(prompt).toContain("这两页讲了什么？");
    expect(opts.contextCapsule).toEqual({ targetKind: "doc", targetId: "doc_pdf", title: "采购合同", selectionLabel: "P2–3", editor: expect.objectContaining({ targetId: "doc_pdf" }) });
    // Astra rework #4: the FULL Track 0 capsule travels with the message — page anchor + base version intact.
    const full = (opts as unknown as { contextCapsules: unknown[] }).contextCapsules;
    expect(full).toHaveLength(1);
    expect(full[0]).toMatchObject({
      v: 1,
      editorKind: "file",
      targetId: "doc_pdf",
      source: "doc",
      baseVersionId: "ver_head",
      anchor: { kind: "file", relativePath: "contract.pdf#page=2-3", lineStart: 2, lineEnd: 3 },
      label: "P2–3",
    });
    expect((full[0] as { excerpt: string }).excerpt).toContain("第2页");
    // …and survives the server's untrusted-input sanitizer unchanged.
    const { sanitizeEditorCapsules } = await import("@3pace/shared");
    expect(sanitizeEditorCapsules(full)).toEqual(full);
  });

  it("changing the page range after a text selection re-extracts the excerpt: label and excerpt always match", async () => {
    await mount(pdfDoc());
    const page1 = q<HTMLElement>('[data-pdf-page="1"]')!;
    const inner = page1.firstElementChild ?? page1;
    const fakeSel = {
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "第1页 选中的原文",
      getRangeAt: () => ({ commonAncestorContainer: inner, startContainer: inner, endContainer: inner }),
    };
    const spy = vi.spyOn(window, "getSelection").mockReturnValue(fakeSel as unknown as Selection);
    await act(async () => button("问 AI").click());
    await flush();
    spy.mockRestore();
    const range = q<HTMLInputElement>("[data-pdf-ask-range]")!;
    expect(range.value).toBe("1");
    await act(async () => typeInto(range, "7"));
    await act(async () => button("发送").click());
    await flush();
    const [, prompt, opts] = appState.sendMessage.mock.calls.at(-1) as unknown as [string, string, { contextCapsules: Array<{ label: string; excerpt: string }> }];
    const cap = opts.contextCapsules[0]!;
    expect(cap.label).toBe("P7");
    expect(cap.excerpt).toContain("[P7]");
    expect(cap.excerpt).toContain("关键词出现在这里");
    expect(cap.excerpt).not.toContain("选中的原文");
    expect(prompt).not.toContain("选中的原文");
    expect(prompt).not.toContain("关键词出现在这里");
  });

  it("an unchanged range keeps the user's box selection as the excerpt", async () => {
    await mount(pdfDoc());
    const page2 = q<HTMLElement>('[data-pdf-page="2"]')!;
    const fakeSel = {
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "第2页 框选内容",
      getRangeAt: () => ({ commonAncestorContainer: page2, startContainer: page2, endContainer: page2 }),
    };
    const spy = vi.spyOn(window, "getSelection").mockReturnValue(fakeSel as unknown as Selection);
    await act(async () => button("问 AI").click());
    await flush();
    spy.mockRestore();
    await act(async () => button("发送").click());
    await flush();
    const [, prompt, opts] = appState.sendMessage.mock.calls.at(-1) as unknown as [string, string, { contextCapsules: Array<{ label: string; excerpt: string }> }];
    expect(opts.contextCapsules[0]).toMatchObject({ label: "P2", excerpt: "第2页 框选内容" });
    expect(prompt).not.toContain("框选内容");
  });

  it("extracts the current page's table into a new sheet doc", async () => {
    await mount(pdfDoc());
    await act(async () => button("表格→Sheet").click());
    await flush();
    expect(createDoc).toHaveBeenCalledTimes(1);
    const payload = createDoc.mock.calls[0]![0] as { kind: string; sheets: { rows: { raw: string }[][] }[]; title: string };
    expect(payload.kind).toBe("sheet");
    expect(payload.title).toContain("P1");
    const rows = payload.sheets[0]!.rows.map((r) => r.map((c) => c.raw));
    expect(rows).toContainEqual(["品名", "数量"]);
    expect(rows).toContainEqual(["笔记本", "2"]);
    expect(appState.openDocInWorkspace).toHaveBeenCalledWith("sheet_new");
  });

  it("degrades non-PDF payloads to a calm error state with retry", async () => {
    globalThis.fetch = vi.fn(async () => new Response("<html>login</html>", { status: 200 })) as typeof fetch;
    await mount(pdfDoc());
    expect(host.textContent).toContain("暂时无法预览该 PDF 文件");
    expect(button("重试加载 PDF")).toBeTruthy();
    expect(fakePdfjs.getDocument).not.toHaveBeenCalled();
  });

  it("destroys the pdf.js loading task on unmount", async () => {
    await mount(pdfDoc());
    await act(async () => root.unmount());
    expect(loadingDestroy).toHaveBeenCalled();
    root = createRoot(host);
  });
});

describe("Swiss monochrome / shell guards (source)", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const files = [
    path.resolve(here, "../PdfFileViewer.tsx"),
    ...fs.readdirSync(here).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f)).map((f) => path.join(here, f)),
  ];
  it("no hardcoded red badge / brand blue / legacy 42px bar / iframe viewer", () => {
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/#C82333|#1A73E8|#007AFF|#0A84FF/i);
      if (f.endsWith("PdfFileViewer.tsx")) {
        expect(src).not.toMatch(/h-\[42px\]/);
        expect(src).not.toMatch(/<iframe/);
        expect(src).toMatch(/<EditorShellToolbar\b/);
      }
    }
  });
});

describe("PdfFileViewer · Track 0 AI review & page citations (Astra rework #4)", () => {
  const ann = (id: string, page: number, note?: string) => ({
    id, page, type: "highlight", rects: [[10, 10, 100, 20]], tone: "neutral", createdAt: 1, author: "bot", ...(note ? { note } : {}),
  });
  const docText = (items: unknown[]) => serializeAnnotationDoc({ v: 1, kind: "pdf-annotations", items } as never);

  it("lists each AI annotation hunk semantically; jump, accept and reject go through the Vault", async () => {
    const before = docText([ann("a", 1)]);
    const after = docText([ann("a", 1), ann("b", 30, "核对违约金"), ann("c", 2)]);
    const hunks = diffLines(before, after, "rev_pdf");
    expect(hunks).toHaveLength(1);
    const hunks2 = diffLines(docText([ann("a", 1)]), docText([ann("b", 30, "核对违约金"), ann("a", 1)]), "rev_pdf2");
    appState.snapshot.reviewDiffs = [
      { id: "rev_pdf2", docId: "doc_pdf", kind: "doc", status: "pending", hunks: hunks2, beforeText: "", afterText: "", threadId: "t", botId: "b", botName: "Bot", targetTitle: "x", summary: "", additions: 1, deletions: 0, createdAt: 1 },
      { id: "rev_other", docId: "doc_other", kind: "doc", status: "pending", hunks: hunks, beforeText: "", afterText: "", threadId: "t", botId: "b", botName: "Bot", targetTitle: "x", summary: "", additions: 1, deletions: 0, createdAt: 1 },
    ];
    await mount(pdfDoc({ content: docText([ann("b", 30, "核对违约金"), ann("a", 1)]) }));
    const rows = qa("[data-pdf-review-hunk]");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("新增 高亮 · P30 · 核对违约金");
    await act(async () => rows[0]!.querySelector<HTMLButtonElement>("[data-pdf-review-jump]")!.click());
    await flush();
    expect(q("[data-pdf-page-indicator]")?.textContent).toContain("30");
    await act(async () => rows[0]!.querySelector<HTMLButtonElement>('[data-decision="reject"]')!.click());
    await flush();
    expect(vault.decideHunk).toHaveBeenCalledWith("rev_pdf2", hunks2[0]!.id, "reject");
    vault.decideHunk.mockResolvedValueOnce({ ok: false, code: "DIFF_STALE", error: "stale" } as never);
    await act(async () => rows[0]!.querySelector<HTMLButtonElement>('[data-decision="accept"]')!.click());
    await flush();
    expect(vault.decideHunk).toHaveBeenLastCalledWith("rev_pdf2", hunks2[0]!.id, "accept");
    expect(q("[data-pdf-review]")?.textContent).toContain("又被编辑过");
  });

  it("turns [P5] citations in the AI reply into page links that scroll the reader", async () => {
    await mount(pdfDoc());
    await act(async () => button("问 AI").click());
    await flush();
    await act(async () => typeInto(q<HTMLInputElement>("[data-pdf-ask-range]")!, "1"));
    const sentAt = Date.now();
    await act(async () => button("发送").click());
    await flush();
    appState.snapshot.messagesByThread = {
      thread_ai: [{ id: "m1", role: "bot", kind: "text", text: "付款条款见 [P5]，违约见 [P12-13]。", createdAt: sentAt + 5000 }],
    };
    await mount(pdfDoc());
    const chips = qa("[data-pdf-citation]");
    expect(chips.map((c) => c.textContent)).toEqual(["P5", "P12–13"]);
    await act(async () => chips[1]!.click());
    await flush();
    expect(q("[data-pdf-page-indicator]")?.textContent).toContain("12");
  });

  it("other surfaces (chat panel) can jump the reader with a 3pace:pdf-goto-page event for this doc only", async () => {
    await mount(pdfDoc());
    await act(async () => {
      window.dispatchEvent(new CustomEvent("3pace:pdf-goto-page", { detail: { docId: "doc_other", page: 40 } }));
    });
    await flush();
    expect(q("[data-pdf-page-indicator]")?.textContent).not.toContain("40");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("3pace:pdf-goto-page", { detail: { docId: "doc_pdf", page: 40 } }));
    });
    await flush();
    expect(q("[data-pdf-page-indicator]")?.textContent).toContain("40");
  });

  it("Astra #4: without an explicit conversation nothing is sent (no fallback to the first group / bot / thread)", async () => {
    appState.docsAiThreadId = "";
    try {
      await mount(pdfDoc());
      await act(async () => button("问 AI").click());
      await flush();
      await act(async () => typeInto(q<HTMLInputElement>("[data-pdf-ask-range]")!, "2"));
      expect(q("[data-ai-target-required]")).not.toBeNull();
      expect(button("发送").disabled).toBe(true);
      await act(async () => button("发送").click());
      await flush();
      expect(appState.sendMessage).not.toHaveBeenCalled();
      // picking a conversation is explicit and syncs the AI panel
      await act(async () => q<HTMLButtonElement>('[data-ai-target="thread_group"]')!.click());
      expect(appState.setDocsAiThreadId).toHaveBeenCalledWith("thread_group");
      await act(async () => button("发送").click());
      await flush();
      expect(appState.sendMessage).toHaveBeenCalledTimes(1);
      expect((appState.sendMessage.mock.calls[0] as unknown as [string])[0]).toBe("thread_group");
    } finally {
      appState.docsAiThreadId = "thread_ai";
    }
  });

  it("Astra #4: a stale AI-panel thread id (deleted conversation) is not used", async () => {
    appState.docsAiThreadId = "thread_deleted";
    try {
      await mount(pdfDoc());
      await act(async () => button("问 AI").click());
      await flush();
      expect(q("[data-ai-target-required]")).not.toBeNull();
      expect(button("发送").disabled).toBe(true);
    } finally {
      appState.docsAiThreadId = "thread_ai";
    }
  });
});

