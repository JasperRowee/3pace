import { expect, it } from "vitest";
import { shiftFormula } from "./formulas";

it("expands a range across an inserted row while preserving absolute markers", () => {
  expect(shiftFormula('=SUM(A1:$A$2)+"A2"', "row", 1)).toBe('=SUM(A1:$A$3)+"A2"');
});

it("moves direct and mixed references past an inserted column", () => {
  expect(shiftFormula("=B2+$Z3+A$1", "column", 1)).toBe("=C2+$AA3+A$1");
});
