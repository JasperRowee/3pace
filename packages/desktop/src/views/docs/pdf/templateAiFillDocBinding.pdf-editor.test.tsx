// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Track 7 #3: a chat fill-in request and its frozen confirm batch belong to the template (doc.id) they were made
 * for. The editor instance is reused across templates (DocsWorkspaceView renders it without a key), so switching
 * templates must never let an old reply / frozen batch be offered, previewed or exported on another template.
 */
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
vi.mock("../../../lib/docVaultApi.ts", () => ({ docVaultApi: { decideHunk: vi.fn(async () => ({ ok: true })) } }));
const exportPdf = vi.fn(async (_o: { html: string; filename: string; docId: string }) => ({ ok: true, engine: "chrome_pdf" }));
vi.mock("./templateExport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./templateExport.ts")>()),
  exportTemplatePdfViaServer: (o: { html: string; filename: string; docId: string }) => exportPdf(o),
}));
(window as unknown as { threePaceDesktop: unknown }).threePaceDesktop = { printToPdf: vi.fn() };

const { PdfTemplateEditor } = await import("../PdfTemplateEditor.tsx");
const { clearTemplatePlanCache, MEASURE_TIMEOUT_MS } = await import("./templateMeasure.ts");
const { fillRequestForDoc, frozenFillRowsFor } = await import("./templateAiFill.ts");
const { TEMPLATE_INPUT_DEBOUNCE_MS } = await import("./useDebouncedCommit.ts");

let host: HTMLDivElement;
let root: Root;

const html = (h: string) => `<!DOCTYPE html><html><head><title>t</title></head><body><h1>${h}{{客户}}</h1><p>金额 {{金额}}</p></body></html>`;
const docA = (): DocItem => ({ id: "doc_A", kind: "pdf_template", title: "模板A", content: JSON.stringify({ version: 1, mode: "custom_html", customHtml: html("A:") }) }) as DocItem;
const docBPatch = (): Partial<DocItem> => ({ id: "doc_B", title: "模板B", content: JSON.stringify({ version: 1, mode: "custom_html", customHtml: html("B:") }) });

