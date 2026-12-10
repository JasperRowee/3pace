import { describe, expect, it } from "vitest";
import type { SheetTab } from "../../models.ts";
import { applySheetWorkbookPatch, buildSheetSave, diffSheetWorkbook, sameSheetWorkbook, sheetWorkbookFingerprint, validateSheetWorkbookPatch } from "./patch.ts";

/**
 * 6.2 收口 · #3 workbook saves carry their base: a save is a per-cell patch (each change names the value it was made
 * from), so two devices editing different cells from the same version never overwrite each other.
 */
const tab = (id: string, title: string, grid: string[][]): SheetTab => ({ id, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const base = (): SheetTab[] => [tab("s1", "数据", [["a", "b"], ["1", "2"]]), tab("s2", "汇总", [["=SUM(数据!A2:B2)"]])];
const raw = (tabs: SheetTab[], id: string, r: number, c: number) => tabs.find((t) => t.id === id)?.rows[r]?.[c]?.raw ?? "";

describe("diffSheetWorkbook / applySheetWorkbookPatch", () => {
  it("a cell edit becomes one change with its base value", () => {
    const next = base();
    next[0]!.rows[1]![1] = { raw: "20" };
    const p = diffSheetWorkbook(base(), next);
    expect(p.cells).toEqual([{ sheetId: "s1", r: 1, c: 1, before: { raw: "2" }, after: { raw: "20" } }]);
    expect(p.tabs).toEqual([]);
  });

  it("two patches from the same base on different cells both apply, in either order", () => {
    const a = base();
    a[0]!.rows[1]![0] = { raw: "10" };
    const b = base();
    b[0]!.rows[2] = [{ raw: "" }, { raw: "新行" }];
    const pa = diffSheetWorkbook(base(), a);
    const pb = diffSheetWorkbook(base(), b);
    for (const [x, y] of [[pa, pb], [pb, pa]] as const) {
      const one = applySheetWorkbookPatch(base(), x);
      expect(one.ok).toBe(true);
      if (!one.ok) return;
      const two = applySheetWorkbookPatch(one.sheets, y);
      expect(two.ok).toBe(true);
      if (!two.ok) return;
      expect([raw(two.sheets, "s1", 1, 0), raw(two.sheets, "s1", 2, 1), raw(two.sheets, "s1", 1, 1)]).toEqual(["10", "新行", "2"]);
    }
  });

  it("the same cell changed differently is a conflict naming the cell; nothing is applied", () => {
    const a = base();
    a[0]!.rows[1]![1] = { raw: "A" };
    const b = base();
    b[0]!.rows[1]![1] = { raw: "B" };
    b[0]!.rows[0]![0] = { raw: "other" };
    const one = applySheetWorkbookPatch(base(), diffSheetWorkbook(base(), a));
    if (!one.ok) throw new Error("first patch must apply");
    const two = applySheetWorkbookPatch(one.sheets, diffSheetWorkbook(base(), b));
    expect(two).toMatchObject({ ok: false, conflicts: ["数据!B2"] });
  });

  it("re-applying an already applied patch is a no-op (idempotent retry)", () => {
    const a = base();
    a[0]!.rows[1]![1] = { raw: "A" };
    const p = diffSheetWorkbook(base(), a);
    const one = applySheetWorkbookPatch(base(), p);
    if (!one.ok) throw new Error("apply");
    const again = applySheetWorkbookPatch(one.sheets, p);
    expect(again.ok && sheetWorkbookFingerprint(again.sheets)).toBe(sheetWorkbookFingerprint(one.sheets));
  });

  it("tab add / rename / delete travel as tab changes and merge with another device's cell edits", () => {
    const a = base();
    a.push(tab("s3", "新表", [["x"]]));
    a[1]!.title = "总计";
    const b = base();
    b[0]!.rows[0]![0] = { raw: "改A1" };
    const one = applySheetWorkbookPatch(base(), diffSheetWorkbook(base(), b));
    if (!one.ok) throw new Error("apply");
    const two = applySheetWorkbookPatch(one.sheets, diffSheetWorkbook(base(), a));
    expect(two.ok).toBe(true);
    if (!two.ok) return;
    expect(two.sheets.map((t) => t.title)).toEqual(["数据", "总计", "新表"]);
    expect(raw(two.sheets, "s1", 0, 0)).toBe("改A1");
    const del = base().slice(0, 1);
    const three = applySheetWorkbookPatch(two.sheets, diffSheetWorkbook(base(), del));
    expect(three).toMatchObject({ ok: false }); // s2 was renamed meanwhile: deleting it from the old base conflicts
  });

  it("fingerprints ignore key order but see every cell", () => {
    const x = base();
    const y = base().map((t) => ({ rows: t.rows, colWidths: t.colWidths, frozenCols: t.frozenCols, frozenRows: t.frozenRows, title: t.title, id: t.id }));
    expect(sheetWorkbookFingerprint(x)).toBe(sheetWorkbookFingerprint(y as SheetTab[]));
    x[0]!.rows[1]![1] = { raw: "3" };
    expect(sheetWorkbookFingerprint(x)).not.toBe(sheetWorkbookFingerprint(y as SheetTab[]));
  });

  it("validateSheetWorkbookPatch rejects malformed input", () => {
    expect(validateSheetWorkbookPatch({ v: 1, cells: [], tabs: [] })).toBe(true);
    expect(validateSheetWorkbookPatch({ v: 1, cells: [{ sheetId: "s1", r: -1, c: 0, before: null, after: { raw: "x" } }], tabs: [] })).toBe(false);
    expect(validateSheetWorkbookPatch({ v: 1, cells: [{ sheetId: "s1", r: 0, c: 0, before: null, after: { raw: 5 } }], tabs: [] })).toBe(false);
    expect(validateSheetWorkbookPatch({ v: 2, cells: [], tabs: [] })).toBe(false);
    expect(validateSheetWorkbookPatch(null)).toBe(false);
  });

  it("buildSheetSave sends a patch, and falls back to a full workbook + base fingerprint for huge structural edits", () => {
    const next = base();
    next[0]!.rows[1]![1] = { raw: "9" };
    expect(buildSheetSave(base(), next)).toEqual({ sheetPatch: diffSheetWorkbook(base(), next) });
    const big = base();
    big[0]!.rows = Array.from({ length: 30_000 }, (_, i) => [{ raw: String(i) }, { raw: String(i * 2) }]);
    const save = buildSheetSave(base(), big, { maxCells: 1000 });
    expect(save).toEqual({ sheets: big, baseSheetsFingerprint: sheetWorkbookFingerprint(base()) });
  });
});

describe("client rebase helpers", () => {
  it("sameSheetWorkbook compares content, not references", () => {
    expect(sameSheetWorkbook(base(), base())).toBe(true);
    const x = base();
    x[0]!.rows[1]![1] = { raw: "2", bold: true };
    expect(sameSheetWorkbook(base(), x)).toBe(false);
    const y = base();
    y[0]!.rows[5] = [{ raw: "" }];
    expect(sameSheetWorkbook(base(), y)).toBe(true); // empty cells are not content
  });

  it("force: my pending cells win, cells I did not touch keep the other device's values", () => {
    const server = base();
    server[0]!.rows[1]![0] = { raw: "他改A2" };
    server[0]!.rows[1]![1] = { raw: "他改B2" };
    const mine = base();
    mine[0]!.rows[1]![1] = { raw: "我改B2" };
    const out = applySheetWorkbookPatch(server, diffSheetWorkbook(base(), mine), { force: true });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect([raw(out.sheets, "s1", 1, 0), raw(out.sheets, "s1", 1, 1)]).toEqual(["他改A2", "我改B2"]);
    expect(raw(server, "s1", 1, 1)).toBe("他改B2"); // input untouched
  });
});
