// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem, SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../api.ts";
import { SheetMobileViewer } from "./SheetMobileViewer.tsx";

/**
 * Astra REJECT round 2 · #4 mobile: wide sheets (> 40 columns) render a horizontal column window (first column
 * pinned), frozen data rows stay pinned under the column header while scrolling, and every cell is a ≥ 44 px target.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = new Proxy({ baseUrl: "http://127.0.0.1:19300" } as Record<string, unknown>, {
  get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve({ ok: true })),
}) as unknown as MobileApiClient;

const COLS = 120;
const wide = (rows: number, over: Partial<SheetTab> = {}): DocItem => {
  const grid = Array.from({ length: rows }, (_, r) => Array.from({ length: COLS }, (_, c) => (r === 0 ? `H${c}` : `v${r}_${c}`)));
  const tab: SheetTab = { id: "s1", title: "宽表", frozenRows: 1, frozenCols: 1, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))), ...over };
  return { id: "doc_w", title: "宽表", kind: "sheet", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: 1, sheets: [tab] } as unknown as DocItem;
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const mount = (d: DocItem) => act(() => root.render(<SheetMobileViewer doc={d} api={api} currentUserId="u_me" onSaveSheetsLocal={() => {}} onBack={() => {}} />));
const scroller = () => host.querySelector<HTMLElement>("[data-sheet-scroll]")!;
const scroll = (top: number, left: number) =>
  act(() => {
    const el = scroller();
    el.scrollTop = top;
    el.scrollLeft = left;
    el.dispatchEvent(new Event("scroll"));
  });
const cellsInRow = (row: number) => host.querySelectorAll(`[data-row="${row}"] [role="gridcell"]`);

describe("SheetMobileViewer · wide sheets", () => {
  it("renders a horizontal column window (< 40 cells per row) with column A pinned, and follows the horizontal scroll", () => {
    mount(wide(30));
    expect(cellsInRow(2).length).toBeGreaterThan(2);
    expect(cellsInRow(2).length).toBeLessThan(40);
    expect(host.querySelector('[data-cell="A2"]')).not.toBeNull();
    expect(host.querySelector('[data-cell="DM2"]')).toBeNull(); // column 117
    scroll(0, 108 * 110);
    expect(host.querySelector('[data-cell="DM2"]')?.textContent).toBe("v1_116");
    expect(host.querySelector('[data-cell="A2"]')).not.toBeNull(); // still pinned
    expect(cellsInRow(2).length).toBeLessThan(40);
    // header letters follow the same window
    expect([...host.querySelectorAll("[data-col-head]")].length).toBeLessThan(40);
  });

  it("a narrow sheet (≤ 40 columns) still renders every column", () => {
    const d = wide(5);
    d.sheets![0]!.rows = d.sheets![0]!.rows.map((r) => r.slice(0, 12));
    mount(d);
    expect(cellsInRow(2).length).toBe(12);
  });
});

describe("SheetMobileViewer · frozen rows and touch targets", () => {
  it("frozen data rows stay in the DOM, pinned under the header, after scrolling far down", () => {
    mount(wide(5000, { frozenRows: 1 }));
    scroll(44 * 3000, 0);
    const frozen = host.querySelector<HTMLElement>('[data-row="1"]');
    expect(frozen).not.toBeNull();
    expect(frozen!.closest("[data-frozen-rows]")).not.toBeNull();
    expect((host.querySelector("[data-frozen-rows]") as HTMLElement).style.position).toBe("sticky");
    expect(host.querySelector('[data-cell="A1"]')?.textContent).toBe("H0");
  });

  it("every row (and so every cell hit area) is at least 44 px tall", () => {
    mount(wide(10));
    for (const row of host.querySelectorAll<HTMLElement>("[data-row]")) expect(parseFloat(row.style.height)).toBeGreaterThanOrEqual(44);
  });
});
