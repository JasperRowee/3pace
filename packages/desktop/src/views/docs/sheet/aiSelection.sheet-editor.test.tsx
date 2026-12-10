// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem, SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "../../../state/appTypes";

/**
 * Astra REJECT round 2 · #3: the sheet selection is published as ONE structured capsule; both the side panel's plain
 * send and the toolbar quick send carry `contextCapsule` (legacy chip + `.editor`) AND `contextCapsules`, and no
 * cell content ever travels in the chat text (the server recomputes the excerpt after authorising the read).
 */
const SECRET = "机密-毛利-88%";
const state = {
  doc: null as DocItem | null,
  sent: [] as Array<{ threadId: string; text: string; opts: Record<string, unknown> }>,
};

vi.mock("../../../state/AppStateContext.tsx", () => {
  const base: Record<string, unknown> = {
    get snapshot() {
      return { ...EMPTY_SNAPSHOT, groups: [{ id: "g1", name: "协作群", threadId: "th_ai", memberBotIds: [], projectId: null }], bots: [], messagesByThread: {} };
    },
    theme: "light",
    docsAiThreadId: "th_ai",
    docsSelectionLabel: "销售!A1:B2",
    capsuleDetached: false,
    updateDocOptimistic: (_id: string, patch: { sheets: SheetTab[] }) => {
      state.doc = { ...state.doc!, sheets: patch.sheets };
      return Promise.resolve();
    },
    sendMessage: (threadId: string, text: string, opts: Record<string, unknown>) => {
      state.sent.push({ threadId, text, opts });
      return Promise.resolve();
    },
  };
  // stable no-op functions (a fresh function per access would re-run effects that depend on them forever)
  const noops = new Map<string, () => Promise<undefined>>();
  const proxy = new Proxy(base, {
    get: (t, k: string) => {
      if (k in t) return t[k];
      if (!noops.has(k)) noops.set(k, () => Promise.resolve(undefined));
      return noops.get(k);
    },
  });
  return { useAppState: () => proxy };
});
vi.mock("../../../lib/api.ts", () => ({ desktopApi: { subscribeEvents: () => () => {}, stopThread: async () => {} }, copyItemsToSystemClipboard: async () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string) => {
    if (String(url).includes("/versions")) return new Response(JSON.stringify({ ok: true, versions: [{ id: "ver_head" }] }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }),
);
Element.prototype.scrollIntoView = () => {};

const { SheetEditor } = await import("../SheetEditor");
const { DocsAiSidePanel } = await import("../DocsAiSidePanel");
const { getSheetSelection } = await import("./sheetSelection");

let host: HTMLDivElement;
let root: Root;
const doc = (): DocItem =>
  ({
    id: "doc_s", title: "经营表", kind: "sheet", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: 1,
    sheets: [{ id: "s1", title: "销售", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [["地区", "金额"], ["华东", SECRET]].map((r) => r.map((raw) => ({ raw }))) }],
  }) as unknown as DocItem;
const sink = () => host.querySelector<HTMLTextAreaElement>("[data-sheet-input-sink]")!;
const key = (el: Element, k: string, o: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
  });
const flush = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); });

beforeEach(() => {
  state.sent = [];
  state.doc = doc();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function selectA1B2() {
  act(() => root.render(<SheetEditor doc={state.doc!} />));
  await flush();
  key(sink(), "ArrowRight", { shiftKey: true });
  key(sink(), "ArrowDown", { shiftKey: true });
  await flush();
}

describe("sheet AI selection · one structured capsule", () => {
  it("the sheet editor publishes the selected range as a structured capsule", async () => {
    await selectA1B2();
    const cap = getSheetSelection("doc_s");
    expect(cap).toMatchObject({ editorKind: "sheet", targetId: "doc_s", anchor: { kind: "cells", sheetId: "s1", range: "A1:B2" }, baseVersionId: "ver_head" });
  });

  it("toolbar quick send: no cell content in the chat text, both capsule fields attached", async () => {
    await selectA1B2();
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.title === "把所选区域发给 AI" || b.getAttribute("aria-label") === "把所选区域发给 AI" || b.textContent?.includes("把所选区域发给 AI"))!.click();
      await Promise.resolve();
    });
    expect(state.sent).toHaveLength(1);
    const { text, opts } = state.sent[0]!;
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("华东");
    expect((opts.contextCapsule as { editor?: { anchor?: unknown } }).editor?.anchor).toMatchObject({ kind: "cells", range: "A1:B2" });
    expect(opts.contextCapsules).toEqual([expect.objectContaining({ editorKind: "sheet", anchor: { kind: "cells", sheetId: "s1", range: "A1:B2" } })]);
  });

  it("side panel plain send carries the published structured selection (not only a label)", async () => {
    await selectA1B2();
    act(() => root.render(<><SheetEditor doc={state.doc!} /><DocsAiSidePanel activeDoc={state.doc!} /></>));
    await flush();
    const ta = [...host.querySelectorAll("textarea")].find((t) => !t.hasAttribute("data-sheet-input-sink"))!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "帮我检查这块");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    key(ta, "Enter");
    await flush();
    expect(state.sent).toHaveLength(1);
    const { text, opts } = state.sent[0]!;
    expect(text).toBe("帮我检查这块");
    const legacy = opts.contextCapsule as { targetKind: string; editor?: { anchor?: unknown } };
    expect(legacy.targetKind).toBe("sheet");
    expect(legacy.editor?.anchor).toMatchObject({ kind: "cells", sheetId: "s1", range: "A1:B2" });
    expect(opts.contextCapsules).toEqual([expect.objectContaining({ editorKind: "sheet", anchor: { kind: "cells", sheetId: "s1", range: "A1:B2" } })]);
  });
});
