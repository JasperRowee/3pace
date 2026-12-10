import { describe, expect, it } from "vitest";
import type { ReviewDiffItem, SheetTab } from "@3pace/shared";
import { Axis, mergeIndex } from "./geometry.ts";
import { SheetHistory } from "./history.ts";
import { keyToGridAction } from "./keymap.ts";
import { ghostCellsFor, hunkIdsForGroup } from "./ghostDiff.ts";
import { buildSheetCapsule } from "./sheetCapsule.ts";

const tab = (rows: string[][], over: Partial<SheetTab> = {}): SheetTab => ({
  id: "s1", title: "销售 Q1", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: rows.map((r) => r.map((raw) => ({ raw }))), ...over,
});

describe("Axis · virtual geometry (100k rows, custom sizes, hidden)", () => {
  it("offsets / indexAt / visible window are O(log n) and consistent", () => {
    const ax = new Axis({ count: 100_000, defaultSize: 30, sizes: { 2: 60, 10: 10 }, hidden: [5] });
    expect(ax.offset(0)).toBe(0);
    expect(ax.offset(3)).toBe(30 * 2 + 60);
    expect(ax.size(5)).toBe(0);
    expect(ax.offset(6)).toBe(ax.offset(5));
    expect(ax.total()).toBe(100_000 * 30 + 30 - 20 - 30);
    for (const px of [0, 29, 30, 89, 90, 119, 120, 1_234_567, ax.total() - 1]) {
      const i = ax.indexAt(px);
      expect(ax.offset(i)).toBeLessThanOrEqual(px);
      expect(ax.offset(i) + ax.size(i)).toBeGreaterThan(px);
    }
    expect(ax.indexAt(-5)).toBe(0);
    expect(ax.indexAt(1e12)).toBe(99_999);
    const t0 = performance.now();
    for (let i = 0; i < 20_000; i++) ax.visibleRange((i * 997) % ax.total(), 800);
    expect(performance.now() - t0).toBeLessThan(500);
    const win = ax.visibleRange(ax.offset(50_000), 600);
    expect(win.from).toBe(50_000);
    expect(win.to).toBeGreaterThanOrEqual(50_019);
  });

  it("merge index maps every covered cell to its anchor rect", () => {
    const m = mergeIndex([{ range: "B2:C3" }, { range: "bogus" }]);
    expect(m.at(1, 1)).toEqual({ r1: 1, c1: 1, r2: 2, c2: 2 });
    expect(m.at(2, 2)).toEqual({ r1: 1, c1: 1, r2: 2, c2: 2 });
    expect(m.at(0, 0)).toBeNull();
  });
});

describe("SheetHistory · op-based undo (one entry per action, exact inverse)", () => {
  it("undo / redo restore exactly, including structural ops, and a new action clears redo", () => {
    const h = new SheetHistory(50);
    const s0 = [tab([["a", "1"], ["b", "2"]])];
    const s1 = h.apply(s0, [{ op: "set_cells", sheet: { id: "s1" }, range: "B1:B2", values: [["10"], ["20"]] }], "编辑")!;
    const s2 = h.apply(s1, [{ op: "insert_rows", sheet: { id: "s1" }, at: 0, count: 1 }], "插入行")!;
    expect(s2[0]!.rows.length).toBe(3);
    const u1 = h.undo(s2)!;
    expect(JSON.stringify(u1)).toBe(JSON.stringify(s1));
    const u2 = h.undo(u1)!;
    expect(u2[0]!.rows.map((r) => r.map((c) => c.raw))).toEqual([["a", "1"], ["b", "2"]]);
    expect(h.canUndo).toBe(false);
    const r1 = h.redo(u2)!;
    expect(JSON.stringify(r1)).toBe(JSON.stringify(s1));
    h.apply(r1, [{ op: "set_cells", sheet: { id: "s1" }, range: "A1", values: [["z"]] }], "x");
    expect(h.canRedo).toBe(false);
  });

  it("a rejected op leaves state and stacks untouched; the stack is capped", () => {
    const h = new SheetHistory(3);
    const s0 = [tab([["a"]])];
    expect(h.apply(s0, [{ op: "set_cells", sheet: { id: "nope" }, range: "A1", values: [["x"]] }], "bad")).toBeNull();
    expect(h.canUndo).toBe(false);
    let s = s0;
    for (let i = 0; i < 5; i++) s = h.apply(s, [{ op: "set_cells", sheet: { id: "s1" }, range: "A1", values: [[String(i)]] }], `e${i}`)!;
    let undos = 0;
    while (h.canUndo) {
      s = h.undo(s)!;
      undos++;
    }
    expect(undos).toBe(3);
    expect(s[0]!.rows[0]![0]!.raw).toBe("1");
  });
});

