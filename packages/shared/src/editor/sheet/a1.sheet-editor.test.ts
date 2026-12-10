import { describe, expect, it } from "vitest";
import { MAX_COLS, MAX_ROWS, colToLetters, formatA1Range, lettersToCol, parseA1Range, quoteSheetName } from "./a1.ts";

describe("A1 notation", () => {
  it("converts columns both ways", () => {
    expect(colToLetters(0)).toBe("A");
    expect(colToLetters(25)).toBe("Z");
    expect(colToLetters(26)).toBe("AA");
    expect(colToLetters(16383)).toBe("XFD");
    expect(lettersToCol("XFD")).toBe(16383);
    expect(lettersToCol("aa")).toBe(26);
  });

  it("parses cells, ranges, absolute refs and sheet prefixes", () => {
    expect(parseA1Range("B2")).toEqual({ sheet: null, r1: 1, c1: 1, r2: 1, c2: 1 });
    expect(parseA1Range("$B$2:d10")).toEqual({ sheet: null, r1: 1, c1: 1, r2: 9, c2: 3 });
    expect(parseA1Range("Sheet1!B2:F40")).toEqual({ sheet: "Sheet1", r1: 1, c1: 1, r2: 39, c2: 5 });
    expect(parseA1Range("'销售 Q1'!B2")).toEqual({ sheet: "销售 Q1", r1: 1, c1: 1, r2: 1, c2: 1 });
    expect(parseA1Range("'it''s'!A1")).toEqual({ sheet: "it's", r1: 0, c1: 0, r2: 0, c2: 0 });
    // reversed corners are normalised
    expect(parseA1Range("D10:B2")).toEqual({ sheet: null, r1: 1, c1: 1, r2: 9, c2: 3 });
  });

  it("parses whole columns and whole rows", () => {
    expect(parseA1Range("A:A")).toEqual({ sheet: null, r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: 0 });
    expect(parseA1Range("2:3")).toEqual({ sheet: null, r1: 1, c1: 0, r2: 2, c2: MAX_COLS - 1 });
  });

  it("rejects malformed and out-of-bounds input without throwing", () => {
    for (const bad of ["", "A0", "1A", "XFE1", "A1048577", "A1:", "!A1", "Sheet1!", "[Book.xlsx]Sheet1!A1", "A1:B2:C3", "'unterminated!A1", "A 1"]) {
      expect(parseA1Range(bad), bad).toBeNull();
    }
    expect(parseA1Range("XFD1048576")).toEqual({ sheet: null, r1: 1048575, c1: 16383, r2: 1048575, c2: 16383 });
  });

  it("formats ranges and quotes sheet names only when needed", () => {
    expect(formatA1Range({ sheet: null, r1: 1, c1: 1, r2: 39, c2: 5 })).toBe("B2:F40");
    expect(formatA1Range({ sheet: "Sheet1", r1: 0, c1: 0, r2: 0, c2: 0 })).toBe("Sheet1!A1");
    expect(formatA1Range({ sheet: "销售 Q1", r1: 1, c1: 1, r2: 39, c2: 5 })).toBe("'销售 Q1'!B2:F40");
    expect(quoteSheetName("it's")).toBe("'it''s'");
    for (const s of ["B2", "Sheet1!B2:F40", "'销售 Q1'!B2:F40", "'it''s'!A1:C3"]) {
      expect(formatA1Range(parseA1Range(s)!)).toBe(s);
    }
  });
});
