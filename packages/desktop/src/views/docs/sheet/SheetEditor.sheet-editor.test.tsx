// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { applySheetWorkbookPatch, type DocItem, type ReviewDiffItem, type SheetTab, type SheetWorkbookPatch } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "../../../state/appTypes";

/**
 * Track 2 SheetEditor (desktop): IME-safe direct typing, op-based undo, formula bar, inspector with token colours,
 * multi-sheet tabs, cell-level ghost diff with batch decisions, and the AI selection capsule.
 */
const state = {
  doc: null as DocItem | null,
  reviews: [] as ReviewDiffItem[],
  updates: [] as SheetTab[][],
  sent: [] as Array<{ threadId: string; text: string; opts: Record<string, unknown> }>,
};

vi.mock("../../../state/AppStateContext.tsx", () => {
  const base: Record<string, unknown> = {
    get snapshot() {
      return { ...EMPTY_SNAPSHOT, reviewDiffs: state.reviews, groups: [{ id: "g1", threadId: "th_ai" }] };
    },
    theme: "light",
    docsAiThreadId: "th_ai",
    sendMessage: (threadId: string, text: string, opts: Record<string, unknown>) => {
      state.sent.push({ threadId, text, opts });
      return Promise.resolve();
    },
  };
  const proxy = new Proxy(base, { get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)) });
  return { useAppState: () => proxy };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  // the sheet save is a base-carrying patch: this fake server applies it like crud-studio patchDoc does
  if (init?.method === "PATCH" && /\/api\/docs\/doc_s$/.test(String(url))) {
    const body = JSON.parse(String(init.body)) as { sheetPatch?: SheetWorkbookPatch; sheets?: SheetTab[] };
    const out = body.sheetPatch ? applySheetWorkbookPatch(state.doc!.sheets ?? [], body.sheetPatch) : { ok: true as const, sheets: body.sheets! };
    if (!out.ok) return new Response(JSON.stringify({ ok: false, code: "SHEET_CONFLICT", conflicts: out.conflicts, doc: state.doc }), { status: 409 });
    state.updates.push(out.sheets);
    state.doc = { ...state.doc!, sheets: out.sheets };
    return new Response(JSON.stringify({ ok: true, doc: state.doc }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (String(url).includes("/versions")) return new Response(JSON.stringify({ ok: true, versions: [{ id: "ver_head" }] }), { status: 200, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ ok: true, review: { id: "rev1", status: "partial" } }), { status: 200, headers: { "content-type": "application/json" } });
});
vi.stubGlobal("fetch", fetchMock);

const { SheetEditor } = await import("../SheetEditor");

let host: HTMLDivElement;
let root: Root;

function makeDoc(rows: string[][], over: Partial<SheetTab> = {}): DocItem {
  return {
    id: "doc_s", title: "经营表", kind: "sheet", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: 1,
    sheets: [{ id: "s1", title: "销售", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: rows.map((r) => r.map((raw) => ({ raw }))), ...over }],
  } as unknown as DocItem;
}

function render() {
  act(() => root.render(<SheetEditor doc={state.doc!} />));
}
const rerender = render;
/** lets the base-carrying save reach the fake server and its answer come back */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  });
const sink = () => host.querySelector<HTMLTextAreaElement>("[data-sheet-input-sink]")!;
const raw = (r: number, c: number, sheet = 0) => state.doc!.sheets![sheet]!.rows[r]?.[c]?.raw ?? "";
const key = (el: Element, k: string, o: KeyboardEventInit & { keyCode?: number } = {}) =>
  act(() => {
    const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o });
    if (o.keyCode !== undefined) Object.defineProperty(ev, "keyCode", { value: o.keyCode });
    el.dispatchEvent(ev);
  });
const type = (el: HTMLTextAreaElement | HTMLInputElement, value: string) =>
  act(() => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const button = (label: string | RegExp) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => (typeof label === "string" ? b.textContent?.includes(label) || b.title === label || b.getAttribute("aria-label") === label : label.test(b.textContent ?? "") || label.test(b.title)))!;

