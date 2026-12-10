import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SheetTab } from "@3pace/shared";
import { ghostBeforeDisplay, type GhostCell } from "./ghostDiff.ts";

/**
 * Astra REJECT round 3 · #4: the ghost diff's "old value" is what the cell would show with the OLD raw put back into
 * the target cell — evaluated in an isolated engine — not the old formula evaluated somewhere else.
 */
const tab = (id: string, title: string, grid: string[][]): SheetTab => ({ id, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const ghost = (r: number, c: number, before: string, after: string, sheetId = "s1"): GhostCell => ({ reviewId: "rv", hunkId: "h", sheetId, r, c, before, after, botName: "AI" });

describe("ghostBeforeDisplay", () => {
  it("an old formula that would reference its own cell shows #CIRCULAR! (not the value computed elsewhere)", () => {
    // now: A1 = 5 (AI wrote it), B1 = A1 + 1 → 6. Before the AI: A1 = B1 * 2 — a cycle once put back into A1.
    const sheets = [tab("s1", "表一", [["5", "=A1+1"]])];
    const g = ghost(0, 0, "=B1*2", "5");
    expect(ghostBeforeDisplay(sheets, g)).toBe("#CIRCULAR!");
  });

  it("cross dependencies: the old formula reads cells that themselves depend on the target cell", () => {
    // now: A1 = 100, B1 = A1 / 10 → 10, C1 = 2. Before: A1 = C1 + 1 → 3, and B1 would then be 0.3 (not used here)
    const sheets = [tab("s1", "表一", [["100", "=A1/10", "2"]])];
    expect(ghostBeforeDisplay(sheets, ghost(0, 0, "=C1+1", "100"))).toBe("3");
    // before refers to B1 which depends on A1: with A1 = B1 + 1 there is a cycle
    expect(ghostBeforeDisplay(sheets, ghost(0, 0, "=B1+1", "100"))).toBe("#CIRCULAR!");
  });

  it("cross-sheet old formula sees the other sheet's values; constants and empty stay as they were", () => {
    const sheets = [tab("s1", "表一", [["7", "x"]]), tab("s2", "表二", [["=表一!A1*3"]])];
    // before on sheet 2: = 表一!B1 & "!" — the target is on 表二
    expect(ghostBeforeDisplay(sheets, ghost(0, 0, "=表一!A1+1", "=表一!A1*3", "s2"))).toBe("8");
    expect(ghostBeforeDisplay(sheets, ghost(0, 1, "原值", "x"))).toBe("原值");
    expect(ghostBeforeDisplay(sheets, ghost(0, 1, "", "x"))).toBe("");
  });

  it("never mutates the live workbook", () => {
    const sheets = [tab("s1", "表一", [["5", "=A1+1"]])];
    const copy = JSON.stringify(sheets);
    ghostBeforeDisplay(sheets, ghost(0, 0, "=B1*2", "5"));
    expect(JSON.stringify(sheets)).toBe(copy);
  });

  it("SheetEditor's hover card uses the isolated substitution (not engine.evaluateFormula of the old raw)", () => {
    const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../SheetEditor.tsx"), "utf8");
    expect(src).toMatch(/ghostBeforeDisplay\(/);
    expect(src).not.toMatch(/evaluateFormula\(tab\.id, raw\)/);
  });
});
