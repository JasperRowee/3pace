import { describe, expect, it } from "vitest";
import { applyHunkDecisions, diffLines, diffSheetCells, splitLines } from "./diff.ts";
import type { SheetTab } from "../models.ts";

describe("diffLines", () => {
  it("returns no hunks for identical text", () => {
    expect(diffLines("a\nb\nc", "a\nb\nc")).toEqual([]);
  });

  it("detects a pure insert", () => {
    const hunks = diffLines("a\nc", "a\nb\nc", "r1");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({
      id: "r1:0",
      index: 0,
      op: "insert",
      before: "",
      after: "b",
      oldStart: 2,
      oldLines: 0,
      newStart: 2,
      newLines: 1,
      status: "pending",
    });
    expect(hunks[0]!.anchor).toMatchObject({ kind: "text", lineStart: 2, lineEnd: 2 });
  });

  it("detects a pure delete", () => {
    const [h] = diffLines("a\nb\nc", "a\nc");
    expect(h).toMatchObject({ op: "delete", before: "b", after: "", oldStart: 2, oldLines: 1, newLines: 0 });
  });

  it("detects a replace", () => {
    const [h] = diffLines("a\nb\nc", "a\nB\nc");
    expect(h).toMatchObject({ op: "replace", before: "b", after: "B", oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 });
  });

  it("merges adjacent changes into one hunk and keeps separated ones apart", () => {
    const merged = diffLines("a\nb\nc\nd", "a\nB\nC\nd");
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ before: "b\nc", after: "B\nC", oldLines: 2, newLines: 2 });
    const split = diffLines("a\nb\nc\nd\ne", "A\nb\nc\nd\nE");
    expect(split).toHaveLength(2);
    expect(split.map((h) => h.index)).toEqual([0, 1]);
  });

  it("text anchor offsets point into the after text", () => {
    const after = "line1\nNEW\nline3";
    const [h] = diffLines("line1\nline3", after);
    const anchor = h!.anchor as { kind: "text"; from: number; to: number };
    expect(after.slice(anchor.from, anchor.to)).toBe("NEW");
  });

  it("handles CRLF and missing trailing newline", () => {
    expect(splitLines("a\r\nb\r\n")).toEqual(["a", "b", ""]);
    expect(diffLines("a\r\nb", "a\nb")).toEqual([]);
    const hunks = diffLines("a\nb", "a\nb\n");
    expect(hunks).toHaveLength(1);
    expect(applyHunkDecisions("a\nb\n", hunks, hunks.map((h) => h.id))).toBe("a\nb");
  });
});

describe("applyHunkDecisions", () => {
  const before = "one\ntwo\nthree\nfour\nfive";
  const after = "ONE\ntwo\nthree\nfour\nFIVE\nsix";

  it("rejecting all hunks yields before; rejecting none yields after", () => {
    const hunks = diffLines(before, after);
    expect(applyHunkDecisions(after, hunks, hunks.map((h) => h.id))).toBe(before);
    expect(applyHunkDecisions(after, hunks, [])).toBe(after);
  });

  it("rejecting only one hunk keeps the other", () => {
    const hunks = diffLines(before, after);
    expect(hunks).toHaveLength(2);
    expect(applyHunkDecisions(after, hunks, [hunks[1]!.id])).toBe("ONE\ntwo\nthree\nfour\nfive");
    expect(applyHunkDecisions(after, hunks, [hunks[0]!.id])).toBe("one\ntwo\nthree\nfour\nFIVE\nsix");
  });

  it("handles inserts and deletes when reverting", () => {
    const b = "a\nb\nc\nd";
    const a = "a\nx\nc";
    const hunks = diffLines(b, a);
    expect(applyHunkDecisions(a, hunks, hunks.map((h) => h.id))).toBe(b);
  });
});

describe("diffSheetCells", () => {
  const tab = (rows: string[][]): SheetTab => ({
    id: "s1",
    title: "Sheet1",
    frozenRows: 0,
    frozenCols: 0,
    colWidths: {},
    rows: rows.map((r) => r.map((raw) => ({ raw }))),
  });

  it("produces one cells hunk for one changed cell", () => {
    const before = [tab([["a", "b"], ["c", "d"], ["e", "f"]])];
    const after = [tab([["a", "b"], ["c", "d"], ["e", "F"]])];
    const hunks = diffSheetCells(before, after, "rv");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ id: "rv:0", op: "replace", before: "f", after: "F" });
    expect(hunks[0]!.anchor).toEqual({ kind: "cells", sheetId: "s1", range: "B3" });
  });

  it("treats added cells as inserts", () => {
    const hunks = diffSheetCells([tab([["a"]])], [tab([["a", "b"]])]);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ op: "insert", before: "", after: "b" });
    expect(hunks[0]!.anchor).toEqual({ kind: "cells", sheetId: "s1", range: "B1" });
  });
});

describe("diffLines property check", () => {
  it("round-trips random edits (reject all → before, reject none → after)", () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const vocab = ["a", "b", "c", "d", "e", ""];
    const gen = () => Array.from({ length: Math.floor(rand() * 12) }, () => vocab[Math.floor(rand() * vocab.length)]).join("\n");
    for (let i = 0; i < 300; i += 1) {
      const before = gen();
      const after = gen();
      const hunks = diffLines(before, after);
      expect(applyHunkDecisions(after, hunks, hunks.map((h) => h.id))).toBe(before);
      expect(applyHunkDecisions(after, hunks, [])).toBe(after);
    }
  });
});
