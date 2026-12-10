import { describe, expect, it } from "vitest";
import { classifyFileText, HUGE_FILE_CHARS, LARGE_FILE_CHARS } from "./fileGuards.ts";

describe("code-ide file guards", () => {
  it("treats text containing NUL as binary and never edits it", () => {
    const res = classifyFileText("PK\u0003\u0004\u0000\u0000binary");
    expect(res.kind).toBe("binary");
    expect(res.readOnly).toBe(true);
    expect(res.highlight).toBe(false);
  });

  it("disables syntax highlighting and folding above 2MB", () => {
    const res = classifyFileText("a".repeat(LARGE_FILE_CHARS + 1));
    expect(res.kind).toBe("large");
    expect(res.highlight).toBe(false);
    expect(res.readOnly).toBe(false);
  });

  it("opens files above 8MB read-only", () => {
    const res = classifyFileText("a".repeat(HUGE_FILE_CHARS + 1));
    expect(res.kind).toBe("huge");
    expect(res.readOnly).toBe(true);
    expect(res.highlight).toBe(false);
  });

  it("keeps normal files fully featured", () => {
    expect(classifyFileText("const a = 1;\n")).toEqual({ kind: "normal", readOnly: false, highlight: true });
  });
});