describe("keyToGridAction · IME-safe keymap", () => {
  const k = (key: string, o: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing: boolean; keyCode: number }> = {}) => ({
    key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: 0, ...o,
  });

  it("never claims keys while an IME composes (isComposing / keyCode 229), in any mode", () => {
    for (const mode of ["nav", "edit"] as const) {
      expect(keyToGridAction(k("Enter", { isComposing: true }), mode)).toBeNull();
      expect(keyToGridAction(k("Process", { keyCode: 229 }), mode)).toBeNull();
      expect(keyToGridAction(k("ArrowDown", { keyCode: 229 }), mode)).toBeNull();
    }
  });

  it("printable characters are left to the input sink (no preventDefault path) so the first character is never lost", () => {
    expect(keyToGridAction(k("a"), "nav")).toBeNull();
    expect(keyToGridAction(k("中"), "nav")).toBeNull();
    expect(keyToGridAction(k("="), "nav")).toBeNull();
  });

  it("navigation, editing and shortcuts", () => {
    expect(keyToGridAction(k("ArrowRight", { shiftKey: true }), "nav")).toEqual({ type: "move", dr: 0, dc: 1, extend: true, jump: false });
    expect(keyToGridAction(k("ArrowDown", { metaKey: true }), "nav")).toEqual({ type: "move", dr: 1, dc: 0, extend: false, jump: true });
    expect(keyToGridAction(k("Enter"), "nav")).toEqual({ type: "edit" });
    expect(keyToGridAction(k("F2"), "nav")).toEqual({ type: "edit" });
    expect(keyToGridAction(k("Backspace"), "nav")).toEqual({ type: "clear" });
    expect(keyToGridAction(k("z", { metaKey: true }), "nav")).toEqual({ type: "undo" });
    expect(keyToGridAction(k("z", { metaKey: true, shiftKey: true }), "nav")).toEqual({ type: "redo" });
    expect(keyToGridAction(k("y", { ctrlKey: true }), "nav")).toEqual({ type: "redo" });
    expect(keyToGridAction(k("b", { metaKey: true }), "nav")).toEqual({ type: "style", patch: "bold" });
    expect(keyToGridAction(k("Enter"), "edit")).toEqual({ type: "commit", dr: 1, dc: 0 });
    expect(keyToGridAction(k("Enter", { shiftKey: true }), "edit")).toEqual({ type: "commit", dr: -1, dc: 0 });
    expect(keyToGridAction(k("Tab"), "edit")).toEqual({ type: "commit", dr: 0, dc: 1 });
    expect(keyToGridAction(k("Enter", { altKey: true }), "edit")).toBeNull();
    expect(keyToGridAction(k("Escape"), "edit")).toEqual({ type: "cancel" });
    expect(keyToGridAction(k("ArrowLeft"), "edit")).toBeNull();
    // in edit mode ⌘Z belongs to the text field
    expect(keyToGridAction(k("z", { metaKey: true }), "edit")).toBeNull();
  });
});

describe("ghost diff · cell badges and column / region groups", () => {
  const review = (over: Partial<ReviewDiffItem> = {}): ReviewDiffItem =>
    ({
      id: "rev1", docId: "d1", kind: "sheet", status: "pending", botName: "Bot", summary: "s", createdAt: 1,
      hunks: [
        { id: "rev1:0", index: 0, anchor: { kind: "cells", sheetId: "s1", range: "B2" }, op: "replace", before: "1", after: "2", oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" },
        { id: "rev1:1", index: 1, anchor: { kind: "cells", sheetId: "s1", range: "B3" }, op: "replace", before: "", after: "=B2*2", oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" },
        { id: "rev1:2", index: 2, anchor: { kind: "cells", sheetId: "s1", range: "C2" }, op: "replace", before: "x", after: "y", oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" },
        { id: "rev1:3", index: 3, anchor: { kind: "cells", sheetId: "s1", range: "E9" }, op: "replace", before: "", after: "z", oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" },
        { id: "rev1:4", index: 4, anchor: { kind: "cells", sheetId: "s2", range: "A1" }, op: "replace", before: "", after: "q", oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" },
        { id: "rev1:5", index: 5, anchor: { kind: "cells", sheetId: "s1", range: "B4" }, op: "replace", before: "", after: "done", oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "rejected" },
      ],
      ...over,
    }) as unknown as ReviewDiffItem;

  it("maps pending cell hunks of this doc + sheet only", () => {
    const cells = ghostCellsFor([review(), review({ id: "rev_other", docId: "d2" }), review({ id: "rev_done", status: "accepted" })], "d1", "s1");
    expect([...cells.keys()].sort()).toEqual(["1:1", "1:2", "2:1", "8:4"]);
    expect(cells.get("2:1")).toMatchObject({ reviewId: "rev1", hunkId: "rev1:1", before: "", after: "=B2*2" });
  });

  it("groups by column and by connected region", () => {
    const cells = ghostCellsFor([review()], "d1", "s1");
    expect(hunkIdsForGroup(cells, cells.get("1:1")!, "column").sort()).toEqual(["rev1:0", "rev1:1"]);
    expect(hunkIdsForGroup(cells, cells.get("1:1")!, "region").sort()).toEqual(["rev1:0", "rev1:1", "rev1:2"]);
    expect(hunkIdsForGroup(cells, cells.get("8:4")!, "region")).toEqual(["rev1:3"]);
  });
});

describe("buildSheetCapsule · EditorSelectionCapsule for a range", () => {
  it("carries the sheet-qualified label, cells anchor, base version and a structured excerpt", () => {
    const t = tab([["地区", "金额"], ["华东", "100"], ["华南", "=B2*2"]]);
    const cap = buildSheetCapsule({ docId: "d1", docTitle: "经营表", sheets: [t], sheetId: "s1", range: { r1: 0, c1: 0, r2: 2, c2: 1 }, headVersionId: "ver_1" });
    expect(cap).toMatchObject({
      v: 1, editorKind: "sheet", source: "doc", targetId: "d1", title: "经营表", baseVersionId: "ver_1",
      anchor: { kind: "cells", sheetId: "s1", range: "A1:B3" }, label: "'销售 Q1'!A1:B3",
    });
    expect(cap.excerpt).toContain("地区");
    expect(cap.excerpt).toContain("B3");
    expect(cap.excerpt.length).toBeLessThanOrEqual(4000);
  });
});