async function mount(doc: DocItem) {
  let current = doc;
  rerenderWith = (patch) => {
    current = { ...current, ...patch };
    root.render(<PdfTemplateEditor doc={current} />);
  };
  await act(async () => root.render(<PdfTemplateEditor doc={doc} />));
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
const button = (label: string) => {
  const b = qa("button").find((el) => el.getAttribute("aria-label") === label || el.textContent?.trim() === label);
  if (!b) throw new Error(`button ${label} not found`);
  return b as HTMLButtonElement;
};
const previewSrc = () => q<HTMLIFrameElement>("[data-tp-a4-preview] iframe")?.getAttribute("srcdoc") ?? "";

/** Sends a fill request on the mounted template and returns its request id. */
async function sendFill(): Promise<string> {
  await act(async () => q<HTMLButtonElement>('[data-ai-target="th_b1"]')!.click());
  await act(async () => button("让 AI 填数").click());
  await settle();
  return (appState.sendMessage.mock.calls.at(-1)![2] as { clientMsgId: string }).clientMsgId;
}
async function botReplies(reqId: string) {
  appState.snapshot.messagesByThread = {
    th_b1: [{ id: "r1", role: "bot", kind: "text", senderBotId: "b1", replyToId: reqId, createdAt: Date.now() + 1000, text: '```json\n[{"客户":"ACME","金额":"100"}]\n```' }],
  };
  await act(async () => rerenderWith!({}));
  await settle();
}
async function switchToB() {
  await act(async () => rerenderWith!(docBPatch()));
  await settle();
}

beforeEach(() => {
  clearTemplatePlanCache();
  vi.useFakeTimers({ shouldAdvanceTime: false });
  vi.clearAllMocks();
  appState.docsAiThreadId = "";
  appState.snapshot.groups = [];
  appState.snapshot.bots = [{ id: "b1", name: "填数 Bot", dmThreadId: "th_b1" }];
  appState.snapshot.messagesByThread = {};
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("Track 7 #3 · fill request / frozen batch are bound to the template doc.id", () => {
  it("切换模板后旧回复才到达: A's reply arriving while B is shown is neither offered nor applied on B", async () => {
    await mount(docA());
    await settle();
    const reqId = await sendFill();
    expect((appState.sendMessage.mock.calls[0]![2] as { contextCapsules: Array<{ targetId: string }> }).contextCapsules[0]!.targetId).toBe("doc_A");
    await switchToB();
    expect(q("[data-tp-ai-fill-waiting]")).toBeNull(); // B has no pending request
    await botReplies(reqId);
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(0);
    expect(q("[data-tp-ai-fill-confirm]")).toBeNull();
    expect(previewSrc()).not.toContain("ACME");
    // nothing is written anywhere: neither B nor A's fields are mutated through B
    expect(appState.updateDocOptimistic).not.toHaveBeenCalled();
    expect(exportPdf).not.toHaveBeenCalled();
  });

  it("冻结批次后再切换模板: a batch frozen on A is not shown on B and confirming cannot write into B", async () => {
    await mount(docA());
    await settle();
    const reqId = await sendFill();
    await botReplies(reqId);
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(1);
    // freeze the batch on A by opening its preview
    await act(async () => qa("[data-tp-ai-fill-row]")[0]!.querySelector<HTMLButtonElement>("[data-tp-ai-fill-preview]")!.click());
    await settle();
    await switchToB();
    await act(async () => vi.advanceTimersByTime(MEASURE_TIMEOUT_MS + 10));
    await settle();
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(0);
    expect(q("[data-tp-ai-fill-confirm]")).toBeNull();
    expect(previewSrc()).toContain("B:");
    expect(previewSrc()).not.toContain("ACME");
    // a later reply to A's request (still in the thread) cannot revive it on B either
    await botReplies(reqId);
    expect(qa("[data-tp-ai-fill-row]")).toHaveLength(0);
    expect(exportPdf).not.toHaveBeenCalled();
    expect(appState.updateDocOptimistic).not.toHaveBeenCalled();
  });
});

describe("Track 7 final · preview state is isolated per doc.id", () => {
  it("A 的冻结填数已在预览中显示 → 切换到 B 后预览立即不再含 A 的填数（不等防抖）", async () => {
    await mount(docA());
    await settle();
    const reqId = await sendFill();
    await botReplies(reqId);
    await act(async () => qa("[data-tp-ai-fill-row]")[0]!.querySelector<HTMLButtonElement>("[data-tp-ai-fill-preview]")!.click());
    await act(async () => vi.advanceTimersByTime(TEMPLATE_INPUT_DEBOUNCE_MS + 10));
    await settle();
    // precondition: A's filled row really is what the preview shows
    expect(previewSrc()).toContain("ACME");
    expect(previewSrc()).toContain("A:");
    await switchToB(); // only a few ms elapse — far below the debounce window
    expect(previewSrc()).not.toContain("ACME");
    expect(previewSrc()).not.toContain("A:");
    expect(previewSrc()).toContain("B:");
  });
});

describe("Track 7 #3 · pure doc scoping helpers", () => {
  const sent = { requestId: "msg_reqA", botId: "b1", docId: "doc_A", threadId: "th_b1" };
  it("a request is only usable on the template it was sent for", () => {
    expect(fillRequestForDoc(sent, "doc_A")).toBe(sent);
    expect(fillRequestForDoc(sent, "doc_B")).toBeNull();
    expect(fillRequestForDoc(null, "doc_A")).toBeNull();
  });
  it("a frozen batch only applies to the same request on the same template", () => {
    const frozen = { requestId: "msg_reqA", docId: "doc_A", rows: [{ 客户: "ACME" }] };
    expect(frozenFillRowsFor(frozen, sent, "doc_A")).toEqual([{ 客户: "ACME" }]);
    expect(frozenFillRowsFor(frozen, sent, "doc_B")).toBeNull();
    expect(frozenFillRowsFor(frozen, { ...sent, docId: "doc_B" }, "doc_B")).toBeNull();
    expect(frozenFillRowsFor(frozen, { ...sent, requestId: "msg_other" }, "doc_A")).toBeNull();
    expect(frozenFillRowsFor(null, sent, "doc_A")).toBeNull();
  });
});