beforeEach(() => {
  state.reviews = [];
  state.updates = [];
  state.sent = [];
  fetchMock.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("SheetEditor · direct typing (IME-safe) and commit", () => {
  it("Chinese IME composition into the selected cell keeps every character; Enter during composition does not commit", async () => {
    state.doc = makeDoc([["", ""], ["", ""]]);
    render();
    const s = sink();
    act(() => s.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })));
    type(s, "zhong");
    key(s, "Enter", { isComposing: true, keyCode: 229 });
    await settle();
    expect(state.updates).toHaveLength(0);
    type(s, "中文");
    act(() => s.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" })));
    key(s, "Enter");
    await settle();
    expect(raw(0, 0)).toBe("中文");
    rerender();
    // selection moved down: the formula bar shows A2
    expect(host.querySelector<HTMLInputElement>('[aria-label="名称框"]')!.value).toBe("A2");
  });

  it("plain typing starts the edit with the first character; formulas evaluate through the shared engine", async () => {
    state.doc = makeDoc([["2", "3"], ["", ""]]);
    render();
    key(sink(), "ArrowDown");
    type(sink(), "=");
    type(sink(), "=A1*B1+XLOOKUP(3,A1:B1,A1:B1)");
    key(sink(), "Enter");
    await settle();
    expect(raw(1, 0)).toBe("=A1*B1+XLOOKUP(3,A1:B1,A1:B1)");
    rerender();
    key(sink(), "ArrowUp");
    expect(host.querySelector<HTMLInputElement>('[aria-label="编辑栏"]')!.value).toBe("=A1*B1+XLOOKUP(3,A1:B1,A1:B1)");
  });
});

describe("SheetEditor · undo / redo", () => {
  it("⌘Z undoes exactly one action and ⇧⌘Z redoes it, across re-renders (and server echoes)", async () => {
    state.doc = makeDoc([["a"]]);
    render();
    type(sink(), "x");
    key(sink(), "Enter");
    await settle();
    rerender();
    key(sink(), "ArrowUp");
    type(sink(), "y");
    key(sink(), "Tab");
    await settle();
    rerender();
    expect(raw(0, 0)).toBe("y");
    key(sink(), "z", { metaKey: true });
    await settle();
    rerender();
    expect(raw(0, 0)).toBe("x");
    key(sink(), "z", { metaKey: true });
    await settle();
    rerender();
    expect(raw(0, 0)).toBe("a");
    key(sink(), "z", { metaKey: true, shiftKey: true });
    await settle();
    rerender();
    expect(raw(0, 0)).toBe("x");
  });
});

describe("SheetEditor · formula bar, inspector, tabs", () => {
  it("formula bar edits commit to the active cell", async () => {
    state.doc = makeDoc([["1"]]);
    render();
    const bar = host.querySelector<HTMLInputElement>('[aria-label="编辑栏"]')!;
    act(() => bar.focus());
    type(bar, "=SUM(1,2)");
    key(bar, "Enter");
    await settle();
    expect(raw(0, 0)).toBe("=SUM(1,2)");
  });

  it("the inspector writes token colours (never hex) and legacy hex colours are migrated on load", async () => {
    state.doc = makeDoc([["a"]]);
    (state.doc.sheets![0]!.rows[0]![0] as unknown as Record<string, unknown>).textColor = "#1A73E8";
    render();
    act(() => button("格式面板（颜色、条件格式、图表、结构）").click());
    expect(host.querySelector('[aria-label="格式面板"]')).toBeTruthy();
    act(() => button("风险").click());
    await settle();
    const cell = state.doc!.sheets![0]!.rows[0]![0]!;
    expect(cell.textColor).toBe("status-danger");
    expect(JSON.stringify(state.updates)).not.toMatch(/#[0-9a-f]{6}/i);
  });

  it("bottom tabs add, switch and rename sheets", async () => {
    state.doc = makeDoc([["a"]]);
    render();
    act(() => button("新建工作表").click());
    await settle();
    rerender();
    expect(state.doc!.sheets!.map((s) => s.title)).toEqual(["销售", "Sheet2"]);
    const tab2 = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Sheet2")!;
    act(() => tab2.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const input = host.querySelector<HTMLInputElement>('[aria-label="重命名工作表"]')!;
    type(input, "参数");
    key(input, "Enter");
    await settle();
    expect(state.doc!.sheets![1]!.title).toBe("参数");
  });
});

describe("SheetEditor · ghost diff", () => {
  it("marks AI-changed cells, shows old → new on hover and reverts a whole column in one batch call", async () => {
    state.doc = makeDoc([["地区", "金额"], ["华东", "110"], ["华南", "210"]]);
    const h = (i: number, range: string, before: string, after: string) => ({
      id: `rev1:${i}`, index: i, anchor: { kind: "cells", sheetId: "s1", range }, op: "replace", before, after, oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending",
    });
    state.reviews = [{ id: "rev1", docId: "doc_s", kind: "sheet", status: "pending", botName: "表格 Bot", summary: "调价", createdAt: 1, hunks: [h(0, "B2", "100", "110"), h(1, "B3", "200", "210")] } as unknown as ReviewDiffItem];
    render();
    const marker = host.querySelector<HTMLElement>('[data-ghost-cell="B2"]')!;
    expect(marker).toBeTruthy();
    expect(host.querySelector('[data-ghost-cell="B3"]')).toBeTruthy();
    act(() => marker.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    act(() => marker.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false })));
    const card = document.querySelector<HTMLElement>("[data-ghost-card]")!;
    expect(card.textContent).toContain("100");
    expect(card.textContent).toContain("110");
    await act(async () => {
      [...card.querySelectorAll("button")].find((b) => b.textContent?.includes("还原整列"))!.click();
    });
    const call = fetchMock.mock.calls.find(([u]) => String(u).includes("/hunks-batch"))!;
    expect(String(call[0])).toContain("/api/reviews/rev1/hunks-batch");
    expect(JSON.parse(String(call[1]!.body))).toEqual({ hunkIds: ["rev1:0", "rev1:1"], decision: "reject" });
  });
});

