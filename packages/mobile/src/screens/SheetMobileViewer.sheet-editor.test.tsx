// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem, SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../api.ts";
import { SheetMobileViewer } from "./SheetMobileViewer.tsx";

/**
 * Track 2 · mobile sheet viewer reuses the shared formula engine (cross-sheet refs, XLOOKUP, formats) and virtual
 * scrolling (only the visible window of a 100k-row sheet is in the DOM); edits go through the shared atomic ops.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// edits are saved as base-carrying patches (6.2 收口 #3)
const saveSheet = vi.fn(async (..._a: unknown[]) => ({ ok: true, sheets: null }));
const api = new Proxy({ baseUrl: "http://127.0.0.1:19300", saveSheet } as Record<string, unknown>, {
  get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve({ ok: true })),
}) as unknown as MobileApiClient;

const tab = (id: string, title: string, rows: string[][], over: Partial<SheetTab> = {}): SheetTab => ({
  id, title, frozenRows: 1, frozenCols: 1, colWidths: {}, rows: rows.map((r) => r.map((raw) => ({ raw }))), ...over,
});
const doc = (sheets: SheetTab[]): DocItem =>
  ({ id: "doc_m", title: "移动表", kind: "sheet", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: 1, sheets }) as unknown as DocItem;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  saveSheet.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function mount(d: DocItem, saved: SheetTab[][] = []) {
  act(() =>
    root.render(<SheetMobileViewer doc={d} api={api} currentUserId="u_me" onSaveSheetsLocal={(_id, s) => saved.push(s)} onBack={() => {}} />),
  );
}
const cellText = (a1: string) => host.querySelector<HTMLElement>(`[data-cell="${a1}"]`)?.textContent ?? null;

describe("SheetMobileViewer · shared engine", () => {
  it("evaluates cross-sheet references, lookups and display formats like desktop", () => {
    mount(
      doc([
        tab("s1", "销售", [["地区", "金额", "税"], ["华东", "100", "=B2*参数!B1"], ["华南", "=XLOOKUP(\"华东\",A2:A2,B2:B2)*2", ""]], {}),
        tab("s2", "参数", [["税率", "0.1"]]),
      ]),
    );
    expect(cellText("C2")).toBe("10");
    expect(cellText("B3")).toBe("200");
  });
});

describe("SheetMobileViewer · virtual scrolling", () => {
  it("renders only the visible window of a 100k-row sheet and follows the scroll position", () => {
    const rows = Array.from({ length: 100_000 }, (_, r) => [`R${r + 1}`, String(r)]);
    mount(doc([tab("s1", "大表", rows)]));
    const rendered = host.querySelectorAll("[data-row]");
    expect(rendered.length).toBeGreaterThan(5);
    expect(rendered.length).toBeLessThan(120);
    const scroller = host.querySelector<HTMLElement>("[data-sheet-scroll]")!;
    act(() => {
      scroller.scrollTop = 44 * 50_000;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(cellText("A50001")).toBe("R50001");
    expect(host.querySelectorAll("[data-row]").length).toBeLessThan(120);
  });
});

describe("SheetMobileViewer · atomic edits", () => {
  it("commits through the shared ops (persisted + local) and rejects a broken formula without writing", async () => {
    const saved: SheetTab[][] = [];
    mount(doc([tab("s1", "S", [["a", "1"], ["b", "2"]])]), saved);
    act(() => host.querySelector<HTMLElement>('[data-cell="B2"]')!.click());
    const input = host.querySelector<HTMLInputElement>('[aria-label="编辑单元格"]')!;
    const setValue = (v: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    setValue("=SUM(B1:");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(saveSheet).not.toHaveBeenCalled();
    expect(host.textContent).toContain("公式");
    setValue("=SUM(B1:B1)*5");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(saveSheet).toHaveBeenCalledTimes(1);
    const save = saveSheet.mock.calls[0]![1] as { sheetPatch: { cells: Array<{ r: number; c: number; after: { raw: string } }> } };
    expect(save.sheetPatch.cells).toMatchObject([{ r: 1, c: 1, after: { raw: "=SUM(B1:B1)*5" } }]);
    expect(saved.at(-1)![0]!.rows[1]![1]!.raw).toBe("=SUM(B1:B1)*5");
    expect(cellText("B2")).toBe("5");
  });

  it("an IME Enter (composition) does not commit", async () => {
    mount(doc([tab("s1", "S", [["a"]])]));
    act(() => host.querySelector<HTMLElement>('[data-cell="A1"]')!.click());
    const input = host.querySelector<HTMLInputElement>('[aria-label="编辑单元格"]')!;
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
    });
    expect(saveSheet).not.toHaveBeenCalled();
  });
});