describe("SheetEditor · AI selection capsule", () => {
  it("sends the selected range as a structured cells capsule (label, anchor, base version)", async () => {
    state.doc = makeDoc([["地区", "金额"], ["华东", "100"]]);
    render();
    await act(async () => {
      await Promise.resolve();
    });
    key(sink(), "ArrowRight", { shiftKey: true });
    key(sink(), "ArrowDown", { shiftKey: true });
    await act(async () => {
      button("把所选区域发给 AI").click();
      await Promise.resolve();
    });
    expect(state.sent).toHaveLength(1);
    const capsule = state.sent[0]!.opts.contextCapsule as { targetKind: string; selectionLabel: string; editor: { anchor: unknown; baseVersionId: string | null; editorKind: string } };
    expect(capsule).toMatchObject({ targetKind: "sheet", selectionLabel: "销售!A1:B2" });
    expect(capsule.editor).toMatchObject({ editorKind: "sheet", anchor: { kind: "cells", sheetId: "s1", range: "A1:B2" }, baseVersionId: "ver_head" });
    expect(state.sent[0]!.text).toContain("A1:B2");
  });
});

describe("SheetEditor · 100k rows", () => {
  it("mounts a 100k-row workbook quickly with a virtual scroll extent for every row", () => {
    const rows = Array.from({ length: 100_000 }, (_, r) => [String(r), r ? `=A${r + 1}*2` : "x"]);
    state.doc = makeDoc(rows);
    const t0 = performance.now();
    render();
    const ms = performance.now() - t0;
    const grid = host.querySelector<HTMLElement>("[data-sheet-grid]")!;
    const extent = grid.firstElementChild as HTMLElement;
    expect(parseFloat(extent.style.height)).toBeGreaterThan(100_000 * 28);
    expect(ms).toBeLessThan(3000);
  });
});

describe("SheetEditor · saves carry their base (6.2 收口 #3)", () => {
  it("sends a one-cell patch, and another device's edit of a different cell is kept on the server and shown here", async () => {
    state.doc = makeDoc([["a", "b"], ["1", "2"]]);
    const opened = state.doc;
    render();
    // the phone edits B2 on the server after the desktop opened the same version
    state.doc = { ...state.doc, sheets: [{ ...opened.sheets![0]!, rows: [opened.sheets![0]!.rows[0]!, [{ raw: "1" }, { raw: "手机" }]] }] };
    type(sink(), "桌面");
    key(sink(), "Enter");
    await settle();
    const patch = JSON.parse(String(fetchMock.mock.calls.find(([, i]) => i?.method === "PATCH")![1]!.body)) as { sheetPatch: SheetWorkbookPatch; sheets?: unknown };
    expect(patch.sheets).toBeUndefined();
    expect(patch.sheetPatch.cells).toEqual([{ sheetId: "s1", r: 0, c: 0, before: { raw: "a" }, after: { raw: "桌面" } }]);
    expect([raw(0, 0), raw(1, 1)]).toEqual(["桌面", "手机"]);
    // the merged workbook is what the desktop now shows
    rerender();
    key(sink(), "ArrowRight"); // Enter moved to A2
    expect(host.querySelector<HTMLInputElement>('[aria-label="名称框"]')!.value).toBe("B2");
    expect(host.querySelector<HTMLInputElement>('[aria-label="编辑栏"]')!.value).toBe("手机");
  });
});
